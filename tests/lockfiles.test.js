import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { parsePackageLock, parseRequirements, readDependencies } from '../src/lockfiles.js';
import { makeFakeProject, makeFakeSite } from './fake-python.js';

const LOCK = JSON.stringify({
  name: 'app',
  lockfileVersion: 3,
  packages: {
    '': { name: 'app', version: '1.0.0' },
    'node_modules/lodash': { version: '4.17.15' },
    'node_modules/@types/node': { version: '20.1.0', dev: true },
    'node_modules/a/node_modules/lodash': { version: '4.17.21' },
    'node_modules/b/node_modules/lodash': { version: '4.17.21' },
    'node_modules/my-alias': { name: 'left-pad', version: '1.3.0' },
    'node_modules/local-lib': { resolved: 'packages/local-lib', link: true },
    // Workspace and file: dependency folders, as npm writes them (no name field when it matches the folder).
    'packages/my-workspace-pkg': { version: '2.0.0' },
    libfoo: { version: '3.0.0' },
  },
});

test('package-lock: every installed package once, scoped and nested names, alias resolved, local code skipped', () => {
  const ids = parsePackageLock(LOCK).map((d) => `${d.ecosystem}:${d.name}@${d.version}`);
  assert.deepEqual(ids, ['npm:lodash@4.17.15', 'npm:@types/node@20.1.0', 'npm:lodash@4.17.21', 'npm:left-pad@1.3.0']);
});

test('package-lock v1 is rejected with a clear message', () => {
  assert.throws(() => parsePackageLock(JSON.stringify({ lockfileVersion: 1, dependencies: {} })), /lockfileVersion 1/);
});

test('requirements: == pins become deps; ranges, URLs and included files are reported as skipped', () => {
  const text = [
    '# comment',
    '--index-url https://pypi.org/simple',
    '-r base.txt',
    '-c constraints.txt',
    'Django==3.2.0',
    'requests[security] == 2.19.0 ; python_version >= "3.8" \\',
    '    --hash=sha256:abc \\',
    '    --hash=sha256:def',
    'certifi==2020.4.5 --hash=sha256:123',
    'flask>=2.0',
    'numpy==1.*',
    'pkg @ https://example.com/pkg.whl',
    'urllib3==1.26.0  # pinned for reasons',
    'arbitrary===1.0',
    '',
  ].join('\r\n');
  const { deps, skipped } = parseRequirements(text);
  assert.deepEqual(
    deps.map((d) => `${d.name}@${d.version}`),
    ['Django@3.2.0', 'requests@2.19.0', 'certifi@2020.4.5', 'urllib3@1.26.0'],
  );
  assert.deepEqual(
    skipped.map((s) => s.line),
    ['-r base.txt', '-c constraints.txt', 'flask>=2.0', 'numpy==1.*', 'pkg @ https://example.com/pkg.whl', 'arbitrary===1.0'],
  );
});

const tempDir = () => mkdtempSync(join(tmpdir(), 'dep-radar-'));

test('a directory is read for both lockfiles; a directory with nothing to scan is an error', () => {
  const dir = tempDir();
  try {
    assert.throws(() => readDependencies(dir), /No dependencies found/);
    writeFileSync(join(dir, 'package-lock.json'), LOCK);
    writeFileSync(join(dir, 'requirements.txt'), 'radar-fake-missing-pinned==3.0\nradar-fake-missing>=1\n');
    const { deps, skipped, files } = readDependencies(dir);
    assert.equal(files.length, 2);
    assert.equal(deps.length, 5);
    assert.deepEqual(skipped.map((s) => s.line), ['radar-fake-missing>=1']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with both npm lockfiles, only npm-shrinkwrap.json is read, as npm does', () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, 'package-lock.json'), LOCK);
    writeFileSync(join(dir, 'npm-shrinkwrap.json'), LOCK);
    const { deps, files } = readDependencies(dir);
    assert.equal(deps.length, 4);
    assert.deepEqual(files.map((f) => basename(f)), ['npm-shrinkwrap.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without a lockfile, node_modules/.package-lock.json gives the installed npm versions', () => {
  const dir = tempDir();
  try {
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), LOCK);
    const { deps, files } = readDependencies(dir);
    assert.equal(deps.length, 4);
    assert.equal(deps[0].source, 'node_modules');
    assert.equal(files.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Python: installed versions of requirements, imports and their dependencies', () => {
  const dir = tempDir();
  const site = tempDir();
  const saved = process.env.PYTHONPATH;
  process.env.PYTHONPATH = site;
  try {
    makeFakeSite(site);
    makeFakeProject(dir);
    const { deps, skipped, python } = readDependencies(dir);
    const got = Object.fromEntries(deps.map((d) => [d.name, d]));

    assert.ok(python.executable, 'reports which interpreter was read');
    assert.equal(got['radar-fake-web'].version, '1.0.0');
    assert.equal(got['radar-fake-web'].via, 'import');
    assert.equal(got['radar-fake-img'].version, '5.0.0', 'import name RFIMG maps to its distribution');
    assert.equal(got['radar-fake-record'].version, '0.1.0', 'found through RECORD when there is no top_level.txt');
    assert.equal(got['radar-fake-dep'].via, 'dependency');
    assert.equal(got['radar-fake-pinned'].version, '1.5.0', 'the installed version is checked');
    assert.equal(got['radar-fake-pinned'].pinned, '1.0.0', 'and the differing pin is kept');
    assert.equal(got.radar_fake_missing_pinned.version, '3.0', 'not installed but pinned: the pin is checked');
    assert.equal(got.radar_fake_missing_pinned.source, 'requirements.txt');
    assert.equal(got['radar-fake-extra'], undefined, 'extra-only dependencies are left out');
    assert.equal(got['radar-fake-unused'], undefined, 'installed but unused packages are left out');
    assert.equal(got.localmod, undefined);
    assert.deepEqual(skipped.map((s) => s.line), ['radar-fake-missing>=1']);
  } finally {
    if (saved === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = saved;
    rmSync(dir, { recursive: true, force: true });
    rmSync(site, { recursive: true, force: true });
  }
});

test('Python: a requested extra brings in the dependencies that only that extra needs', () => {
  const dir = tempDir();
  const site = tempDir();
  const saved = process.env.PYTHONPATH;
  process.env.PYTHONPATH = site;
  try {
    makeFakeSite(site);
    writeFileSync(join(dir, 'requirements.txt'), 'radar-fake-plugin[speed]\n');
    const names = readDependencies(dir).deps.map((d) => d.name).sort();
    assert.deepEqual(names, ['radar-fake-extra', 'radar-fake-plugin']);
  } finally {
    if (saved === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = saved;
    rmSync(dir, { recursive: true, force: true });
    rmSync(site, { recursive: true, force: true });
  }
});

test('Python: a requirements file in a subfolder is read on its own, with the project virtualenv found above it', () => {
  const dir = tempDir();
  const site = tempDir();
  const saved = process.env.PYTHONPATH;
  process.env.PYTHONPATH = site;
  try {
    makeFakeSite(site);
    makeFakeProject(dir);
    mkdirSync(join(dir, 'requirements'));
    writeFileSync(join(dir, 'requirements', 'base.txt'), 'radar-fake-pinned\n');
    const file = join(dir, 'requirements', 'base.txt');
    const names = readDependencies(file).deps.map((d) => d.name);
    assert.deepEqual(names, ['radar-fake-pinned'], 'only the names in that file, not the folder imports');

    // A virtualenv whose Python does not run is reported; the scan does not fall back to another Python.
    // (DEP_RADAR_PYTHON would override virtualenv detection, so it is cleared here.)
    mkdirSync(join(dir, '.venv'));
    writeFileSync(join(dir, '.venv', 'pyvenv.cfg'), 'home = /nowhere\n');
    const chosen = process.env.DEP_RADAR_PYTHON;
    delete process.env.DEP_RADAR_PYTHON;
    try {
      const { python } = readDependencies(file);
      assert.equal(python.missing, true);
      assert.equal(python.venv, join(dir, '.venv'));
    } finally {
      if (chosen !== undefined) process.env.DEP_RADAR_PYTHON = chosen;
    }
  } finally {
    if (saved === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = saved;
    rmSync(dir, { recursive: true, force: true });
    rmSync(site, { recursive: true, force: true });
  }
});

test('Python not available: only pinned lines are checked, and the result says why', () => {
  const dir = tempDir();
  const saved = process.env.DEP_RADAR_PYTHON;
  process.env.DEP_RADAR_PYTHON = join(dir, 'no-such-python');
  try {
    makeFakeProject(dir);
    const { deps, skipped, python } = readDependencies(dir);
    assert.equal(python.missing, true);
    assert.deepEqual(deps.map((d) => `${d.name}@${d.version}`), ['radar-fake-pinned@1.0.0', 'radar_fake_missing_pinned@3.0']);
    assert.deepEqual(skipped.map((s) => s.line), ['radar-fake-missing>=1']);
  } finally {
    if (saved === undefined) delete process.env.DEP_RADAR_PYTHON;
    else process.env.DEP_RADAR_PYTHON = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing path is an error', () => {
  assert.throws(() => readDependencies(join(tmpdir(), 'dep-radar-does-not-exist')), /Path not found/);
});
