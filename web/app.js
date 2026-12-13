// MakerHub 화면 공통 + 도구 보기. 1초마다 /api/tools를 읽어 사이드바 목록과 도구 정보를 맞춥니다.
// 프로젝트·탐색기 쪽은 project.js에 있습니다.
const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : String(kid));
  return el;
};

const STATE_TEXT = {
  stopped: "꺼짐",
  installing: "설치 중",
  starting: "켜는 중",
  running: "켜짐",
  stopping: "끄는 중",
  crashed: "다시 켜는 중",
  external: "켜짐 (허브 밖)",
  conflict: "포트 충돌",
  error: "문제 있음",
};
const READY = new Set(["running", "external"]);
const BUSY = new Set(["installing", "starting", "stopping", "crashed"]);

let tools = [];
const cards = new Map(); // id → 도구 정보 패널
const views = new Map(); // id → 도구 화면(웹 도구 iframe)
const logState = new Map(); // id → {after, lines[]}
const UI = { activity: "explorer", tool: null, screen: null }; // 지금 보는 것

function store(k, v) {
  try {
    if (v === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, v);
  } catch {
    return null;
  }
}

// 다른 프로젝트 탭을 보는 동안(hidden)에는 허브에 묻지 않습니다. 탭 막대(shell.js)가 mhActive를 부릅니다.
const MH = { hidden: false };
window.mhActive = (on) => {
  const back = on && MH.hidden;
  MH.hidden = !on;
  if (!on) termDisconnect();
  else if (back) {
    refresh();
    agentPoll();
    TM.keepFocus = !$("#term").hidden; // 쓰던 입력칸을 터미널이 뺏지 않게
    termEnsure();
  }
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "content-type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}
const post = (path, body = {}) => api(path, { method: "POST", body });

// ---------- 아이콘 막대: 탐색기 / 도구 ----------
function setActivity(act) {
  UI.activity = act;
  store("makerhub.activity", act);
  for (const b of document.querySelectorAll(".activity button")) b.classList.toggle("on", b.dataset.act === act);
  $("#side-explorer").hidden = act !== "explorer";
  $("#side-tools").hidden = act !== "tools";
  $("#main-explorer").hidden = act !== "explorer";
  $("#main-tools").hidden = act !== "tools";
  // 미리보기를 보던 중이면 닫습니다. 숨기기만 하면 게임 소리 등이 계속 나므로 페이지도 내립니다.
  // (터미널에서 실행한 서버는 계속 돎. 주소를 다시 누르면 다시 열림)
  $("#main-preview").hidden = true;
  const pv = $("#pv-frame");
  if (pv?.getAttribute("src") && pv.getAttribute("src") !== "about:blank") pv.src = "about:blank";
  if (act === "tools") renderToolMain();
}
for (const b of document.querySelectorAll(".activity button")) b.addEventListener("click", () => setActivity(b.dataset.act));

// ---------- 사이드바: 도구 목록 ----------
function renderToolList() {
  const list = $("#tool-list");
  list.replaceChildren(
    ...tools.map((t) =>
      h(
        "div",
        { class: `t-row${UI.tool === t.id ? " sel" : ""}`, title: t.summary, onclick: () => selectTool(t.id) },
        h("span", { class: `dot ${t.state}` }),
        h("span", { class: "t-name" }, t.name),
        h("span", { class: "t-state" }, STATE_TEXT[t.state] ?? t.state),
      ),
    ),
  );
  if (!tools.length) list.replaceChildren(h("p", { class: "side-empty" }, "붙인 도구가 없습니다. 위 + 로 붙입니다."));
}

function selectTool(id) {
  UI.tool = id;
  UI.screen = null;
  store("makerhub.tool", id);
  renderToolList();
  renderToolMain();
}

// 본문: 고른 도구의 정보, 또는 그 도구의 화면(웹 도구)
function renderToolMain() {
  const t = tools.find((x) => x.id === UI.tool) ?? tools[0];
  if (t && UI.tool !== t.id) UI.tool = t.id;
  for (const [id, c] of cards) c.root.hidden = UI.screen !== null || id !== UI.tool;
  $("#views").hidden = UI.screen === null;
  for (const [id, v] of views) v.root.hidden = id !== UI.screen;
  if (!t && !$("#tool-cards .empty")) $("#tool-cards").append(h("div", { class: "empty" }, h("p", {}, "붙인 도구가 없습니다."), h("p", { class: "msg" }, "왼쪽 도구 목록 위의 + 를 눌러 플러그인 관리에서 붙입니다.")));
  if (t) $("#tool-cards .empty")?.remove();
}

function openToolScreen(id) {
  setActivity("tools");
  UI.tool = id;
  UI.screen = id;
  ensureView(id);
  renderToolList();
  renderToolMain();
}
function closeToolScreen() {
  UI.screen = null;
  renderToolMain();
}

// ---------- 도구 화면 (웹 도구의 자기 화면) ----------
function ensureView(id) {
  if (views.has(id)) return views.get(id);
  const t = tools.find((x) => x.id === id);
  const status = h("span", { class: "grow" });
  const dot = h("span", { class: "dot" });
  const back = h("button", { class: "ghost", onclick: closeToolScreen }, "← 정보");
  const logBtn = h("button", { onclick: () => logs.toggleAttribute("hidden") }, "기록");
  const newWin = h("button", { onclick: () => t.ui && window.open(t.ui, "_blank") }, "새 창");
  const reload = h("button", { onclick: () => v.frame && (v.frame.src = t.ui) }, "새로고침");
  const power = h("button", {}, "");
  const body = h("div", { class: "tool-body" });
  const wait = h("div", { class: "wait" });
  const logs = h("pre", { class: "logs", hidden: true });
  body.append(wait, logs);
  const root = h("section", { class: "tool-screen" }, h("div", { class: "tool-bar" }, back, dot, h("b", {}, t.name), status, reload, newWin, logBtn, power), body);
  $("#views").append(root);
  const v = { root, status, dot, power, body, wait, logs, frame: null, newWin, reload };
  views.set(id, v);
  updateView(t);
  return v;
}

function updateView(t) {
  const v = views.get(t.id);
  if (!v) return;
  v.dot.className = `dot ${t.state}`;
  v.status.textContent = `${STATE_TEXT[t.state] ?? t.state}${t.message ? " · " + t.message : ""}`;
  setPower(v.power, t);
  const ready = READY.has(t.state) && t.ui;
  v.newWin.disabled = v.reload.disabled = !ready;
  if (ready && !v.frame) {
    v.frame = h("iframe", { src: t.ui, title: t.name, allow: "clipboard-read; clipboard-write; fullscreen" });
    v.body.prepend(v.frame);
    v.wait.hidden = true;
  } else if (!ready && v.frame) {
    v.frame.remove();
    v.frame = null;
  }
  if (!ready) {
    v.wait.hidden = false;
    v.wait.replaceChildren(
      h("p", {}, BUSY.has(t.state) ? `${STATE_TEXT[t.state]}입니다. 준비되면 이 자리에 화면이 뜹니다.` : `${t.name}이(가) ${STATE_TEXT[t.state]} 상태입니다.`),
      t.message ? h("p", { class: `msg ${t.state === "error" || t.state === "conflict" ? "bad" : ""}` }, t.message) : null,
    );
    if (t.state === "error" || t.state === "conflict") v.logs.hidden = false;
  }
}

function setPower(btn, t) {
  btn.disabled = BUSY.has(t.state) || t.state === "external";
  btn.className = t.owned || BUSY.has(t.state) ? "" : "primary";
  btn.textContent = t.state === "external" ? "끄기 (켠 곳에서)" : t.owned || t.state === "stopping" ? "끄기" : "켜기";
  btn.onclick = () => (t.owned ? stop(t.id) : start(t.id));
}

// ---------- 도구 정보 패널 ----------
function ensureCard(t) {
  if (cards.has(t.id)) return cards.get(t.id);
  const dot = h("span", { class: "dot" });
  const state = h("span", { class: "state" });
  const msg = h("p", { class: "msg" });
  const power = h("button", {}, "");
  const openBtn = h("button", { onclick: () => openToolScreen(t.id) }, "화면 열기");
  const installBtn = h("button", { onclick: () => post(`/api/tools/${t.id}/install`).then(refresh).catch(alertErr) }, "다시 설치");
  const restartBtn = h("button", { onclick: () => post(`/api/tools/${t.id}/restart`).then(refresh).catch(alertErr) }, "다시 켜기");
  const logs = h("pre", { class: "logs" });
  const toolsBox = h("div", { class: "mcp-tools" });

  const envBox = h("div");
  const envMsg = h("p", { class: "msg" });
  for (const e of t.env) {
    const input = h("input", { type: e.secret ? "password" : "text", autocomplete: "off", placeholder: "비어 있음" });
    const save = h("button", {}, "저장");
    const row = h("div", { class: "env-row" }, h("label", {}, e.label), input, save, e.note ? h("span", { class: "note" }, `${e.name} · ${e.note}`) : null);
    save.onclick = async () => {
      try {
        const r = await post(`/api/tools/${t.id}/settings`, { env: { [e.name]: input.value } });
        input.value = "";
        envMsg.textContent = r.restartNeeded ? "저장했습니다. 켜져 있는 도구에는 다시 켜야 들어갑니다." : "저장했습니다.";
        refresh();
      } catch (err) {
        alertErr(err);
      }
    };
    row.dataset.env = e.name;
    envBox.append(row);
  }

  const paidCount = t.kind === "mcp" ? Object.values(t.actions ?? {}).filter((a) => a.paid).length : t.paid.length;
  const root = h(
    "article",
    { class: "tool-card", hidden: true },
    h("div", { class: "tc-head" }, h("h1", {}, dot, t.name, state), h("div", { class: "actions" }, power, t.ui ? openBtn : null, restartBtn, t.install.command ? installBtn : null)),
    h("p", { class: "summary" }, t.summary),
    h(
      "div",
      { class: "meta" },
      t.kind === "mcp" ? h("span", {}, t.external ? "MCP 서버 (외부)" : "MCP 플러그인") : t.kind === "app" ? h("span", {}, "PC 프로그램 (외부)") : h("span", {}, "웹 도구 · 포트 ", h("b", {}, t.ports.join(", "))),
      t.files.inputs.length ? h("span", {}, "입력 ", h("b", {}, t.files.inputs.join(" "))) : null,
      t.files.outputs.length ? h("span", {}, "출력 ", h("b", {}, t.files.outputs.join(" "))) : null,
      h("span", {}, "유료 ", h("b", {}, paidCount ? `${paidCount}개` : "없음")),
    ),
    msg,
    t.kind === "mcp" ? h("details", { open: true }, h("summary", {}, "도구"), toolsBox) : null,
    t.env.length ? h("details", {}, h("summary", {}, "키 설정 (이 PC에만 저장)"), envBox, envMsg) : null,
    t.paid.length
      ? h("details", {}, h("summary", {}, "유료 호출"), h("ul", { class: "paid" }, t.paid.map((p) => h("li", {}, h("code", {}, `${p.method} ${p.path}`), " ", p.note))))
      : null,
    h(
      "details",
      {},
      h("summary", {}, "폴더와 명령"),
      h("div", { class: "meta" }, h("span", {}, "폴더 ", h("code", {}, t.dir))),
      h("div", { class: "meta" }, h("span", {}, "설치 ", h("code", {}, t.install.command ?? "없음")), h("span", {}, "실행 ", h("code", {}, t.run.command))),
    ),
    h("details", { class: "log-details" }, h("summary", {}, "기록"), logs),
  );
  $("#tool-cards").append(root);
  const c = { root, dot, state, msg, power, openBtn, installBtn, restartBtn, logs, envBox, toolsBox, toolsKey: "" };
  cards.set(t.id, c);
  return c;
}

function updateCard(t) {
  const c = ensureCard(t);
  c.dot.className = `dot ${t.state}`;
  c.state.textContent = STATE_TEXT[t.state] ?? t.state;
  c.msg.textContent = t.message;
  c.msg.className = `msg ${t.state === "error" || t.state === "conflict" ? "bad" : t.state === "external" ? "warn" : ""}`;
  setPower(c.power, t);
  c.restartBtn.disabled = !t.owned || BUSY.has(t.state);
  c.installBtn.disabled = t.owned || BUSY.has(t.state) || t.state === "external" || !t.install.command;
  if (t.kind === "mcp") renderMcpTools(c, t);
  for (const e of t.env) {
    const input = c.envBox.querySelector(`[data-env="${e.name}"] input`);
    if (input) input.placeholder = e.set ? "저장됨 (바꾸려면 새 값)" : "비어 있음";
  }
}

// MCP 플러그인의 도구 목록. [열기]를 누르면 입력 칸이 펼쳐지고, 원하는 값으로 실행해 결과를 바로 봅니다 (web/m/toolform.js).
function renderMcpTools(c, t) {
  const key = `${t.state}|${(t.tools ?? []).map((x) => x.name).join(",")}`;
  if (key === c.toolsKey) return;
  c.toolsKey = key;
  if (!t.tools?.length) {
    c.toolsBox.replaceChildren(h("p", { class: "msg" }, t.state === "running" ? "도구가 없습니다." : "켜면 도구 목록이 나옵니다."));
    return;
  }
  c.toolsBox.replaceChildren(
    ...t.tools.map((tool) => {
      const a = t.actions?.[tool.name] ?? {};
      const slot = h("div", { class: "mcp-run", hidden: true });
      const open = h("button", {}, "열기");
      open.onclick = () => {
        if (!slot.firstChild && window.ToolForm) slot.append(window.ToolForm.runPanel({ plugin: t, tool, onImport: importFromJob }));
        slot.hidden = !slot.hidden;
        open.textContent = slot.hidden ? "열기" : "닫기";
      };
      return h(
        "div",
        { class: "mcp-tool" },
        h("div", { class: "row" }, h("code", {}, tool.name), h("span", { class: a.paid ? "tag paid" : "tag" }, a.paid ? "유료" : "무료"), tool.title !== tool.name ? h("span", { class: "msg" }, tool.title) : null, open),
        tool.description ? h("p", { class: "msg" }, tool.description) : null,
        slot,
      );
    }),
  );
}

// 작업 결과를 프로젝트로: 프로젝트의 "도구 결과 가져오기" 화면을 엽니다.
function importFromJob() {
  if (!P.data?.current || ["plugin", "folder"].includes(P.data.current.config?.kind)) return alert("에셋으로 가져오기는 '게임 프로젝트 틀로 만들기'로 만든 프로젝트에서 됩니다. 결과 파일은 위 목록에서 눌러 내려받을 수 있습니다.");
  setActivity("explorer");
  X.selected = null;
  X.overview = true;
  renderViewer();
}

// ---------- 동작 ----------
function alertErr(e) {
  alert(e.message ?? String(e));
}
async function start(id) {
  try {
    await post(`/api/tools/${id}/start`);
    if (tools.find((t) => t.id === id)?.ui) openToolScreen(id); // 화면이 있는 도구만 화면을 엽니다
    refresh();
  } catch (e) {
    alertErr(e);
  }
}
async function stop(id) {
  try {
    await post(`/api/tools/${id}/stop`);
    refresh();
  } catch (e) {
    alertErr(e);
  }
}

async function pullLogs(t) {
  const s = logState.get(t.id) ?? { after: 0, lines: [] };
  logState.set(t.id, s);
  const { logs } = await api(`/api/tools/${t.id}/logs?after=${s.after}`);
  if (!logs.length) return;
  s.after = logs.at(-1).seq;
  s.lines.push(...logs);
  if (s.lines.length > 400) s.lines.splice(0, s.lines.length - 400);
  const render = (pre) => {
    const stick = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
    pre.replaceChildren(...s.lines.map((l) => h("div", { class: l.src === "err" ? "err" : l.src === "hub" ? "hub" : "" }, l.line)));
    if (stick) pre.scrollTop = pre.scrollHeight;
  };
  render(cards.get(t.id).logs);
  const v = views.get(t.id);
  if (v) render(v.logs);
}

let refreshing = false;
async function refresh() {
  if (refreshing || MH.hidden) return;
  refreshing = true;
  try {
    const data = await api("/api/tools");
    tools = data.tools;
    $("#load-errors").replaceChildren(...data.loadErrors.map((e) => h("p", { class: "load-error", title: e.error }, `${e.dir}: ${e.error}`)));
    for (const t of tools) {
      updateCard(t);
      if (views.has(t.id)) updateView(t);
      pullLogs(t).catch(() => {});
    }
    for (const [id, v] of views)
      if (!tools.some((t) => t.id === id)) {
        v.root.remove();
        views.delete(id);
      }
    renderToolList();
    if (UI.activity === "tools") renderToolMain();
    const on = tools.filter((t) => READY.has(t.state)).length;
    $("#sb-right").textContent = `도구 ${on}/${tools.length} 켜짐`;
  } catch {
    $("#sb-right").textContent = "허브에 연결하지 못했습니다";
  } finally {
    refreshing = false;
  }
}

// Windows 폴더 고르기 창을 허브가 띄웁니다. 고른 경로(취소하면 null)를 돌려줍니다.
// 창을 띄우지 못하는 환경이면 경로를 직접 묻습니다.
async function browseFolder(title, start) {
  try {
    const r = await post("/api/pick-folder", { title, start: start ?? "" });
    return r.path ?? null;
  } catch (e) {
    const typed = prompt(`${e.message}\n\n경로를 직접 넣어 주세요.`, start ?? "");
    return typed?.trim() || null;
  }
}

$("#add-browse").addEventListener("click", () => openPlugins());

UI.tool = store("makerhub.tool") || null;
setActivity(store("makerhub.activity") === "tools" ? "tools" : "explorer");
refresh();
setInterval(refresh, 1000);
