// 도구 한 개의 프로세스 상태를 관리합니다.
// 상태: stopped → (installing) → starting → running → stopping → stopped
//       external = 허브가 켜지 않았지만 이미 응답 중(붙어서 탭만 엽니다, 끄지 않음)
//       conflict = 포트를 다른 프로그램이 쓰고 있음
//       error    = 설치·실행·대기 실패
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { portInUse, portOwner, killTree, killTreeSync, checkRequires, httpReady, pidAlive } from "./sys.mjs";

const LOG_LINES = 600;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 5 * 60 * 1000;
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;

export class ToolProcess {
  constructor(manifest, { getEnv, onPid, hubSecret = null }) {
    this.m = manifest;
    this.hubSecret = hubSecret;
    this.getEnv = getEnv; // () => { KEY: value } 허브 설정에서 넘길 값
    this.onPid = onPid; // (pid|null) => void  다음에 허브가 켜질 때 고아 프로세스를 찾기 위해 기록
    this.state = "stopped";
    this.message = "";
    this.child = null;
    this.pid = null;
    this.adopted = false;
    this.logs = [];
    this.logSeq = 0;
    this.restarts = [];
    this.autoRestart = true;
    this.startedAt = null;
    this.requires = null;
  }

  log(line, src = "hub") {
    for (const l of String(line).replace(ANSI, "").split(/\r?\n/)) {
      if (!l.trim()) continue;
      this.logs.push({ seq: ++this.logSeq, t: Date.now(), src, line: l });
    }
    if (this.logs.length > LOG_LINES) this.logs.splice(0, this.logs.length - LOG_LINES);
  }

  set(state, message = "") {
    this.state = state;
    this.message = message;
    if (message) this.log(`[${state}] ${message}`);
  }

  view() {
    return {
      state: this.state,
      message: this.message,
      pid: this.pid,
      owned: Boolean(this.child) || this.adopted,
      startedAt: this.startedAt,
      autoRestart: this.autoRestart,
      requires: this.requires,
      installed: this.installed(),
    };
  }

  installed() {
    return this.m.install.check.every((p) => existsSync(path.resolve(this.m.dir, p)));
  }

  async allHealthy() {
    const r = await Promise.all(this.m.health.map((u) => httpReady(u)));
    return r.every(Boolean);
  }

  // 허브가 꺼졌다 켜졌을 때: 기록된 PID가 살아 있고 응답하면 다시 맡습니다.
  async adopt(pid) {
    if (!(await pidAlive(pid))) return false;
    if (!(await this.allHealthy())) return false;
    this.pid = pid;
    this.adopted = true;
    this.startedAt = Date.now();
    this.set("running", `이전 허브가 켠 프로세스(PID ${pid})를 다시 맡았습니다.`);
    this.watchAdopted();
    return true;
  }

  watchAdopted() {
    const t = setInterval(async () => {
      if (!this.adopted) return clearInterval(t);
      if (!(await pidAlive(this.pid))) {
        clearInterval(t);
        this.adopted = false;
        this.pid = null;
        this.onPid(null);
        this.set("stopped", "맡고 있던 프로세스가 끝났습니다.");
      }
    }, 3000);
  }

  // 켜져 있지 않을 때 바깥에서 이미 켠 것인지 확인합니다 (목록 새로고침용).
  async probe() {
    if (this.child || this.adopted || ["starting", "installing", "stopping"].includes(this.state)) return;
    const busy = await Promise.all(this.m.ports.map(portInUse));
    if (busy.every(Boolean) && (await this.allHealthy())) {
      if (this.state !== "external") this.set("external", "허브 밖에서 이미 켜져 있습니다. 탭으로 열 수 있고, 끄기는 켠 곳에서 합니다.");
    } else if (this.state === "external") {
      this.set("stopped", "바깥 프로세스가 꺼졌습니다.");
    }
  }

  async start() {
    if (this.child || this.adopted) return;
    if (["starting", "installing"].includes(this.state)) return;
    this.autoRestart = true;
    try {
      await this.preflight();
      if (this.state === "external") return;
      await this.ensureInstalled();
      await this.launch();
    } catch (e) {
      if (this.state !== "conflict") this.set("error", e.message);
    }
  }

  async preflight() {
    this.requires = await checkRequires(this.m.requires);
    const bad = this.requires.filter((r) => !r.ok);
    if (bad.length)
      throw new Error(
        "필요한 프로그램이 없거나 버전이 낮습니다: " +
          bad.map((r) => `${r.name} ${r.want} (지금 ${r.have ?? "없음"})`).join(", "),
      );
    const env = this.getEnv();
    const missing = this.m.env.filter((e) => e.required && !env[e.name]).map((e) => e.label);
    if (missing.length) throw new Error(`설정에 필수 값이 비어 있습니다: ${missing.join(", ")}`);

    const busy = [];
    for (const p of this.m.ports) if (await portInUse(p)) busy.push(p);
    if (!busy.length) return;
    if (busy.length === this.m.ports.length && (await this.allHealthy())) {
      this.set("external", "허브 밖에서 이미 켜져 있습니다. 탭으로 열 수 있고, 끄기는 켠 곳에서 합니다.");
      return;
    }
    const owners = [];
    for (const p of busy) {
      const o = await portOwner(p);
      owners.push(o ? `${p}번(${o.name}, PID ${o.pid})` : `${p}번`);
    }
    this.set("conflict", `포트를 다른 프로그램이 쓰고 있습니다: ${owners.join(", ")}. 그 프로그램을 끈 뒤 다시 켜 주세요.`);
    throw new Error("conflict");
  }

  async ensureInstalled(force = false) {
    if (!force && this.installed()) return;
    if (!this.m.install.command) {
      if (force) return;
      throw new Error(`설치 확인 파일이 없습니다: ${this.m.install.check.join(", ")}`);
    }
    this.set("installing", `설치 중: ${this.m.install.command}`);
    const code = await this.runOnce(this.m.install.command);
    if (code !== 0) throw new Error(`설치 명령이 실패했습니다 (종료 코드 ${code}).`);
    if (!this.installed()) throw new Error(`설치 뒤에도 확인 파일이 없습니다: ${this.m.install.check.join(", ")}`);
    this.log("설치를 마쳤습니다.");
  }

  async install() {
    if (this.child || this.adopted) throw new Error("켜져 있는 동안에는 설치하지 않습니다.");
    try {
      await this.ensureInstalled(true);
      this.set("stopped", "설치를 마쳤습니다.");
    } catch (e) {
      this.set("error", e.message);
    }
  }

  env() {
    // 허브 자신의 포트 변수가 도구로 새면 도구가 엉뚱한 포트에 뜹니다 (Express의 PORT 등).
    const base = { ...process.env };
    for (const k of Object.keys(base)) if (/^(PORT|HOST|MAKERHUB_.*)$/i.test(k)) delete base[k];
    for (const k of Object.keys(base)) if (/^HUB_/i.test(k)) delete base[k];
    // 플러그인 약속(docs/plugin-contract.md 1장)의 환경 변수
    const hub = { HUB_MODE: "1", PYTHONIOENCODING: "utf-8" };
    if (this.m.ports.length) hub.HUB_PORT = String(this.m.ports[0]);
    if (this.m.files.outputDir) hub.HUB_OUTPUT_DIR = this.m.files.outputDir;
    if (this.hubSecret) hub.HUB_SECRET = this.hubSecret;
    return { ...base, ...this.m.run.env, ...this.getEnv(), ...hub, BROWSER: "none", FORCE_COLOR: "0", NO_COLOR: "1", PYTHONUNBUFFERED: "1" };
  }

  runOnce(command) {
    return new Promise((resolve) => {
      const p = spawn(command, { cwd: this.m.dir, shell: true, env: this.env(), windowsHide: true });
      p.stdout.on("data", (d) => this.log(d, "install"));
      p.stderr.on("data", (d) => this.log(d, "install"));
      p.on("error", (e) => {
        this.log(e.message);
        resolve(-1);
      });
      p.on("exit", (code) => resolve(code ?? -1));
    });
  }

  async launch() {
    this.set("starting", `실행: ${this.m.run.command}`);
    const child = spawn(this.m.run.command, {
      cwd: this.m.run.cwd,
      shell: true,
      env: this.env(),
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    this.child = child;
    this.pid = child.pid;
    this.startedAt = Date.now();
    this.onPid(child.pid);
    child.stdout.on("data", (d) => this.log(d, "out"));
    child.stderr.on("data", (d) => this.log(d, "err"));
    child.on("error", (e) => this.log(e.message));
    child.on("exit", (code) => this.onExit(child, code));

    const deadline = Date.now() + this.m.startTimeoutSec * 1000;
    while (Date.now() < deadline) {
      if (this.child !== child) throw new Error("준비되기 전에 프로세스가 끝났습니다. 아래 기록을 봐 주세요.");
      if (await this.allHealthy()) {
        this.set("running", `준비됐습니다 (${Math.round((Date.now() - this.startedAt) / 100) / 10}초).`);
        this.watchHealth(child);
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    await this.stop();
    throw new Error(`${this.m.startTimeoutSec}초 안에 응답하지 않아 껐습니다.`);
  }

  // concurrently처럼 부모는 살아 있고 안쪽 서버만 죽는 경우를 잡습니다.
  // 5초마다 health를 보고 3번 연달아 실패하면 트리를 끄고 다시 켭니다.
  watchHealth(child) {
    let fails = 0;
    const t = setInterval(async () => {
      if (this.child !== child || this.state !== "running") return clearInterval(t);
      if (await this.allHealthy()) {
        fails = 0;
        return;
      }
      if (++fails < 3) return;
      clearInterval(t);
      this.log("health 주소가 15초 동안 응답하지 않습니다. 프로세스를 끄고 다시 켭니다.");
      this.state = "crashed";
      await killTree(child.pid); // exit 이벤트 → onExit에서 재시작 처리
    }, 5000);
  }

  onExit(child, code) {
    if (this.child !== child) return;
    this.child = null;
    this.pid = null;
    this.onPid(null);
    if (this.state === "stopping") return;
    const wasRunning = this.state === "running" || this.state === "crashed";
    this.log(`프로세스가 끝났습니다 (종료 코드 ${code}).`);
    if (!wasRunning) return; // 시작 중 실패는 launch()가 처리
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.autoRestart && this.restarts.length < MAX_RESTARTS) {
      this.restarts.push(now);
      this.set("starting", `예기치 않게 꺼져서 다시 켭니다 (${this.restarts.length}/${MAX_RESTARTS}).`);
      setTimeout(async () => {
        // 포트가 다 풀린 뒤에 켭니다. 안 그러면 vite가 옆 포트로 비켜 떠서 다른 도구와 겹칩니다.
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && (await Promise.all(this.m.ports.map(portInUse))).some(Boolean))
          await new Promise((r) => setTimeout(r, 300));
        this.launch().catch((e) => this.set("error", e.message));
      }, 1000);
    } else {
      this.set("error", `5분 안에 ${MAX_RESTARTS}번 넘게 꺼져서 다시 켜지 않습니다.`);
    }
  }

  async stop() {
    if (this.state === "external") throw new Error("허브가 켠 것이 아니라서 끄지 않습니다.");
    this.autoRestart = false;
    const pid = this.pid;
    if (!pid) {
      if (this.state !== "stopped") this.set("stopped");
      return;
    }
    this.set("stopping", `끄는 중 (PID ${pid}).`);
    await killTree(pid);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const busy = await Promise.all(this.m.ports.map(portInUse));
      if (!busy.some(Boolean)) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    this.child = null;
    this.adopted = false;
    this.pid = null;
    this.onPid(null);
    const still = await Promise.all(this.m.ports.map(portInUse));
    if (still.some(Boolean)) this.set("error", "껐지만 포트가 아직 열려 있습니다. 작업 관리자에서 확인해 주세요.");
    else this.set("stopped", "껐습니다.");
  }

  stopSync() {
    if (this.pid && this.state !== "external") killTreeSync(this.pid);
  }
}
