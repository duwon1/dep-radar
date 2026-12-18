import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];

// Returns { deps: [{ecosystem, name, version, source}], skipped: [{source, line}], files: [path] }.
export function readDependencies(path) {
  if (!existsSync(path)) throw new Error(`Path not found: ${path}`);
  let files;
  if (statSync(path).isDirectory()) {
    files = [...NPM_LOCKS, 'requirements.txt'].map((f) => join(path, f)).filter((f) => existsSync(f));
    if (files.length === 0) {
      throw new Error(`No package-lock.json, npm-shrinkwrap.json or requirements.txt in ${path}`);
    }
  } else {
    files = [path];
  }

  const deps = [];
  const skipped = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (NPM_LOCKS.includes(basename(file))) {
      deps.push(...parsePackageLock(text, basename(file)));
    } else if (file.endsWith('.txt')) {
      const r = parseRequirements(text, basename(file));
      deps.push(...r.deps);
      skipped.push(...r.skipped);
    } else {
      throw new Error(`Unsupported file: ${file}. Use package-lock.json, npm-shrinkwrap.json or a requirements .txt file.`);
    }
  }
  return { deps, skipped, files };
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

const PINNED = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*==\s*([^\s;,\\]+)\s*(;.*)?\\?$/;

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
      deps.push({ ecosystem: 'PyPI', name: m[1], version: m[3], source });
    } else {
      skipped.push({ source, line });
    }
  }
  return { deps, skipped };
}
