# Python 예제 플러그인

MakerHub 플러그인 약속(contract 1)을 지키는 Python 시작 틀입니다. 포트를 열지 않는 stdio MCP 서버입니다 (`mcp` 2.x).

- `plugin/hub.py`: 약속 공통 코드 (작업 폴더, `result.json`, 진행 알림, 취소, 유료 승인 번호 확인). 그대로 가져다 씁니다.
- `plugin/server.py`: 도구 정의. `make_swatch`(무료)와 `paid_demo`(유료 예제, 실제로 돈은 나가지 않음)를 자기 도구로 바꿉니다.
- `makerhub-plugin.json`: 허브가 읽는 매니페스트.

설치와 실행 (허브와 검사기가 알아서 합니다):

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m plugin.server
```

## 새 플러그인 만들기

1. 이 폴더를 복사하고 `makerhub-plugin.json`의 `id`, `name`, `summary`, `actions`를 바꿉니다.
2. `plugin/server.py`에 도구를 정의합니다. 도구 함수는 `async`로 쓰고, 오래 걸리는 곳에 `await`를 둬야 취소가 됩니다.
3. `print()`를 쓰지 않습니다. 표준 출력은 MCP 메시지 전용입니다. 기록은 `log()`(표준 오류)로 씁니다.
4. 약속 검사:
   ```powershell
   npm run check:plugin -- D:/path/to/plugin
   ```

## 허브 없이 쓰기

다른 MCP 클라이언트에 그대로 등록할 수 있습니다. 결과는 `outputs/`에 쌓입니다. 유료 도구는 `PAID_ALLOWED=1`일 때만 실행합니다.
