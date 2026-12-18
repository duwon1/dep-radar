import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { packageInfo, SYSTEMS } from './depsdev.js';
import { readDependencies } from './lockfiles.js';
import { findVulnerable, queryPackage } from './osv.js';

// Packages in a scan that get a full advisory lookup; the rest are listed by id only.
const DETAIL_LIMIT = 25;
const DETAIL_CONCURRENCY = 5;
// Old versions of big packages carry dozens of advisory ids; package_info shows the first few.
const ADVISORY_LIMIT = 15;

const ecosystem = z
  .enum(Object.keys(SYSTEMS))
  .describe('Package ecosystem, spelled as OSV spells it: npm, PyPI, Go, crates.io, Maven, NuGet, RubyGems.');
const readOnly = { readOnlyHint: true, openWorldHint: true };

const server = new McpServer({ name: 'dep-radar', version: '0.2.0' });

server.registerTool(
  'check_package',
  {
    title: 'Check one package version for known vulnerabilities',
    description:
      'Looks up one exact package version in the OSV.dev vulnerability database (GitHub advisories, PyPA, RustSec, Go and more). ' +
      'Returns each advisory with its aliases (CVE ids), severity, a one-line summary and the versions that fix it. ' +
      'Use this instead of recalling vulnerabilities from memory: the database is updated daily.',
    inputSchema: z.object({
      ecosystem,
      name: z.string().min(1).describe('Package name as published, e.g. "lodash", "@types/node", "Django".'),
      version: z.string().min(1).describe('Exact version, e.g. "4.17.15". Not a range.'),
    }),
    annotations: readOnly,
  },
  ({ ecosystem, name, version }) =>
    respond(async () => {
      const vulns = await queryPackage(ecosystem, name, version);
      if (vulns.length === 0) return `${name} ${version} (${ecosystem}): no known vulnerabilities in OSV.dev.`;
      return [`${name} ${version} (${ecosystem}): ${vulns.length} known vulnerabilities`, ...vulns.map(formatVuln)].join('\n');
    }),
);

server.registerTool(
  'scan_dependencies',
  {
    title: "Scan a project's dependencies for known vulnerabilities",
    description:
      'Checks every dependency of a project against OSV.dev in one batch and reports only the vulnerable ones. ' +
      'npm: npm-shrinkwrap.json or package-lock.json, or node_modules/.package-lock.json (npm 7+) when there is no lockfile, ' +
      'including transitive packages. ' +
      "Python: the versions actually installed in the project's virtualenv (or the Python on PATH) for every package " +
      'named in requirements.txt or imported by its .py files, plus their dependencies; requirements.txt does not need versions. ' +
      'Pass an absolute path to a project folder, or to a lockfile or requirements .txt file.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Absolute path to a project directory, package-lock.json, npm-shrinkwrap.json or a requirements .txt file.'),
    }),
    annotations: readOnly,
  },
  ({ path }) =>
    respond(async () => {
      const { deps, skipped, files, python } = readDependencies(path);
      const hits = await findVulnerable(deps);
      const detailed = await mapLimit(hits.slice(0, DETAIL_LIMIT), DETAIL_CONCURRENCY, (h) =>
        queryPackage(h.ecosystem, h.name, h.version),
      );

      const lines = [`Scanned ${deps.length} packages. Vulnerable: ${hits.length}.`];
      if (files.length) lines.push(`Read: ${files.join(', ')}`);
      if (python?.venv) {
        lines.push(`Python: the project's virtualenv ${python.venv} did not run, so only requirements lines pinned with == were checked.`);
      } else if (python?.missing) {
        lines.push('Python: no interpreter found, so only requirements lines pinned with == were checked.');
      } else if (python) {
        // The environment may be shared by several projects: say which one the versions came from.
        lines.push(`Python: installed versions from ${python.executable} (Python ${python.version}).`);
        const direct = deps.filter((d) => d.source === 'installed' && d.via !== 'dependency');
        if (direct.length) lines.push(`Python packages used directly: ${direct.map(packageLabel).join(', ')}`);
      }
      hits.forEach((h, i) => {
        const count = i < DETAIL_LIMIT ? detailed[i].length : `${h.ids.length}${h.more ? '+' : ''}`;
        lines.push('', `${packageLabel(h)} (${h.ecosystem}, ${sourceLabel(h)}): ${count} vulnerabilities`);
        if (i < DETAIL_LIMIT) lines.push(...detailed[i].map(formatVuln));
        else lines.push(`  ${h.ids.join(', ')} (call check_package for details)`);
      });
      if (skipped.length) {
        lines.push('', 'Skipped (version unknown):', ...skipped.map((s) => `  ${s.source}: ${s.line}`));
      }
      return lines.join('\n');
    }),
);

server.registerTool(
  'package_info',
  {
    title: 'Latest version, deprecation and license of a package',
    description:
      'Looks up a package on deps.dev (Open Source Insights): the current latest version, whether the given or latest version is deprecated ' +
      'and why, its licenses, the advisories deps.dev links to it, and its source repository. ' +
      'Use this to answer "what is the latest version" or "is this deprecated" instead of guessing from memory.',
    inputSchema: z.object({
      ecosystem,
      name: z.string().min(1).describe('Package name as published.'),
      version: z.string().min(1).optional().describe('Exact version to describe. Omit to describe the latest version.'),
    }),
    annotations: readOnly,
  },
  ({ ecosystem, name, version }) =>
    respond(async () => {
      const info = await packageInfo(ecosystem, name, version);
      if (!info.found) return info.message;
      return [
        `${info.name} ${info.version} (${ecosystem})${info.isLatest ? ' — latest' : ''}`,
        `Latest version: ${info.latest} (${info.versionCount} versions published)`,
        `Published: ${info.publishedAt}`,
        `Deprecated: ${info.deprecated ?? 'no'}`,
        `Licenses: ${info.licenses.join(', ') || 'unknown'}`,
        `Advisories: ${formatAdvisories(info.advisories)}`,
        `Source: ${info.sourceRepo ?? 'unknown'}`,
        'Data: deps.dev, CC-BY 4.0',
      ].join('\n');
    }),
);

function packageLabel(d) {
  return `${d.name} ${d.version}${d.pinned ? ` (requirements.txt pins ${d.pinned})` : ''}`;
}

function sourceLabel(d) {
  if (d.source !== 'installed') return d.source;
  return { requirements: 'installed, in requirements.txt', import: 'installed, imported', dependency: 'installed, dependency' }[d.via];
}

function formatAdvisories(ids) {
  if (ids.length === 0) return 'none';
  if (ids.length <= ADVISORY_LIMIT) return ids.join(', ');
  return `${ids.length} total: ${ids.slice(0, ADVISORY_LIMIT).join(', ')}, and ${ids.length - ADVISORY_LIMIT} more (call check_package for all of them)`;
}

function formatVuln(v) {
  const aliases = v.aliases.length ? ` (${v.aliases.join(', ')})` : '';
  const fixed = v.fixed.length ? `fixed in ${v.fixed.join(', ')}` : 'no fixed version listed';
  return `  - ${v.id}${aliases} [${v.severity}] ${v.summary} | ${fixed}`;
}

async function respond(produce) {
  try {
    return { content: [{ type: 'text', text: await produce() }] };
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: err.message }] };
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

await server.connect(new StdioServerTransport());
