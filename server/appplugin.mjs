// kind "app": 켜고 끄기만 하는 PC 프로그램 (Blender, Aseprite 같은 .exe).
// 포트·health·MCP가 없습니다. 프로그램 창이 닫히면 "꺼짐"이 되고, 다시 켜지 않습니다(사용자가 닫은 것이므로).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { ToolProcess } from "./procman.mjs";
import { killTree, killTreeSync } from "./sys.mjs";

export class AppProcess extends ToolProcess {
  async probe() {}

  async adopt() {
    return false;
  }

  async launch() {
    const { command, args, cwd } = this.m.run;
    if (!existsSync(command)) throw new Error(`프로그램 파일이 없습니다: ${command}`);
    this.set("starting", `실행: ${command}`);
    // .bat/.cmd는 셸이 있어야 실행됩니다. 나머지는 셸 없이 바로 띄웁니다 (끌 때 정확히 그 프로세스를 끄기 위해).
    const script = /\.(bat|cmd)$/i.test(command);
    const child = spawn(script ? `"${command}"` : command, args, { cwd: existsSync(cwd) ? cwd : undefined, env: this.env(), shell: script, windowsHide: false });
    this.child = child;
    this.pid = child.pid;
    this.startedAt = Date.now();
    this.onPid(child.pid);
    child.stdout?.on("data", (d) => this.log(d, "out"));
    child.stderr?.on("data", (d) => this.log(d, "err"));
    child.on("error", (e) => this.log(e.message));
    child.on("exit", (code) => this.onExit(child, code));
    await new Promise((r) => setTimeout(r, 1500));
    if (this.child !== child) throw new Error("켜자마자 끝났습니다. 아래 기록을 봐 주세요.");
    this.set("running", "켜졌습니다. 프로그램 창에서 쓰면 됩니다.");
  }

  onExit(child, code) {
    if (this.child !== child) return;
    this.child = null;
    this.pid = null;
    this.onPid(null);
    if (this.state === "stopping") return;
    this.log(`프로그램이 끝났습니다 (종료 코드 ${code}).`);
    if (this.state === "running") this.set("stopped", "프로그램 창이 닫혔습니다.");
  }

  async stop() {
    this.autoRestart = false;
    const pid = this.pid;
    if (!pid) {
      if (this.state !== "stopped") this.set("stopped");
      return;
    }
    this.set("stopping", `끄는 중 (PID ${pid}).`);
    await killTree(pid);
    this.child = null;
    this.pid = null;
    this.onPid(null);
    this.set("stopped", "껐습니다.");
  }

  stopSync() {
    if (this.pid) killTreeSync(this.pid);
  }
}
