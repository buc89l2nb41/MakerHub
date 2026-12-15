// MakerHub 휴대폰 화면. 허브의 휴대폰 입구(Tailscale 주소)로만 열립니다.
// PC의 [휴대폰] 창에서 체크한 Tailscale 기기만 들어옵니다 (쿠키·QR 없음).
const $ = (s, el = document) => el.querySelector(s);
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
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "content-type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { status: res.status, code: data.code, device: data.device });
  return data;
}
const post = (p, b = {}) => api(p, { method: "POST", body: b });

// 개인정보 보호가 강한 브라우저(DuckDuckGo 등)는 저장소 접근을 막아 오류를 낼 수 있어 감쌉니다.
const store = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};
const M = { draft: "", refs: [], view: "home", tab: "agent", project: null, after: 0, timer: null, engine: store.get("mh.engine") || "claude", dir: "", file: null, cur: null };
const main = $("#m-main");

function setNet(ok) {
  $("#m-net").className = `m-net${ok ? "" : " off"}`;
  $("#m-net").title = ok ? "연결됨" : "연결이 끊겼습니다. 다시 붙는 중…";
}

function title(t, back) {
  $("#m-title").textContent = t;
  $("#m-back").hidden = !back;
}
$("#m-back").onclick = () => {
  if (M.view === "project" && M.tab === "tools" && M.toolId) {
    M.toolId = null;
    return renderTools();
  }
  if (M.view === "project" && M.tab === "files" && M.file) {
    M.file = null;
    return renderFiles();
  }
  if (M.view === "project" && M.tab === "files" && M.dir) {
    M.dir = M.dir.split("/").slice(0, -1).join("/");
    return renderFiles();
  }
  showHome();
};

// ---------- 허락되지 않은 기기 ----------
function showNotAllowed(e) {
  mbShow(false);
  title("MakerHub", false);
  $("#m-tabs").hidden = true;
  const again = h("button", { class: "primary", onclick: () => start() }, "다시 확인");
  put(
    main,
    h(
      "div",
      { class: "m-center" },
      h("h1", {}, "아직 허락되지 않은 기기입니다"),
      h("p", { class: "msg" }, e.device ? `PC의 MakerHub [휴대폰] 창에서 [QR로 연결]을 눌러 이 휴대폰으로 찍거나, 목록의 '${e.device}'에 체크한 뒤 [다시 확인]을 눌러 주세요.` : e.message),
      again,
    ),
  );
}

// ---------- 처음: 프로젝트 목록 ----------
async function showHome() {
  M.view = "home";
  $("#m-other").hidden = true;
  clearTimeout(M.timer);
  mbShow(false);
  title("프로젝트", false);
  $("#m-tabs").hidden = true;
  put(main, h("p", { class: "msg" }, "불러오는 중…"));
  try {
    const [d, { tabs }] = await Promise.all([api("/api/projects"), api("/api/projects/tabs")]);
    if (M.view !== "home") return;
    setNet(true);
    const items = d.recent.filter((r) => !tabs.some((t) => sameDir(t.dir, r.dir)));
    put(
      main,
      tabs.length ? h("div", { class: "m-head" }, "열린 프로젝트") : null,
      tabs.length
        ? h(
            "div",
            { class: "m-list" },
            tabs.map((t) =>
              h(
                "button",
                { class: "m-item", onclick: () => openProject(t.dir) },
                h("span", { class: "t" }, h("b", {}, t.name), h("small", {}, t.dir)),
                t.pending ? h("span", { class: "m-ask" }, "승인 필요") : t.running ? h("span", { class: "msg" }, "일하는 중") : null,
              ),
            ),
          )
        : null,
      items.length || !tabs.length ? h("div", { class: "m-head" }, "최근 프로젝트") : null,
      items.length
        ? h(
            "div",
            { class: "m-list" },
            items.map((r) =>
              h(
                "button",
                { class: "m-item", onclick: () => openProject(r.dir) },
                h("span", { class: "t" }, h("b", {}, r.name ?? "(이름 없음)"), h("small", {}, r.dir)),
              ),
            ),
          )
        : tabs.length
          ? null
          : h("p", { class: "msg" }, "PC에서 먼저 프로젝트를 만들거나 열어 주세요."),
    );
  } catch (e) {
    handleErr(e);
  }
}

const sameDir = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// 이 휴대폰이 보는 프로젝트를 정합니다. PC가 다른 탭을 봐도 바뀌지 않습니다. 쓰던 글은 프로젝트마다 따로 둡니다.
function setProject(cur) {
  M.drafts ??= {};
  if (M.cur) M.drafts[M.cur.dir] = M.draft;
  M.draft = M.drafts[cur.dir] ?? "";
  M.cur = cur;
  PJ.dir = cur.dir;
  store.set("mh.project", cur.dir);
}

// 다른 프로젝트의 에이전트가 승인을 기다리면 위에 알립니다.
async function checkOthers() {
  const b = $("#m-other");
  if (M.view !== "project" || !M.cur || document.hidden) return (b.hidden = true);
  try {
    const { tabs } = await api("/api/projects/tabs");
    const ask = tabs.filter((t) => t.pending && !sameDir(t.dir, M.cur.dir));
    b.hidden = !ask.length || M.view !== "project";
    b.textContent = ask.length === 1 ? `${ask[0].name} 승인 필요` : `프로젝트 ${ask.length}개 승인 필요`;
    b.onclick = () => (ask.length === 1 ? ((M.tab = "agent"), openProject(ask[0].dir)) : showHome());
  } catch {}
}
setInterval(checkOthers, 5000);

async function openProject(dir) {
  try {
    const r = await post("/api/projects/open", { dir });
    const d = await api(`/api/projects?project=${encodeURIComponent(r.dir)}`);
    setProject(d.current);
    $("#m-other").hidden = true;
    M.view = "project";
    M.after = 0;
    M.dir = "";
    M.file = null;
    showTab(M.tab);
  } catch (e) {
    handleErr(e);
  }
}

function showTab(tab) {
  M.tab = tab;
  clearTimeout(M.timer);
  if (tab !== "term" && typeof mtermStop === "function") mtermStop();
  mbShow(tab === "browser");
  $("#m-tabs").hidden = false;
  for (const b of document.querySelectorAll(".m-tabs button")) b.classList.toggle("on", b.dataset.tab === tab);
  title(M.cur?.config?.name ?? "프로젝트", true);
  if (tab === "agent") renderAgent();
  else if (tab === "files") renderFiles();
  else if (tab === "term") renderTerm();
  else if (tab === "browser") renderBrowser();
  else renderTools();
}
for (const b of document.querySelectorAll(".m-tabs button")) b.onclick = () => showTab(b.dataset.tab);

// ---------- 에이전트 ----------
let agentEls = null;
function renderAgent() {
  M.after = 0;
  const sel = h("select", {});
  const log = h("div", { class: "ag-log" });
  const box = h("textarea", { rows: 1, placeholder: "메시지 입력" });
  box.value = M.draft;
  box.addEventListener("input", () => (M.draft = box.value));
  // 참고 폴더: PC 폴더를 둘러보고 골라 다음에 보내는 메시지 하나에 붙입니다.
  const refsRow = h("div", { class: "ag-chips" });
  const drawRefs = () =>
    put(
      refsRow,
      ...M.refs.map((d) =>
        h(
          "span",
          { class: "ag-chip", title: d },
          "📁 " + (d.split(/[\\/]/).filter(Boolean).pop() ?? d),
          h(
            "button",
            {
              onclick: async () => {
                try {
                  M.refs = (await post("/api/agent/refs", { dir: d, on: false })).refs;
                  drawRefs();
                } catch (e) {
                  handleErr(e);
                }
              },
            },
            "×",
          ),
        ),
      ),
    );
  const folderBtn = h("button", { title: "PC 폴더를 참고 폴더로 붙이기", onclick: () => pickPcFolder("") }, "📁");
  const send = h("button", { class: "primary" }, "보내기");
  // 사진 붙이기: 고른 사진을 허브에 올리고, 보낼 때 에이전트에게 같이 넘깁니다.
  let attach = [];
  const chips = h("div", { class: "ag-chips" });
  const attachUrl = (name) => pj(`/api/agent/attach-file?name=${encodeURIComponent(name)}`);
  const drawChips = () => put(chips, ...attach.map((x, i) => h("span", { class: "ag-chip" }, x.image ? h("img", { src: attachUrl(x.name), alt: "" }) : x.label, h("button", { onclick: () => ((attach = attach.filter((_, j) => j !== i)), drawChips()) }, "×"))));
  const picker = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  picker.onchange = async () => {
    for (const f of picker.files) {
      try {
        const res = await fetch(`/api/agent/attach?name=${encodeURIComponent(f.name || "photo.jpg")}`, { method: "POST", body: f });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error ?? `HTTP ${res.status}`);
        attach.push(r);
      } catch (e) {
        log.append(h("div", { class: "ag-note bad" }, `${f.name}: ${e.message}`));
      }
    }
    picker.value = "";
    drawChips();
  };
  const photo = h("button", { title: "사진 붙이기", onclick: () => picker.click() }, "📎");
  const newBtn = h("button", {}, "새 대화");
  // 실행 방식 (PC와 같은 네 단계, 이 프로젝트만)
  const modeSel = h("select", { class: "ag-mode", title: "실행 방식" }, RUN_MODES.map(([id, name]) => h("option", { value: id }, `${MODE_DOT[id]} ${name}`)));
  modeSel.onchange = async () => {
    const mode = modeSel.value;
    const [, name, help] = RUN_MODES.find(([id]) => id === mode);
    try {
      if (mode !== "all" || confirm(`전부 실행으로 바꿀까요?

${help}`)) {
        agentEls.mode = (await post("/api/agent/mode", { mode })).mode;
        log.append(h("div", { class: "ag-note" }, `실행 방식: ${name}. ${help}`));
        log.scrollTop = log.scrollHeight;
      }
    } catch (e) {
      handleErr(e);
    }
    modeSel.blur();
    drawMode(agentEls.mode);
  };
  // 인터넷 사용 (이 프로젝트)
  const netBtn = h("button", { class: "ag-net", title: "인터넷 사용" }, "🌐 꺼짐");
  netBtn.onclick = async () => {
    try {
      const on = !agentEls.net;
      if (on && !confirm("이 프로젝트에서 인터넷 사용을 켤까요?\n\n에이전트가 확인용 Chrome으로 바깥 사이트를 열어 볼 수 있습니다. 매번 묻기에서는 처음 여는 사이트마다 묻고, 바깥 페이지를 본 뒤에는 명령을 자동으로 실행하지 않습니다.")) return;
      drawNet((await post("/api/agent/net", { net: on })).net);
    } catch (e) {
      handleErr(e);
    }
  };
  const model = h("select", { class: "m-model" });
  const convSel = h("select", { class: "m-model" });
  convSel.onchange = async () => {
    try {
      await post("/api/agent/switch", { id: convSel.value });
      renderAgent();
    } catch (e) {
      handleErr(e);
      loadPhoneConvs(convSel);
    }
  };
  sel.onchange = () => {
    M.engine = sel.value;
    store.set("mh.engine", M.engine);
    loadPhoneModels(model);
  };
  model.onchange = async () => {
    try {
      await post("/api/agent/model", { engine: M.engine, model: model.value, chat: agentEls?.conv ?? undefined });
      (M.models ??= {})[M.engine] = model.value;
    } catch (e) {
      handleErr(e);
    }
  };
  newBtn.onclick = async () => {
    await post("/api/agent/new").catch(handleErr);
    renderAgent();
  };
  send.onclick = async () => {
    const text = box.value.trim();
    if (!text) return;
    // 보내는 동안 친 글이 지워지지 않게, 입력칸은 보내기 전에 비웁니다.
    // 앞 메시지를 아직 보내는 중이어도 막지 않습니다. 허브가 대기열에 넣습니다.
    box.value = "";
    M.draft = "";
    const files = attach;
    attach = [];
    drawChips();
    try {
      const r = await post("/api/agent/send", { engine: M.engine, text, attachments: files.map((x) => x.name) });
      if (r.queued) drawQueue(r.queue);
      else {
        M.refs = [];
        drawRefs();
      }
      pollAgent();
      log.scrollTop = log.scrollHeight;
    } catch (e) {
      box.value = box.value.trim() ? `${text}\n${box.value}` : text;
      M.draft = box.value;
      attach = [...files, ...attach];
      drawChips();
      log.append(h("div", { class: "ag-note bad" }, e.message));
    }
  };
  box.addEventListener("input", () => {
    box.style.height = "auto";
    box.style.height = Math.min(140, box.scrollHeight) + "px";
  });
  const stopBtn = h("button", { class: "ag-stop", onclick: async () => (await post("/api/agent/stop").catch(handleErr), pollAgent()) }, "멈추기");
  const working = h("div", { class: "ag-working", hidden: true }, h("span", { class: "ag-spin" }), h("b", {}, "작업 중"), h("span", { class: "ag-working-time" }), h("span", { class: "ag-working-last" }), stopBtn);
  const queueBox = h("div", { class: "ag-queue", hidden: true });
  clearInterval(agentEls?.tick);
  const others = h("div", { class: "ag-others", hidden: true });
  PJ.chat = null; // 지금 보는 대화는 state로 다시 받습니다
  agentEls = { modeSel, netBtn, net: false, mode: null, sel, model, convSel, conv: null, log, box, send, cur: null, items: new Map(), running: false, drawRefs, working, queueBox, others, steps: null, turnStart: null, lastStep: "" };
  put(main, h("div", { class: "ag" }, h("div", { class: "ag-top" }, convSel, h("button", { "aria-label": "대화 목록", onclick: renderConvs }, "☰"), newBtn), others, h("div", { class: "ag-top" }, sel, model), log, working, queueBox, refsRow, chips, h("div", { class: "ag-compose" }, photo, folderBtn, picker, box, send), h("div", { class: "ag-mode-row" }, "실행 방식", modeSel, netBtn)));
  drawRefs();
  log.addEventListener("scroll", () => log.scrollTop < 80 && loadOlderPhone());
  loadPhoneConvs(convSel);
  pollAgent(true);
}

// 에이전트 명령이 실행된 터미널 탭을 엽니다.
function phoneTermButton(tab) {
  return h("button", { class: "link", onclick: () => ((MT.tab = tab), showTab("term")) }, "터미널 보기");
}

// 위로 올리면 더 오래된 대화를 불러옵니다 (처음에는 최근 것만).
const M_FIRST = 20; // 처음에 보여 줄 대화 사건 수 (빨리 켜지게 조금만)
const M_PAGE = 100;
async function loadOlderPhone() {
  const A = agentEls;
  if (!A || A.loadingOlder || !A.hasMore || !A.firstSeq) return;
  A.loadingOlder = true;
  const note = h("div", { class: "ag-note" }, "이전 대화를 불러오는 중…");
  A.log.prepend(note);
  try {
    const r = await api(`/api/agent/older?before=${A.firstSeq}&limit=${M_PAGE}`);
    if (agentEls !== A) return;
    const keep = { log: A.log, cur: A.cur, steps: A.steps, turnStart: A.turnStart, lastStep: A.lastStep };
    const box = h("div");
    A.log = box;
    A.cur = null;
    A.steps = null;
    const ids = [];
    try {
      for (const ev of r.events) {
        addEvent(ev);
        if (ev.kind === "approval") ids.push(ev.id);
      }
      closeSteps();
    } finally {
      Object.assign(A, keep);
    }
    // 이미 끝난 승인 요청은 단추를 치웁니다.
    for (const id of ids) {
      const it = A.items.get(id);
      if (!it || A.pending?.has(id) || !it.status) continue;
      it.row?.querySelectorAll("button").forEach((b) => b.remove());
      it.keep?.remove();
      if (!it.status.textContent) it.status.textContent = "끝난 요청";
    }
    note.remove();
    const oldH = A.log.scrollHeight;
    const oldTop = A.log.scrollTop;
    A.log.prepend(...box.childNodes);
    A.log.scrollTop = oldTop + (A.log.scrollHeight - oldH);
    A.hasMore = r.hasMore === true;
    A.firstSeq = r.events[0]?.seq ?? A.firstSeq;
  } catch (e) {
    note.textContent = `이전 대화를 불러오지 못했습니다: ${e.message}`;
    setTimeout(() => note.remove(), 3000);
    return;
  } finally {
    A.loadingOlder = false;
  }
}

// 명령 코드 블록(```powershell 등): [터미널에서 실행]은 휴대폰 터미널 탭으로 가서 그 명령을 칩니다. PC와 같은 확인을 거칩니다.
const M_SHELL_LANG = /^(powershell|pwsh|ps1?|shell|sh|bash|zsh|cmd|bat|console|terminal)$/i;
const M_RISKY_CMD = /\b(Remove-Item|rm|rmdir|rd|del|erase|Format-Volume|format|Stop-Computer|Restart-Computer|shutdown|Clear-Content|Set-ExecutionPolicy|reg\s+delete)\b|\bgit\s+(push|reset|clean|checkout\s+--)|\bnpm\s+publish\b|\s-rf?\b|\s-Force\b|\s-Recurse\b/i;
function phoneCodeBlock(lang, code) {
  const box = h("code", { class: "ag-code" }, ...mLocalLinks(code));
  if (!M_SHELL_LANG.test(lang.trim())) return box;
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(PS[^>]*>|\$|>)\s+/, ""))
    .filter((l) => l.trim() && !/^\s*#/.test(l));
  const run = h("button", { class: "primary" }, "터미널에서 실행");
  run.onclick = async () => {
    if (!lines.length) return;
    const head = lines.length > 1 ? `명령 ${lines.length}줄을 차례로 실행합니다.\n\n${lines.join("\n")}` : lines[0];
    if (M_RISKY_CMD.test(lines.join("\n")) && !confirm(`지우기·덮어쓰기·되돌리기처럼 되돌리기 어려울 수 있는 명령이 들어 있습니다. 실행할까요?\n\n${head}`)) return;
    if (lines.length > 1 && !M_RISKY_CMD.test(lines.join("\n")) && !confirm(head)) return;
    run.disabled = true;
    try {
      // 그 터미널에서 프로그램(개발 서버 등)이 돌고 있으면 허브가 빈 터미널(없으면 새 터미널)에서 실행합니다.
      const r = await post("/api/pty/run", { data: lines.join("\r") + "\r", tab: MT.tab });
      MT.tab = r.tab;
      showTab("term");
    } catch (e) {
      handleErr(e);
    } finally {
      run.disabled = false;
    }
  };
  // 고쳐서 실행하고 싶을 때: 터미널 탭 아래 입력칸에 넣기만 합니다 (실행은 직접 [실행]).
  const fill = h("button", {}, "입력칸에 넣기");
  fill.onclick = () => {
    MT.prefill = lines.join("; ");
    showTab("term");
  };
  const copy = h("button", {}, "복사");
  copy.onclick = async () => {
    const ok = await copyText(code);
    copy.textContent = ok ? "복사함" : "복사 안 됨";
    setTimeout(() => (copy.textContent = "복사"), 1500);
  };
  return h("div", { class: "ag-codebox" }, box, h("div", { class: "row ag-code-bar" }, run, fill, copy));
}

// 휴대폰은 http(Tailscale 주소)로 열어서 navigator.clipboard가 없습니다. 그때는 예전 방식(execCommand)으로 복사합니다.
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const ta = h("textarea", { readonly: true, style: "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px" });
  ta.value = text;
  document.body.append(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  return ok;
}

function rich(el, text) {
  put(el, mdNodes(text, { code: mCodeNode, block: phoneCodeBlock, local: mLocalLinks }));
}

function relPath(p) {
  const root = (M.cur?.dir ?? "").replace(/\\/g, "/").toLowerCase();
  const n = String(p ?? "").replace(/\\/g, "/");
  return root && n.toLowerCase().startsWith(root + "/") ? n.slice(root.length + 1) : n;
}

// 답 속 `코드` 가 이 프로젝트 안 파일·폴더 경로처럼 보이면 상대 경로를 돌려줍니다 (아니면 null).
// 예: `public/fx/bonk.png`, `game.js`, `docs/a.md:12`, `D:\\MakerHub\\Bonkfire\\docs\\a.md`, `public/map`
const FILE_LINK_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|jsonl|md|txt|html?|css|png|jpe?g|gif|webp|svg|glb|gltf|fbx|obj|bin|wav|mp3|ogg|mp4|webm|py|ya?ml|toml|csv|ps1)$/i;
function filePathOf(s) {
  const raw = String(s).trim().replace(/:\d+(:\d+)?$/, "");
  if (!raw || /\s/.test(raw) || /^[a-z][\w+.-]*:\/\//i.test(raw)) return null;
  const rel = relPath(raw).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (!rel || /^[A-Za-z]:|^\//.test(rel) || rel.split("/").includes("..")) return null; // 프로젝트 바깥은 열 수 없음
  if (!/^[\w.@\-가-힣]+(\/[\w.@\-가-힣]+)*$/.test(rel)) return null;
  return FILE_LINK_EXT.test(rel) || rel.includes("/") ? rel : null;
}

// `코드` 조각: 프로젝트 파일 경로면 누르면 [파일] 탭에서 엽니다.

// 경로가 프로젝트에 실제로 있는지 (파일이면 "file", 폴더면 "dir", 없으면 null). 답이 오는 동안 같은 경로를 여러 번 물으므로 기억해 둡니다.
const PATH_SEEN = new Map();
// 답이 `v1/a.glb`, `collision.glb`처럼 경로 끝부분만 쓴 파일은 프로젝트에서 그 끝으로 끝나는 파일을 찾아 잇습니다.
// 돌려주는 값: { kind: "file" | "dir", rel: 실제 경로 } 또는 null
function pathKind(rel) {
  const key = `${M.cur?.dir ?? ""}|${rel}`;
  const hit = PATH_SEEN.get(key);
  if (hit && (hit.kind !== null || Date.now() - hit.at < 20000)) return hit.p;
  const byTail = () =>
    /\.[a-z0-9]{1,5}$/i.test(rel)
      ? api(`/api/project/find?name=${encodeURIComponent(rel)}`).then((r) => (r.files?.[0] ? { kind: "file", rel: r.files[0] } : null), () => null)
      : null;
  const p = api(`/api/project/file?path=${encodeURIComponent(rel)}&meta=1`)
    .then(() => ({ kind: "file", rel }))
    .catch(() => api(`/api/project/dir?path=${encodeURIComponent(rel)}`).then(() => ({ kind: "dir", rel }), byTail))
    .then((kind) => ((PATH_SEEN.get(key) ?? {}).kind = kind));
  PATH_SEEN.set(key, { p, at: Date.now(), kind: undefined });
  return p;
}
// 경로처럼 보이는 `코드`는 먼저 글자로 두고, 프로젝트에 실제로 있을 때만 링크로 바꿉니다.
function fileCode(text, open, title) {
  const rel = filePathOf(text);
  const code = h("code", {}, text);
  if (!rel) return null;
  pathKind(rel).then((found) => {
    if (found) code.replaceChildren(h("a", { class: "file-link", href: "#", title: title ? title(found.rel) : "", onclick: (e) => (e.preventDefault(), open(found.rel)) }, text));
  });
  return code;
}
function mCodeNode(text) {
  return fileCode(text, openProjectPath) ?? h("code", {}, ...mLocalLinks(text));
}
async function openProjectPath(rel) {
  try {
    await api(`${fileUrl(rel)}&meta=1`);
    M.file = rel;
    M.dir = rel.split("/").slice(0, -1).join("/");
  } catch {
    try {
      await api(`/api/project/dir?path=${encodeURIComponent(rel)}`);
      M.file = null;
      M.dir = rel;
    } catch {
      return alert(`프로젝트에서 ${rel} 을(를) 찾지 못했습니다. 아직 승인 전이거나, 지워졌거나, 다른 폴더 기준 경로일 수 있습니다.`);
    }
  }
  showTab("files");
}

const STEP_LABEL = { mcp__makerhub__browser_open: "Chrome에서 열기", mcp__makerhub__browser_screenshot: "Chrome 화면 보기", mcp__makerhub__browser_act: "Chrome 조작", mcp__makerhub__browser_read: "Chrome 글·콘솔 읽기", mcp__makerhub__browser_eval: "Chrome에서 JS 실행", mcp__makerhub__browser_close: "Chrome 탭 닫기", mcp__makerhub__browser_wait: "승인·결과 기다림", mcp__makerhub__chat_list: "다른 대화 목록 보기", mcp__makerhub__chat_read: "다른 대화 읽기", mcp__makerhub__chat_send: "다른 대화에 보내기", mcp__makerhub__chat_new: "새 대화 열기", mcp__makerhub__terminal_run: "명령 실행", mcp__makerhub__terminal_read: "터미널 출력 보기", mcp__makerhub__terminal_close: "터미널 닫기", mcp__makerhub__terminal_wait: "승인·결과 기다림", mcp__makerhub__plugin_wait: "승인·결과 기다림", mcp__makerhub__plugin_call: "플러그인 실행", mcp__makerhub__plugin_list: "플러그인 목록", Read: "읽음", read: "읽음", Glob: "파일 찾기", glob: "파일 찾기", Grep: "내용 찾기", grep: "내용 찾기", LS: "목록", ls: "목록", Edit: "고치기", MultiEdit: "여러 곳 고치기", Write: "쓰기" };
const fmtSec = (s) => (s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`);

// 작업 과정은 한 묶음으로 모아 접었다 폈다 합니다. 작업하는 동안 펼치고, 답 글이 나오거나 끝나면 접습니다.
function addStep(node, label) {
  const A = agentEls;
  if (!A.steps?.el.isConnected) {
    const t = h("span", { class: "ag-steps-title" });
    const last = h("span", { class: "ag-steps-last" });
    const body = h("div", { class: "ag-steps-body" });
    const el = h("details", { class: "ag-steps" }, h("summary", { onclick: () => (el.dataset.user = "1") }, t, last), body);
    el.open = true;
    A.log.append(el);
    A.steps = { el, body, t, last, n: 0 };
  }
  const g = A.steps;
  g.body.append(node);
  g.n++;
  g.t.textContent = `작업 과정 · ${g.n}단계`;
  g.last.textContent = label;
  g.body.scrollTop = g.body.scrollHeight;
}
function closeSteps() {
  const A = agentEls;
  if (A.steps?.el.isConnected && !A.steps.el.dataset.user) A.steps.el.open = false;
  A.steps = null;
}
// 대기 중인 메시지: 지금 답이 끝나면 차례로 보냅니다. 보내기 전에는 [취소]할 수 있습니다.
function drawQueue(queue = []) {
  const box = agentEls?.queueBox;
  if (!box) return;
  const key = JSON.stringify(queue);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = !queue.length;
  put(
    box,
    ...queue.map((q, i) =>
      h(
        "div",
        { class: "ag-queue-item" },
        h("span", { class: "ag-queue-tag" }, i ? `대기 ${i + 1}` : "다음에 보냄"),
        h("span", { class: "ag-queue-text" }, (q.from ? `↪ ${q.from.title}: ` : "") + q.text + (q.files ? ` (사진 ${q.files}장)` : "")),
        h("button", { class: "link", onclick: async () => drawQueue((await post("/api/agent/unqueue", { id: q.id }).catch(handleErr))?.queue ?? []) }, "취소"),
      ),
    ),
  );
}

function drawWorking() {
  const A = agentEls;
  if (!A?.working?.isConnected) return clearInterval(A?.tick);
  A.working.hidden = !A.running;
  if (A.running) {
    A.working.children[2].textContent = A.turnStart ? fmtSec(Math.max(0, Math.round((Date.now() - A.turnStart) / 1000))) : "";
    A.working.children[3].textContent = A.lastStep ?? "";
    if (!A.tick) A.tick = setInterval(drawWorking, 1000);
  } else {
    clearInterval(A.tick);
    A.tick = null;
  }
}

function addEvent(ev) {
  const A = agentEls;
  if (ev.kind === "text") {
    closeSteps();
    A.lastStep = "답을 쓰는 중";
    if (!A.cur) {
      A.cur = { el: h("div", { class: "ag-ai md" }), text: "" };
      A.log.append(A.cur.el);
    }
    A.cur.text += ev.text;
    rich(A.cur.el, A.cur.text);
    return;
  }
  if (ev.kind === "turn") return;
  A.cur = null;
  if (!["turn", "tool", "tool-error", "approval-result", "auto", "image"].includes(ev.kind)) closeSteps(); // 승인 카드·알림이 끼면 다음 과정은 새 묶음으로
  // 에이전트가 읽은 그림: 이어서 읽은 것끼리 한 묶음. 누르면 크게 열립니다.
  if (ev.kind === "image") {
    if (!A.seenBox?.isConnected || A.log.lastElementChild !== A.seenBox) {
      A.seenThumbs = h("div", { class: "ag-seen-row" });
      A.seenBox = h("div", { class: "ag-seen" }, h("div", { class: "ag-seen-head" }, "에이전트가 본 그림"), A.seenThumbs);
      A.log.append(A.seenBox);
    }
    const src = pj(`/api/agent/attach-file?name=${encodeURIComponent(ev.name)}`);
    A.seenThumbs.append(h("a", { href: src, target: "_blank", rel: "noopener" }, h("img", { src, alt: ev.label, class: "ag-thumb", loading: "lazy" })));
    return;
  }
  if (ev.kind === "user") {
    closeSteps();
    A.turnStart = ev.t;
    A.lastStep = "시작하는 중";
  }
  if (ev.kind === "user") A.log.append(h("div", { class: `ag-user${ev.from ? " from-chat" : ""}` }, ev.from ? h("div", { class: "ag-from" }, `↪ ${ev.from.projectName} · ${ev.from.title} ${ev.from.created ? "대화가 이 일을 맡기려고 연 새 대화" : "대화에서 온 메시지"}`) : null, ev.text, ...(ev.refs ?? []).map((d) => h("div", { class: "ag-ref-line" }, "📁 " + (d.split(/[\\/]/).filter(Boolean).pop() ?? d))), ...(ev.files ?? []).filter((f) => f.image).map((f) => h("img", { src: pj(`/api/agent/attach-file?name=${encodeURIComponent(f.name)}`), alt: f.label, class: "ag-thumb" }))));
  else if (ev.kind === "tool") {
    const label = `${STEP_LABEL[ev.name] ?? ev.name} ${relPath(ev.detail)}`.trim();
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool" }, label), label);
  } else if (ev.kind === "skip") {
    const label = `건너뜀 · ${ev.what} (${ev.why})`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool skip" }, label), label);
  } else if (ev.kind === "auto" && ev.tool === "plugin") {
    const label = `${ev.paid ? "자동 승인 · 유료 플러그인" : "자동 승인 · 플러그인"} ${ev.plugin ?? ""}${ev.cost ? ` (${ev.cost})` : ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto" }, label), label);
  } else if (ev.kind === "auto" && ev.tool === "terminal_run") {
    const label = `자동 승인 · 명령 ${ev.command ?? ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto" }, label), label);
  } else if (ev.kind === "auto" && ev.tool === "browser") {
    const label = `자동 승인 · Chrome ${ev.command ?? ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto" }, label), label);
  } else if (ev.kind === "auto") {
    const label = `자동 승인 · ${{ Write: "쓰기", Delete: "지우기", Edit: "고치기" }[ev.tool] ?? "고치기"} ${relPath(ev.file)}${ev.kept ? " (보관함에 둠)" : ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto" }, label), label);
  } else if (ev.kind === "tool-error") addStep(h("div", { class: "ag-tool bad" }, ev.text), ev.text);
  else if (ev.kind === "done") {
    closeSteps();
    const sec = A.turnStart ? Math.max(0, Math.round((ev.t - A.turnStart) / 1000)) : null;
    const word = { ok: "✓ 답장 완료", stopped: "■ 멈춤", error: "✕ 오류로 끝남" }[ev.result] ?? "✓ 끝";
    A.log.append(h("div", { class: `ag-done ${ev.result ?? "ok"}` }, h("span", {}, word + (sec !== null ? ` · ${fmtSec(sec)}` : ""))));
    A.turnStart = null;
  } else if (ev.kind === "error") A.log.append(h("div", { class: "ag-note bad" }, ev.text));
  else if (ev.kind === "info") A.log.append(h("div", { class: "ag-note" }, ev.text));
  else if (ev.kind === "term") A.log.append(h("div", { class: "ag-note ag-term" }, `${ev.label}에서 실행: `, h("code", {}, ev.command), " ", phoneTermButton(ev.tab)));
  else if (ev.kind === "term-end")
    A.log.append(
      h(
        "div",
        { class: `ag-note ag-term${ev.state === "failed" ? " bad" : ""}` },
        `${ev.label} · ${{ ok: "명령 끝 · 성공", failed: "명령 끝 · 실패", running: "명령이 계속 실행 중", closed: "터미널 닫음" }[ev.state] ?? "명령 끝"}`,
        ...(ev.urls ?? []).flatMap((u) => [" ", ...mLocalLinks(u)]),
        ...(ev.state === "closed" ? [] : [" ", phoneTermButton(ev.tab)]),
      ),
    );
  else if (ev.kind === "plugin-result") {
    const url = (name) => `/api/tools/${ev.plugin}/jobs/${ev.job}/file?name=${encodeURIComponent(name)}`;
    const imgs = (ev.files ?? []).filter((f) => f.type?.startsWith("image/")).slice(0, 4);
    // 그림은 누르면 크게, 나머지 파일(.glb, .json 등)은 이름을 누르면 열거나 내려받습니다.
    const others = (ev.files ?? []).filter((f) => !imgs.includes(f));
    const link = (f, body) => h("a", { href: url(f.name), target: "_blank", rel: "noopener" }, body);
    A.log.append(
      h(
        "div",
        { class: "ag-ap" },
        h("b", {}, ev.state === "done" ? "결과" : "실패"),
        h("span", {}, `${ev.pluginName} · ${ev.tool}${ev.state !== "done" ? " · " + (ev.message ?? "") : ""}`),
        ...imgs.map((f) => link(f, h("img", { src: url(f.name), alt: f.name, class: "ag-thumb" }))),
        others.length ? h("div", { class: "ag-files" }, ...others.flatMap((f, i) => [i ? ", " : "", h("a", { class: "file-link", href: MODEL_EXT.test(f.name) ? modelViewUrl(url(f.name), f.name) : url(f.name), target: "_blank", rel: "noopener" }, f.name)])) : null,
      ),
    );
  } else if (ev.kind === "approval") {
    const inp = ev.input ?? {};
    const file = relPath(inp.file_path ?? inp.path ?? "");
    const plug = ev.tool === "mcp__makerhub__plugin_call" ? ev.plugin ?? {} : null;
    const prev = [];
    if (plug) prev.push(h("p", { class: "msg" }, plug.paid ? `유료 · ${plug.costHint?.note ?? "예상 비용 정보 없음"}` : "무료 도구입니다."), h("pre", { class: "ag-code" }, JSON.stringify(inp.arguments ?? {}, null, 2).slice(0, 1500)));
    const cmd = ev.tool === "terminal_run";
    const web = ev.tool === "browser";
    if (web) prev.push(h("pre", { class: "ag-code ag-cmd" }, inp.action === "바깥 사이트 열기" ? String(inp.url ?? "") : String(inp.code ?? "").slice(0, 2000)), h("p", { class: "msg" }, inp.action === "바깥 사이트 열기" ? "승인하면 이 프로젝트에서 이 사이트는 다시 묻지 않습니다." : `페이지: ${inp.url ?? ""}`));
    if (cmd) prev.push(h("pre", { class: "ag-code ag-cmd" }, String(inp.command ?? "")), h("p", { class: "msg" }, "에이전트 터미널 탭에서 실행됩니다. [터미널] 탭에서 보고 멈출 수 있습니다."));
    if (ev.tool === "Write") prev.push(h("pre", { class: "ag-diff add" }, String(inp.content ?? "").slice(0, 3000)));
    else if (ev.tool === "Edit" || ev.tool === "MultiEdit")
      for (const e of (ev.tool === "MultiEdit" ? inp.edits ?? [] : [inp]).slice(0, 4))
        prev.push(h("pre", { class: "ag-diff del" }, String(e.old_string ?? "").slice(0, 1500)), h("pre", { class: "ag-diff add" }, String(e.new_string ?? "").slice(0, 1500)));
    else if (ev.tool === "Delete") prev.push(h("pre", { class: "ag-diff del" }, String(inp.content ?? "").slice(0, 1500) || "(빈 파일)"));
    else if (ev.tool === "Binary") prev.push(h("p", { class: "msg" }, inp.note ?? "글이 아닌 파일입니다."));
    const status = h("span", { class: "ag-status" });
    const yes = h("button", { class: "primary" }, plug?.paid || cmd ? "승인하고 실행" : "승인");
    const no = h("button", {}, "거절");
    const keep = plug && !plug.paid ? h("button", {}, "이 대화에서 계속 허락") : null;
    const decide = async (allow, remember = false) => {
      yes.disabled = no.disabled = true;
      if (keep) keep.disabled = true;
      try {
        await post("/api/agent/decide", { id: ev.id, allow, remember });
        pollAgent();
      } catch (e) {
        status.textContent = e.message;
      }
    };
    yes.onclick = () => decide(true);
    no.onclick = () => decide(false);
    if (keep) keep.onclick = () => decide(true, true);
    const row = h("div", { class: "row" }, yes, no);
    A.items.set(ev.id, { row, status, keep });
    A.log.append(h("div", { class: "ag-ap" }, h("b", {}, plug?.paid ? "유료 · 승인 필요" : "승인 필요"), h("span", {}, web ? (inp.action === "바깥 사이트 열기" ? "확인용 Chrome에서 바깥 사이트를 열려고 합니다" : "확인용 Chrome의 페이지 안에서 JS를 실행하려고 합니다") : cmd ? "터미널에서 명령을 실행하려고 합니다" : plug ? `${plug.pluginName} · ${plug.toolTitle}을(를) 실행하려고 합니다` : file ? `${file} 파일을 ${ev.tool === "Write" || (ev.tool === "Binary" && ev.op === "add") ? "새로 쓰려고" : ev.tool === "Delete" ? "지우려고" : "고치려고"} 합니다` : `${ev.tool} 사용`), ...prev, row, keep, status));
    navigator.vibrate?.(80);
  } else if (ev.kind === "approval-result") {
    const it = A.items.get(ev.id);
    if (it) {
      it.row.remove();
      it.status.textContent = ev.allow ? "승인했습니다" : "거절됐습니다";
      it.status.className = `ag-status ${ev.allow ? "ok" : "bad"}`;
    }
  }
}

async function pollAgent(fresh = false) {
  clearTimeout(M.timer);
  if (M.view !== "project" || M.tab !== "agent" || !agentEls) return;
  const from = agentEls;
  try {
    const s = await api(`/api/agent/state?after=${M.after}&limit=${M_FIRST}${fresh ? "&fresh=1" : ""}`);
    if (from !== agentEls) return; // 그사이 다른 프로젝트로 바꿨으면 앞 프로젝트의 답은 버립니다
    setNet(true);
    const A = agentEls;
    // PC나 다른 곳에서 대화를 바꿨으면 다시 그립니다.
    if (s.conv?.id && A.conv && A.conv !== s.conv.id) return renderAgent();
    if (s.conv?.id && !A.conv) A.conv = s.conv.id;
    PJ.chat = A.conv;
    drawOthers(s.others ?? []);
    // 모델은 대화마다 기억합니다. 대화가 바뀌거나 다른 곳에서 바꾸면 목록 값을 맞춥니다.
    const modelsKey = JSON.stringify(s.models ?? {});
    if (A.modelsKey !== modelsKey) {
      A.modelsKey = modelsKey;
      M.models = s.models ?? {};
      if (A.engKey) loadPhoneModels(A.model);
    }
    // 로그인 상태는 조금 늦게 새로 올 수 있어, 바뀌면 목록을 다시 채웁니다.
    const engKey = JSON.stringify(s.engines);
    if (A.engKey !== engKey) {
      A.engKey = engKey;
      put(A.sel, Object.entries(s.engines).map(([id, x]) => h("option", { value: id, disabled: !x.available }, `${x.name}${!x.loggedIn ? " (로그인 필요)" : ""}${x.canWrite ? "" : " · 읽기 전용"}`)));
      if (!s.engines[M.engine]?.available) M.engine = Object.keys(s.engines).find((k) => s.engines[k].available) ?? "claude";
      A.sel.value = M.engine;
      loadPhoneModels(A.model);
    }
    const L = A.log;
    const nearBottom = L.scrollTop + L.clientHeight >= L.scrollHeight - 120;
    if (M.after === 0) {
      A.hasMore = s.hasMore === true;
      A.firstSeq = s.events[0]?.seq ?? null;
    }
    A.pending = new Set(s.pending ?? []);
    for (const ev of s.events) {
      if (ev.seq <= M.after) continue; // 동시에 두 번 읽었을 때 같은 사건을 두 번 그리지 않게
      addEvent(ev);
      M.after = ev.seq;
    }
    if (s.events.length && nearBottom) L.scrollTop = L.scrollHeight;
    if (A.hasMore && L.scrollHeight <= L.clientHeight + 80) loadOlderPhone();
    if (JSON.stringify(s.refs ?? []) !== JSON.stringify(M.refs)) {
      M.refs = s.refs ?? [];
      A.drawRefs?.();
    }
    A.running = s.running;
    drawWorking();
    A.send.textContent = s.running ? "대기열에" : "보내기";
    drawQueue(s.queue);
    drawMode(s.mode);
    drawNet(s.net);
    M.timer = setTimeout(pollAgent, s.running || s.pending?.length ? 700 : 2500);
  } catch (e) {
    handleErr(e, () => (M.timer = setTimeout(pollAgent, 3000)));
  }
}

// ---------- 파일 (보기 전용) ----------
const fileUrl = (p) => pj(`/api/project/file?path=${encodeURIComponent(p)}`);
async function renderFiles() {
  title(M.cur?.config?.name ?? "파일", true);
  const crumbs = h("div", { class: "crumbs" }, h("button", { onclick: () => ((M.dir = ""), (M.file = null), renderFiles()) }, "프로젝트"));
  const parts = (M.file ?? M.dir).split("/").filter(Boolean);
  parts.forEach((p, i) => {
    crumbs.append(h("span", {}, "/"));
    const path = parts.slice(0, i + 1).join("/");
    crumbs.append(i === parts.length - 1 ? h("span", {}, p) : h("button", { onclick: () => ((M.dir = path), (M.file = null), renderFiles()) }, p));
  });
  if (M.file) {
    put(main, crumbs, h("p", { class: "msg" }, "불러오는 중…"));
    try {
      const meta = await api(`${fileUrl(M.file)}&meta=1`);
      let view;
      if (meta.kind === "text") {
        const res = await fetch(fileUrl(M.file));
        view = h("pre", { class: "view-text" }, (await res.text()).slice(0, 200000));
      } else if (meta.kind === "image") view = h("div", { class: "view-img" }, h("img", { src: `${fileUrl(M.file)}&t=${meta.mtime}`, alt: "" }));
      else if (meta.kind === "video") view = h("video", { src: fileUrl(M.file), controls: true, playsinline: true });
      else if (meta.kind === "audio") view = h("audio", { src: fileUrl(M.file), controls: true });
      else if (meta.kind === "model") view = h("iframe", { class: "view-model", src: modelViewUrl(`${fileUrl(M.file)}&t=${meta.mtime}`, M.file.split("/").pop()), title: "3D 모델" });
      else view = h("p", { class: "msg" }, "휴대폰에서 미리 볼 수 없는 파일입니다.");
      const asPage = /\.html?$/i.test(M.file) ? h("button", { onclick: () => openInBrowser(post("/api/preview/html", { file: M.file }).then((r) => r.url)) }, "화면으로 보기") : null;
      put(main, crumbs, h("div", { class: "m-file-bar" }, asPage, h("button", { onclick: () => toAgent(M.file) }, "에이전트에게 보내기")), view);
    } catch (e) {
      handleErr(e);
    }
    return;
  }
  put(main, crumbs, h("p", { class: "msg" }, "불러오는 중…"));
  try {
    const d = await api(`/api/project/dir?path=${encodeURIComponent(M.dir)}`);
    setNet(true);
    const list = h(
      "div",
      { class: "m-list" },
      d.entries
        .filter((e) => e.name !== ".gitkeep")
        .map((e) =>
          h(
            "div",
            { class: "m-item" },
            h(
              "span",
              { class: "t", onclick: () => (e.dir ? ((M.dir = e.path), renderFiles()) : ((M.file = e.path), renderFiles())) },
              h("b", {}, `${e.dir ? "📁 " : ""}${e.name}`),
              e.dir ? null : h("small", {}, `${e.size > 1048576 ? (e.size / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(e.size / 1024)) + "KB"}`),
            ),
            h("button", { class: "m-to-agent", title: "에이전트 입력칸에 이 경로 넣기", onclick: () => toAgent(e.path + (e.dir ? "/" : "")) }, "에이전트에게"),
          ),
        ),
    );
    put(main, crumbs, d.entries.length ? list : h("p", { class: "msg" }, "비어 있습니다."));
  } catch (e) {
    handleErr(e);
  }
}

// 파일 탭에서 고른 경로를 에이전트 입력칸에 넣고 에이전트 탭으로 갑니다.
function toAgent(rel) {
  M.draft = `${M.draft ? M.draft.replace(/\s*$/, " ") : ""}\`${rel}\` `;
  showTab("agent");
}

// PC 폴더 둘러보기 → 참고 폴더로 붙이기 (폴더 이름만 보임, 시스템 폴더는 허브가 막음)
async function pickPcFolder(p) {
  clearTimeout(M.timer);
  put(main, h("p", { class: "msg" }, "불러오는 중…"));
  try {
    const d = await api(`/api/fs/dirs?path=${encodeURIComponent(p)}`);
    const back = h("button", { onclick: () => (d.parent === null ? renderAgent() : pickPcFolder(d.parent)) }, d.parent === null ? "닫기" : "‹ 위로");
    const use = d.path
      ? h(
          "button",
          {
            class: "primary",
            onclick: async () => {
              try {
                M.refs = (await post("/api/agent/refs", { dir: d.path, on: true })).refs;
                renderAgent();
              } catch (e) {
                alert(e.message);
              }
            },
          },
          "이 폴더를 참고",
        )
      : null;
    put(
      main,
      h("div", { class: "m-head" }, "참고 폴더 고르기"),
      h("p", { class: "msg" }, d.path ? d.path : "PC의 폴더를 골라 다음에 보내는 메시지에 참고로 붙입니다. 시스템 폴더와 MakerHub 폴더는 고를 수 없습니다."),
      h("div", { class: "row" }, back, use),
      d.dirs.length ? h("div", { class: "m-list" }, d.dirs.map((x) => h("button", { class: "m-item", onclick: () => pickPcFolder(x.path) }, h("span", { class: "t" }, h("b", {}, `📁 ${x.name}`))))) : h("p", { class: "msg" }, "안에 폴더가 없습니다."),
    );
  } catch (e) {
    put(main, h("p", { class: "msg bad" }, e.message), h("button", { onclick: () => renderAgent() }, "돌아가기"));
  }
}

// 실행 방식: Cursor의 Run Mode처럼 네 단계
const MODE_DOT = { ask: "⚪", safe: "🟢", skip: "🟡", all: "🔴" }; // 아이폰 메뉴는 글자 색을 바꿀 수 없어서 점으로
const RUN_MODES = [
  ["ask", "매번 묻기", "파일을 바꾸거나 명령을 실행할 때마다 묻습니다."],
  ["safe", "안전한 것만 자동", "파일 고치기, 보통 명령, 무료 플러그인은 바로 합니다. 프로젝트 밖 파일, git push·reset, 배포, 유료 도구처럼 위험한 일만 묻습니다."],
  ["skip", "위험하면 건너뛰기", "승인 창이 뜨지 않습니다. 위험한 일과 유료 도구는 건너뛰고 다음 일로 넘어갑니다. 걸어 두고 잘 때 알맞습니다."],
  ["all", "전부 실행", "승인 창이 뜨지 않고 위험한 일과 유료 도구도 모두 실행합니다(프로젝트 밖 파일 지우기, git push, 돈이 드는 생성 포함). 되돌리지 못하고 돈이 나갈 수 있습니다. 드라이브나 프로젝트 통째로 지우기, PC·MakerHub 끄기만 건너뜁니다."],
];
function drawNet(on) {
  const b = agentEls?.netBtn;
  if (!b || on == null) return;
  agentEls.net = Boolean(on);
  b.textContent = on ? "🌐 켜짐" : "🌐 꺼짐";
  b.classList.toggle("on", Boolean(on));
}
function drawMode(mode) {
  const b = agentEls?.modeSel;
  if (!b || !mode) return;
  agentEls.mode = mode;
  if (document.activeElement !== b) b.value = mode;
  b.className = `ag-mode ${mode}`;
}

// ---------- 도구 ----------
const STATE = { stopped: "꺼짐", installing: "설치 중", starting: "켜는 중", running: "켜짐", stopping: "끄는 중", crashed: "다시 켜는 중", external: "켜짐 (허브 밖)", conflict: "포트 충돌", error: "문제 있음" };
async function renderTools() {
  clearTimeout(M.timer);
  if (M.view !== "project" || M.tab !== "tools") return;
  if (M.toolId) return renderToolDetail();
  try {
    const d = await api("/api/tools");
    setNet(true);
    put(
      main,
      h("div", { class: "m-head" }, "제작 도구"),
      d.tools.length
        ? h(
            "div",
            { class: "m-list" },
            d.tools.map((t) => {
              const busy = ["installing", "starting", "stopping", "crashed"].includes(t.state);
              const b = h("button", { class: t.owned ? "" : "primary", disabled: busy || t.state === "external" }, t.owned ? "끄기" : "켜기");
              b.onclick = async () => {
                b.disabled = true;
                await post(`/api/tools/${t.id}/${t.owned ? "stop" : "start"}`).catch(handleErr);
                renderTools();
              };
              const name = h("span", { class: "t" }, h("b", {}, t.name), h("small", {}, `${STATE[t.state] ?? t.state}${t.kind === "mcp" ? " · 눌러서 실행" : ""}${t.message ? " · " + t.message : ""}`));
              if (t.kind === "mcp")
                name.onclick = () => {
                  M.toolId = t.id;
                  renderToolDetail();
                };
              return h("div", { class: "m-item" }, h("span", { class: `dot ${t.state}` }), name, b);
            }),
          )
        : h("p", { class: "msg" }, "PC에서 연결한 도구가 없습니다."),
    );
    M.timer = setTimeout(renderTools, 2000);
  } catch (e) {
    handleErr(e, () => (M.timer = setTimeout(renderTools, 3000)));
  }
}

// 플러그인 하나: 도구마다 입력 칸을 펼쳐 실행하고 결과 그림을 봅니다 (toolform.js, PC와 같은 화면 조각).
async function renderToolDetail() {
  clearTimeout(M.timer);
  let t;
  try {
    t = (await api("/api/tools")).tools.find((x) => x.id === M.toolId);
  } catch (e) {
    return handleErr(e, () => (M.timer = setTimeout(renderToolDetail, 3000)));
  }
  if (!t) {
    M.toolId = null;
    return renderTools();
  }
  title(t.name, true);
  if (t.state !== "running" || !t.tools?.length) {
    const b = h("button", { class: "primary", disabled: ["installing", "starting", "stopping"].includes(t.state) }, "켜기");
    b.onclick = async () => {
      b.disabled = true;
      await post(`/api/tools/${t.id}/start`).catch(handleErr);
    };
    put(main, h("div", { class: "m-center" }, h("p", { class: "msg" }, `${STATE[t.state] ?? t.state}${t.message ? " · " + t.message : ""}`), h("p", { class: "msg" }, "켜야 도구 목록이 나옵니다."), b));
    M.timer = setTimeout(renderToolDetail, 2000);
    return;
  }
  put(
    main,
    h("div", { class: "m-head" }, "도구"),
    h(
      "div",
      { class: "m-list" },
      t.tools.map((tool) => {
        const a = t.actions?.[tool.name] ?? {};
        const slot = h("div", { class: "m-run", hidden: true });
        const head = h("button", { class: "m-item" }, h("span", { class: "t" }, h("b", {}, tool.title ?? tool.name), h("small", {}, `${a.paid ? "유료" : "무료"}${tool.description ? " · " + tool.description : ""}`)), h("span", { class: "m-chev" }, "›"));
        head.onclick = () => {
          if (!slot.firstChild && window.ToolForm) slot.append(window.ToolForm.runPanel({ plugin: t, tool }));
          slot.hidden = !slot.hidden;
        };
        return h("div", { class: "m-tool" }, head, slot);
      }),
    ),
    h("p", { class: "msg" }, "결과를 프로젝트로 가져오는 것은 PC에서 합니다."),
  );
}

// 같은 프로젝트에서 일하는 중이거나 승인을 기다리는 다른 대화. 누르면 그 대화로 갑니다.
function drawOthers(others) {
  const box = agentEls?.others;
  if (!box) return;
  const key = JSON.stringify(others);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = !others.length;
  put(
    box,
    h("span", { class: "ag-others-label" }, "다른 대화"),
    ...others.map((c) =>
      h(
        "button",
        { class: `ag-other ${c.pending ? "pending" : c.running ? "running" : "queued"}`, onclick: () => post("/api/agent/switch", { id: c.id }).then(() => renderAgent(), handleErr) },
        h("i", { class: "dot" }),
        c.title,
        c.pending ? ` · 승인 ${c.pending}` : "",
      ),
    ),
  );
}

// 대화 목록
async function loadPhoneConvs(sel) {
  try {
    const { sessions } = await api("/api/agent/sessions");
    put(sel, sessions.map((c) => h("option", { value: c.id }, `${c.current ? "● " : ""}${c.title}${c.messages ? ` (${c.messages})` : ""}${c.pending ? " · 승인 필요" : c.running ? " · 일하는 중" : ""}`)));
    sel.value = sessions.find((c) => c.current)?.id ?? "";
  } catch {}
}

// 대화 목록: 눌러서 열고, 이름을 바꾸거나 지웁니다.
async function renderConvs() {
  clearTimeout(M.timer);
  const act = async (path, body) => {
    try {
      await post(`/api/agent/${path}`, body);
      path === "switch" ? renderAgent() : renderConvs();
    } catch (e) {
      handleErr(e);
    }
  };
  try {
    const { sessions } = await api("/api/agent/sessions");
    put(
      main,
      h("div", { class: "m-head" }, "대화 목록"),
      h(
        "div",
        { class: "m-list" },
        sessions.map((c) =>
          h(
            "div",
            { class: "m-conv" },
            h("button", { class: "m-item", onclick: () => (c.current ? renderAgent() : act("switch", { id: c.id })) }, h("span", { class: "t" }, h("b", {}, `${c.current ? "● " : ""}${c.title}`), h("small", {}, [c.pending ? "승인 필요" : c.running ? "일하는 중" : c.queue ? "기다리는 중" : null, c.messages ? `메시지 ${c.messages}개` : "비어 있음"].filter(Boolean).join(" · ")))),
            c.empty ? null : h("button", { "aria-label": "이름 바꾸기", onclick: () => ((t) => t != null && act("rename", { id: c.id, title: t }))(prompt("대화 이름", c.title)) }, "✎"),
            c.empty ? null : h("button", { "aria-label": "지우기", onclick: () => confirm(`"${c.title}" 대화를 지울까요? 되돌릴 수 없습니다.`) && act("delete", { id: c.id }) }, "🗑"),
          ),
        ),
      ),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: () => renderAgent() }, "돌아가기")),
    );
  } catch (e) {
    handleErr(e);
  }
}

// 모델 목록 (PC와 같은 설정을 씁니다)
let phoneModels = null;
async function loadPhoneModels(sel) {
  try {
    phoneModels ??= await api("/api/agent/models");
    const info = phoneModels[M.engine];
    const list = info?.list?.length ? info.list : [{ id: "", label: "기본" }];
    put(sel, list.map((x) => h("option", { value: x.id }, `모델: ${x.label}`)));
    const cur = M.models?.[M.engine] ?? info?.current ?? "";
    if (cur && !list.some((x) => x.id === cur)) sel.append(h("option", { value: cur }, `모델: ${cur}`));
    sel.value = cur;
  } catch {}
}

// ---------- 오류·끊김 ----------
let netFails = 0;
function handleErr(e, retry) {
  if (e.status === 401 || e.code === "not_allowed") return showNotAllowed(e);
  if (e instanceof TypeError || !e.status) {
    // 지하철 터널 등으로 끊김: 표시만 바꾸고 다시 시도합니다. 화면이 비어 있으면 이유를 보여 줍니다.
    setNet(false);
    netFails += 1;
    if (!main.querySelector(".m-item, .ag, .view-text, .m-center")) put(main, h("div", { class: "m-center" }, h("h1", {}, "PC에 연결하는 중…"), h("p", { class: "msg" }, `PC와 휴대폰의 Tailscale이 켜져 있는지 확인해 주세요. (${netFails}번째 시도: ${e.message})`)));
    if (netFails === 3) window.__mhReport?.(`연결 실패 3번: ${e.message}`);
    return retry?.();
  }
  netFails = 0;
  setNet(true);
  alert(e.message);
}

async function start() {
  // PC의 QR로 들어왔으면 그 번호로 이 기기를 체크받고, 주소에서 번호를 지웁니다.
  const pm = (location.search + location.hash).match(/pair=([A-Za-z0-9_-]+)/);
  if (pm) {
    history.replaceState(null, "", "/m/");
    put(main, h("p", { class: "msg" }, "이 휴대폰을 연결하는 중…"));
    try {
      await post("/api/remote/pair", { code: pm[1] });
    } catch (e) {
      if (e.status === 400) {
        title("MakerHub", false);
        return put(main, h("div", { class: "m-center" }, h("h1", {}, "연결하지 못했습니다"), h("p", { class: "msg bad" }, e.message), h("button", { class: "primary", onclick: () => start() }, "다시 확인")));
      }
      return handleErr(e, () => setTimeout(start, 3000));
    }
  }
  try {
    await api("/api/remote/me");
    // 보던 프로젝트가 아직 열려 있으면 그것부터, 아니면 PC에서 마지막으로 본 프로젝트
    // 알림을 눌러 들어왔으면 그 프로젝트부터
    const open = new URLSearchParams(location.search).get("open");
    if (open) history.replaceState(null, "", "/m/");
    const last = open || store.get("mh.project");
    notifyStart();
    let d = last ? await api(`/api/projects?project=${encodeURIComponent(last)}`) : null;
    if (!d?.current || d.current.error) d = await api("/api/projects");
    if (d.current && !d.current.error) {
      setProject(d.current);
      M.view = "project";
      showTab(M.tab);
    } else showHome();
  } catch (e) {
    handleErr(e, () => setTimeout(start, 3000));
  }
}
start();
