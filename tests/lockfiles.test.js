import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parsePackageLock, parseRequirements, readDependencies } from '../src/lockfiles.js';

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
    '',
  ].join('\r\n');
  const { deps, skipped } = parseRequirements(text);
  assert.deepEqual(
    deps.map((d) => `${d.name}@${d.version}`),
    ['Django@3.2.0', 'requests@2.19.0', 'certifi@2020.4.5', 'urllib3@1.26.0'],
  );
  assert.deepEqual(
    skipped.map((s) => s.line),
    ['-r base.txt', '-c constraints.txt', 'flask>=2.0', 'numpy==1.*', 'pkg @ https://example.com/pkg.whl'],
  );
});

test('a directory is read for both lockfiles; a directory without them is an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dep-radar-'));
  try {
    assert.throws(() => readDependencies(dir), /No package-lock.json/);
    writeFileSync(join(dir, 'package-lock.json'), LOCK);
    writeFileSync(join(dir, 'requirements.txt'), 'Django==3.2.0\nflask>=2\n');
    const { deps, skipped, files } = readDependencies(dir);
    assert.equal(files.length, 2);
    assert.equal(deps.length, 5);
    assert.equal(skipped.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing path is an error', () => {
  assert.throws(() => readDependencies(join(tmpdir(), 'dep-radar-does-not-exist')), /Path not found/);
});
