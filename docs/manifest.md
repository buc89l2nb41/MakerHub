# makerhub-plugin.json — 도구를 허브에 붙이는 설명 파일

> 예전 이름 `tool.json`도 계속 읽습니다. 처음 만드는 사람은 [plugin-guide.md](plugin-guide.md)부터 봅니다.

도구 레포 맨 위에 `makerhub-plugin.json` 하나를 두면 MakerHub가 그 도구를 플러그인처럼 다룹니다.
형식 검사용 JSON Schema는 [`schema/tool.schema.json`](../schema/tool.schema.json)에 있고, `npm run check`가 등록된 도구의 매니페스트를 모두 읽어 봅니다.

`makerhub-plugin.json`은 두 종류입니다.

| 종류 | 구분 | 설명 |
| --- | --- | --- |
| **MCP 플러그인** (기본) | `mcp.command`가 있음 | 포트를 열지 않는 stdio MCP 서버. 약속과 칸은 [plugin-contract.md](plugin-contract.md)를 봅니다. |
| 웹 도구 (옮기는 중) | `run.command` + `ports` + `health` | 자기 포트로 웹 화면을 여는 기존 도구. 이 문서는 이 종류의 칸을 설명합니다. |
| PC 프로그램 | `app.path` | 켜고 끄기만 하는 프로그램(.exe 등). `app.args`(인자 목록), `app.cwd`(실행 폴더, 기본은 실행 파일 폴더). 포트·health가 없고, 창을 닫으면 "꺼짐"이 됩니다. |

`"external": true`는 허브의 [플러그인 관리 → 외부 프로그램]이 `data/plugins/<id>/makerhub-plugin.json`에 대신 적은 매니페스트라는 표시입니다. 이 표시가 있는 MCP 서버의 도구는 실행할 때마다 화면에서 확인을 받고, 떼면 이 폴더도 지웁니다(프로그램 자체는 그대로).

새 도구는 MCP 플러그인으로 만듭니다. 웹 도구 방식은 기존 도구를 옮기기 전까지만 씁니다.

## 예 (SpriteGen)

```json
{
  "manifestVersion": 1,
  "id": "spritegen",
  "name": "SpriteGen",
  "summary": "기준 그림 한 장과 동작 문장으로 8칸 스프라이트를 만듭니다.",
  "requires": { "node": ">=20" },
  "install": { "check": ["node_modules"], "command": "npm install" },
  "run": { "command": "npm run dev" },
  "ports": [5174],
  "ui": "http://localhost:5174/",
  "health": ["http://localhost:5174/api/status"],
  "env": [{ "name": "FAL_KEY", "label": "fal.ai 키", "note": "영상 생성(유료)에 씁니다." }],
  "paid": [{ "method": "POST", "path": "/api/generate-method", "note": "fal Kling 영상 생성" }],
  "files": { "inputs": ["png"], "outputs": ["png", "mp4"], "outputDir": ".gen" },
  "mcp": null
}
```

## 칸

| 칸 | 필수 | 뜻 |
| --- | --- | --- |
| `manifestVersion` | 예 | 지금은 `1`입니다. |
| `id` | 예 | 영문 소문자, 숫자, `-`. 허브 안에서 겹치면 안 됩니다. |
| `name` | 예 | 화면에 나오는 이름입니다. |
| `summary` | | 카드에 나오는 한 문장입니다. |
| `requires` | | 필요한 프로그램과 최소 버전. 지금 아는 이름은 `node`, `python`, `git`입니다. 켜기 전에 확인합니다. |
| `install.check` | | 도구 폴더 기준 경로 목록. 하나라도 없으면 켜기 전에 `install.command`를 먼저 실행합니다. |
| `install.command` | | 설치 명령. 도구 폴더에서 셸로 실행합니다. 카드의 "다시 설치"도 이것을 씁니다. |
| `run.command` | 예 | 실행 명령. 끝나지 않고 계속 떠 있는 명령이어야 합니다. |
| `run.cwd` | | 실행 폴더 (도구 폴더 기준, 기본 `.`). |
| `run.env` | | 실행할 때 항상 넣는 환경 변수. 허브는 자기 `PORT`, `HOST`를 도구에 넘기지 않으므로 포트를 정하는 변수는 여기에 적습니다. |
| `ports` | 예 | 도구가 여는 포트 전부. 켜기 전에 비어 있는지 보고, 끈 뒤 풀렸는지 봅니다. |
| `ui` | | 탭에 띄울 주소. 로컬 `http://`만 받습니다. |
| `health` | 예 | 준비 확인 주소 목록. 모두 5xx가 아닌 응답을 주면 "켜짐"입니다. 켜진 뒤에도 5초마다 봅니다. |
| `startTimeoutSec` | | 준비를 기다리는 최대 시간 (기본 90초). 넘기면 끕니다. |
| `env[]` | | 허브 설정 화면에서 받을 값. `name`, `label`, `required`, `secret`(기본 true), `note`. 값은 허브의 `data/settings.local.json`에만 저장되고 실행할 때 환경 변수로 넘어갑니다. |
| `paid[]` | | 돈이 나가는 HTTP 호출 `{method, path, note}`. 지금은 카드에 보여 주기만 하고, 다음 단계에서 허브가 한 번 더 승인을 받는 데 씁니다. |
| `files` | | `inputs`, `outputs`(확장자), `outputDir`(결과 폴더, 작업마다 하위 폴더가 생기는 곳), `import`(프로젝트로 가져올 때 기본으로 고를 파일, 예 `["sprites/*", "generated.mp4"]`. `*`는 한 단계만). 프로젝트의 "도구 결과 가져오기"가 씁니다. MCP 플러그인에서도 같습니다. |
| `mcp` | | MCP 서버 정보. 없으면 `null`. 다음 단계에서 허브가 모아서 노출할 때 씁니다. |
| `docs` | | 도구 폴더 안 참고 문서 경로 (예: `AGENTS.md`). |

## 허브가 하는 일

1. **켜기** — `requires` 확인 → 필수 `env` 확인 → `ports`가 비어 있는지 확인 → `install.check`가 없으면 설치 → `run.command` 실행 → `health`가 모두 응답할 때까지 대기 → 탭으로 엽니다.
2. **이미 켜져 있을 때** — 포트가 모두 열려 있고 `health`가 응답하면 "허브 밖에서 켜짐"으로 보고 탭만 엽니다. 허브가 켠 것이 아니므로 끄지 않습니다.
3. **포트 충돌** — 일부 포트만 열려 있거나 `health`가 응답하지 않으면 켜지 않고, 그 포트를 쓰는 프로그램 이름과 PID를 알려 줍니다.
4. **끄기** — 실행한 프로세스 트리를 통째로 끄고(`taskkill /T /F`) 포트가 풀릴 때까지 기다립니다. 허브를 Ctrl+C로 끄면 허브가 켠 도구도 같이 끕니다.
5. **죽었을 때** — 프로세스가 끝나거나, 부모는 살아 있는데 `health`가 15초 동안 응답하지 않으면 트리를 끄고 포트가 풀린 뒤 다시 켭니다. 5분 안에 3번을 넘기면 멈추고 "문제 있음"으로 둡니다.
6. **허브가 갑자기 꺼졌을 때** — 켠 PID를 `data/pids.json`에 적어 두고, 다음에 켜질 때 그 PID가 살아 있고 `health`가 응답하면 다시 맡습니다.
