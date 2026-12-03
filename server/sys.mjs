// Windows 우선 시스템 도우미: 포트 확인, 포트 주인 찾기, 프로세스 트리 종료, 버전 확인.
import net from "node:net";
import { execFile, execFileSync } from "node:child_process";

const IS_WIN = process.platform === "win32";

export function tryConnect(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

// vite는 ::1에만, express는 0.0.0.0에 붙는 등 제각각이라 둘 다 봅니다.
export async function portInUse(port) {
  const [v4, v6] = await Promise.all([tryConnect("127.0.0.1", port), tryConnect("::1", port)]);
  return v4 || v6;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? "" : String(stdout)),
    );
  });
}

// 포트를 LISTEN 중인 PID와 프로그램 이름. 못 찾으면 null.
export async function portOwner(port) {
  if (!IS_WIN) return null;
  const out = await run("netstat", ["-ano"]);
  const re = new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, "m");
  const m = out.match(re);
  if (!m) return null;
  const pid = Number(m[1]);
  const list = await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
  const name = list.match(/^"([^"]+)"/)?.[1] ?? "?";
  return { pid, name };
}

export async function pidAlive(pid) {
  if (!pid) return false;
  if (!IS_WIN) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  const list = await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
  return list.includes(`"${pid}"`);
}

export async function killTree(pid) {
  if (!pid) return;
  if (IS_WIN) await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
  else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {}
  }
}

export function killTreeSync(pid) {
  if (!pid) return;
  try {
    if (IS_WIN) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, "SIGTERM");
  } catch {}
}

const VERSION_CMD = {
  node: ["node", ["-v"]],
  python: [IS_WIN ? "python" : "python3", ["--version"]],
  git: ["git", ["--version"]],
};

function cmp(a, b) {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

// requires: { node: ">=20", python: ">=3.10" } → [{name, want, have, ok}]
export async function checkRequires(requires) {
  const out = [];
  for (const [name, want] of Object.entries(requires ?? {})) {
    const spec = VERSION_CMD[name];
    if (!spec) {
      out.push({ name, want, have: null, ok: false, note: "허브가 모르는 항목입니다." });
      continue;
    }
    const text = await run(...spec);
    const have = text.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
    const haveV = have ? have.slice(1).map((x) => Number(x ?? 0)) : null;
    const wantV = String(want).replace(/^>=?\s*/, "").split(".").map(Number);
    out.push({
      name,
      want,
      have: haveV ? haveV.join(".") : null,
      ok: Boolean(haveV) && cmp(haveV, wantV) >= 0,
    });
  }
  return out;
}

// 주소가 응답하면(5xx 제외) 준비된 것으로 봅니다.
export async function httpReady(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    return res.status < 500;
  } catch {
    return false;
  }
}
