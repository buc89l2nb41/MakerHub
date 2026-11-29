# MakerHub 플러그인 만드는 법

MakerHub에 붙는 도구(플러그인)를 처음 만드는 사람을 위한 안내입니다.
자세한 규칙은 [plugin-contract.md](plugin-contract.md)(약속)와 [manifest.md](manifest.md)(설명 파일의 칸)에 있습니다.

## 플러그인이란

폴더 하나에 아래 두 가지가 있으면 MakerHub 플러그인입니다.

1. **`makerhub-plugin.json`** — MakerHub가 읽는 설명 파일입니다. 이름, 켜는 명령, 설치 명령, 필요한 키, 할 수 있는 일(무료·유료)을 적습니다.
2. **stdio MCP 서버** — 실제로 일을 하는 프로그램입니다. 포트를 열지 않고, MakerHub가 직접 켜서 표준 입출력으로 대화합니다.

MakerHub는 설명 파일을 읽고 알아서 설치하고, 켜고, 키를 넘기고, 돈이 드는 일은 사람에게 승인을 받은 뒤 실행합니다.
같은 플러그인을 Claude Code 같은 다른 MCP 프로그램에서도 그대로 쓸 수 있습니다.

> 예전 이름 `tool.json`도 계속 읽습니다. 새로 만들 때는 `makerhub-plugin.json`을 씁니다.

## 가장 빠른 시작

MakerHub에서 **플러그인 관리 → 플러그인 만들기**를 엽니다.

- **틀로 시작하기**: 이름과 언어를 고르고 [만들기]를 누르면 시작 틀을 복사해 이름을 채우고, 바로 MakerHub에 붙입니다.
- **AI에게 맡기기**: 만들고 싶은 기능을 적으면, 같은 방식으로 틀을 만든 뒤 그 폴더를 열고 에이전트 입력칸에 이 안내를 붙인 요청을 넣어 줍니다. [보내기]만 누르면 됩니다.

직접 하려면 [`templates/plugin-ts`](../templates/plugin-ts) 또는 [`templates/plugin-python`](../templates/plugin-python)을 복사합니다.

| 이런 도구라면 | 언어 |
| --- | --- |
| 웹·3D·파일 처리 중심 | TypeScript (Node 22.18 이상) |
| AI 모델, GPU, 이미지·영상 처리 중심 | Python (3.10 이상) |

## 폴더 모양 (TypeScript 예)

```
my-plugin/
  makerhub-plugin.json   설명 파일
  package.json
  src/
    server.ts            도구 정의 — 여기를 고칩니다
    hub.ts               약속 공통 코드 — 그대로 씁니다
  outputs/               허브 없이 쓸 때 결과가 쌓이는 곳
```

## 설명 파일 예

```json
{
  "manifestVersion": 1,
  "id": "my-plugin",
  "name": "내 플러그인",
  "summary": "한 문장 설명입니다.",
  "requires": { "node": ">=22.18" },
  "install": { "check": ["node_modules/@modelcontextprotocol/sdk"], "command": "npm install" },
  "mcp": { "command": "node src/server.ts" },
  "env": [{ "name": "MY_API_KEY", "label": "내 서비스 키", "required": true }],
  "files": { "outputDir": "outputs", "outputs": ["png"] },
  "actions": {
    "make_image": { "paid": false, "produces": ["png"], "test": { "arguments": { "text": "시험" } } },
    "make_video": { "paid": true, "produces": ["mp4"], "costHint": { "note": "한 번에 약 $0.30", "source": "서비스 요금표" }, "paidTest": { "arguments": { "text": "시험" } } }
  }
}
```

- `id`: 영문 소문자, 숫자, `-`. 다른 플러그인과 겹치면 안 됩니다.
- `actions`: MCP 도구 이름마다 무료/유료를 적습니다. 돈이 드는 도구는 반드시 `"paid": true`.
- `env`: 필요한 키. 사용자가 MakerHub 화면에서 넣고, 켤 때 환경 변수로 넘어옵니다.
- `test`: 검사기가 실제로 돌려 볼 입력. 유료 도구에는 넣지 않습니다.

## 꼭 지킬 것 (요약)

1. **표준 출력에는 MCP 메시지만.** 기록은 표준 오류로 냅니다. `print` 한 줄만 섞여도 통신이 깨집니다.
2. **포트를 열지 않습니다.**
3. **호출 하나 = 작업 하나.** 결과는 `HUB_OUTPUT_DIR/<작업 번호>/`에 쓰고, 끝나면 그 폴더에 `result.json`을 씁니다.
4. **진행과 취소.** 오래 걸리면 진행 알림을 보내고, 취소를 받으면 멈춥니다.
5. **유료 도구는 승인 번호를 확인합니다.** 승인 없이 불리면 아무것도 하지 않고 거부합니다.
6. **입력 스키마에 기본값을 넣지 않습니다.** 기본값은 코드에서 채웁니다.

3~5번은 시작 틀의 `hub.ts` / `hub.py`가 대신 해 줍니다. 도구 함수만 바꾸면 됩니다.

## 검사

플러그인 관리 창에서 플러그인 옆 **[검사]**를 누르거나, 명령으로 돌립니다.

```powershell
npm run check:plugin -- D:/path/to/my-plugin
```

설치, 연결, 도구 목록, 무료 도구 실행, 취소, 종료를 확인합니다.
"유료 거부 검사"는 유료 도구를 **승인 없이** 불러서 거부하는지 봅니다. 약속을 지킨 플러그인이라면 돈이 나가지 않지만, 아직 확인이 안 된 플러그인에서는 켜지 않는 것이 안전합니다.

## 나눠 주기

폴더째 나눠 주면 됩니다 (GitHub 저장소, 압축 파일 등). 받는 사람은 MakerHub의 **플러그인 관리 → MakerHub 플러그인**에서 그 폴더를 골라 붙입니다.
키 값, `node_modules`, `.venv`, `outputs`는 넣지 않습니다.
