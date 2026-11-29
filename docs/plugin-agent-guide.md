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

1. **저장소 파악**: README, 실행 방법, 주요 기능(입력 → 결과 파일), 돈이 드는 외부 API 호출 위치, 필요한 키(환경 변수)를 정리합니다. 사람에게 짧게 보고하고, 어떤 기능을 도구로 만들지 확인받습니다.
2. **언어 고르기**: 저장소가 Node/TypeScript면 TS 틀, Python이면 Python 틀을 씁니다.
3. **공통 코드 복사**: 시작 틀의 `hub.ts`(또는 `hub.py`)를 새 폴더(예: `server/mcp/` 또는 `makerhub/`)에 **그대로** 복사합니다. 고치지 않습니다.
4. **MCP 서버 만들기**: 시작 틀의 `server.ts`(`server.py`)를 본떠 새 폴더에 서버를 만들고, 이 저장소의 기능을 도구로 등록합니다.
   - 도구 하나 = 작업 하나. `runJob`(`run_job`)으로 감싸면 작업 폴더, `result.json`, 진행 알림, 취소, 유료 승인 확인을 공통 코드가 해 줍니다.
   - 결과 파일은 작업 폴더(공통 코드가 준 경로)에 씁니다.
   - 기존 코드는 가져다 부르기만 하고, 꼭 필요할 때만 고칩니다.
5. **의존성 추가**: TS는 `@modelcontextprotocol/sdk`, `zod`(그리고 TS를 바로 실행하려면 Node 22.18 이상 또는 `tsx`), Python은 `mcp` 2.x를 저장소의 의존성 목록에 더합니다.
6. **`makerhub-plugin.json` 작성**: 저장소 맨 위에 둡니다 (아래 예).
7. **검사**: 아래 명령으로 약속을 검사하고, 실패한 항목을 고칩니다.
8. **README에 한 단락 추가**: "MakerHub 플러그인으로 쓰기" (MakerHub의 플러그인 관리 → MakerHub 플러그인에서 이 폴더를 붙인다).
9. **보고**: 만든 도구 목록(무료/유료), 바꾼 파일, 검사 결과를 사람에게 알립니다.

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
    "make_image": { "paid": false, "produces": ["png"], "test": { "arguments": { "text": "시험" } } },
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
- `costHint`: 예상 비용과 출처. 모르면 넣지 않습니다(추정 금액을 지어내지 않음).
- Python이면 `"requires": { "python": ">=3.10" }`, 설치는 `python -m venv .venv && .venv\\Scripts\\python -m pip install -r requirements.txt`, 실행은 `.venv\\Scripts\\python -m <패키지>.server` 모양입니다.

## 검사

```powershell
{{CHECK}}
```

통과해야 하는 것: 설명 파일 읽기, 설치, MCP 연결, 도구 목록과 `actions` 일치, 무료 도구 실행(`result.json`과 결과 파일), 취소, 종료.
유료 거부 검사는 `--skip-paid-refusal`을 빼면 실행됩니다. 승인 없이 유료 도구를 불러 거부하는지 보는 검사라, 공통 코드를 제대로 썼을 때만 돌립니다.

## 끝난 상태

- 저장소 맨 위에 `makerhub-plugin.json`이 있고, 검사가 실패 0개로 통과합니다.
- 원래 프로그램의 실행 방법은 그대로 동작합니다.
- README에 MakerHub에서 쓰는 방법이 한 단락 있습니다.
