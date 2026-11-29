// TS 예제 플러그인: stdio MCP 서버. 새 플러그인은 아래 도구 두 개를 자기 도구로 바꿉니다.
// 규칙: 스키마에 .default()를 쓰지 않습니다 (기본값은 코드에서 채움). 승인한 입력과 받은 입력을 그대로 비교하기 때문입니다.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runJob, sleep, log, HUB_MODE, OUTPUT_DIR } from "./hub.ts";
import type { Extra } from "./hub.ts";

const server = new McpServer({ name: "plugin-ts-example", version: "0.1.0" });

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- 무료 도구 ----------
const swatchShape = {
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).describe("색 (#rrggbb)"),
  label: z.string().max(40).optional().describe("견본 아래 글자"),
  delayMs: z.number().int().min(0).max(10000).optional().describe("시험용: 일부러 기다릴 시간(밀리초)"),
};

server.registerTool(
  "make_swatch",
  {
    title: "색 견본 만들기",
    description: "색 하나로 128x160 SVG 견본을 만듭니다. 돈이 들지 않습니다.",
    inputSchema: swatchShape,
  },
  (args, extra) =>
    runJob({ tool: "make_swatch", args, extra: extra as unknown as Extra, paid: false, schema: z.object(swatchShape) }, async (job) => {
      const steps = 4;
      for (let i = 0; i < steps; i++) {
        await job.progress(i, steps, "견본을 그리는 중입니다");
        await sleep((args.delayMs ?? 0) / steps, job.signal);
      }
      const label = escapeXml(args.label ?? args.color);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="160" viewBox="0 0 128 160"><rect width="128" height="128" fill="${args.color}"/><text x="64" y="150" font-family="sans-serif" font-size="14" text-anchor="middle">${label}</text></svg>\n`;
      writeFileSync(path.join(job.dir, "swatch.svg"), svg);
      await job.progress(steps, steps, "끝났습니다");
      return { files: ["swatch.svg"] };
    }),
);

// ---------- 유료 도구 (예제: 실제로는 돈이 나가지 않음) ----------
const paidShape = {
  note: z.string().min(1).max(80).describe("남길 메모"),
};

server.registerTool(
  "paid_demo",
  {
    title: "유료 도구 예제",
    description: "유료 도구의 승인 흐름을 보여 주는 예제입니다. 실제로는 바깥 서비스를 부르지 않고 메모 파일만 씁니다.",
    inputSchema: paidShape,
  },
  (args, extra) =>
    runJob({ tool: "paid_demo", args, extra: extra as unknown as Extra, paid: true, schema: z.object(paidShape) }, async (job) => {
      // 여기서 바깥 유료 API를 부릅니다. 부른 뒤에 실패하면 PluginError(..., beforeSpend=false)로 알립니다.
      writeFileSync(path.join(job.dir, "note.txt"), args.note + "\n");
      return { files: ["note.txt"], cost: { actual: 0, currency: "USD", note: "예제라서 0" } };
    }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
// 허브가 표준 입력을 닫으면 끝납니다.
process.stdin.on("close", () => process.exit(0));
log(`plugin-ts-example ready (hub mode: ${HUB_MODE}, outputs: ${OUTPUT_DIR})`);
