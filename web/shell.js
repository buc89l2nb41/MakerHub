// 프로젝트 탭 (PC). 탭마다 작업 화면(work.html?project=폴더)을 따로 띄웁니다.
// 탭을 바꿔도 화면을 지우지 않으므로 쓰던 글, 열어 둔 파일, 미리보기가 그대로 남습니다.
// 작업 화면은 parent.MHShell로 프로젝트 열기·닫기를 부탁합니다.
const NEW = ""; // 처음 화면(프로젝트 고르기) 탭
const SH = { tabs: [], active: null, frames: new Map(), prompts: new Map(), seen: new Map(), home: false };
const $ = (s) => document.querySelector(s);
const key = (d) => d.toLowerCase();

async function call(url, body) {
  const res = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function frameFor(dir) {
  let f = SH.frames.get(key(dir));
  if (f) return f;
  f = document.createElement("iframe");
  f.className = "sh-frame";
  f.title = dir || "프로젝트 고르기";
  f.allow = "fullscreen; gamepad; autoplay; clipboard-read; clipboard-write";
  f.src = `work.html?project=${encodeURIComponent(dir)}`;
  f.addEventListener("load", () => {
    f.contentWindow?.addEventListener("pointerdown", askNotify, { once: true }); // 알림 허락은 처음 누를 때 한 번 묻습니다
    // 작업 화면의 터미널·에이전트 단추 상태를 위 막대에 비춥니다.
    const doc = f.contentDocument;
    if (!doc) return;
    const bar = doc.querySelector(".titlebar");
    if (bar) new MutationObserver(() => isActive(dir) && drawFwd()).observe(bar, { subtree: true, attributes: true, attributeFilter: ["class"] });
    f.contentWindow.mhActive?.(isActive(dir));
    if (isActive(dir)) drawFwd();
  });
  SH.frames.set(key(dir), f);
  $("#sh-frames").append(f);
  return f;
}
const isActive = (dir) => SH.active !== null && key(SH.active) === key(dir);
const win = () => (SH.active === null ? null : SH.frames.get(key(SH.active))?.contentWindow);

function dropFrame(dir) {
  SH.frames.get(key(dir))?.remove();
  SH.frames.delete(key(dir));
}

function show(dir) {
  if (SH.active !== null && !isActive(dir)) win()?.mhActive?.(false);
  SH.active = dir;
  if (dir === NEW) SH.home = true;
  const f = frameFor(dir);
  for (const x of SH.frames.values()) x.classList.toggle("on", x === f);
  SH.seen.delete(key(dir));
  try {
    sessionStorage.setItem("makerhub.tab", dir);
  } catch {}
  f.contentWindow?.mhActive?.(true);
  f.contentWindow?.focus();
  draw();
  drawFwd();
  if (dir !== NEW) call("/api/projects/open", { dir }).catch(() => {}); // 휴대폰과 다음에 켤 때 이 프로젝트부터 보이게
}

const STATE = { ask: "승인을 기다립니다", run: "에이전트가 일하는 중입니다", done: "에이전트가 일을 마쳤습니다" };
const stateOf = (t) => (t.pending ? "ask" : t.running ? "run" : SH.seen.get(key(t.dir)) === "done" ? "done" : "");

function draw() {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text ?? "" });
  const list = [...SH.tabs, ...(SH.home ? [{ dir: NEW, name: "프로젝트 고르기" }] : [])];
  const sig = JSON.stringify([SH.active, list.map((t) => [t.dir, t.name, stateOf(t)])]);
  if (SH.sig === sig) return;
  SH.sig = sig;
  $("#sh-tabs").replaceChildren(
    ...list.map((t) => {
      const st = stateOf(t);
      const tab = el("span", `sh-tab${isActive(t.dir) ? " on" : ""}`);
      const b = el("button", "sh-name");
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(isActive(t.dir)));
      b.title = t.dir ? `${t.dir}${st ? ` · ${STATE[st]}` : ""}` : "최근 폴더에서 고르거나 새로 엽니다";
      if (st) b.append(el("span", `sh-dot ${st}`));
      b.append(t.name);
      if (st === "ask") b.append(el("span", "sh-ask", "승인 필요"));
      b.onclick = () => show(t.dir);
      tab.append(b);
      if (t.dir !== NEW || SH.tabs.length) {
        const x = el("button", "sh-x", "×");
        x.title = "탭 닫기";
        x.setAttribute("aria-label", `${t.name} 탭 닫기`);
        x.onclick = () => close(t.dir);
        tab.append(x);
      }
      return tab;
    }),
  );
}

// 위 막대의 휴대폰·터미널·에이전트 단추는 지금 작업 화면의 단추를 대신 누릅니다.
function drawFwd() {
  const doc = win()?.document;
  for (const b of document.querySelectorAll("[data-fwd]")) {
    const real = doc?.getElementById(b.dataset.fwd);
    b.hidden = SH.active === NEW && b.dataset.fwd !== "tb-phone";
    b.classList.toggle("on", Boolean(real?.classList.contains("on")));
  }
}
for (const b of document.querySelectorAll("[data-fwd]"))
  b.onclick = () => {
    win()?.document.getElementById(b.dataset.fwd)?.click();
    win()?.focus();
  };
$("#sh-add").onclick = () => show(NEW);

async function close(dir) {
  const t = SH.tabs.find((x) => key(x.dir) === key(dir));
  const w = SH.frames.get(key(dir))?.contentWindow;
  if (w?.confirmLeave && !w.confirmLeave()) return;
  if (t && (t.running || t.pending || t.queue) && !confirm(`${t.name}의 에이전트가 아직 일하고 있습니다. 탭을 닫아도 뒤에서 계속하고, 다시 열면 이어서 볼 수 있습니다. 닫을까요?`)) return;
  if (dir === NEW) SH.home = false;
  else
    try {
      await call("/api/projects/close", { dir });
    } catch (e) {
      return alert(e.message);
    }
  gone(dir);
}

// 탭 하나가 없어졌을 때: 보던 탭이면 옆 탭으로 갑니다.
function gone(dir) {
  const i = SH.tabs.findIndex((x) => key(x.dir) === key(dir));
  SH.tabs = SH.tabs.filter((x) => key(x.dir) !== key(dir));
  const was = isActive(dir);
  dropFrame(dir);
  if (was) {
    SH.active = null;
    show(SH.tabs[Math.min(Math.max(i, 0), SH.tabs.length - 1)]?.dir ?? NEW);
  } else draw();
}
const w0 = (dir) => SH.frames.get(key(dir))?.contentWindow;

// 알림: 허락받은 브라우저에서는 이 화면이 직접 띄웁니다. 누르면 새 창 대신 이 창의 그 프로젝트 탭으로 갑니다.
const canNotify = () => "Notification" in window && Notification.permission === "granted";
function askNotify() {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
}
document.addEventListener("pointerdown", askNotify, { once: true });
function showNote(n) {
  try {
    const note = new Notification(`MakerHub · ${n.title}`, { body: n.body, tag: `makerhub-${n.dir ?? ""}`, silent: true });
    note.onclick = () => {
      window.focus();
      if (n.dir && SH.tabs.some((t) => key(t.dir) === key(n.dir))) show(SH.tabs.find((t) => key(t.dir) === key(n.dir)).dir);
      note.close();
    };
  } catch {}
}

async function load() {
  const q = [document.hasFocus() ? "focus=1" : "", canNotify() ? "notif=1" : ""].filter(Boolean).join("&");
  const r = await call(`/api/projects/tabs${q ? `?${q}` : ""}`);
  for (const n of r.notes ?? []) showNote(n);
  for (const t of r.tabs) {
    const old = SH.tabs.find((x) => key(x.dir) === key(t.dir));
    if (old && (old.running || old.pending) && !t.running && !t.pending && !isActive(t.dir)) SH.seen.set(key(t.dir), "done");
  }
  // 다른 창에서 닫은 탭. 이 창에 저장하지 않은 글이 있으면 다시 열어 둡니다.
  const left = SH.tabs.filter((x) => !r.tabs.some((t) => key(t.dir) === key(x.dir)));
  SH.tabs = r.tabs;
  for (const x of left) {
    if (w0(x.dir)?.mhDirty?.()) {
      SH.tabs.push(x);
      await call("/api/projects/open", { dir: x.dir }).catch(() => {});
    } else gone(x.dir);
  }
  draw();
  return r;
}

window.MHShell = {
  // 작업 화면에서 프로젝트를 열었을 때. prompt가 있으면 새 탭의 에이전트 입력칸에 넣습니다.
  async opened(dir, prompt) {
    if (prompt) {
      const w = w0(dir);
      if (w?.agentPrefill) w.agentPrefill(prompt);
      else SH.prompts.set(key(dir), prompt);
    }
    const { tabs } = await call("/api/projects/tabs");
    SH.tabs = tabs;
    const real = tabs.find((t) => key(t.dir) === key(dir))?.dir ?? dir;
    SH.home = false;
    show(real);
    dropFrame(NEW);
  },
  takePrompt(dir) {
    const p = SH.prompts.get(key(dir));
    SH.prompts.delete(key(dir));
    return p;
  },
  close,
};
// 데스크톱 앱이 끌어다 놓은 파일 경로를 줍니다 (src-tauri/src/main.rs). 지금 보는 탭에 넘깁니다.
window.makerhubDrop = (paths) => win()?.makerhubDrop?.(paths);

async function start() {
  try {
    const r = await load();
    let saved = null;
    try {
      saved = sessionStorage.getItem("makerhub.tab");
    } catch {}
    const pick = [saved, r.current].map((d) => d && r.tabs.find((t) => key(t.dir) === key(d))?.dir).find(Boolean) ?? r.tabs[0]?.dir;
    show(pick ?? NEW);
    setInterval(() => load().catch(() => {}), 2000);
  } catch (e) {
    $("#sh-frames").textContent = `허브에 연결하지 못했습니다: ${e.message}`;
    setTimeout(start, 3000);
  }
}
start();
