// 에이전트(Claude Code)용 아주 작은 stdio MCP 서버. 허브가 --mcp-config로 붙여 줍니다.
// approve: Claude Code가 허락 목록에 없는 도구(파일 고치기·쓰기 등)를 쓰려 할 때 부르는 승인 도구
//          (--permission-prompt-tool). 허브 화면에 승인 카드를 띄우고, 사람이 고를 때까지 기다립니다.
// 표준 출력은 MCP 메시지 전용입니다.
const HUB = process.env.MAKERHUB_URL;
const TOKEN = process.env.MAKERHUB_AGENT_TOKEN;

const TOOLS = [
  {
    name: "approve",
    description: "MakerHub 사용자에게 도구 사용 승인을 받습니다 (허브가 자동으로 부릅니다).",
    inputSchema: {
      type: "object",
      properties: {
        tool_name: { type: "string" },
        input: { type: "object" },
        tool_use_id: { type: "string" },
      },
      required: ["tool_name", "input"],
    },
  },
];

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function approve(args) {
  const deny = (message) => ({ behavior: "deny", message });
  if (!HUB || !TOKEN) return deny("허브에 연결할 수 없어 거절합니다.");
  try {
    const res = await fetch(new URL("/api/agent/approval-request", HUB), {
      method: "POST",
      headers: { "content-type": "application/json", "x-makerhub-agent-token": TOKEN },
      body: JSON.stringify({ tool: args.tool_name, input: args.input ?? {} }),
      signal: AbortSignal.timeout(16 * 60 * 1000),
    });
    const r = await res.json();
    if (!res.ok) return deny(r.error ?? "승인 요청이 실패해 거절합니다.");
    return r.allow ? { behavior: "allow", updatedInput: args.input ?? {} } : deny("사용자가 거절했습니다. 다른 방법을 묻거나 제안해 주세요.");
  } catch (e) {
    return deny(`승인을 받지 못해 거절합니다: ${e.message}`);
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize")
    return reply(id, {
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "makerhub", version: "0.1.0" },
    });
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: TOOLS });
  if (method === "tools/call") {
    if (params?.name !== "approve") return fail(id, -32602, `모르는 도구입니다: ${params?.name}`);
    const decision = await approve(params.arguments ?? {});
    return reply(id, { content: [{ type: "text", text: JSON.stringify(decision) }] });
  }
  if (id !== undefined && method) return fail(id, -32601, `지원하지 않는 요청입니다: ${method}`);
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg).catch((e) => msg.id !== undefined && fail(msg.id, -32603, e.message));
  }
});
process.stdin.on("end", () => process.exit(0));
