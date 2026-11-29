"""Python 예제 플러그인: stdio MCP 서버. 새 플러그인은 아래 도구 두 개를 자기 도구로 바꿉니다.

실행: .venv\\Scripts\\python -m plugin.server
"""
from __future__ import annotations

import asyncio
import struct
import zlib
from typing import Annotated

from mcp.server.mcpserver import Context, MCPServer
from pydantic import Field

from .hub import HUB_MODE, OUTPUT_DIR, Job, log, run_job

mcp = MCPServer(
    "plugin-python-example",
    instructions="MakerHub 예제 플러그인입니다. make_swatch는 무료, paid_demo는 승인이 필요한 유료 도구 예제입니다.",
)


def _png(color: str, size: int) -> bytes:
    """의존성 없이 단색 PNG를 만듭니다."""
    r, g, b = (int(color[i : i + 2], 16) for i in (1, 3, 5))
    row = b"\x00" + bytes((r, g, b)) * size
    raw = row * size

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


# ---------- 무료 도구 ----------
@mcp.tool(title="색 견본 만들기", description="색 하나로 정사각형 PNG 견본을 만듭니다. 돈이 들지 않습니다.")
async def make_swatch(
    color: Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$", description="색 (#rrggbb)")],
    ctx: Context,
    size: Annotated[int, Field(ge=8, le=512, description="한 변 픽셀 수")] = 128,
    delay_ms: Annotated[int, Field(ge=0, le=10000, description="시험용: 일부러 기다릴 시간(밀리초)")] = 0,
):
    args = {"color": color, "size": size, "delay_ms": delay_ms}

    async def work(job: Job) -> dict:
        steps = 4
        for i in range(steps):
            await job.progress(i, steps, "견본을 그리는 중입니다")
            await asyncio.sleep(delay_ms / 1000 / steps)
        (job.dir / "swatch.png").write_bytes(_png(color, size))
        await job.progress(steps, steps, "끝났습니다")
        return {"files": ["swatch.png"]}

    return await run_job(ctx, "make_swatch", make_swatch, args, paid=False, work=work)


# ---------- 유료 도구 (예제: 실제로는 돈이 나가지 않음) ----------
@mcp.tool(
    title="유료 도구 예제",
    description="유료 도구의 승인 흐름을 보여 주는 예제입니다. 실제로는 바깥 서비스를 부르지 않고 메모 파일만 씁니다.",
)
async def paid_demo(
    note: Annotated[str, Field(min_length=1, max_length=80, description="남길 메모")],
    ctx: Context,
):
    args = {"note": note}

    async def work(job: Job) -> dict:
        # 여기서 바깥 유료 API를 부릅니다. 부른 뒤에 실패하면 PluginError(..., before_spend=False)로 알립니다.
        (job.dir / "note.txt").write_text(note + "\n", encoding="utf-8")
        return {"files": ["note.txt"], "cost": {"actual": 0, "currency": "USD", "note": "예제라서 0"}}

    return await run_job(ctx, "paid_demo", paid_demo, args, paid=True, work=work)


def main() -> None:
    log(f"plugin-python-example ready (hub mode: {HUB_MODE}, outputs: {OUTPUT_DIR})")
    mcp.run("stdio")


if __name__ == "__main__":
    main()
