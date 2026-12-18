import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readPythonEnvironment } from './python-env.js';

const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];

const pep503 = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

// Returns { deps: [{ecosystem, name, version, source, via?, pinned?}], skipped: [{source, line}], files: [path],
// python: {executable, version} | {missing: true} | null }.
export function readDependencies(path) {
  if (!existsSync(path)) throw new Error(`Path not found: ${path}`);
  const isDir = statSync(path).isDirectory();
  let files = [path];
  if (isDir) {
    files = [...NPM_LOCKS, 'requirements.txt'].map((f) => join(path, f)).filter((f) => existsSync(f));
    // npm ignores package-lock.json when npm-shrinkwrap.json exists.
    if (files.some((f) => basename(f) === 'npm-shrinkwrap.json')) files = files.filter((f) => basename(f) !== 'package-lock.json');
    // npm 7+ records what it installed in node_modules/.package-lock.json, in the lockfile format.
    const installedNpm = join(path, 'node_modules', '.package-lock.json');
    if (!files.some((f) => NPM_LOCKS.includes(basename(f))) && existsSync(installedNpm)) files.push(installedNpm);
  }

  const deps = [];
  const requirements = { deps: [], skipped: [] };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (basename(file) === '.package-lock.json') {
      deps.push(...parsePackageLock(text, 'node_modules'));
    } else if (NPM_LOCKS.includes(basename(file))) {
      deps.push(...parsePackageLock(text, basename(file)));
    } else if (file.endsWith('.txt')) {
      const r = parseRequirements(text, basename(file));
      requirements.deps.push(...r.deps);
      requirements.skipped.push(...r.skipped);
    } else {
      throw new Error(`Unsupported file: ${file}. Use package-lock.json, npm-shrinkwrap.json or a requirements .txt file.`);
    }
  }

  const hasRequirements = files.some((f) => f.endsWith('.txt'));
  const specs = [...requirements.deps, ...requirements.skipped].filter((r) => r.name).map((r) => r.name + (r.extras ?? ''));
  // A folder is scanned with its imports; a requirements file given on its own is read for its names only.
  const env = isDir || hasRequirements
    ? readPythonEnvironment(isDir ? path : dirname(path), specs, { walkImports: isDir })
    : null;
  let python = null;
  let skipped = requirements.skipped;
  if (env?.failed) {
    python = { missing: true, venv: env.venv };
    deps.push(...requirements.deps);
  } else if (env && (env.packages.length || hasRequirements)) {
    // What is installed is what runs, so it is checked instead of what requirements.txt says.
    python = { executable: env.executable, version: env.version };
    const installed = new Map();
    for (const p of env.packages) {
      const dep = { ecosystem: 'PyPI', name: p.name, version: p.version, source: 'installed', via: p.via };
      installed.set(pep503(p.name), dep);
      deps.push(dep);
    }
    for (const r of requirements.deps) {
      const dep = installed.get(pep503(r.name));
      if (!dep) deps.push({ ...r, via: 'requirements' });
      else if (dep.version !== r.version) dep.pinned = r.version;
    }
    skipped = skipped.filter((s) => !s.name || !installed.has(pep503(s.name)));
  } else {
    if (hasRequirements && !env) python = { missing: true };
    deps.push(...requirements.deps);
  }

  if (isDir && files.length === 0 && deps.length === 0) {
    throw new Error(
      `No dependencies found in ${path}: no package-lock.json, npm-shrinkwrap.json, node_modules or requirements.txt, ` +
        'and no imported Python package is installed.',
    );
  }
  return { deps, skipped, files, python };
}

export function parsePackageLock(text, source = 'package-lock.json') {
  const lock = JSON.parse(text);
  if (!lock.packages) {
    throw new Error(`${source} is lockfileVersion ${lock.lockfileVersion ?? '?'}; only v2 and v3 (npm 7+) are supported.`);
  }
  const seen = new Set();
  const deps = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    // Keys without node_modules/ are the project itself, workspaces and file: deps: local code, not registry packages.
    if (!key.includes('node_modules/') || entry.link || !entry.version) continue;
    // An aliased install ("alias": "npm:real@1.0.0") records the real name in entry.name.
    const name = entry.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const id = `${name}@${entry.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    deps.push({ ecosystem: 'npm', name, version: entry.version, source });
  }
  return deps;
}

const NAME = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?/;
const PINNED = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*==(?!=)\s*([^\s;,\\]+)\s*(;.*)?\\?$/;

export function parseRequirements(text, source = 'requirements.txt') {
  const deps = [];
  const skipped = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .replace(/(^|\s)#.*$/, '')
      .replace(/(^|\s)--hash[=\s]\S+/g, '')
      .replace(/\\\s*$/, '')
      .trim();
    if (!line) continue;
    if (line.startsWith('-')) {
      // Included files (-r/-c) and editable installs are not followed; say so rather than drop them.
      if (/^(-[rce]\s|--(requirement|constraint|editable)\b)/.test(line)) skipped.push({ source, line });
      continue;
    }
    const m = PINNED.exec(line);
    if (m && !m[3].includes('*')) {
      deps.push({ ecosystem: 'PyPI', name: m[1], version: m[3], source, ...(m[2] && { extras: m[2] }) });
    } else {
      const n = NAME.exec(line);
      skipped.push({ source, line, ...(n && { name: n[1] }), ...(n?.[2] && { extras: n[2] }) });
    }
  }
  return { deps, skipped };
}
