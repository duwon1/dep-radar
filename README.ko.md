[English](README.md) | **한국어**

# dep-radar

의존성을 실시간 데이터로 점검하는 MCP 서버를 담은 Claude Code plugin입니다. Claude가 아는 취약점과 "최신 버전"은 학습 시점에서 멈춰 있으므로, 이 도구들은 기억에 의존하지 않고 직접 조회합니다.

키가 필요 없는 무료 공개 API 두 개를 감쌉니다. 알려진 취약점은 [OSV.dev](https://osv.dev)에서, 버전, deprecated 여부, 라이선스는 [deps.dev](https://deps.dev)에서 가져옵니다.

## 도구

| 도구 | 입력 | Claude가 받는 결과 |
|---|---|---|
| `check_package` | 생태계, 이름, 정확한 버전 | 그 버전에 알려진 모든 advisory: id, CVE 별칭, 심각도, 한 줄 요약, 수정된 버전 |
| `scan_dependencies` | 프로젝트 폴더, lockfile 또는 `requirements.txt` 경로 | 프로젝트의 모든 의존성을 한 번에 일괄 점검하고, 취약한 패키지만 상세 정보와 함께 보고. npm: `npm-shrinkwrap.json`이나 `package-lock.json`, lockfile이 없으면 npm 7 이상이 남기는 `node_modules/.package-lock.json`(하위 의존성 포함). Python: `requirements.txt`에 적힌 패키지와 프로젝트 `.py` 파일이 import하는 패키지, 그리고 그 하위 의존성의 실제 설치 버전 |
| `package_info` | 생태계, 이름, 버전(선택) | 최신 버전, 그 버전의 deprecated 여부와 이유, 라이선스, 연결된 advisory, 소스 저장소 |

생태계 이름은 OSV 표기를 따릅니다: `npm`, `PyPI`, `Go`, `crates.io`, `Maven`, `NuGet`, `RubyGems`. `scan_dependencies`는 npm과 pip 파일만 읽습니다.

세 도구 모두 읽기 전용입니다. 두 API에 패키지 이름과 버전을 보내는 것 말고는 아무것도 전송하지 않습니다.

## 써 보기

필요한 것: Claude Code, Node.js 20 이상. Python 프로젝트를 스캔하려면 Python도 필요합니다. CI에서 3.10과 최신 3.x를 테스트하고, 로컬에서 3.9로도 테스트가 통과했습니다.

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
- `src/lockfiles.js`: lockfile과 `requirements.txt`를 읽고, 설치된 Python 패키지를 합칩니다.
- `src/python-env.js`: 프로젝트의 Python에서 표준 라이브러리만 쓰는 짧은 스크립트를 실행합니다.

`scan_dependencies`는 모든 패키지를 `querybatch`로 보내고(id만 돌아옴), 취약한 패키지 중 최대 25개까지 다섯 개씩 동시에 상세 advisory를 가져옵니다. 그보다 많은 취약 패키지는 id만 나열합니다. 이 상세 목록에서는, OSV에 같은 버그가 서로를 별칭으로 가리키는 두 id(GHSA와 PYSEC)로 들어 있으면 한 번만 나열합니다.

### 어떤 Python 패키지를 점검하나

`requirements.txt`에는 버전 없이 이름만 적는 경우가 많고, 실제로 돌아가는 건 설치된 버전이므로 설치된 버전을 점검합니다.

1. 쓰는 Python은 프로젝트의 가상환경입니다. 스캔한 폴더나 저장소 루트까지의 상위 폴더에서 `pyvenv.cfg`가 있는 `.venv`, `venv`, `env`를 찾습니다. 그 Python이 실행되지 않으면 결과에 그렇게 표시하고 `==` 줄만 점검합니다. 다른 Python에는 다른 패키지가 들어 있으므로 대신 쓰지 않습니다. 가상환경이 없으면 PATH에서 `python3`, `python`, `py -3` 순으로 처음 실행되는 것을 씁니다. `DEP_RADAR_PYTHON`에 인터프리터 경로를 넣으면 그것을 씁니다.
2. 시작 패키지는 `requirements.txt`의 모든 이름과, 프로젝트 `.py` 파일이 import하는 모든 모듈입니다. 표준 라이브러리와 프로젝트 최상위의 자체 모듈·패키지는 제외합니다. import 이름은 이름, `top_level.txt`, `RECORD`에 적힌 파일 목록 순으로 배포판에 맞춥니다. 그래서 `PIL`은 `pillow`로, `dotenv`는 `python-dotenv`로 찾습니다. 폴더 대신 requirements 파일을 주면 그 파일의 이름만 씁니다.
3. 그 패키지들의 `Requires-Dist` 의존성을 끝까지 따라갑니다. extra(`extra == "..."`)에서만 필요한 의존성은 빼지만, `uvicorn[standard]`처럼 그 extra를 요청했으면 넣습니다.

결과에는 어느 인터프리터를 읽었는지 표시합니다. `requirements.txt`의 고정 버전이 설치 버전과 다르면 설치 버전을 점검하고 둘 다 보여 줍니다. 고정됐지만 설치되지 않은 패키지는 고정 버전으로 점검합니다. Python이 없으면 예전처럼 `==` 줄만 점검합니다.

## 한계

- 설치 버전은 스캔이 찾은 Python의 것입니다. 프로젝트 가상환경이 없으면 다른 프로젝트와 같이 쓰는 Python일 수 있으므로, 결과는 이 PC의 상태이지 프로젝트를 배포할 때의 버전과 같다는 보장은 없습니다.
- 실행 중에 하는 import(`importlib.import_module("x")`, `__import__`)는 찾지 못합니다.
- 설치되지 않았고 `==`로 고정되지도 않은 `requirements.txt` 줄은 건너뜀으로 표시합니다. `-r`, `-c`, `-e` 줄도 건너뜀으로 표시하며, 포함된 파일은 따라가서 읽지 않습니다.
- `package-lock.json`의 workspace 패키지와 `file:` 폴더 의존성은 레지스트리 패키지가 아니라 내 코드이므로 점검하지 않습니다.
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

`OSV_API_URL`과 `DEPS_DEV_API_URL`로 API 기본 URL을 바꿀 수 있습니다. 테스트에서 가짜 서버를 가리킬 때 씁니다. Python 테스트는 임시 폴더에 가짜 설치 패키지를 만들어 `PYTHONPATH`에 넣으므로, 그 PC에 무엇이 설치돼 있든 같은 결과가 나옵니다. PATH에 Python이 있어야 합니다.

## 검증

자동 테스트: 테스트 27개를 push할 때마다 GitHub Actions가 Ubuntu, macOS, Windows에서 Node 20 + Python 3.10, 최신 Node LTS + Python 3 두 조합으로 실행합니다. Linux에서는 커밋된 `dist/server.js`가 새로 빌드한 결과와 같은지도 확인합니다. 여섯 job 모두 테스트 27개를 전부 통과했습니다(GitHub가 설치한 Python 3.10.11~3.10.22, 3.15.2~3.15.3).

2026-12-18에 Windows 10(Claude Code 2.1.352, Node 26.15.0)에서 실제 API로 직접 확인했습니다:

- npm `lodash` 4.17.15에 `check_package`를 실행하자 advisory 5개가 나왔고, 그중에는 GHSA-35jh-r3h4-6jhm(CVE-2021-23337, HIGH, 4.17.21에서 수정)이 있었습니다.
- `lodash` 4.17.15, `minimist` 1.2.0, `Django==3.2.0`이 든 폴더에 `scan_dependencies`를 실행하자 세 개 모두 취약으로 보고됐습니다(0.1.0).
- `requirements.txt`에 `flask`, `groq`, `python-dotenv`가 버전 없이 적힌 Flask 프로젝트를 여러 프로젝트가 같이 쓰는 Anaconda Python 3.14.6으로 스캔하자, 설치된 패키지 24개를 점검해 4개를 보고했습니다. 그중에는 `python-dotenv` 1.2.1(1.2.2에서 수정)과 Flask의 하위 의존성인 `Werkzeug` 3.1.6(3.1.9에서 수정)이 있습니다.
- `package_info`는 npm `request`를 deprecated로 보고했고, `@types/node`에서는 현재 최신 버전을 돌려줬습니다.
- `claude -p --plugin-dir .`로 plugin을 불러오자 Claude가 `mcp__plugin_dep-radar_dep-radar__check_package`를 호출해 실제 결과를 받았습니다.
- `claude plugin marketplace add duwon1/dep-radar`와 `claude plugin install dep-radar@dep-radar`로 GitHub에서 설치했고, 설치된 서버가 실제 조회에 응답했습니다.

macOS와 Linux에서는 테스트만 통과했고, Claude Code에 plugin을 불러와 보지는 않았습니다.
