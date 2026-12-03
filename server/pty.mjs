// 진짜 터미널: 프로젝트마다 PowerShell을 의사 터미널(ConPTY, @lydell/node-pty)로 켜 둡니다.
// 화면(xterm.js)이 보낸 키 입력을 그대로 넣고, 출력은 그대로 화면으로 흘려보냅니다.
// 사람이 화면에서 친 것과, 사람이 승인한 에이전트 명령(에이전트 탭, index.mjs의 agentTerminalRun)만 들어갑니다.
import { createRequire } from "node:module";
import { killTreeSync } from "./sys.mjs";

const require = createRequire(import.meta.url);
let ptyLib = null;
let loadError = null;
try {
  ptyLib = require("@lydell/node-pty");
} catch (e) {
  loadError = e.message;
}

export const ptyAvailable = () => Boolean(ptyLib);
export const ptyLoadError = () => loadError;

const MAX_BUFFER = 256 * 1024; // 다시 연결했을 때 다시 그려 줄 최근 출력

// 에이전트 명령(terminal_run)은 화면에 보이도록 이 PowerShell에 쳐 넣지만, Claude Code·Cursor처럼 명령 기록(↑, PSReadLine 기록 파일)에는 남기지 않습니다.
// 에이전트 명령 줄에는 늘 "$mhErr = $Error.Count"가 들어 있어서 그 줄만 뺍니다. 사람이 친 명령은 그대로 기록됩니다.
// 원래 있던 기록 규칙(프로필에서 정한 것)이 있으면 이어서 따릅니다.
export const HISTORY_SETUP = [
  "try {",
  "  Import-Module PSReadLine -ErrorAction Stop",
  "  $__mhPrev = (Get-PSReadLineOption).AddToHistoryHandler",
  "  Set-PSReadLineOption -AddToHistoryHandler ({",
  "    param([string]$line)",
  "    if ($line -match '\\$mhErr = \\$Error\\.Count') { return $false }",
  "    if ($__mhPrev) { return [bool](& $__mhPrev $line) }",
  "    return $true",
  "  }.GetNewClosure())",
  "  Remove-Variable __mhPrev",
  "} catch {}",
].join("\n");
const encodePs = (s) => Buffer.from(s, "utf16le").toString("base64");

export class PtySession {
  constructor(dir) {
    this.dir = dir;
    this.proc = null;
    this.buffer = "";
    this.listeners = new Set(); // (kind, data) => void
    this.cols = 100;
    this.rows = 30;
    this.exitInfo = null;
  }

  start() {
    if (this.proc) return;
    if (!ptyLib) throw new Error(`터미널 모듈을 불러오지 못했습니다: ${loadError}`);
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(MAKERHUB_|HUB_)/i.test(k)) delete env[k];
    const proc = ptyLib.spawn("powershell.exe", ["-NoLogo", "-NoExit", "-EncodedCommand", encodePs(HISTORY_SETUP)], {
      name: "xterm-256color",
      cols: this.cols,
      rows: this.rows,
      cwd: this.dir,
      env,
      useConpty: true,
    });
    this.proc = proc;
    this.startedAt = Date.now();
    this.exitInfo = null;
    proc.onData((d) => {
      this.buffer += d;
      if (this.buffer.length > MAX_BUFFER) this.buffer = this.buffer.slice(-MAX_BUFFER);
      for (const fn of this.listeners) fn("data", d);
      this.onOutput?.(d); // 허브가 출력 속 localhost 주소를 모읍니다
    });
    proc.onExit(({ exitCode }) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.exitInfo = { code: exitCode };
      const msg = `\r\n\x1b[90m[터미널이 끝났습니다 (종료 코드 ${exitCode}). 아무 키나 누르면 새로 켭니다.]\x1b[0m\r\n`;
      this.buffer += msg;
      for (const fn of this.listeners) fn("data", msg);
    });
  }

  subscribe(fn) {
    if (!this.proc && !this.exitInfo) this.start();
    this.listeners.add(fn);
    if (this.buffer) fn("data", this.buffer); // 지금까지 화면
    return () => this.listeners.delete(fn);
  }

  input(data) {
    if (!this.proc) {
      // 끝난 뒤 키를 누르면 새로 켭니다 (그 키는 버림).
      this.buffer = "";
      for (const fn of this.listeners) fn("reset", "");
      this.start();
      return;
    }
    this.proc.write(String(data));
  }

  resize(cols, rows) {
    cols = Math.max(20, Math.min(500, Number(cols) || 100));
    rows = Math.max(5, Math.min(300, Number(rows) || 30));
    this.cols = cols;
    this.rows = rows;
    try {
      this.proc?.resize(cols, rows);
    } catch {}
  }

  restart() {
    this.kill();
    this.buffer = "";
    for (const fn of this.listeners) fn("reset", "");
    this.exitInfo = null;
    this.start();
  }

  // 셸이 켠 프로그램(npm start 등)까지 트리째 끕니다.
  kill() {
    const p = this.proc;
    this.proc = null;
    if (!p) return;
    killTreeSync(p.pid);
    try {
      p.kill();
    } catch {}
  }
}
