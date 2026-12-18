[English](README.md) | **한국어**

# dep-radar

의존성을 실시간 데이터로 점검하는 MCP 서버를 담은 Claude Code plugin입니다. Claude가 아는 취약점과 "최신 버전"은 학습 시점에서 멈춰 있으므로, 이 도구들은 기억에 의존하지 않고 직접 조회합니다.

키가 필요 없는 무료 공개 API 두 개를 감쌉니다. 알려진 취약점은 [OSV.dev](https://osv.dev)에서, 버전, deprecated 여부, 라이선스는 [deps.dev](https://deps.dev)에서 가져옵니다.

## 도구

| 도구 | 입력 | Claude가 받는 결과 |
|---|---|---|
| `check_package` | 생태계, 이름, 정확한 버전 | 그 버전에 알려진 모든 advisory: id, CVE 별칭, 심각도, 한 줄 요약, 수정된 버전 |
| `scan_dependencies` | 프로젝트 폴더나 lockfile 경로 | `package-lock.json` / `npm-shrinkwrap.json`의 모든 패키지(하위 의존성 포함)와 `requirements.txt`에서 `==` 하나로 고정된 줄을 한 번에 일괄 점검. 취약한 패키지만 상세 정보와 함께 보고 |
| `package_info` | 생태계, 이름, 버전(선택) | 최신 버전, 그 버전의 deprecated 여부와 이유, 라이선스, 연결된 advisory, 소스 저장소 |

생태계 이름은 OSV 표기를 따릅니다: `npm`, `PyPI`, `Go`, `crates.io`, `Maven`, `NuGet`, `RubyGems`. `scan_dependencies`는 npm과 pip 파일만 읽습니다.

세 도구 모두 읽기 전용입니다. 두 API에 패키지 이름과 버전을 보내는 것 말고는 아무것도 전송하지 않습니다.

## 써 보기

필요한 것: Claude Code, Node.js 20 이상.

Claude Code 안에서:

```
/plugin marketplace add duwon1/dep-radar
/plugin install dep-radar@dep-radar
```

셸에서:

```
claude plugin marketplace add duwon1/dep-radar
claude plugin install dep-radar@dep-radar --scope user
```

설치하지 않고 저장소를 클론해서 한 세션만 불러올 수도 있습니다:

```
claude --plugin-dir path/to/dep-radar
```

그다음 이렇게 물어보면 됩니다:

- "이 프로젝트 의존성에 알려진 취약점 있어?"
- "lodash 4.17.15 안전해? 몇 버전에서 고쳐졌어?"
- "express 최신 버전이 뭐고, request는 deprecated야?"

`/mcp`에서 서버가 `plugin:dep-radar:dep-radar`로 보입니다.

## 동작 방식

`.mcp.json`이 stdio로 `node ${CLAUDE_PLUGIN_ROOT}/dist/server.js`를 실행합니다. `dist/server.js`는 서버 전체를 esbuild로 한 파일에 묶은 것이라 plugin을 설치할 때 `npm install`이 필요 없습니다.

- `src/server.js`: 공식 MCP TypeScript SDK(v2)로 도구 세 개를 등록합니다.
- `src/osv.js`: `POST /v1/query`(`next_page_token`을 따라감)와 `POST /v1/querybatch`를 호출합니다.
- `src/depsdev.js`: `GET /v3/systems/{system}/packages/{name}`과 `.../versions/{version}`을 호출합니다.
- `src/lockfiles.js`: lockfile을 읽습니다.

`scan_dependencies`는 모든 패키지를 `querybatch`로 보내고(id만 돌아옴), 취약한 패키지 중 최대 25개까지 다섯 개씩 동시에 상세 advisory를 가져옵니다. 그보다 많은 취약 패키지는 id만 나열합니다.

## 한계

- `requirements.txt`에서 범위로 적힌 줄(`>=`, `~=`, `*`, 또는 `==`에 다른 조건이 붙은 줄)은 설치된 버전을 알 수 없어서 건너뜀으로 표시합니다. `-r`, `-c`, `-e` 줄도 건너뜀으로 표시하며, 포함된 파일은 따라가서 읽지 않습니다. 전체를 점검하려면 `pip freeze` 결과를 쓰세요.
- `package-lock.json`의 workspace 패키지와 `file:` 의존성은 레지스트리 패키지가 아니라 내 코드이므로 점검하지 않습니다.
- npm lockfile 버전 1(npm 6 이하)은 지원하지 않습니다.
- 수정된 버전은 OSV가 영향 범위별로 알려 준 그대로 나열합니다. 내 버전에 해당하는 하나를 골라 주지는 않습니다.
- 심각도는 advisory에 GitHub 등급(LOW, MODERATE, HIGH, CRITICAL)이 있으면 그것을, 없으면 CVSS 벡터 원문을 씁니다.
- `package_info`는 advisory id를 15개까지만 보여 줍니다. 전체와 상세는 `check_package`로 볼 수 있습니다.
- OSV FAQ에는 현재 API 한도가 없다고 적혀 있습니다. deps.dev는 숫자 한도를 공개하지 않으며 Google APIs 서비스 약관을 따릅니다.

## 데이터 출처

- 취약점: [OSV.dev](https://osv.dev), [API 문서](https://google.github.io/osv.dev/api/)
- 패키지 정보: [deps.dev](https://deps.dev) (Open Source Insights), [API 문서](https://docs.deps.dev/api/v3/). deps.dev 데이터는 CC-BY 4.0으로 제공됩니다.

## 개발

```
npm install
npm test
```

`npm test`는 `dist/server.js`를 다시 빌드한 뒤 `node --test`로 테스트를 실행합니다. 서버 테스트는 두 API의 가짜 서버를 로컬에 띄우고, 번들을 `node_modules`가 없는 임시 폴더에 복사해서 MCP 클라이언트 SDK로 호출하므로 인터넷에 접속하지 않습니다. `src/`를 바꾼 뒤에는 `dist/server.js`도 커밋하세요. 커밋된 번들이 최신이 아니면 CI가 실패합니다.

`OSV_API_URL`과 `DEPS_DEV_API_URL`로 API 기본 URL을 바꿀 수 있습니다. 테스트에서 가짜 서버를 가리킬 때 씁니다.

## 검증

자동 테스트: 테스트 18개를 push할 때마다 GitHub Actions가 Ubuntu, macOS, Windows에서 Node 20과 최신 LTS로 실행합니다. 여섯 job 모두 통과하며, Linux에서는 커밋된 `dist/server.js`가 새로 빌드한 결과와 같은지도 확인합니다.

2026-12-18에 Windows 10(Claude Code 2.1.352, Node 26.15.0)에서 실제 API로 직접 확인했습니다:

- npm `lodash` 4.17.15에 `check_package`를 실행하자 advisory 5개가 나왔고, 그중에는 GHSA-35jh-r3h4-6jhm(CVE-2021-23337, HIGH, 4.17.21에서 수정)이 있었습니다.
- `lodash` 4.17.15, `minimist` 1.2.0, `Django==3.2.0`이 든 폴더에 `scan_dependencies`를 실행하자 세 개 모두 취약으로 보고됐고 `requests>=2`는 건너뜀으로 표시됐습니다.
- `package_info`는 npm `request`를 deprecated로 보고했고, `@types/node`에서는 현재 최신 버전을 돌려줬습니다.
- `claude -p --plugin-dir .`로 plugin을 불러오자 Claude가 `mcp__plugin_dep-radar_dep-radar__check_package`를 호출해 실제 결과를 받았습니다.
- `claude plugin marketplace add duwon1/dep-radar`와 `claude plugin install dep-radar@dep-radar`로 GitHub에서 설치했고, 설치된 서버가 실제 조회에 응답했습니다.

macOS와 Linux에서는 테스트만 통과했고, Claude Code에 plugin을 불러와 보지는 않았습니다.
