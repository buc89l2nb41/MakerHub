// 확인용 Chrome: 에이전트가 게임·웹 화면을 열어 보고(스크린샷), 눌러 보고, 콘솔 오류를 읽는 브라우저.
// MakerHub 전용 프로필(data/check-browser)로 띄워서 평소 쓰는 Chrome의 로그인·기록과 섞이지 않습니다.
// CDP(크롬 개발자 도구 통로)는 127.0.0.1에만 열고(비밀번호가 없는 통로라 다른 PC에서 닿으면 안 됨), Node에 들어 있는 WebSocket으로 붙습니다.
// 대화마다 탭 하나를 씁니다.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const CANDIDATES = () =>
  process.platform === "win32"
    ? [
        path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
        path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
        path.join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
        path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
        path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
      ]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];

export function findChrome() {
  if (process.env.MAKERHUB_CHROME && existsSync(process.env.MAKERHUB_CHROME)) return process.env.MAKERHUB_CHROME;
  return CANDIDATES().find((p) => p && existsSync(p)) ?? null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 탭 하나와의 CDP 연결
class Page {
  constructor(ws, targetId) {
    this.ws = ws;
    this.targetId = targetId;
    this.seq = 0;
    this.calls = new Map();
    this.waiters = new Set();
    this.logs = [];
    this.blocked = [];
    this.allow = null;
    ws.addEventListener("message", (e) => this.onMessage(JSON.parse(String(e.data))));
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const c of this.calls.values()) c.reject(new Error("확인용 Chrome 탭과 연결이 끊겼습니다."));
      this.calls.clear();
    });
  }
  static connect(url, targetId) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => reject(new Error("확인용 Chrome 탭에 연결하지 못했습니다.")), 10000);
      ws.addEventListener("open", () => (clearTimeout(t), resolve(new Page(ws, targetId))));
      ws.addEventListener("error", () => (clearTimeout(t), reject(new Error("확인용 Chrome 탭에 연결하지 못했습니다."))));
    });
  }
  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error("확인용 Chrome 탭이 닫혔습니다."));
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => (this.calls.delete(id), reject(new Error(`${method}: 시간 초과`))), timeoutMs);
      this.calls.set(id, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
    });
  }
  onMessage(m) {
    if (m.id) {
      const c = this.calls.get(m.id);
      if (!c) return;
      this.calls.delete(m.id);
      return m.error ? c.reject(new Error(m.error.message)) : c.resolve(m.result);
    }
    const p = m.params ?? {};
    // 페이지 이동(문서 요청)마다 허브가 정한 규칙으로 막거나 보냅니다. 막은 주소는 blocked에 남깁니다.
    if (m.method === "Fetch.requestPaused") {
      let ok = true;
      try {
        ok = !this.allow || this.allow(p.request.url);
      } catch {}
      if (!ok) this.blocked.push(p.request.url);
      this.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => {});
      return;
    }
    if (m.method === "Runtime.consoleAPICalled") this.log(p.type, p.args?.map(argText).join(" "));
    else if (m.method === "Runtime.exceptionThrown") this.log("exception", p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
    else if (m.method === "Log.entryAdded") this.log(p.entry?.level, `${p.entry?.text ?? ""}${p.entry?.url ? ` (${p.entry.url})` : ""}`);
    for (const w of this.waiters) w(m);
  }
  log(level, text) {
    this.logs.push({ t: Date.now(), level: String(level ?? "log"), text: String(text ?? "").slice(0, 2000) });
    if (this.logs.length > 300) this.logs.splice(0, this.logs.length - 300);
  }
  waitFor(method, ms) {
    return new Promise((resolve) => {
      const done = (v) => (this.waiters.delete(w), clearTimeout(t), resolve(v));
      const w = (m) => m.method === method && done(true);
      const t = setTimeout(() => done(false), ms);
      this.waiters.add(w);
    });
  }
  async eval(expression, timeoutMs = 20000) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "실행 오류");
    return r.result?.value;
  }
}

function argText(a) {
  if (!a) return "";
  if (a.value !== undefined) return typeof a.value === "string" ? a.value : JSON.stringify(a.value);
  return a.description ?? a.type ?? "";
}

// 키 이름 → CDP 키 정보
const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  " ": { code: "Space", keyCode: 32, text: " " },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  Shift: { code: "ShiftLeft", keyCode: 16 },
  Control: { code: "ControlLeft", keyCode: 17 },
  Alt: { code: "AltLeft", keyCode: 18 },
};
function keyInfo(name) {
  const k = KEYS[name];
  if (k) return { key: k.key ?? name, code: k.code, windowsVirtualKeyCode: k.keyCode, text: k.text };
  if (/^F([1-9]|1[0-2])$/.test(name)) return { key: name, code: name, windowsVirtualKeyCode: 111 + Number(name.slice(1)) };
  if (name.length === 1) {
    const up = name.toUpperCase();
    const code = /[A-Z]/.test(up) ? `Key${up}` : /[0-9]/.test(name) ? `Digit${name}` : "";
    return { key: name, code, windowsVirtualKeyCode: up.charCodeAt(0), text: name };
  }
  throw new Error(`모르는 키입니다: ${name} (Enter, Space, ArrowLeft, a, 1 같은 이름)`);
}

export class CheckBrowser {
  constructor({ dataDir, port = 9333, headless = false }) {
    this.profile = path.join(dataDir, "check-browser");
    this.port = port;
    this.headless = headless;
    this.pages = new Map(); // 대화 번호 → Page
    this.starting = null;
  }
  get base() {
    return `http://127.0.0.1:${this.port}`;
  }
  async version() {
    try {
      const r = await fetch(`${this.base}/json/version`, { signal: AbortSignal.timeout(1500) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }
  async status() {
    const v = await this.version();
    return { running: Boolean(v), port: this.port, browser: v?.Browser ?? null, chrome: findChrome(), tabs: this.pages.size };
  }
  // 떠 있지 않으면 띄웁니다.
  async ensure() {
    if (await this.version()) return;
    this.starting ??= this.launch().finally(() => (this.starting = null));
    return this.starting;
  }
  async launch() {
    const exe = findChrome();
    if (!exe) throw new Error("이 PC에서 Chrome이나 Edge를 찾지 못했습니다. Chrome을 설치하거나 MAKERHUB_CHROME에 경로를 넣어 주세요.");
    mkdirSync(this.profile, { recursive: true });
    const args = [
      `--remote-debugging-port=${this.port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${this.profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-default-apps",
      "--window-size=1280,900",
      ...(this.headless ? ["--headless=new"] : []),
      "about:blank",
    ];
    this.proc = spawn(exe, args, { stdio: "ignore", detached: false, windowsHide: false });
    this.proc.on("exit", () => {
      this.proc = null;
      this.pages.clear();
    });
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      if (await this.version()) return;
      if (!this.proc) break;
    }
    throw new Error("확인용 Chrome이 켜지지 않았습니다. 같은 포트를 다른 프로그램이 쓰고 있을 수 있습니다.");
  }
  async close() {
    for (const p of this.pages.values()) p.ws.close();
    this.pages.clear();
    const v = await this.version();
    if (!v) return;
    try {
      const ws = new WebSocket(v.webSocketDebuggerUrl);
      await new Promise((r, j) => (ws.addEventListener("open", r), ws.addEventListener("error", j)));
      ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
      await sleep(300);
      ws.close();
    } catch {}
  }

  // 대화마다 탭 하나. 닫혔으면 새로 엽니다.
  async page(key) {
    await this.ensure();
    const old = this.pages.get(key);
    if (old && !old.closed) return old;
    const r = await fetch(`${this.base}/json/new?about:blank`, { method: "PUT" });
    if (!r.ok) throw new Error(`확인용 Chrome에 탭을 열지 못했습니다 (${r.status}).`);
    const t = await r.json();
    const p = await Page.connect(t.webSocketDebuggerUrl, t.id);
    await Promise.all([p.send("Page.enable"), p.send("Runtime.enable"), p.send("Log.enable"), p.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] })]);
    this.pages.set(key, p);
    return p;
  }
  async closeTab(key) {
    const p = this.pages.get(key);
    if (!p) return false;
    this.pages.delete(key);
    await fetch(`${this.base}/json/close/${p.targetId}`).catch(() => {});
    p.ws.close();
    return true;
  }
  // 페이지 이동 규칙: allow(url)이 false면 그 문서 요청을 보내지 않습니다. 막힌 주소 목록을 돌려주고 비웁니다.
  async policy(key, allow) {
    const p = await this.page(key);
    p.allow = allow;
  }
  takeBlocked(key) {
    const p = this.pages.get(key);
    if (!p) return [];
    const b = p.blocked;
    p.blocked = [];
    return b;
  }
  // 막힌 이동으로 오류 페이지가 떴을 때 앞 페이지로 돌아갑니다.
  async back(key) {
    const p = await this.page(key);
    const h = await p.send("Page.getNavigationHistory");
    const prev = h.entries?.[h.currentIndex - 1];
    if (!prev) return false;
    const loaded = p.waitFor("Page.loadEventFired", 10000);
    await p.send("Page.navigateToHistoryEntry", { entryId: prev.id });
    await loaded;
    return true;
  }
  has(key) {
    const p = this.pages.get(key);
    return Boolean(p && !p.closed);
  }

  async location(key) {
    const p = await this.page(key);
    return { url: await p.eval("location.href"), title: await p.eval("document.title") };
  }

  // 화면 크기: width·height를 주면 그 크기로(mobile이면 터치·휴대폰 화면처럼), 0이면 창 크기로 돌립니다.
  async viewport(key, { width, height, mobile }) {
    const p = await this.page(key);
    if (!width || !height) {
      await p.send("Emulation.clearDeviceMetricsOverride");
      await p.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      return;
    }
    await p.send("Emulation.setDeviceMetricsOverride", { width: Math.round(width), height: Math.round(height), deviceScaleFactor: mobile ? 2 : 1, mobile: Boolean(mobile) });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: Boolean(mobile), maxTouchPoints: mobile ? 5 : 1 });
  }

  async open(key, url) {
    const p = await this.page(key);
    p.logs = [];
    await p.send("Page.bringToFront").catch(() => {});
    const loaded = p.waitFor("Page.loadEventFired", 20000);
    const r = await p.send("Page.navigate", { url });
    if (r.errorText && r.errorText !== "net::ERR_BLOCKED_BY_CLIENT") throw new Error(`열지 못했습니다: ${r.errorText}`);
    const ok = await loaded;
    await sleep(500);
    return { ...(await this.location(key)), loaded: ok };
  }

  async screenshot(key, { count = 1, interval = 500 } = {}) {
    const p = await this.page(key);
    const shots = [];
    for (let i = 0; i < count; i++) {
      if (i) await sleep(interval);
      const r = await p.send("Page.captureScreenshot", { format: "jpeg", quality: 75 });
      shots.push(r.data);
    }
    return shots;
  }

  // 누르기·키·글자 넣기·스크롤. hold는 누르고 있는 시간(ms, 게임 조작용).
  async act(key, a) {
    const p = await this.page(key);
    let { x, y } = a;
    if (a.selector) {
      const box = await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(a.selector)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (!box) throw new Error(`찾지 못했습니다: ${a.selector}`);
      ({ x, y } = box);
    }
    const hold = Math.max(0, Math.min(10000, Number(a.hold) || 0));
    if (a.action === "click") {
      if (x == null || y == null) throw new Error("click에는 x·y나 selector가 필요합니다.");
      const m = { x: Number(x), y: Number(y), button: "left", clickCount: 1 };
      await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: m.x, y: m.y });
      await p.send("Input.dispatchMouseEvent", { type: "mousePressed", ...m });
      if (hold) await sleep(hold);
      await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...m });
      return `(${Math.round(m.x)}, ${Math.round(m.y)})을 ${hold ? `${hold}ms 동안 누름` : "누름"}`;
    }
    if (a.action === "drag") {
      if (x == null || y == null || a.toX == null || a.toY == null) throw new Error("drag에는 x·y·toX·toY가 필요합니다.");
      const steps = 10;
      await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      for (let i = 1; i <= steps; i++) {
        await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + ((a.toX - x) * i) / steps, y: y + ((a.toY - y) * i) / steps, button: "left", buttons: 1 });
        await sleep(Math.max(10, hold / steps));
      }
      await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: a.toX, y: a.toY, button: "left", clickCount: 1 });
      return `(${Math.round(x)}, ${Math.round(y)})에서 (${Math.round(a.toX)}, ${Math.round(a.toY)})로 끎`;
    }
    if (a.action === "key") {
      const k = keyInfo(String(a.key ?? ""));
      await p.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
      if (hold) await sleep(hold);
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined });
      return `${a.key} 키를 ${hold ? `${hold}ms 동안 누름` : "누름"}`;
    }
    if (a.action === "type") {
      await p.send("Input.insertText", { text: String(a.text ?? "") });
      return `글자를 넣음 (${String(a.text ?? "").length}자)`;
    }
    if (a.action === "scroll") {
      await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: Number(x ?? 400), y: Number(y ?? 300), deltaX: Number(a.dx ?? 0), deltaY: Number(a.dy ?? 400) });
      return "스크롤함";
    }
    if (a.action === "wait") {
      await sleep(Math.min(10000, hold || 1000));
      return `${hold || 1000}ms 기다림`;
    }
    throw new Error(`모르는 동작입니다: ${a.action} (click, drag, key, type, scroll, wait)`);
  }

  async read(key, what = "text") {
    const p = await this.page(key);
    if (what === "console") return p.logs.length ? p.logs.map((l) => `[${l.level}] ${l.text}`).join("\n") : "(콘솔 메시지 없음)";
    if (what === "html") return String(await p.eval("document.documentElement.outerHTML")).slice(0, 30000);
    return String(await p.eval("document.body ? document.body.innerText : ''")).slice(0, 20000);
  }

  async evaluate(key, code) {
    const p = await this.page(key);
    const v = await p.eval(code, 30000);
    const s = v === undefined ? "undefined" : typeof v === "string" ? v : JSON.stringify(v, null, 1);
    return String(s).slice(0, 20000);
  }
}
