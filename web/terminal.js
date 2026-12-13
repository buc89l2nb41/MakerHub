// 터미널 창 (본문 아래).
// - 진짜 터미널: xterm.js 화면에 바로 칩니다. 허브의 PowerShell(ConPTY)과 키·출력을 그대로 주고받습니다.
// - 진짜 터미널을 못 켜는 환경이면 예전의 한 줄씩 실행하는 방식으로 씁니다.
// app.js의 h, $, api, post, store를 씁니다.
const TM = { mode: null, project: null, conn: null, tab: 1, tabs: [1], term: null, fit: null, es: null, inQ: "", inTimer: null, sizeTimer: null };
const tabQ = () => `?tab=${TM.tab}`;

function termOpen(open) {
  $("#term").hidden = !open;
  $("#tb-term").classList.toggle("on", open);
  store("makerhub.term.open", open ? "1" : "0");
  if (open) termEnsure();
  else termDisconnect();
}
$("#tb-term").addEventListener("click", () => termOpen($("#term").hidden));
$("#term-close").addEventListener("click", () => termOpen(false));
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && (e.key === "`" || e.code === "Backquote") && !$("#workbench").hidden) {
    e.preventDefault();
    termOpen($("#term").hidden);
  }
});

async function termEnsure() {
  if ($("#workbench").hidden || !P.data?.current || $("#term").hidden || MH.hidden) return;
  if (!TM.mode) {
    const info = await api("/api/pty/info").catch(() => ({ available: false }));
    TM.mode = info.available && window.Terminal ? "pty" : "line";
    $("#term").classList.toggle("pty", TM.mode === "pty");
    if (TM.mode === "pty") ptyInit();
  }
  if (TM.mode === "pty") ptyConnect();
  else lineEnsure();
}

// 다른 화면(에이전트 로그인 안내 등)이 명령 한 줄을 터미널 창에서 실행합니다. 사용자가 친 것처럼 화면에 보입니다.
async function termRun(cmd) {
  termOpen(true);
  await termEnsure();
  if (TM.mode === "pty") {
    // 지금 탭에서 프로그램(개발 서버 등)이 돌고 있으면 허브가 빈 터미널(없으면 새 터미널)에서 실행하고 그 탭을 알려 줍니다.
    const r = await post("/api/pty/run", { data: cmd + "\r", tab: TM.tab });
    TM.tabs = r.tabs;
    TM.busy = r.busy ?? [];
    if (r.tab !== TM.tab) ptySwitch(r.tab);
    else drawTabs();
    TM.term?.focus();
  } else await lineRun(cmd);
}

// 터미널 출력을 에이전트 입력칸에 붙입니다 (보내기는 사람이 누름). 고른 글이 있으면 그것만, 없으면 마지막 80줄.
function termText() {
  if (TM.mode === "pty" && TM.term) {
    if (TM.term.hasSelection()) return TM.term.getSelection();
    const b = TM.term.buffer.active;
    const lines = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    return lines.slice(-80).join("\n");
  }
  const sel = String(window.getSelection?.() ?? "");
  if (sel && $("#term-out").contains(window.getSelection().anchorNode)) return sel;
  return [...$("#term-out").children].slice(-80).map((d) => d.textContent).join("\n");
}
$("#term-to-agent").addEventListener("click", () => {
  const text = termText().trim();
  if (!text) return;
  agentOpen(true);
  const box = $("#ag-input");
  const block = `터미널 출력입니다:\n\`\`\`\n${text.slice(-12000)}\n\`\`\`\n`;
  box.value = box.value.trim() ? `${box.value.trim()}\n\n${block}` : block;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
});

// ---------- 진짜 터미널 ----------
function ptyInit() {
  const css = getComputedStyle(document.documentElement);
  TM.term = new window.Terminal({
    cursorBlink: true,
    fontFamily: css.getPropertyValue("--mono").trim() || "Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.15,
    scrollback: 5000,
    allowProposedApi: false,
    theme: { background: "#141414", foreground: "#cccccc", cursor: "#cccccc", selectionBackground: "#3a4a66" },
  });
  TM.fit = new window.FitAddon.FitAddon();
  TM.term.loadAddon(TM.fit);
  TM.term.open($("#term-xterm"));
  // 허브 단축키는 터미널이 먹지 않게 넘깁니다. Ctrl+C는 고른 글이 있으면 복사, 없으면 셸에 중단 신호.
  TM.term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    if (e.ctrlKey && e.code === "Backquote") return false;
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "c" && TM.term.hasSelection()) {
      navigator.clipboard?.writeText(TM.term.getSelection());
      TM.term.clearSelection();
      return false;
    }
    return true;
  });
  // 출력에 나온 http://localhost:포트 주소는 눌러서 MakerHub 안에서 엽니다 (Cursor처럼).
  TM.term.registerLinkProvider({
    provideLinks(y, cb) {
      const line = TM.term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
      const links = [...line.matchAll(LOCAL_URL_RE)].map((m) => ({
        range: { start: { x: m.index + 1, y }, end: { x: m.index + m[0].length, y } },
        text: m[0],
        decorations: { underline: true, pointerCursor: true },
        activate: () => openBrowserView(m[0]),
      }));
      cb(links.length ? links : undefined);
    },
  });
  TM.term.onData((d) => {
    TM.inQ += d;
    if (!TM.inTimer) TM.inTimer = setTimeout(ptyFlush, 8);
  });
  new ResizeObserver(() => ptyFitSoon()).observe($("#term-xterm"));
}

// 키 입력은 순서대로 한 번에 하나씩 보냅니다 (동시에 보내면 순서가 바뀌거나 빠질 수 있음). 실패하면 한 번 더 보냅니다.
async function ptyFlush() {
  TM.inTimer = null;
  if (TM.sendingKeys) return; // 보내는 중이면 끝난 뒤 이어서 보냄
  TM.sendingKeys = true;
  try {
    while (TM.inQ) {
      const data = TM.inQ;
      TM.inQ = "";
      const tab = TM.tab;
      try {
        await post(`/api/pty/input?tab=${tab}`, { data });
      } catch {
        await new Promise((r) => setTimeout(r, 300));
        await post(`/api/pty/input?tab=${tab}`, { data }).catch(() => {});
      }
    }
  } finally {
    TM.sendingKeys = false;
  }
  // 휴대폰이 같은 터미널을 자기 폭으로 바꿨을 수 있으니, PC에서 칠 때 가끔 PC 폭을 다시 알려 줍니다.
  if (Date.now() - (TM.sizeSent ?? 0) > 3000) ptyFitSoon();
}

function ptyFitSoon() {
  clearTimeout(TM.sizeTimer);
  TM.sizeTimer = setTimeout(() => {
    if ($("#term").hidden || !TM.fit) return;
    try {
      TM.fit.fit();
      TM.sizeSent = Date.now();
      post(`/api/pty/resize${tabQ()}`, { cols: TM.term.cols, rows: TM.term.rows }).catch(() => {});
    } catch {}
  }, 60);
}

// 터미널 탭: 프로젝트마다 여러 개. 화면(xterm)은 하나이고, 탭을 바꾸면 그 터미널의 지난 화면을 다시 받아 그립니다.
// 보지 않는 탭도 허브에서 계속 돌아갑니다.
async function ptyTabs() {
  try {
    const r = await api("/api/pty/tabs");
    TM.tabs = r.tabs;
    TM.max = r.max;
    TM.agentTabs = r.agentTabs ?? [];
    TM.busy = r.busy ?? [];
  } catch {
    return;
  }
  if (!TM.tabs.includes(TM.tab)) TM.tab = TM.tabs[0];
  drawTabs();
}

function drawTabs() {
  const box = $("#term-tabs");
  if (TM.mode !== "pty") return box.replaceChildren();
  box.replaceChildren(
    ...TM.tabs.map((n, i) =>
      h(
        "span",
        {
          class: `term-tab${n === TM.tab ? " on" : ""}${TM.agentTabs?.includes(n) ? " agent" : ""}${TM.busy?.includes(n) ? " busy" : ""}`,
          title: (TM.agentTabs?.includes(n) ? `터미널 ${i + 1}: 에이전트가 승인받은 명령을 실행하는 곳` : `PowerShell ${i + 1}`) + (TM.busy?.includes(n) ? " · 프로그램 실행 중 ([터미널에서 실행]은 다른 터미널에서 실행됨)" : ""),
        },
        h("button", { class: "term-tab-name", onclick: () => ptySwitch(n) }, TM.agentTabs?.includes(n) ? `${i + 1} · 에이전트` : `PowerShell ${i + 1}`),
        h("button", { class: "term-tab-x", title: "이 터미널 닫기 (실행 중인 프로그램도 꺼짐)", onclick: () => ptyClose(n) }, "×"),
      ),
    ),
    TM.tabs.length < (TM.max ?? 8) ? h("button", { class: "term-tab-add", title: "새 터미널", onclick: ptyNew }, "+") : null,
  );
}

// 에이전트 창의 [터미널 보기]: 터미널을 열고 그 탭으로 갑니다.
async function termShowTab(n) {
  termOpen(true);
  await termEnsure();
  if (TM.mode !== "pty") return;
  await ptyTabs();
  if (TM.tabs.includes(n)) ptySwitch(n);
}

function ptySwitch(n) {
  if (n === TM.tab) return TM.term?.focus();
  TM.tab = n;
  drawTabs();
  ptyConnect();
}

async function ptyNew() {
  try {
    const r = await post("/api/pty/new");
    TM.tabs = r.tabs;
    ptySwitch(r.tab);
  } catch (e) {
    alertErr(e);
  }
}

async function ptyClose(n) {
  try {
    const r = await post(`/api/pty/close?tab=${n}`);
    TM.tabs = r.tabs;
    if (!TM.tabs.includes(TM.tab)) {
      TM.tab = TM.tabs.at(-1);
      TM.conn = null;
    }
    drawTabs();
    ptyConnect();
  } catch (e) {
    alertErr(e);
  }
}

function ptyConnect() {
  const dir = P.data.current.dir;
  const conn = `${dir}|${TM.tab}`;
  if (TM.es && TM.conn === conn) return;
  termDisconnect();
  if (TM.project !== dir) {
    TM.project = dir;
    TM.tab = 1;
    TM.tabs = [1];
    ptyTabs().then(() => TM.conn !== `${dir}|${TM.tab}` && ptyConnect());
  }
  TM.conn = `${dir}|${TM.tab}`;
  drawTabs();
  TM.term.reset();
  TM.es = new EventSource(`/api/pty/stream${tabQ()}`);
  TM.es.addEventListener("data", (e) => TM.term.write(JSON.parse(e.data)));
  TM.es.addEventListener("reset", () => TM.term.reset());
  TM.es.onerror = () => {
    // 허브가 다시 켜지면 브라우저가 알아서 다시 붙습니다. 그때 화면을 처음부터 다시 받습니다.
    TM.term.reset();
  };
  ptyFitSoon();
  if (!TM.keepFocus) setTimeout(() => TM.term.focus(), 50);
  TM.keepFocus = false;
}

function termDisconnect() {
  if (TM.es) {
    TM.es.close();
    TM.es = null;
  }
}

$("#term-close-idle").addEventListener("click", async () => {
  if (TM.mode !== "pty") return;
  try {
    const r = await post("/api/pty/close-idle");
    TM.tabs = r.tabs;
    TM.busy = r.busy;
    if (!TM.tabs.includes(TM.tab)) {
      TM.tab = TM.tabs[0];
      TM.conn = null;
    }
    drawTabs();
    ptyConnect();
    if (!r.closed) alertErr(new Error("닫을 쉬는 터미널이 없습니다. 남은 터미널은 첫 터미널이거나 프로그램이 실행 중입니다."));
  } catch (e) {
    alertErr(e);
  }
});
$("#term-restart").addEventListener("click", async () => {
  if (TM.mode === "pty") {
    await post(`/api/pty/restart${tabQ()}`).catch(alertErr);
    TM.term?.focus();
  } else {
    await post("/api/term/restart").catch(alertErr);
    linePoll();
  }
});
$("#term-clear").addEventListener("click", () => {
  if (TM.mode === "pty") {
    TM.term.clear();
    TM.term.focus();
  } else lineClear();
});

// 프로젝트가 바뀌면 그 프로젝트의 터미널에 다시 붙습니다.
setInterval(() => {
  if ($("#term").hidden || $("#workbench").hidden || !P.data?.current || MH.hidden) return;
  if (TM.mode === "pty" && TM.project !== P.data.current.dir) ptyConnect();
}, 1000);

// ---------- 한 줄씩 실행 (진짜 터미널을 못 켤 때) ----------
const T = { after: 0, project: null, running: false, cwd: "", history: [], hIndex: -1, timer: null };
try {
  T.history = JSON.parse(store("makerhub.term.history") ?? "[]");
} catch {}

function lineEnsure() {
  linePoll();
  setTimeout(() => $("#term-input").focus());
}

function termLine(cls, text) {
  const out = $("#term-out");
  const stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 30;
  out.append(h("div", { class: cls }, text));
  while (out.childElementCount > 3000) out.firstElementChild.remove();
  if (stick) out.scrollTop = out.scrollHeight;
}

function lineRender(ev) {
  if (ev.kind === "cmd") {
    const lines = ev.text.split("\n");
    termLine("t-cmd", `PS ${ev.cwd}> ${lines[0]}`);
    for (const l of lines.slice(1)) termLine("t-cmd", `>> ${l}`);
  } else if (ev.kind === "out") termLine("t-out", ev.text);
  else if (ev.kind === "err") termLine("t-err", ev.text);
  else if (ev.kind === "info") termLine("t-info", ev.text);
  else if (ev.kind === "end" && ev.code != null && ev.code !== 0) termLine("t-info", `(종료 코드 ${ev.code})`);
}

async function linePoll() {
  clearTimeout(T.timer);
  T.timer = null;
  if (TM.mode !== "line" || MH.hidden || $("#workbench").hidden || !P.data?.current || $("#term").hidden) return;
  if (T.project !== P.data.current.dir) {
    T.project = P.data.current.dir;
    T.after = 0;
    $("#term-out").replaceChildren();
  }
  try {
    const s = await api(`/api/term/state?after=${T.after}`);
    for (const ev of s.events) {
      lineRender(ev);
      T.after = ev.seq;
    }
    T.running = s.running;
    T.cwd = s.cwd;
    $("#term-cwd").textContent = T.cwd;
    $("#term-prompt").textContent = `PS ${T.cwd}>`;
    if (!$("#term-out").childElementCount) termLine("t-info", "간단한 터미널입니다. 입력을 기다리는 명령과 전체 화면 프로그램은 쓸 수 없습니다.");
  } catch {}
  T.timer = setTimeout(linePoll, T.running ? 300 : 1500);
}

async function lineRun(cmd) {
  try {
    await post("/api/term/run", { cmd });
    if (T.history.at(-1) !== cmd) T.history.push(cmd);
    if (T.history.length > 200) T.history.splice(0, T.history.length - 200);
    store("makerhub.term.history", JSON.stringify(T.history));
    T.hIndex = -1;
    T.running = true;
    linePoll();
  } catch (e) {
    termLine("t-err", e.message);
  }
}

async function lineClear() {
  await post("/api/term/clear").catch(() => {});
  $("#term-out").replaceChildren();
}

const tIn = $("#term-input");
tIn.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    const cmd = tIn.value;
    if (!cmd.trim()) return;
    tIn.value = "";
    lineRun(cmd);
  } else if (e.key === "ArrowUp" && !tIn.value.includes("\n")) {
    if (!T.history.length) return;
    e.preventDefault();
    T.hIndex = T.hIndex < 0 ? T.history.length - 1 : Math.max(0, T.hIndex - 1);
    tIn.value = T.history[T.hIndex];
  } else if (e.key === "ArrowDown" && !tIn.value.includes("\n")) {
    if (T.hIndex < 0) return;
    e.preventDefault();
    T.hIndex += 1;
    if (T.hIndex >= T.history.length) {
      T.hIndex = -1;
      tIn.value = "";
    } else tIn.value = T.history[T.hIndex];
  }
});

termOpen(store("makerhub.term.open") === "1");
setInterval(() => {
  if (TM.mode === "line" && !T.timer) linePoll();
}, 3000);

// PC 창으로 돌아오면 PC 폭으로 다시 맞춥니다 (휴대폰에서 같은 터미널을 봤을 때).
window.addEventListener("focus", () => TM.mode === "pty" && !$("#term").hidden && ptyFitSoon());
