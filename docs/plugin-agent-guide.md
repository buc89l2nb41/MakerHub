# MakerHub 플러그인으로 바꾸기 — AI 에이전트용 작업 안내

이 문서는 **이미 있는 프로그램(이 저장소)을 MakerHub에 붙는 플러그인으로 바꾸는 AI 에이전트**를 위한 안내입니다.
사람이 이 문서를 통째로 복사해 Claude Code, Cursor 같은 에이전트에게 붙여 넣으면, 에이전트는 아래 순서대로 작업합니다.

## 목표

이 저장소의 기능을 **stdio MCP 서버**로 노출하고, 저장소 맨 위에 **`makerhub-plugin.json`** 설명 파일을 둡니다.
원래 프로그램(웹 화면, CLI 등)은 그대로 동작해야 합니다. MakerHub용 코드는 새 폴더에 더하는 것이 원칙입니다.

## 참고 자료 (이 PC)

- MakerHub 폴더: `{{MAKERHUB_DIR}}`
- TypeScript 시작 틀: `{{TEMPLATE_TS}}` (`src/hub.ts`가 약속 공통 코드, `src/server.ts`가 도구 예)
- Python 시작 틀: `{{TEMPLATE_PY}}` (`plugin/hub.py`가 약속 공통 코드, `plugin/server.py`가 도구 예)
- 자세한 약속: `{{MAKERHUB_DIR}}\docs\plugin-contract.md`, 설명 파일의 칸: `{{MAKERHUB_DIR}}\docs\manifest.md`

## 작업 순서

1. **저장소 파악**: README(없으면 마지막에 새로 만듭니다), 실행 방법, 주요 기능(입력 → 결과 파일), 돈이 드는 외부 API 호출 위치, 필요한 키(환경 변수)를 정리합니다. 사람에게 짧게 보고하고, 어떤 기능을 도구로 만들지 확인받습니다.
2. **언어 고르기**: 저장소가 Node/TypeScript면 TS 틀, Python이면 Python 틀을 씁니다.
   - 저장소에 **이미 다른 MCP 서버**가 있으면(포트를 쓰는 에디터 브리지 등) 그것은 그대로 두고, MakerHub용 stdio 서버를 **새로** 만듭니다. 기존 서버가 이미 stdio이고 약속을 지킬 수 있으면 그 도구 함수를 가져다 씁니다.
3. **공통 코드 복사**: 시작 틀의 `hub.ts`(또는 `hub.py`)를 새 폴더(예: `server/mcp/` 또는 `makerhub/`)에 **그대로** 복사합니다. 고치지 않습니다.
4. **MCP 서버 만들기**: 시작 틀의 `server.ts`(`server.py`)를 본떠 새 폴더에 서버를 만들고, 이 저장소의 기능을 도구로 등록합니다.
   - 도구 하나 = 작업 하나. `runJob`(`run_job`)으로 감싸면 작업 폴더, `result.json`, 진행 알림, 취소, 유료 승인 확인을 공통 코드가 해 줍니다.
   - 결과 파일은 작업 폴더(공통 코드가 준 경로)에 씁니다.
   - **진행 알림**: 작업 함수에서 `job.progress(지금, 전체, "…하는 중입니다")`를 시작·중간·끝에 부릅니다. 한 번도 안 보내면 검사에서 "주의"가 뜹니다.
   - **실패**는 `PluginError(code, 메시지)`로 던집니다. code는 `bad_input`(입력이 이상함), `missing_key`(키 없음), `missing_program`(필요한 PC 프로그램 없음, 예: Chrome·Blender 미설치), `upstream_failed`(바깥 서비스 실패), `internal`(그 밖) 중에서 고릅니다.
   - **취소**: 오래 걸리는 작업은 `job.signal`(`AbortSignal`)을 중간중간 확인하고 멈춥니다. 취소 신호는 이벤트 루프가 돌아야 받으므로, **CPU를 몇 초 넘게 쓰는 동기 계산**은 워커 스레드(`worker_threads`)나 자식 프로세스로 돌리고, 취소되면 그 워커를 끝냅니다. 검사기는 0.6초 뒤 취소하고 5초 안에 `cancelled`가 되기를 기다립니다.
   - **작업은 했지만 판정이 부정일 때**(예: 검사 결과 "반려"): 도구가 할 일을 다 했으면 `done`으로 끝내고, 판정은 결과 파일(예: `report.json`의 `ok`)에 담습니다. 입력 때문에 결과물을 만들 수 없을 때만 `bad_input`으로 실패합니다.
   - 기존 코드는 가져다 부르기만 하고, 꼭 필요할 때만 고칩니다.
5. **의존성 추가**: TS는 `@modelcontextprotocol/sdk`, `zod`(그리고 TS를 바로 실행하려면 Node 22.18 이상 또는 `tsx`), Python은 `mcp` 2.x를 저장소의 의존성 목록에 더합니다.
   - Node로 `.ts`를 빌드 없이 바로 실행할 때는 **타입만 가져오는 import에 `import type`**을 씁니다(예: `import type { Extra } from "./hub.ts"`). `enum`, `namespace`, 생성자 매개변수 속성처럼 타입 지우기로 안 되는 문법은 쓰지 않습니다. import 경로에는 `.ts` 확장자를 붙입니다.
   - 가져다 쓸 기존 코드에 그런 문법이 있으면 `tsx`를 의존성에 더하고 `node --import tsx makerhub/server.ts`로 실행합니다.
   - zod는 3과 4 모두 됩니다. 저장소에 이미 깔린 버전을 씁니다.
6. **`makerhub-plugin.json` 작성**: 저장소 맨 위에 둡니다 (아래 예).
7. **검사**: 아래 명령으로 약속을 검사하고, 실패한 항목을 고칩니다.
8. **README에 한 단락 추가**: "MakerHub 플러그인으로 쓰기" (MakerHub의 플러그인 관리 → MakerHub 플러그인에서 이 폴더를 붙인다).
9. **보고**: 만든 도구 목록(무료/유료), 바꾼 파일, 검사 결과를 사람에게 알립니다.

## 브라우저(WebGL·Canvas)가 꼭 필요한 기능

화면 그리기나 셰이더처럼 브라우저가 있어야 하는 기능도 **포트 없이** 돌릴 수 있습니다.

- Playwright(또는 Puppeteer)로 헤드리스 Chrome을 **파이프 연결**로 띄웁니다(원격 디버깅 포트를 열지 않음). Playwright의 `chromium.launch()`는 기본이 파이프입니다.
- 페이지와 그 파일은 웹 서버를 켜지 말고 `page.route()`로 디스크 파일을 바로 돌려줍니다(예: `http://plugin.local/**` 요청을 저장소의 `dist/` 파일로 응답). `file://`은 모듈·WebGL 제한이 있어 피합니다.
- 결과(그림 등)는 페이지에서 받아 작업 폴더에 씁니다. 브라우저는 작업이 끝나면 닫고, 취소되면 바로 닫습니다.
- 개발 서버(Vite 등)를 켜는 대신 **빌드한 화면**(`dist/`)을 읽게 합니다. 빌드가 필요하면 설명 파일의 `install`에 넣습니다(아래 예).
- Chrome이 없으면 `missing_program`으로 실패하고, 설치 방법을 메시지에 적습니다. 설명 파일의 `install`에 브라우저 받기 명령(예: `npx playwright install chromium`)을 넣어도 됩니다.

## 꼭 지킬 것

- **표준 출력(stdout)에는 MCP 메시지만** 씁니다. 기록은 표준 오류(stderr)로 냅니다. `console.log`/`print` 한 줄만 섞여도 통신이 깨집니다.
- **포트를 열지 않습니다.** 기존 웹 서버를 MCP 서버 안에서 켜지 않습니다.
- **입력 스키마에 기본값을 넣지 않습니다** (zod `.default()` 금지). 기본값은 코드에서 채웁니다.
- **돈이 드는 도구는 `"paid": true`**로 적습니다. 공통 코드가 승인 번호를 확인하므로, 유료 호출은 반드시 `runJob` 안의 작업 함수에서 합니다. 승인 확인 전에 바깥 API를 부르지 않습니다.
- **키 값은 코드나 파일에 쓰지 않습니다.** 환경 변수로 받고, 설명 파일의 `env`에 이름만 적습니다.
- **실제 유료 API를 시험 삼아 부르지 않습니다.** 사람이 확인하기 전에는 무료 도구만 실행해 봅니다.
- 작업 중 셸 명령이 필요하면, 직접 실행할 수 없는 환경에서는 ```powershell 블록으로 제안합니다.

## `makerhub-plugin.json` 예 (TypeScript)

```json
{
  "manifestVersion": 1,
  "id": "my-tool",
  "name": "My Tool",
  "summary": "한 문장 설명입니다.",
  "requires": { "node": ">=22.18" },
  "install": { "check": ["node_modules/@modelcontextprotocol/sdk"], "command": "npm install" },
  "mcp": { "command": "node server/mcp/server.ts" },
  "env": [{ "name": "MY_API_KEY", "label": "내 서비스 키", "required": true, "note": "영상 생성(유료)에 씁니다." }],
  "files": { "inputs": ["png"], "outputs": ["png", "mp4"], "outputDir": ".gen/mcp" },
  "actions": {
    "status": { "paid": false, "produces": ["json"], "test": { "arguments": {} } },
    "make_image": {
      "paid": false,
      "produces": ["png"],
      "test": { "arguments": { "text": "시험" } },
      "cancelTest": { "arguments": { "text": "시험", "delayMs": 4000 } }
    },
    "make_video": {
      "paid": true,
      "produces": ["mp4"],
      "costHint": { "note": "한 번에 약 $0.30", "source": "서비스 요금표" },
      "paidTest": { "arguments": { "text": "시험" } }
    }
  },
  "docs": ["README.md"]
}
```

- `id`: 영문 소문자, 숫자, `-` (40자 안). `actions`의 이름은 MCP 도구 이름과 같아야 합니다.
- `test`: 검사기가 실제로 돌려 보는 입력. **유료 도구에는 넣지 않고** `paidTest`(거부 검사용 입력)만 넣습니다.
- `cancelTest`: 취소 검사용 입력. 4초 넘게 걸리는 입력을 넣으면 검사기가 중간에 취소해 보고 `result.json`이 `cancelled`인지 봅니다. 빨리 끝나는 도구만 있으면 시험용 대기 칸(예: `delayMs`)을 두거나 생략합니다(생략하면 그 검사를 건너뜀).
- `test.requiresFiles`: 시험 입력이 쓰는 파일(저장소 기준 경로). 없으면 검사기가 그 시험을 건너뜁니다. 커밋하지 않는 예제 파일에 씁니다.
- `files.import`: MakerHub 프로젝트로 결과를 가져올 때 기본으로 고를 파일(예: `["*.png", "*.json"]`, `*`는 한 단계만). MCP 플러그인에서도 씁니다.
- `costHint`: 예상 비용과 출처. 모르면 넣지 않습니다(추정 금액을 지어내지 않음).
- **설치에 빌드가 필요할 때**: `"install": { "check": ["node_modules/@modelcontextprotocol/sdk", "dist/index.html"], "command": "npm install && npm run build" }`처럼 빌드 결과도 `check`에 넣습니다. 하나라도 없으면 허브가 켜기 전에 설치 명령을 돌립니다.
- 결과 폴더(`files.outputDir`)는 `.gitignore`에 넣습니다.
- Python이면 `"requires": { "python": ">=3.10" }`, 설치는 `python -m venv .venv && .venv\\Scripts\\python -m pip install -r requirements.txt`, 실행은 `.venv\\Scripts\\python -m <패키지>.server` 모양입니다.

## 검사

```powershell
{{CHECK}}
```

통과해야 하는 것: 설명 파일 읽기, 설치, MCP 연결, 도구 목록과 `actions` 일치, 무료 도구 실행(`result.json`과 결과 파일, 진행 알림), 취소(`cancelTest`가 있을 때), 종료.
검사는 결과 폴더(`files.outputDir`)에 `check-…` 작업 폴더를 남깁니다. 확인한 뒤 지워도 됩니다.
유료 거부 검사는 `--skip-paid-refusal`을 빼면 실행됩니다. 승인 없이 유료 도구를 불러 거부하는지 보는 검사라, 공통 코드를 제대로 썼을 때만 돌립니다.

## 끝난 상태

- 저장소 맨 위에 `makerhub-plugin.json`이 있고, 검사가 실패 0개로 통과합니다.
- 원래 프로그램의 실행 방법은 그대로 동작합니다.
- README에 MakerHub에서 쓰는 방법이 한 단락 있습니다(README가 없던 저장소는 새로 만듭니다).
