**English** | [한국어](README.ko.md)

# dep-radar

A Claude Code plugin with an MCP server that checks your dependencies against live data. Claude's knowledge of vulnerabilities and "the latest version" stops at its training date; these tools look it up instead.

It wraps two free public APIs that need no key: [OSV.dev](https://osv.dev) for known vulnerabilities and [deps.dev](https://deps.dev) for versions, deprecation and licenses.

## Tools

| Tool | Input | What Claude gets back |
|---|---|---|
| `check_package` | ecosystem, name, exact version | Every known advisory for that version: id, CVE aliases, severity, one-line summary, and the versions that fix it |
| `scan_dependencies` | path to a project folder or lockfile | Every package in `package-lock.json` / `npm-shrinkwrap.json` (transitive ones too) and every line pinned with a single `==` in `requirements.txt`, checked in one batch. Only vulnerable packages are reported, with details |
| `package_info` | ecosystem, name, optional version | Latest version, whether the version is deprecated and why, licenses, linked advisories, source repository |

Ecosystems use OSV's spelling: `npm`, `PyPI`, `Go`, `crates.io`, `Maven`, `NuGet`, `RubyGems`. `scan_dependencies` reads npm and pip files only.

All three tools are read-only. Nothing is sent anywhere except package names and versions to the two APIs.

## Try it

Requirements: Claude Code and Node.js 20 or newer.

Inside Claude Code:

```
/plugin marketplace add duwon1/dep-radar
/plugin install dep-radar@dep-radar
```

Or from a shell:

```
claude plugin marketplace add duwon1/dep-radar
claude plugin install dep-radar@dep-radar --scope user
```

Or clone the repository and load it for one session without installing:

```
claude --plugin-dir path/to/dep-radar
```

Then ask, for example:

- "Does this project have dependencies with known vulnerabilities?"
- "Is lodash 4.17.15 safe? Which version fixes it?"
- "What is the latest version of express, and is request deprecated?"

`/mcp` shows the server as `plugin:dep-radar:dep-radar`.

## How it works

`.mcp.json` starts `node ${CLAUDE_PLUGIN_ROOT}/dist/server.js` over stdio. `dist/server.js` is the whole server bundled into one file with esbuild, so installing the plugin needs no `npm install`.

- `src/server.js` registers the three tools with the official MCP TypeScript SDK (v2).
- `src/osv.js` calls `POST /v1/query` (following `next_page_token`) and `POST /v1/querybatch`.
- `src/depsdev.js` calls `GET /v3/systems/{system}/packages/{name}` and `.../versions/{version}`.
- `src/lockfiles.js` reads the lockfiles.

`scan_dependencies` sends all packages to `querybatch`, which returns only ids, then fetches full advisories for at most 25 vulnerable packages, five at a time. Any further vulnerable packages are listed with their ids only.

## Limits

- `requirements.txt` lines with a range (`>=`, `~=`, `*`, or `==` combined with another specifier) are listed as skipped, because the installed version is unknown. So are `-r`, `-c` and `-e` lines: included files are not followed. Use `pip freeze` output for a complete scan.
- Workspace packages and `file:` dependencies in `package-lock.json` are your own code, not registry packages, and are not checked.
- npm lockfile version 1 (npm 6 and older) is not supported.
- Fixed versions are listed per affected range as OSV reports them. The tool does not pick the one that applies to your version.
- Severity is GitHub's label (LOW, MODERATE, HIGH, CRITICAL) when the advisory has one, otherwise the raw CVSS vector.
- `package_info` lists at most 15 advisory ids; `check_package` gives all of them with details.
- OSV's FAQ says there is currently no API limit. deps.dev publishes no numeric limit and falls under the Google APIs Terms of Service.

## Data sources

- Vulnerabilities: [OSV.dev](https://osv.dev), [API docs](https://google.github.io/osv.dev/api/).
- Package metadata: [deps.dev](https://deps.dev) (Open Source Insights), [API docs](https://docs.deps.dev/api/v3/). deps.dev data is available under CC-BY 4.0.

## Development

```
npm install
npm test
```

`npm test` rebuilds `dist/server.js`, then runs the tests with `node --test`. The server tests start a local fake of both APIs, copy the bundle to a temporary folder with no `node_modules`, and talk to it through the MCP client SDK, so they never touch the internet. Commit `dist/server.js` after changing `src/`; CI fails when the committed bundle is out of date.

`OSV_API_URL` and `DEPS_DEV_API_URL` override the API base URLs. The tests use them to point at the fake.

## Verification

Automated tests: 18 tests, run by GitHub Actions on every push on Ubuntu, macOS and Windows with Node 20 and the latest LTS. All six jobs pass, including a check on Linux that the committed `dist/server.js` matches a fresh build.

Checked by hand on Windows 10 (Claude Code 2.1.352, Node 26.15.0) against the real APIs on 2026-12-18:

- `check_package` for npm `lodash` 4.17.15 returned 5 advisories, including GHSA-35jh-r3h4-6jhm (CVE-2021-23337, HIGH, fixed in 4.17.21).
- `scan_dependencies` on a folder with `lodash` 4.17.15, `minimist` 1.2.0 and `Django==3.2.0` reported all three as vulnerable and listed `requests>=2` as skipped.
- `package_info` for npm `request` reported it deprecated; for `@types/node` it returned the current latest version.
- `claude -p --plugin-dir .` loaded the plugin, and Claude called `mcp__plugin_dep-radar_dep-radar__check_package` and got the real result.
- `claude plugin marketplace add duwon1/dep-radar` and `claude plugin install dep-radar@dep-radar` installed it from GitHub, and the installed copy of the server answered a real query.

The plugin has not been loaded into Claude Code on macOS or Linux; the tests pass there.
