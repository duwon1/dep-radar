import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeProject, makeFakeSite } from './fake-python.js';

// A stand-in for api.osv.dev and api.deps.dev, so the tests never touch the internet.
const LODASH_VULN = {
  id: 'GHSA-29mw-wpgm-hmr9',
  summary: 'ReDoS in lodash',
  aliases: ['CVE-2020-28500'],
  database_specific: { severity: 'MODERATE' },
  affected: [
    { package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ events: [{ introduced: '4.0.0' }, { fixed: '4.17.21' }] }] },
    { package: { ecosystem: 'npm', name: 'lodash-es' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '9.9.9' }] }] },
  ],
};
const PAGED_VULN = (id) => ({ id, details: `First line of ${id}\nmore`, severity: [{ score: 'CVSS:3.1/AV:N' }] });

const requests = [];
const fake = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(`${req.method} ${req.url}`);
  const json = body ? JSON.parse(body) : null;
  const send = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof data === 'string' ? data : JSON.stringify(data));
  };

  if (req.url === '/v1/query') {
    const name = json.package.name;
    if (name === 'lodash') return send(200, { vulns: [LODASH_VULN] });
    if (name === 'paged') {
      return json.page_token === 'p2'
        ? send(200, { vulns: [PAGED_VULN('PAGE-2')] })
        : send(200, { vulns: [PAGED_VULN('PAGE-1')], next_page_token: 'p2' });
    }
    if (name === 'boom') return send(500, {});
    if (name === 'gitfix') {
      return send(200, {
        vulns: [{
          id: 'PYSEC-git',
          summary: 'Fixed in a commit and a release',
          affected: [{
            package: { ecosystem: 'PyPI', name: 'gitfix' },
            ranges: [
              { type: 'GIT', events: [{ introduced: '0' }, { fixed: '2444cddab2f83f28687c7c20871574acbb6dbcf3' }] },
              { type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '9.3.0' }] },
            ],
          }],
        }],
      });
    }
    if (name === 'dupe') {
      return send(200, {
        vulns: [
          { id: 'GHSA-aaaa', aliases: ['CVE-2026-1', 'PYSEC-2026-1'], summary: 'Same bug', database_specific: { severity: 'HIGH' } },
          { id: 'PYSEC-2026-1', aliases: ['CVE-2026-1', 'GHSA-aaaa'], details: 'Same bug, other database' },
          { id: 'GHSA-bbbb', summary: 'Another bug' },
        ],
      });
    }
    if (name === 'radar-fake-dep') return send(200, { vulns: [{ id: 'GHSA-dep', summary: 'Bad dep', affected: [] }] });
    if (name === 'Flask_Cors') {
      return send(200, {
        vulns: [{ id: 'GHSA-fc', summary: 'CORS issue', affected: [{ package: { ecosystem: 'PyPI', name: 'flask-cors' }, ranges: [{ events: [{ fixed: '3.0.9' }] }] }] }],
      });
    }
    return send(200, {});
  }
  if (req.url === '/v1/querybatch') {
    return send(200, {
      results: json.queries.map(
        (q) =>
          ({
            lodash: { vulns: [{ id: LODASH_VULN.id }] },
            'radar-fake-dep': { vulns: [{ id: 'GHSA-dep' }] },
            // OSV may answer a query with only a page token and no vulns yet.
            paged: { next_page_token: 't' },
          })[q.package.name] ?? {},
      ),
    });
  }
  if (req.url === '/v3/systems/npm/packages/request') {
    return send(200, {
      packageKey: { system: 'NPM', name: 'request' },
      versions: [
        { versionKey: { version: '2.88.0' }, isDefault: false },
        { versionKey: { version: '2.88.2' }, isDefault: true },
      ],
    });
  }
  if (req.url === '/v3/systems/npm/packages/request/versions/2.88.2') {
    return send(200, {
      publishedAt: '2020-02-11T16:35:36Z',
      isDeprecated: true,
      deprecatedReason: 'request has been deprecated',
      licenses: ['Apache-2.0'],
      advisoryKeys: [{ id: 'GHSA-p8p7-x288-28g6' }],
      links: [{ label: 'SOURCE_REPO', url: 'git+https://github.com/request/request.git' }],
    });
  }
  if (req.url === '/v3/systems/npm/packages/%40types%2Fnode') {
    return send(200, { packageKey: { name: '@types/node' }, versions: [{ versionKey: { version: '20.1.0' }, isDefault: true }] });
  }
  if (req.url === '/v3/systems/npm/packages/%40types%2Fnode/versions/20.1.0') {
    return send(200, { publishedAt: '2023-01-01T00:00:00Z', isDeprecated: false, licenses: ['MIT'] });
  }
  if (req.url === '/v3/systems/pypi/packages/many') {
    return send(200, { packageKey: { name: 'many' }, versions: [{ versionKey: { version: '1.0' }, isDefault: true }] });
  }
  if (req.url === '/v3/systems/pypi/packages/many/versions/1.0') {
    return send(200, { advisoryKeys: Array.from({ length: 20 }, (_, i) => ({ id: `GHSA-${i + 1}` })) });
  }
  return send(404, 'package not found');
});

let client;
let workDir;
let site;
let shadowDir;

before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${fake.address().port}`;
  // Run the bundle with only package.json beside it and no node_modules, as in an installed plugin.
  workDir = mkdtempSync(join(tmpdir(), 'dep-radar-'));
  copyFileSync(new URL('../dist/server.js', import.meta.url), join(workDir, 'server.js'));
  copyFileSync(new URL('../package.json', import.meta.url), join(workDir, 'package.json'));
  // The server runs in a project folder whose own platform.py would shadow the standard library module.
  shadowDir = mkdtempSync(join(tmpdir(), 'dep-radar-cwd-'));
  writeFileSync(join(shadowDir, 'platform.py'), 'raise SystemExit(3)\n');
  site = mkdtempSync(join(tmpdir(), 'dep-radar-site-'));
  makeFakeSite(site);
  client = new Client({ name: 'dep-radar-test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(workDir, 'server.js')],
      cwd: shadowDir,
      env: { ...process.env, OSV_API_URL: url, DEPS_DEV_API_URL: url, PYTHONPATH: site },
    }),
  );
});

after(async () => {
  await client?.close();
  fake.close();
  rmSync(workDir, { recursive: true, force: true });
  rmSync(site, { recursive: true, force: true });
  rmSync(shadowDir, { recursive: true, force: true });
});

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
};

test('lists the three read-only tools', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['check_package', 'package_info', 'scan_dependencies']);
  for (const t of tools) assert.equal(t.annotations.readOnlyHint, true);
});

test('check_package reports the advisory with aliases, severity and only this package\'s fixed version', async () => {
  const { text, isError } = await call('check_package', { ecosystem: 'npm', name: 'lodash', version: '4.17.15' });
  assert.equal(isError, false);
  assert.match(text, /lodash 4\.17\.15 \(npm\): 1 known vulnerabilities/);
  assert.match(text, /GHSA-29mw-wpgm-hmr9 \(CVE-2020-28500\) \[MODERATE\] ReDoS in lodash \| fixed in 4\.17\.21$/m);
  assert.doesNotMatch(text, /9\.9\.9/);
});

test('check_package follows OSV pagination and falls back to details and CVSS vector', async () => {
  const { text } = await call('check_package', { ecosystem: 'npm', name: 'paged', version: '1.0.0' });
  assert.match(text, /2 known vulnerabilities/);
  assert.match(text, /PAGE-1 \[CVSS:3\.1\/AV:N\] First line of PAGE-1 \| no fixed version listed/);
  assert.match(text, /PAGE-2/);
});

test('check_package matches PyPI names the way OSV normalizes them', async () => {
  const { text } = await call('check_package', { ecosystem: 'PyPI', name: 'Flask_Cors', version: '3.0.8' });
  assert.match(text, /GHSA-fc \[unknown\] CORS issue \| fixed in 3\.0\.9/);
});

test('check_package lists release versions as fixes, not commit hashes from GIT ranges', async () => {
  const { text } = await call('check_package', { ecosystem: 'PyPI', name: 'gitfix', version: '1.0.0' });
  assert.match(text, /PYSEC-git \[unknown\] Fixed in a commit and a release \| fixed in 9\.3\.0$/m);
  assert.doesNotMatch(text, /2444cdd/);
});

test('scan_dependencies follows a package whose batch result is only a page token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dep-radar-paged-'));
  try {
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/paged': { version: '1.0.0' } } }));
    const { text } = await call('scan_dependencies', { path: dir });
    assert.match(text, /Vulnerable: 1\./);
    assert.match(text, /^paged 1\.0\.0 \(npm, package-lock\.json\): 2 vulnerabilities$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check_package lists one advisory once when OSV returns it under two ids', async () => {
  const { text } = await call('check_package', { ecosystem: 'PyPI', name: 'dupe', version: '1.0.0' });
  assert.match(text, /dupe 1\.0\.0 \(PyPI\): 2 known vulnerabilities/);
  assert.match(text, /GHSA-aaaa \(CVE-2026-1, PYSEC-2026-1\) \[HIGH\] Same bug/);
  assert.doesNotMatch(text, /- PYSEC-2026-1/);
  assert.match(text, /GHSA-bbbb/);
});

test('check_package says so when a version is clean', async () => {
  const { text } = await call('check_package', { ecosystem: 'PyPI', name: 'safe', version: '1.0.0' });
  assert.match(text, /no known vulnerabilities/);
});

test('an API failure comes back as a tool error, not a crash', async () => {
  const { text, isError } = await call('check_package', { ecosystem: 'npm', name: 'boom', version: '1.0.0' });
  assert.equal(isError, true);
  assert.match(text, /HTTP 500/);
});

test('an unknown ecosystem is rejected by the input schema', async () => {
  const r = await client.callTool({ name: 'check_package', arguments: { ecosystem: 'pip', name: 'x', version: '1' } }).catch((e) => e);
  const failed = r instanceof Error || r.isError === true;
  assert.ok(failed, 'expected a validation failure');
});

test('scan_dependencies checks locked npm and installed Python versions, and says where they came from', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dep-radar-proj-'));
  try {
    writeFileSync(
      join(dir, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': {}, 'node_modules/lodash': { version: '4.17.15' }, 'node_modules/express': { version: '5.0.0' } },
      }),
    );
    makeFakeProject(dir);
    const { text, isError } = await call('scan_dependencies', { path: dir });
    assert.equal(isError, false);
    assert.match(text, /^Scanned \d+ packages\. Vulnerable: 2\.$/m);
    assert.match(text, /^Python: installed versions from .+ \(Python \d+\.\d+/m);
    assert.match(text, /^Python packages used directly: .*radar-fake-pinned 1\.5\.0 \(requirements\.txt pins 1\.0\.0\)/m);
    assert.match(text, /^Python packages used directly: .*radar-fake-img 5\.0\.0/m);
    assert.match(text, /^lodash 4\.17\.15 \(npm, package-lock\.json\): 1 vulnerabilities\n.*fixed in 4\.17\.21/m);
    assert.match(text, /^radar-fake-dep 2\.0\.0 \(PyPI, installed, dependency\): 1 vulnerabilities\n.*GHSA-dep/m);
    assert.doesNotMatch(text, /express|radar-fake-unused|radar-fake-extra/);
    assert.match(text, /Skipped \(version unknown\):\n {2}requirements\.txt: radar-fake-missing>=1$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan_dependencies on a folder without lockfiles is a tool error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dep-radar-empty-'));
  try {
    const { text, isError } = await call('scan_dependencies', { path: dir });
    assert.equal(isError, true);
    assert.match(text, /No dependencies found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('package_info shows latest, deprecation, license, advisories and source', async () => {
  const { text } = await call('package_info', { ecosystem: 'npm', name: 'request' });
  assert.match(text, /request 2\.88\.2 \(npm\) — latest/);
  assert.match(text, /Latest version: 2\.88\.2 \(2 versions published\)/);
  assert.match(text, /Deprecated: request has been deprecated/);
  assert.match(text, /Licenses: Apache-2\.0/);
  assert.match(text, /Advisories: GHSA-p8p7-x288-28g6/);
  assert.match(text, /Source: git\+https:\/\/github\.com\/request\/request\.git/);
});

test('package_info URL-encodes scoped npm names', async () => {
  const { text } = await call('package_info', { ecosystem: 'npm', name: '@types/node' });
  assert.match(text, /@types\/node 20\.1\.0 \(npm\) — latest/);
  assert.ok(requests.includes('GET /v3/systems/npm/packages/%40types%2Fnode'));
});

test('package_info shortens a long advisory list', async () => {
  const { text } = await call('package_info', { ecosystem: 'PyPI', name: 'many' });
  assert.match(text, /Advisories: 20 total: GHSA-1, .*GHSA-15, and 5 more/);
  assert.doesNotMatch(text, /GHSA-16/);
});

test('package_info explains a missing package or version', async () => {
  assert.match((await call('package_info', { ecosystem: 'npm', name: 'nope' })).text, /not found on deps\.dev/);
  assert.match(
    (await call('package_info', { ecosystem: 'npm', name: 'request', version: '0.0.1' })).text,
    /has no version 0\.0\.1 on deps\.dev\. Latest is 2\.88\.2\./,
  );
});
