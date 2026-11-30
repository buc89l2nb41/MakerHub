// 에이전트(Claude Code)용 아주 작은 stdio MCP 서버. 허브가 --mcp-config로 붙여 줍니다.
// approve: Claude Code가 허락 목록에 없는 도구(파일 고치기·쓰기 등)를 쓰려 할 때 부르는 승인 도구
//          (--permission-prompt-tool). 허브 화면에 승인 카드를 띄우고, 사람이 고를 때까지 기다립니다.
// plugin_list: 허브에 붙은 MCP 플러그인과 그 도구(입력 모양, 무료/유료)를 봅니다. 승인 없이 됩니다.
// plugin_call: 플러그인 도구 하나를 실행합니다. Claude Code가 부르기 전에 approve로 사람 승인을 받고,
//              허브가 실행해 결과(상태, 파일 경로, 작은 그림)를 돌려줍니다. 유료 도구는 사람이 그 입력 그대로 승인한 경우만 됩니다.
// 표준 출력은 MCP 메시지 전용입니다.
const HUB = process.env.MAKERHUB_URL;
const TOKEN = process.env.MAKERHUB_AGENT_TOKEN;
// Cursor Agent는 도구 승인 통로가 없어서, plugin_call이 실행 전에 직접 허브에 승인을 받습니다 (approve 도구는 숨김).
const APPROVE_IN_CALL = process.env.MAKERHUB_APPROVE_IN_CALL === "1";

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
  {
    name: "plugin_list",
    description: "MakerHub에 붙은 제작 도구(MCP 플러그인)와 각 도구의 이름, 설명, 입력 모양, 무료/유료, 예상 비용을 봅니다. plugin_call 전에 먼저 부릅니다.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "plugin_call",
    description:
      "MakerHub 제작 도구(MCP 플러그인)의 도구 하나를 실행합니다. 부를 때 사람이 화면에서 승인합니다. 유료 도구는 승인한 입력 그대로만 실행되므로, 먼저 비용을 말하고 입력을 확정한 뒤 부릅니다. 결과로 상태, 메시지, 결과 파일의 전체 경로(Read로 열 수 있음), 작은 그림을 돌려줍니다.",
    inputSchema: {
      type: "object",
      properties: {
        plugin: { type: "string", description: "플러그인 id (plugin_list의 id)" },
        tool: { type: "string", description: "도구 이름" },
        arguments: { type: "object", description: "도구 입력 (그 도구의 inputSchema 모양)" },
      },
      required: ["plugin", "tool"],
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

async function hub(path, body, timeoutMs = 30000) {
  if (!HUB || !TOKEN) throw new Error("허브에 연결할 수 없습니다.");
  const res = await fetch(new URL(path, HUB), {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-makerhub-agent-token": TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error ?? `HTTP ${res.status}`);
  return r;
}

async function pluginList() {
  const r = await hub("/api/agent/plugins");
  return { content: [{ type: "text", text: JSON.stringify(r, null, 1) }] };
}

async function pluginCall(args) {
  if (APPROVE_IN_CALL) {
    const d = await approve({ tool_name: "mcp__makerhub__plugin_call", input: { plugin: args.plugin, tool: args.tool, arguments: args.arguments ?? {} } });
    if (d.behavior !== "allow") return { content: [{ type: "text", text: `실행하지 않았습니다: ${d.message}` }], isError: true };
  }
  try {
    const r = await hub("/api/agent/plugin-call", { plugin: args.plugin, tool: args.tool, arguments: args.arguments ?? {} }, 20 * 60 * 1000);
    const content = [{ type: "text", text: JSON.stringify(r.summary, null, 1) }];
    for (const img of r.images ?? []) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
    return { content, isError: r.summary?.state !== "done" };
  } catch (e) {
    return { content: [{ type: "text", text: `실행하지 못했습니다: ${e.message}` }], isError: true };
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
  if (method === "tools/list") return reply(id, { tools: APPROVE_IN_CALL ? TOOLS.filter((t) => t.name !== "approve") : TOOLS });
  if (method === "tools/call") {
    if (params?.name === "plugin_list") return reply(id, await pluginList().catch((e) => ({ content: [{ type: "text", text: e.message }], isError: true })));
    if (params?.name === "plugin_call") return reply(id, await pluginCall(params.arguments ?? {}));
    if (params?.name !== "approve" || APPROVE_IN_CALL) return fail(id, -32602, `모르는 도구입니다: ${params?.name}`);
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
