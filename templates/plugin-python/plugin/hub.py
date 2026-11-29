"""MakerHub 플러그인 약속(contract 1)을 지키는 공통 코드. 새 플러그인은 이 파일을 그대로 가져다 씁니다.

약속 문서: MakerHub/docs/plugin-contract.md

주의: 표준 출력(stdout)은 MCP 메시지 전용입니다. print()를 쓰지 말고 log()를 씁니다.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import inspect
import json
import os
import re
import secrets
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

from mcp_types import CallToolResult, TextContent

HUB_MODE = os.environ.get("HUB_MODE") == "1"
def _default_output_dir() -> str:
    """허브 밖에서는 makerhub-plugin.json의 files.outputDir(없으면 outputs/)에 씁니다."""
    try:
        f = Path("makerhub-plugin.json") if Path("makerhub-plugin.json").exists() else Path("tool.json")
        t = json.loads(f.read_text(encoding="utf-8"))
        return t.get("files", {}).get("outputDir") or "outputs"
    except Exception:
        return "outputs"


OUTPUT_DIR = Path(os.environ.get("HUB_OUTPUT_DIR") or _default_output_dir()).resolve()
_SECRET = os.environ.get("HUB_SECRET", "")
_seen_nonces: set[str] = set()
_JOB_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


def log(*parts: Any) -> None:
    print(*parts, file=sys.stderr, flush=True)


class PluginError(Exception):
    def __init__(self, code: str, message: str, before_spend: bool = True):
        super().__init__(message)
        self.code = code
        self.before_spend = before_spend


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _new_job_id() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(2)


def _b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _meta(ctx: Any) -> dict:
    meta = ctx.request_context.meta
    return dict(meta) if meta else {}


def check_paid(tool: str, fn: Callable, args: dict, meta: dict) -> None:
    """유료 도구 확인 (약속 5장). fn은 도구 함수(기본값 비교용)."""
    if not HUB_MODE:
        if os.environ.get("PAID_ALLOWED") != "1":
            raise PluginError("paid_not_allowed", "돈이 드는 도구입니다. 허브 밖에서는 PAID_ALLOWED=1일 때만 실행합니다.")
        return
    token = meta.get("makerhub/approval")
    args_text = meta.get("makerhub/args")
    if not isinstance(token, str) or not isinstance(args_text, str):
        raise PluginError("approval_required", "돈이 드는 도구입니다. 허브에서 승인한 뒤에 실행합니다.")

    def bad(why: str) -> PluginError:
        return PluginError("approval_invalid", f"승인 번호가 맞지 않습니다: {why}")

    payload, _, sig = token.partition(".")
    if not _SECRET or not payload or not sig:
        raise bad("형식")
    want = hmac.new(_SECRET.encode(), payload.encode(), hashlib.sha256).digest()
    try:
        got = _b64url_decode(sig)
    except Exception:
        raise bad("서명")
    if not hmac.compare_digest(got, want):
        raise bad("서명")
    try:
        p = json.loads(_b64url_decode(payload))
    except Exception:
        raise bad("내용")
    if not isinstance(p.get("exp"), (int, float)) or p["exp"] < time.time():
        raise bad("만료")
    if p.get("tool") != tool:
        raise bad("다른 도구")
    if p.get("args") != hashlib.sha256(args_text.encode("utf-8")).hexdigest():
        raise bad("입력 문자열")
    try:
        approved = json.loads(args_text)
    except Exception:
        raise bad("승인한 입력을 읽지 못함")
    # 승인한 입력에 함수 기본값을 채워 받은 입력과 비교합니다.
    params = {n: p_ for n, p_ in inspect.signature(fn).parameters.items() if n != "ctx"}
    if not isinstance(approved, dict) or set(approved) - set(params):
        raise bad("승인한 입력과 다름")
    filled = {n: approved.get(n, p_.default) for n, p_ in params.items()}
    if filled != args:
        raise bad("승인한 입력과 다름")
    nonce = p.get("nonce")
    if not nonce or nonce in _seen_nonces:
        raise bad("이미 쓴 번호")
    _seen_nonces.add(nonce)


class Job:
    def __init__(self, job_id: str, folder: Path, ctx: Any):
        self.id = job_id
        self.dir = folder
        self._ctx = ctx
        # 만들 때마다 넣어 두면, 실패·취소돼도 이미 만든 파일이 result.json에 남습니다.
        self.files: list[str] = []

    async def progress(self, progress: float, total: float | None = None, message: str | None = None) -> None:
        await self._ctx.report_progress(progress, total, message)


async def run_job(
    ctx: Any,
    tool: str,
    fn: Callable,
    args: dict,
    paid: bool,
    work: Callable[[Job], Awaitable[dict]],
) -> CallToolResult:
    """도구 호출 하나를 작업 하나로 돌립니다 (약속 3·4장).

    work는 job.dir에 결과 파일을 쓰고 {"files": [...], "model"?, "request_id"?, "cost"?}를 돌려줍니다.
    """
    meta = _meta(ctx)
    wanted = meta.get("makerhub/job")
    job_id = wanted if isinstance(wanted, str) and _JOB_RE.match(wanted) else _new_job_id()
    folder = OUTPUT_DIR / job_id
    folder.mkdir(parents=True, exist_ok=True)
    result: dict[str, Any] = {
        "contract": 1,
        "job": job_id,
        "tool": tool,
        "status": "done",
        "arguments": args,
        "files": [],
        "startedAt": _now(),
        "finishedAt": None,
        "model": None,
        "requestId": None,
        "cost": {"actual": None, "currency": None, "note": None},
        "error": None,
    }

    def finish() -> CallToolResult:
        result["finishedAt"] = _now()
        (folder / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if result["status"] == "done":
            text = f"끝났습니다. 결과 {len(result['files'])}개: {folder}"
        else:
            word = "취소했습니다" if result["status"] == "cancelled" else "실패했습니다"
            text = f"{word}: {result['error']['message']}"
        return CallToolResult(
            content=[TextContent(type="text", text=text)],
            structured_content=result,
            is_error=result["status"] != "done",
        )

    job = Job(job_id, folder, ctx)

    def keep_partial() -> None:
        result["files"] = [f for f in job.files if (folder / f).exists()]

    try:
        if paid:
            check_paid(tool, fn, args, meta)
        r = await work(job)
        result["files"] = list(r.get("files", []))
        result["model"] = r.get("model")
        result["requestId"] = r.get("request_id")
        if r.get("cost"):
            result["cost"] = r["cost"]
    except (asyncio.CancelledError, KeyboardInterrupt):
        # 취소: 결과를 남기고 취소를 계속 전달합니다.
        result["status"] = "cancelled"
        result["error"] = {"message": "취소했습니다.", "code": "cancelled", "beforeSpend": True}
        keep_partial()
        finish()
        raise
    except PluginError as e:
        result["status"] = "failed" if e.code != "cancelled" else "cancelled"
        result["error"] = {"message": str(e), "code": e.code, "beforeSpend": e.before_spend}
        keep_partial()
        log(f"[{tool}] {e.code}: {e}")
    except Exception as e:  # noqa: BLE001
        result["status"] = "failed"
        result["error"] = {"message": f"{type(e).__name__}: {e}", "code": "internal", "beforeSpend": False}
        keep_partial()
        log(f"[{tool}] internal: {e!r}")
    return finish()
