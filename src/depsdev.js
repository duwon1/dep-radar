const BASE = process.env.DEPS_DEV_API_URL || 'https://api.deps.dev';

// OSV ecosystem names (used by every tool) mapped to deps.dev system names.
export const SYSTEMS = {
  npm: 'npm',
  PyPI: 'pypi',
  Go: 'go',
  'crates.io': 'cargo',
  Maven: 'maven',
  NuGet: 'nuget',
  RubyGems: 'rubygems',
};

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`deps.dev ${path} returned HTTP ${res.status}`);
  return res.json();
}

export async function packageInfo(ecosystem, name, version) {
  const base = `/v3/systems/${SYSTEMS[ecosystem]}/packages/${encodeURIComponent(name)}`;
  const pkg = await get(base);
  if (!pkg) return { found: false, message: `${ecosystem} package "${name}" not found on deps.dev.` };

  const latest = pkg.versions.find((v) => v.isDefault)?.versionKey.version;
  const target = version ?? latest;
  if (!target) return { found: false, message: `deps.dev lists no default version for "${name}".` };
  const v = await get(`${base}/versions/${encodeURIComponent(target)}`);
  if (!v) return { found: false, message: `${ecosystem} package "${name}" has no version ${target} on deps.dev. Latest is ${latest}.` };

  return {
    found: true,
    name: pkg.packageKey.name,
    version: target,
    latest,
    isLatest: target === latest,
    versionCount: pkg.versions.length,
    publishedAt: v.publishedAt,
    deprecated: v.isDeprecated ? v.deprecatedReason || 'yes' : null,
    licenses: v.licenses ?? [],
    advisories: (v.advisoryKeys ?? []).map((a) => a.id),
    sourceRepo: v.links?.find((l) => l.label === 'SOURCE_REPO')?.url ?? null,
  };
}
