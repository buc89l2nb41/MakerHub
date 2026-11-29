# 플러그인 약속 (contract 1, stdio MCP)

MakerHub에 붙는 도구(플러그인)가 지킬 약속입니다. 처음이면 [plugin-guide.md](plugin-guide.md)부터 봅니다. 설명 파일의 예전 이름 `tool.json`도 계속 읽습니다.

**플러그인 = 포트를 열지 않는 stdio MCP 서버 + `makerhub-plugin.json` (+ 나중에 화면 파일)**

- 허브가 플러그인 프로세스를 직접 실행하고, 표준 입출력으로 MCP 메시지를 주고받습니다.
- 열린 포트가 없으니 도구끼리 포트가 겹칠 일이 없습니다.
- 허브가 꺼지면 통로가 닫히고 플러그인도 같이 끝납니다.
- 같은 플러그인을 Claude Code 같은 다른 MCP 클라이언트에서도 그대로 쓸 수 있습니다.

| 상황 | 언어 | 시작 틀 |
| --- | --- | --- |
| 화면이 중요하거나 웹·3D 중심 | TypeScript + `@modelcontextprotocol/sdk` | [`templates/plugin-ts`](../templates/plugin-ts) |
| AI 모델, GPU, 이미지·영상 처리 중심 | Python + `mcp` (2.x) | [`templates/plugin-python`](../templates/plugin-python) |

새 도구는 시작 틀을 복사해서 시작합니다. 약속을 지키는지는 아래 명령으로 확인합니다.

```powershell
npm run check:plugin -- <도구 폴더>
```

- **Gradio:** 쓰지 않습니다. 사람용 화면은 7장의 화면 파일로 만듭니다.
- **HTTP 서버:** 플러그인이 자기 포트를 열지 않습니다. 옮기는 중인 기존 도구는 예외로, 8장을 따릅니다.

## 1. 실행

- `makerhub-plugin.json`의 `mcp.command`를 허브가 도구 폴더에서 실행합니다.
- **표준 출력은 MCP 메시지 전용입니다.** 기록은 전부 표준 오류로 냅니다. 표준 출력에 `print` 한 줄만 섞여도 통신이 깨집니다.
- 실행 중에 사람에게 입력을 묻지 않습니다. 설정은 환경 변수로만 받습니다.
- 표준 입력이 닫히면(허브 종료) 하던 작업을 정리하고 끝납니다.

허브가 넘기는 환경 변수:

| 이름 | 뜻 |
| --- | --- |
| `HUB_MODE` | `1`이면 허브 아래서 실행 중입니다. 유료 도구에 승인 번호를 요구합니다 (5장). |
| `HUB_OUTPUT_DIR` | 결과를 쓸 폴더. `makerhub-plugin.json`의 `files.outputDir`입니다. |
| `HUB_SECRET` | 승인 번호 확인용 비밀 값. 허브가 켜질 때마다 새로 만듭니다. 기록·파일에 남기지 않습니다. |
| (키 이름) | `makerhub-plugin.json`의 `env[]`에 적은 키. 허브 설정에서 넣은 값입니다. |

**허브 없이 쓸 때** (예: Claude Code에 직접 연결):

- `HUB_MODE`가 없으면 결과는 도구 기본 폴더(`outputs/`)에 씁니다.
- 유료 도구는 `PAID_ALLOWED=1`이 있을 때만 실행합니다. 없으면 거부합니다. 이때는 그 MCP 클라이언트의 도구 호출 확인 창이 사람 승인 역할을 합니다.

## 2. 도구 (= 액션)

- MCP 도구 하나가 허브의 액션 하나입니다. 입력 형식은 MCP 도구의 `inputSchema`(JSON Schema)입니다.
- 이름은 영문 소문자, 숫자, `_` 또는 `-`.
- 설명(`description`)은 AI가 보고 고르는 문장입니다. 무엇을 만들고, 언제 쓰고, 돈이 드는지를 적습니다.
- 도구가 아닌 정보(유료 여부, 시험 입력, 예상 비용)는 `makerhub-plugin.json`의 `actions`에 적습니다 (6장).
- **입력 스키마에 기본값을 넣지 않습니다** (zod `.default()` 등). 기본값은 코드에서 채웁니다. 유료 도구는 승인한 입력과 받은 입력을 그대로 비교하기 때문입니다. Python은 함수 인자 기본값을 쓰면 시작 틀이 비교할 때 채워 줍니다.

## 3. 호출 하나 = 작업 하나

- 도구 호출 하나가 작업 하나입니다. 결과 폴더는 `HUB_OUTPUT_DIR/<작업 번호>/`입니다.
- 작업 번호는 요청 `_meta`의 `makerhub/job`을 씁니다. 없으면 도구가 만듭니다 (`YYYYMMDD-HHMMSS-xxxx`).
- 끝나면(성공·실패·취소 모두) 그 폴더에 `result.json`을 쓰고, 같은 내용을 도구 결과의 `structuredContent`로 돌려줍니다.

```json
{
  "contract": 1,
  "job": "20261128-111530-ab12",
  "tool": "make_swatch",
  "status": "done",
  "arguments": { "color": "#3366ff" },
  "files": ["swatch.svg"],
  "startedAt": "2026-11-28T11:15:30.120Z",
  "finishedAt": "2026-11-28T11:15:31.004Z",
  "model": null,
  "requestId": null,
  "cost": { "actual": null, "currency": null, "note": null },
  "error": null
}
```

| 칸 | 뜻 |
| --- | --- |
| `status` | `done` / `failed` / `cancelled` |
| `files` | 결과 파일 목록 (작업 폴더 기준). 허브의 "프로젝트로 가져오기"가 기본 선택으로 씁니다. |
| `model`, `requestId` | 바깥 서비스를 썼으면 모델 이름과 요청 ID |
| `cost.actual` | 서비스가 알려 준 실제 금액이 있을 때만 숫자. 모르면 `null` (추정값을 넣지 않습니다) |
| `error` | 실패하면 `{ "message": "…", "code": "…", "beforeSpend": true }` |

- 실패하면 도구 결과의 `isError`를 `true`로 둡니다.
- `error.code`: `bad_input`, `approval_required`, `approval_invalid`, `paid_not_allowed`, `missing_key`, `missing_program`(필요한 PC 프로그램 없음, 예: Chrome·Blender 미설치), `upstream_failed`, `cancelled`, `internal`
- `beforeSpend`: 돈이 나가기 전에 멈췄으면 `true`. 허브는 이걸 보고 "다시 해도 비용이 안 든다"를 알립니다.
- 키 값, 받은 토큰은 어디에도 넣지 않습니다.

## 4. 진행과 취소

- **진행:** 요청에 `progressToken`이 있으면 `notifications/progress`로 진행을 알립니다(`progress`, `total`, `message`). 메시지는 쉬운 존댓말로 씁니다 ("영상 만드는 중입니다").
- **취소:** `notifications/cancelled`를 받으면 멈출 수 있는 곳에서 멈추고, `result.json`을 `cancelled`로 씁니다.
  - 이미 바깥 서비스에 보낸 유료 요청처럼 되돌릴 수 없는 것은 기다렸다가 결과를 저장하고, `error.message`에 그 사실을 적습니다.

## 5. 유료 도구 승인 번호

허브가 유료 호출 전에 사람 승인을 받는 것에 더해, 플러그인 쪽에서도 한 번 더 막습니다.

- `makerhub-plugin.json`에서 `paid: true`인 도구는 `HUB_MODE=1`일 때 요청 `_meta`에 아래 두 값이 없거나 틀리면 아무것도 하지 않고 `approval_required` / `approval_invalid`로 끝냅니다.
  - `makerhub/approval`: 승인 번호
  - `makerhub/args`: 승인한 입력 그대로의 JSON 문자열
- 승인 번호는 허브가 사람이 **승인**을 누른 순간 만듭니다.

형식: `<payload>.<signature>` (둘 다 base64url)

- `payload` = JSON `{ "tool": "…", "args": "<makerhub/args 문자열의 SHA-256 hex>", "exp": <만료 유닉스 초>, "nonce": "<무작위 값>" }`
- `signature` = `HMAC-SHA256(HUB_SECRET, payload 문자열)`

플러그인이 확인할 것:

1. 서명이 맞는지 (상수 시간 비교)
2. `exp`가 지나지 않았는지
3. `tool`이 지금 불린 도구와 같은지
4. `args`가 `makerhub/args` 문자열의 SHA-256과 같은지
5. `makerhub/args`를 JSON으로 읽은 값이 실제로 받은 입력과 같은지 (승인한 입력에서 하나만 바뀌어도 거부)
6. `nonce`를 이 프로세스에서 처음 보는지 (한 번 승인 = 한 번 실행)

두 시작 틀에 이 확인 코드가 들어 있습니다 (`src/hub.ts`, `plugin/hub.py`). 허브 쪽 서명 코드는 [`server/approval.mjs`](../server/approval.mjs)입니다.

## 6. `makerhub-plugin.json`

```json
{
  "manifestVersion": 1,
  "id": "plugin-ts-example",
  "name": "TS 예제 플러그인",
  "summary": "약속을 지키는 빈 플러그인입니다.",
  "requires": { "node": ">=22.18" },
  "install": { "check": ["node_modules/@modelcontextprotocol/sdk"], "command": "npm install" },
  "mcp": { "command": "node src/server.ts" },
  "env": [],
  "files": { "outputDir": "outputs", "outputs": ["svg", "json"] },
  "actions": {
    "make_swatch": {
      "paid": false,
      "produces": ["svg"],
      "test": { "arguments": { "color": "#3366ff" } },
      "cancelTest": { "arguments": { "color": "#000000", "delayMs": 4000 } }
    },
    "paid_demo": {
      "paid": true,
      "costHint": { "note": "예제라서 실제로는 돈이 나가지 않습니다", "source": "README.md" },
      "paidTest": { "arguments": { "note": "약속 검사" } }
    }
  }
}
```

| 칸 | 뜻 |
| --- | --- |
| `mcp.command` | 플러그인 실행 명령 (도구 폴더에서 실행). 포트·`health`·`run`은 쓰지 않습니다. |
| `actions.<도구 이름>.paid` | 돈이 나가면 `true`. 5장의 승인 번호가 필요합니다. |
| `actions.<도구 이름>.produces` | 결과 파일 확장자 |
| `actions.<도구 이름>.costHint` | 예상 비용과 그 출처. 실제 비용이 아닙니다. |
| `actions.<도구 이름>.test` | 약속 검사에서 실제로 돌려 볼 입력. **유료 도구에는 넣지 않습니다.** |
| `actions.<도구 이름>.test.requiresFiles` | 시험 입력이 쓰는 파일 (플러그인 폴더 기준). 없으면 검사기가 그 시험을 "주의"로 건너뜁니다. 라이선스 때문에 커밋하지 않은 예제 파일에 씁니다. |
| `actions.<도구 이름>.cancelTest` | 취소 검사용 입력 (오래 걸리게 만드는 입력) |
| `actions.<도구 이름>.paidTest` | 유료 도구의 **거부** 검사용 입력. 검사기는 이 입력으로 승인 번호가 틀린 호출만 보냅니다 (`--run-paid`가 없으면 실행하지 않음). |

나머지 칸(`requires`, `install`, `env`, `files`)은 [manifest.md](manifest.md)와 같습니다.

## 7. 화면 (다음 단계)

- 플러그인은 자기 서버 대신 **빌드된 화면 파일**(`ui/`)을 둡니다. `makerhub-plugin.json`에 `"ui": { "dir": "ui" }`로 적습니다.
- 허브가 그 화면을 띄우고, 화면은 `window.makerhub.call("<도구 이름>", {...})`로 허브를 거쳐 도구를 부릅니다. 그래서 유료 승인도 반드시 허브를 지나갑니다.
- 이 다리(bridge)는 데스크톱 셸(Tauri, M1) 다음 단계에서 만듭니다.

## 7.5 따로 쓰기 (허브 없이)

- 다른 MCP 클라이언트에 그대로 등록합니다. 예: `claude mcp add <이름> -- node src/server.ts`
- 사람용 화면을 허브 없이 열고 싶으면, 화면 파일과 MCP 서버를 이어 주는 작은 실행기를 나중에 허브 쪽에서 제공합니다 (도구마다 서버를 만들지 않음).

## 8. 기존 도구 옮기기

옮기기 전까지 기존 웹 도구는 지금처럼 `run` + `ports` + `health`로 붙여 둡니다 ([manifest.md](manifest.md)). 이때 포트는 고정 번호를 쓰고, 허브가 켜기 전에 겹침을 확인합니다.

| 도구 | 옮기는 방법 |
| --- | --- |
| Low Poly Cultivar | `batch` 기능을 MCP 도구로. 3D 비교 화면은 화면 파일로 (가장 먼저) |
| SpriteGen | 생성 API를 MCP 도구로 (유료 → 승인 번호). 화면의 `fetch("/api/…")` 층을 `makerhub.call`로 |
| Prompt Asset Forge | Gradio 대신 Python MCP 도구로. Trellis는 같은 프로세스에서 |
| StepCut | 이미 stdio MCP. `makerhub-plugin.json`의 `actions`와 결과 폴더 약속만 맞춤 |
| Prompt Editor 서버 | 언리얼 플러그인 쪽이 HTTP로 부르므로 그대로 두고, 상태 확인용 MCP 도구 하나만 |

## 9. 약속 검사가 하는 일

1. `makerhub-plugin.json`을 읽고, 설치가 안 돼 있으면 설치 명령을 실행합니다.
2. 허브와 같은 환경 변수로 MCP 서버를 켜고 `initialize`를 합니다.
3. `tools/list`의 도구와 `makerhub-plugin.json`의 `actions`가 서로 맞는지 봅니다.
4. 무료 도구의 `test.arguments`로 실제 호출하고, 진행 알림, `structuredContent`, `result.json`, `files`가 실제로 있는지 봅니다.
5. `cancelTest`가 있으면 호출하고 바로 취소해서 `result.json`이 `cancelled`가 되는지 봅니다.
6. 유료 도구는 **실행하지 않고** 거부만 봅니다: 승인 번호 없음, 서명 틀림, 다른 입력에 쓴 번호, 만료된 번호가 모두 거부되는지.
7. `--run-paid`를 붙였을 때만 올바른 승인 번호로 실제 실행하고, 같은 번호를 다시 쓰면 거부되는지 봅니다. 돈이 나가는 도구에는 붙이지 않습니다.
8. 표준 입력을 닫고, 플러그인이 스스로 끝나는지 봅니다.
