import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs inside the project's Python. argv: mode ("imports" also walks the project's .py files, "requirements"
// does not), the project folder, then requirement names with any [extras]. Prints JSON: the interpreter, and every
// installed distribution those name or import, plus what they require (requested extras included), transitively.
const SCRIPT = String.raw`
import ast, csv, json, os, platform, re, sys
from collections import deque
from importlib import metadata

mode, root, specs = sys.argv[1], sys.argv[2], sys.argv[3:]
norm = lambda n: re.sub(r"[-_.]+", "-", n).lower()
SPEC = re.compile(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?")

def parse(spec):
    m = SPEC.match(spec)
    if not m:
        return None, set()
    return norm(m.group(1)), {norm(e) for e in (m.group(2) or "").split(",") if e.strip()}

# key -> (distribution, name, version). Reading .metadata parses the METADATA file, so it is done once here.
dists = {}
for d in metadata.distributions():
    try:
        meta = d.metadata
        name, version = meta["Name"], meta["Version"]
    except Exception:
        continue
    if name and version:
        dists.setdefault(norm(name), (d, name, version))  # first on sys.path wins, as for import

start = []
for s in specs:
    key, extras = parse(s)
    if key:
        start.append((key, "requirements", extras))

if mode == "imports":
    imports, local = set(), set()
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [x for x in dirnames
                       if x not in (".git", "node_modules", "__pycache__", "site-packages")
                       and not os.path.exists(os.path.join(dirpath, x, "pyvenv.cfg"))]
        for f in filenames:
            if not f.endswith(".py"):
                continue
            try:
                with open(os.path.join(dirpath, f), "rb") as fh:
                    tree = ast.parse(fh.read())
            except Exception:
                continue
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    imports.update(a.name.split(".")[0] for a in node.names)
                elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                    imports.add(node.module.split(".")[0])
    # The project's own top-level modules and packages. Deeper files (proj/celery.py) do not shadow packages.
    for entry in os.listdir(root):
        if entry.endswith(".py"):
            local.add(entry[:-3])
        elif os.path.isfile(os.path.join(root, entry, "__init__.py")):
            local.add(entry)

    # Import name -> distribution, cheapest lookup first. The installed-files lookup reads RECORD files, which
    # takes seconds in a big environment, so it runs only for names the other two miss, and only over
    # distributions that have no top_level.txt (as packages_distributions() does, which before 3.11 skips it).
    top_level, by_files = None, None
    for i in sorted(imports - set(getattr(sys, "stdlib_module_names", ())) - local):
        if norm(i) in dists:
            start.append((norm(i), "import", set()))
            continue
        if top_level is None:
            top_level, untagged = {}, []
            for key, (d, _, _) in dists.items():
                names = (d.read_text("top_level.txt") or "").split()
                for t in names:
                    top_level.setdefault(t, []).append(key)
                if not names:
                    untagged.append(key)
        found_names = top_level.get(i)
        if not found_names:
            if by_files is None:
                by_files = {}
                # RECORD is read as text: Distribution.files also checks every file exists, which is 100x slower.
                for key in untagged:
                    try:
                        rows = list(csv.reader((dists[key][0].read_text("RECORD") or "").splitlines()))
                    except Exception:
                        continue
                    for row in rows:
                        parts = row[0].replace("\\", "/").split("/") if row else []
                        top = parts[0] if len(parts) > 1 else (parts[0][:-3] if parts and parts[0].endswith(".py") else None)
                        if top and top != ".." and not top.endswith((".dist-info", ".data")):
                            by_files.setdefault(top, []).append(key)
            found_names = by_files.get(i)
        start += [(key, "import", set()) for key in found_names or []]

found, queue = {}, deque(start)
while queue:
    key, via, extras = queue.popleft()
    if key not in dists or key in found:
        continue
    d, name, version = dists[key]
    found[key] = {"name": name, "version": version, "via": via}
    try:
        requires = d.requires or []
    except Exception:
        requires = []
    for r in requires:
        child, child_extras = parse(r)
        marker = r.split(";", 1)[1] if ";" in r else ""
        needs = {norm(e) for e in re.findall(r"\bextra\s*==\s*['\"]([^'\"]+)['\"]", marker)}
        if child and (not needs or needs & extras):
            queue.append((child, "dependency", child_extras))

print(json.dumps({"executable": sys.executable, "version": platform.python_version(),
                  "packages": list(found.values())}))
`;

// A virtualenv in the folder or in a parent folder of the project, stopping at the repository root.
export function findVirtualenv(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    for (const v of ['.venv', 'venv', 'env']) {
      if (existsSync(join(d, v, 'pyvenv.cfg'))) return join(d, v);
    }
    if (existsSync(join(d, '.git')) || dirname(d) === d) return null;
  }
}

// Returns { executable, version, packages: [{name, version, via}] }; { failed: true, venv } when the project's
// virtualenv exists but its Python does not run (there is no fallback then: other Pythons hold other packages);
// or null when no Python runs at all.
export function readPythonEnvironment(dir, requirementSpecs, { walkImports }) {
  const root = resolve(dir);
  const venv = process.env.DEP_RADAR_PYTHON ? null : findVirtualenv(root);
  const candidates = process.env.DEP_RADAR_PYTHON
    ? [[process.env.DEP_RADAR_PYTHON]]
    : venv
      ? [[join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')]]
      : [['python3'], ['python'], ['py', '-3']];
  for (const [cmd, ...pre] of candidates) {
    try {
      const out = execFileSync(cmd, [...pre, '-', walkImports ? 'imports' : 'requirements', root, ...requirementSpecs], {
        input: SCRIPT,
        // `python -` puts its working directory first on sys.path. Run it in this server's own folder, not the
        // user's project, where a file such as platform.py would replace the standard library module.
        cwd: dirname(fileURLToPath(import.meta.url)),
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      return JSON.parse(out);
    } catch {
      // Not installed, a Windows Store stub, or too old to run the script: try the next one.
    }
  }
  return venv ? { failed: true, venv } : null;
}
