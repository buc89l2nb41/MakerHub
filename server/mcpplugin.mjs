// stdio MCP 플러그인 하나의 실행 관리 (docs/plugin-contract.md).
// 포트가 없으므로 포트 확인·health·다시 맡기가 없고, 허브가 꺼지면 통로가 닫혀 같이 끝납니다.
import { ToolProcess } from "./procman.mjs";
import { McpClient } from "./mcpclient.mjs";
import { killTreeSync } from "./sys.mjs";

export class McpPluginProcess extends ToolProcess {
  constructor(manifest, opts) {
    super(manifest, opts);
    this.tools = [];
    this.calls = 0;
  }

  async probe() {} // 바깥에서 켠 것을 찾을 일이 없습니다.

  async adopt() {
    return false;
  }

  view() {
    return {
      ...super.view(),
      busy: this.calls,
      tools: this.tools.map((t) => ({ name: t.name, title: t.title ?? t.annotations?.title ?? t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? null })),
    };
  }

  async launch() {
    this.set("starting", `실행: ${this.m.run.command}`);
    const client = new McpClient({
      command: this.m.run.command,
      cwd: this.m.run.cwd,
      env: this.env(),
      onLog: (t, src) => this.log(t, src),
      onExit: (code) => this.onExit(client, code), // 다시 켜기 규칙은 ToolProcess와 같습니다
    });
    this.child = client;
    this.startedAt = Date.now();
    try {
      await client.connect(this.m.startTimeoutSec * 1000);
      this.pid = client.pid;
      this.tools = await client.listTools();
    } catch (e) {
      if (this.child === client) {
        this.child = null;
        await client.close(1000);
      }
      this.pid = null;
      throw new Error(`MCP 연결에 실패했습니다: ${e.message}`);
    }
    const unknown = Object.keys(this.m.actions).filter((n) => !this.tools.some((t) => t.name === n));
    this.set(
      "running",
      `준비됐습니다 (${Math.round((Date.now() - this.startedAt) / 100) / 10}초, 도구 ${this.tools.length}개).` +
        (unknown.length ? ` 설명 파일에만 있는 도구: ${unknown.join(", ")}` : ""),
    );
  }

  onExit(child, code) {
    if (this.child === child) this.tools = [];
    super.onExit(child, code);
  }

  async stop() {
    this.autoRestart = false;
    const client = this.child;
    if (!client) {
      if (this.state !== "stopped") this.set("stopped");
      return;
    }
    this.set("stopping", "표준 입력을 닫고 끝나기를 기다립니다.");
    const { graceful } = await client.close(5000);
    this.child = null;
    this.pid = null;
    this.tools = [];
    this.set("stopped", graceful ? "껐습니다." : "5초 안에 안 끝나서 강제로 껐습니다.");
  }

  stopSync() {
    if (this.pid) killTreeSync(this.pid);
  }

  async call(name, args, { meta, onProgress, signal } = {}) {
    if (this.state !== "running" || !this.child) throw new Error("플러그인이 켜져 있지 않습니다.");
    this.calls++;
    try {
      return await this.child.callTool(name, args, { meta, onProgress, signal });
    } finally {
      this.calls--;
    }
  }
}
