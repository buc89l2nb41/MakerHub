// 아주 작은 stdio MCP 클라이언트. 프로세스 실행·종료를 허브가 직접 쥐려고 SDK 대신 씁니다.
// 줄마다 JSON-RPC 메시지 하나 (MCP stdio 전송 규칙).
import { spawn } from "node:child_process";
import { killTree } from "./sys.mjs";

const PROTOCOL = "2025-06-18";

export class McpClient {
  constructor({ command, cwd, env, onLog = () => {}, onExit = () => {} }) {
    this.opts = { command, cwd, env };
    this.onLog = onLog;
    this.onExit = onExit;
    this.nextId = 1;
    this.pending = new Map(); // id → {resolve, reject, onProgress}
    this.progress = new Map(); // progressToken → onProgress
    this.buf = "";
    this.child = null;
    this.server = null;
  }

  get pid() {
    return this.child?.pid ?? null;
  }

  async connect(timeoutMs = 60000) {
    const child = spawn(this.opts.command, {
      cwd: this.opts.cwd,
      env: this.opts.env,
      shell: true,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => this.onData(d));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => this.onLog(d, "err"));
    child.on("error", (e) => this.onLog(e.message, "hub"));
    child.on("exit", (code) => {
      const err = new Error(`플러그인이 끝났습니다 (종료 코드 ${code}).`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.child = null;
      this.onExit(code);
    });
    child.stdin.on("error", () => {});
    const init = await this.request(
      "initialize",
      { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "makerhub", version: "0.1.0" } },
      { timeoutMs },
    );
    this.server = init;
    this.notify("notifications/initialized");
    return init;
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        // 표준 출력에 MCP가 아닌 글이 섞였습니다 (약속 위반). 기록만 남깁니다.
        this.onLog(`[stdout에 MCP가 아닌 글] ${line}`, "hub");
        this.stdoutNoise = (this.stdoutNoise ?? 0) + 1;
        continue;
      }
      this.handle(msg);
    }
  }

  handle(msg) {
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.token != null) this.progress.delete(p.token);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message ?? "MCP 오류"), { mcp: msg.error }));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === "notifications/progress") {
      this.progress.get(msg.params?.progressToken)?.(msg.params);
      return;
    }
    if (msg.method === "notifications/message") {
      this.onLog(`[${msg.params?.level ?? "log"}] ${typeof msg.params?.data === "string" ? msg.params.data : JSON.stringify(msg.params?.data)}`, "out");
      return;
    }
    if (msg.id != null && msg.method) {
      // 서버가 클라이언트에 묻는 요청 (ping 등)
      if (msg.method === "ping") this.send({ jsonrpc: "2.0", id: msg.id, result: {} });
      else this.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "허브가 지원하지 않는 요청입니다." } });
    }
  }

  send(obj) {
    if (!this.child) throw new Error("플러그인이 실행 중이 아닙니다.");
    this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  }

  request(method, params = {}, { timeoutMs = 0, onProgress, signal } = {}) {
    const id = this.nextId++;
    let token = null;
    if (onProgress) {
      token = `p${id}`;
      params = { ...params, _meta: { ...(params._meta ?? {}), progressToken: token } };
      this.progress.set(token, onProgress);
    }
    return new Promise((resolve, reject) => {
      let timer = null;
      const done = (fn) => (v) => {
        if (timer) clearTimeout(timer);
        fn(v);
      };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject), token });
      if (timeoutMs)
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method} 응답이 ${timeoutMs / 1000}초 안에 오지 않았습니다.`));
        }, timeoutMs);
      if (signal) {
        // MCP 규칙상 취소된 요청에는 응답이 안 올 수 있으므로, 보내고 바로 기다리기를 끝냅니다.
        const cancel = () => {
          try {
            this.notify("notifications/cancelled", { requestId: id, reason: "사용자가 취소했습니다." });
          } catch {}
          const p = this.pending.get(id);
          if (!p) return;
          this.pending.delete(id);
          if (p.token != null) this.progress.delete(p.token);
          p.reject(Object.assign(new Error("취소했습니다."), { cancelled: true }));
        };
        if (signal.aborted) cancel();
        else signal.addEventListener("abort", cancel, { once: true });
      }
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  async listTools() {
    const out = [];
    let cursor;
    do {
      const r = await this.request("tools/list", cursor ? { cursor } : {}, { timeoutMs: 30000 });
      out.push(...(r.tools ?? []));
      cursor = r.nextCursor;
    } while (cursor);
    return out;
  }

  // meta: makerhub/job, makerhub/approval, makerhub/args 등
  callTool(name, args, { meta, onProgress, signal, timeoutMs = 0 } = {}) {
    return this.request("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) }, { onProgress, signal, timeoutMs });
  }

  // 표준 입력을 닫고 스스로 끝나기를 기다립니다. 안 끝나면 트리째 끕니다.
  async close(graceMs = 5000) {
    const child = this.child;
    if (!child) return { graceful: true };
    const exited = new Promise((r) => child.once("exit", () => r(true)));
    try {
      child.stdin.end();
    } catch {}
    const graceful = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), graceMs))]);
    if (!graceful) {
      await killTree(child.pid);
      await exited;
    }
    return { graceful };
  }
}
