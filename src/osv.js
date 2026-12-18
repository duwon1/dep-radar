const BASE = process.env.OSV_API_URL || 'https://api.osv.dev';

// The API docs give no batch-size limit; chunking keeps one request and its response a reasonable size.
const BATCH_SIZE = 500;

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`OSV ${path} returned HTTP ${res.status}`);
  return res.json();
}

// All vulnerabilities affecting one package version, trimmed to what Claude needs.
export async function queryPackage(ecosystem, name, version) {
  const vulns = [];
  let pageToken;
  do {
    const body = { package: { ecosystem, name }, version };
    if (pageToken) body.page_token = pageToken;
    const data = await post('/v1/query', body);
    vulns.push(...(data.vulns ?? []));
    pageToken = data.next_page_token;
  } while (pageToken);
  // One bug often has a record in two databases (GHSA and PYSEC) that name each other as aliases. Keep the first.
  const listed = new Set();
  const unique = vulns.filter((v) => {
    if (listed.has(v.id) || (v.aliases ?? []).some((a) => listed.has(a))) return false;
    listed.add(v.id);
    for (const a of v.aliases ?? []) listed.add(a);
    return true;
  });
  return unique.map((v) => summarize(v, ecosystem, name));
}

function summarize(vuln, ecosystem, name) {
  const fixed = new Set();
  for (const a of vuln.affected ?? []) {
    if (a.package?.ecosystem !== ecosystem || normalize(ecosystem, a.package.name) !== normalize(ecosystem, name)) continue;
    for (const r of a.ranges ?? []) {
      if (r.type === 'GIT') continue; // its fixed events are commit hashes, not versions to upgrade to
      for (const e of r.events ?? []) if (e.fixed) fixed.add(e.fixed);
    }
  }
  return {
    id: vuln.id,
    aliases: vuln.aliases ?? [],
    summary: vuln.summary ?? firstLine(vuln.details),
    // GHSA records carry a LOW/MODERATE/HIGH/CRITICAL label; others only a CVSS vector.
    severity: vuln.database_specific?.severity ?? vuln.severity?.[0]?.score ?? 'unknown',
    fixed: [...fixed],
  };
}

// OSV answers "Flask_Cors" with advisories for "flask-cors" (PEP 503), so compare normalized names.
function normalize(ecosystem, name) {
  const lower = name.toLowerCase();
  return ecosystem === 'PyPI' ? lower.replace(/[-_.]+/g, '-') : lower;
}

function firstLine(text) {
  return (text ?? '').split('\n')[0].slice(0, 200);
}

// Returns the subset of deps that have at least one known vulnerability, each with its vuln ids.
export async function findVulnerable(deps) {
  const hits = [];
  for (let i = 0; i < deps.length; i += BATCH_SIZE) {
    const chunk = deps.slice(i, i + BATCH_SIZE);
    const data = await post('/v1/querybatch', {
      queries: chunk.map((d) => ({ package: { ecosystem: d.ecosystem, name: d.name }, version: d.version })),
    });
    data.results.forEach((r, j) => {
      // A result can be cut off with a page token, even before its first vuln; the package is still affected.
      if (r.vulns?.length || r.next_page_token) {
        hits.push({ ...chunk[j], ids: (r.vulns ?? []).map((v) => v.id), more: Boolean(r.next_page_token) });
      }
    });
  }
  return hits;
}
