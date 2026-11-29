// 터미널 창: 프로젝트마다 PowerShell 하나를 켜 두고, 명령을 한 줄씩 보내 출력을 화면으로 넘깁니다.
// 진짜 터미널(PTY)이 아니라서 vim 같은 전체 화면 프로그램이나 입력을 기다리는 프롬프트(Read-Host 등)는 쓰지 못합니다.
// 사람이 화면에서 친 명령만 실행합니다. 에이전트는 이 터미널을 쓰지 못합니다.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { killTree } from "./sys.mjs";

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g;

export class TerminalSession {
  constructor(dir) {
    this.dir = dir;
    this.cwd = dir;
    this.events = [];
    this.seq = 0;
    this.child = null;
    this.running = false;
    this.marker = `__MH_${randomBytes(4).toString("hex")}__`;
    this.buf = { out: "", err: "" };
  }

  push(e) {
    this.events.push({ seq: ++this.seq, ...e });
    if (this.events.length > 4000) this.events.splice(0, this.events.length - 4000);
  }

  view(after = 0) {
    return { running: this.running, alive: Boolean(this.child), cwd: this.cwd, events: this.events.filter((e) => e.seq > after) };
  }

  start() {
    if (this.child) return;
    const child = spawn(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", "-"],
      { cwd: this.dir, windowsHide: true, env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" }, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.child = child;
    this.running = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => this.onData("out", d));
    child.stderr.on("data", (d) => this.onData("err", d));
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.running = false;
      this.push({ kind: "info", text: `터미널이 끝났습니다 (종료 코드 ${code}). 다음 명령을 치면 새로 켭니다.` });
    });
    // 한글이 깨지지 않게 UTF-8로, 프롬프트는 화면이 그립니다.
    this.write(
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; function prompt { '' }",
    );
    this.writeMarker();
    this.running = true; // 첫 마커가 올 때까지
  }

  write(line) {
    this.child.stdin.write(line + "\n");
  }

  writeMarker() {
    this.write(`$__mhok = $?; [Console]::Out.WriteLine("${this.marker}|" + [int]$__mhok + "|" + $LASTEXITCODE + "|" + (Get-Location).Path)`);
  }

  onData(kind, d) {
    this.buf[kind] += d.replace(ANSI, "").replace(/\r(?!\n)/g, "");
    let i;
    while ((i = this.buf[kind].indexOf("\n")) >= 0) {
      const line = this.buf[kind].slice(0, i).replace(/\r$/, "");
      this.buf[kind] = this.buf[kind].slice(i + 1);
      if (kind === "out" && line.startsWith(this.marker)) {
        const [, ok, code, cwd] = line.split("|");
        if (cwd) this.cwd = cwd;
        if (this.running && this.started) this.push({ kind: "end", ok: ok === "1", code: code === "" ? null : Number(code), cwd: this.cwd });
        this.running = false;
        this.started = true;
        continue;
      }
      if (!this.started) continue; // 켜질 때 나오는 글은 버립니다
      this.push({ kind, text: line });
    }
  }

  run(cmd) {
    cmd = String(cmd ?? "").replace(/\r/g, "");
    if (!cmd.trim()) throw new Error("명령이 비어 있습니다.");
    if (cmd.length > 8000) throw new Error("명령이 너무 깁니다.");
    if (!this.child) this.start();
    if (this.running && this.started) throw new Error("앞 명령이 아직 끝나지 않았습니다. 멈추기를 누르거나 끝날 때까지 기다려 주세요.");
    this.push({ kind: "cmd", text: cmd, cwd: this.cwd });
    // 표준 입력은 옛 Windows 인코딩으로 읽혀 한글이 깨지므로, UTF-8 Base64로 넘겨 그 자리에서 풀어 실행합니다.
    // 같은 범위에서 실행되므로 cd·변수는 다음 명령까지 이어집니다. 여러 줄 명령도 그대로 됩니다.
    const b64 = Buffer.from(cmd, "utf8").toString("base64");
    this.write(`Invoke-Expression ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')))`);
    this.writeMarker();
    this.running = true;
  }

  // 실행 중인 명령을 멈추는 방법이 셸째 끄는 것뿐이라, 끄고 같은 폴더에서 다시 켭니다.
  async restart() {
    const cwd = this.cwd;
    await this.kill();
    this.dir = cwd || this.dir;
    this.started = false;
    this.buf = { out: "", err: "" };
    this.start();
    this.push({ kind: "info", text: "멈추고 새로 켰습니다." });
  }

  async kill() {
    const c = this.child;
    if (!c) return;
    this.child = null;
    this.running = false;
    await killTree(c.pid);
  }

  clear() {
    this.events = [];
  }
}
