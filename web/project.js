// 처음 화면(프로젝트 목록·새 프로젝트), 작업 화면의 탐색기·파일 보기·고치기, 도구 결과를 에셋으로 가져오기.
// app.js의 h, $, api, post를 씁니다.
const P = { presets: null, data: null, imp: { tool: null, outputs: [], job: null } };

const field = (label, input, hint) => h("label", { class: "field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
const select = (items, value) => {
  const s = h("select", {}, items.map((x) => h("option", { value: x.id }, x.name)));
  if (value) s.value = value;
  return s;
};
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n > 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
const toSlug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

async function loadProject() {
  if (!P.presets) P.presets = await api("/api/presets");
  if (!tools.length) tools = (await api("/api/tools")).tools; // app.js의 첫 새로고침보다 먼저 올 수 있음
  P.data = await api("/api/projects");
  renderProject();
}

// 프로젝트가 열려 있으면 작업 화면, 아니면 처음 화면
function renderProject() {
  const cur = P.data.current;
  const ok = Boolean(cur && !cur.error);
  $("#welcome").hidden = ok;
  $("#workbench").hidden = !ok;
  if (ok) renderWorkbench(cur);
  else renderWelcome(cur?.error);
}

async function openProjectDir(dir) {
  const r = await post("/api/projects/open", { dir });
  await parent.MHShell.opened(r.dir);
}

// ---------- 처음 화면: 가운데 프로젝트 목록 ----------
function renderWelcome(error) {
  const msg = h("p", { class: "msg bad w-msg" }, error ?? "");
  msg.hidden = !error;
  const fail = (e) => {
    msg.textContent = e.message;
    msg.hidden = false;
  };
  const openFolder = async () => {
    const picked = await browseFolder("작업할 폴더를 고르세요. 새 폴더는 [새 폴더 만들기]로 만들 수 있습니다.", P.data.current?.dir ?? P.data.recent[0]?.dir ?? P.data.root);
    if (picked) openProjectDir(picked).catch(fail);
  };
  const recent = P.data.recent;
  $("#welcome").replaceChildren(
    h(
      "div",
      { class: "w-col" },
      h("div", { class: "w-brand" }, h("h1", {}, "MakerHub"), h("p", {}, "에셋·영상 제작 작업대")),
      h(
        "div",
        { class: "w-actions" },
        h("button", { class: "w-btn primary", onclick: openFolder }, h("span", { class: "w-ic" }, "↗"), h("span", {}, "폴더 열기…")),
      ),
      h("p", { class: "w-hint" }, "작업할 폴더를 고르면 바로 열립니다. 새로 시작하려면 고르기 창에서 [새 폴더 만들기]를 누릅니다. 폴더에는 대화 기록(.makerhub/)만 생깁니다."),
      h("button", { class: "link w-template", onclick: () => newProjectDialog() }, "게임 프로젝트 틀로 만들기 (기획 문서·에셋 폴더·프로필)"),
      msg,
      h(
        "section",
        { class: "w-recent" },
        h("div", { class: "w-recent-head" }, "최근 폴더"),
        recent.length
          ? h(
              "ul",
              {},
              recent.map((r) =>
                h(
                  "li",
                  { title: r.dir, onclick: () => openProjectDir(r.dir).catch(fail) },
                  h("span", { class: "w-name" }, r.name),
                  h("span", { class: "w-path" }, r.dir),
                ),
              ),
            )
          : h("p", { class: "w-empty" }, "아직 없습니다. 폴더를 열면 여기에 남습니다."),
      ),
      h("div", { class: "w-foot" }, h("button", { class: "link", onclick: () => openSetup() }, "AI 로그인 설정"), h("button", { class: "link", onclick: () => redoSetup() }, "처음 설정 다시 하기"), h("button", { class: "link", onclick: () => openPlugins() }, "플러그인 관리"), h("button", { class: "link", onclick: () => openPhone() }, "휴대폰 연결")),
    ),
  );
  if (typeof maybeSetup === "function") maybeSetup();
}

// ---------- 새 프로젝트 창 ----------
function newProjectDialog() {
  const name = h("input", { placeholder: "별빛 격투", autocomplete: "off", required: true });
  const slug = h("input", { placeholder: "starlight-fighter", autocomplete: "off", required: true });
  let slugTouched = false;
  slug.addEventListener("input", () => (slugTouched = true));
  name.addEventListener("input", () => {
    if (!slugTouched) slug.value = toSlug(name.value);
  });
  const oneLine = h("input", { placeholder: "한 문장으로 이 게임을 소개합니다", autocomplete: "off" });
  const profile = select(P.presets.profiles);
  const genre = select(P.presets.genres, "none");
  const engine = select(P.presets.engines, "none");
  const git = h("input", { type: "checkbox", checked: true });
  const rootIn = h("input", { value: P.data.root });
  const msg = h("p", { class: "msg" });
  const cats = h("p", { class: "msg" });
  const showCats = () => {
    const p = P.presets.profiles.find((x) => x.id === profile.value);
    const g = P.presets.genres.find((x) => x.id === genre.value);
    cats.textContent = `에셋 분류: ${[...new Set([...(p?.categories ?? []), ...(g?.categories ?? [])])].join(", ")}`;
  };
  profile.onchange = genre.onchange = showCats;
  showCats();

  const dlg = h("dialog", { class: "dlg" });
  const create = async (e) => {
    e.preventDefault();
    msg.className = "msg";
    msg.textContent = "만드는 중…";
    try {
      if (rootIn.value.trim() && rootIn.value.trim() !== P.data.root) await post("/api/projects/root", { root: rootIn.value.trim() });
      const made = await post("/api/projects/create", {
        name: name.value,
        slug: slug.value.trim(),
        oneLine: oneLine.value,
        profile: profile.value,
        genre: genre.value,
        engine: engine.value,
        git: git.checked,
      });
      dlg.close();
      await parent.MHShell.opened(made.dir);
    } catch (err) {
      msg.className = "msg bad";
      msg.textContent = err.message;
    }
  };
  dlg.append(
    h(
      "form",
      { onsubmit: create },
      h("h2", {}, "새 프로젝트"),
      h(
        "div",
        { class: "grid2" },
        field("이름", name),
        field("폴더 이름", slug, "영문 소문자, 숫자, -"),
        h(
          "div",
          { class: "field wide" },
          h("span", {}, "만들 위치"),
          h(
            "div",
            { class: "input-row" },
            rootIn,
            h(
              "button",
              {
                type: "button",
                onclick: async () => {
                  const picked = await browseFolder("새 프로젝트 폴더를 만들 위치를 고르세요", rootIn.value.trim());
                  if (picked) rootIn.value = picked;
                },
              },
              "찾아보기…",
            ),
          ),
        ),
        h("div", { class: "field wide" }, h("span", {}, "한 줄 소개"), oneLine),
        field("아트·기술 프로필", profile),
        field("장르", genre),
        field("엔진", engine),
        h("label", { class: "field check" }, git, h("span", {}, "git 시작 (커밋은 하지 않음)")),
      ),
      cats,
      msg,
      h("div", { class: "dlg-actions" }, h("button", { type: "button", onclick: () => dlg.close() }, "취소"), h("button", { class: "primary", type: "submit" }, "만들기")),
    ),
  );
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  name.focus();
}

// ---------- 프로젝트를 연 뒤: 탐색기(왼쪽) + 보기(오른쪽) ----------
const X = { dir: null, open: new Set([""]), children: new Map(), selected: null, git: null, zoom: "fit", overview: false };

function xKey() {
  return `makerhub.explorer.${X.dir}`;
}
function xSave() {
  try {
    localStorage.setItem(xKey(), JSON.stringify({ open: [...X.open], selected: X.selected }));
  } catch {}
}
function xLoad() {
  try {
    const v = JSON.parse(localStorage.getItem(xKey()) ?? "null");
    if (v) {
      X.open = new Set(["", ...(v.open ?? [])]);
      X.selected = v.selected ?? null;
    }
  } catch {}
}

async function xFetchDir(rel) {
  const r = await api(`/api/project/dir?path=${encodeURIComponent(rel)}`);
  X.children.set(rel, r.entries);
}

// 펼친 폴더를 모두 다시 읽고 git 상태도 다시 봅니다 (사라진 폴더는 접음).
async function xRefresh() {
  const dirs = [...X.open];
  await Promise.all(
    dirs.map((d) =>
      xFetchDir(d).catch(() => {
        X.open.delete(d);
        X.children.delete(d);
      }),
    ),
  );
  X.git = (await api("/api/project/git").catch(() => ({ status: null }))).status;
}

const EXT_ICON = { md: "M", txt: "T", json: "{}", jsonl: "{}", png: "▣", jpg: "▣", jpeg: "▣", webp: "▣", gif: "▣", svg: "▣", mp4: "▶", webm: "▶", mp3: "♪", wav: "♪", ogg: "♪", glb: "◆", gltf: "◆" };
function iconFor(name) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return EXT_ICON[ext] ?? "·";
}

function gitMark(p, dir) {
  if (!X.git) return null;
  if (!dir) return X.git[p] ?? null;
  const prefix = p + "/";
  return Object.keys(X.git).some((k) => k.startsWith(prefix)) ? "•" : null;
}

function treeNodes(rel, depth) {
  const pad = `padding-left:${8 + depth * 14}px`;
  const entries = X.children.get(rel);
  if (!entries) return [h("div", { class: "x-row muted", style: pad }, "불러오는 중…")];
  if (!entries.length) return [h("div", { class: "x-row muted", style: pad }, "비어 있음")];
  const out = [];
  for (const e of entries) {
    const mark = gitMark(e.path, e.dir);
    const isOpen = e.dir && X.open.has(e.path);
    out.push(
      h(
        "div",
        {
          class: `x-row${e.dir ? " dir" : ""}${X.selected === e.path ? " sel" : ""}${e.muted ? " muted" : ""}`,
          style: `padding-left:${8 + depth * 14}px`,
          title: e.path,
          draggable: "true",
          // 에이전트 창으로 끌어 놓으면 이 경로가 입력칸에 들어갑니다.
          ondragstart: (ev) => {
            ev.dataTransfer.setData("text/x-makerhub-path", e.path + (e.dir ? "/" : ""));
            ev.dataTransfer.setData("text/plain", e.path);
            ev.dataTransfer.effectAllowed = "copy";
          },
          onclick: () => (e.dir ? xToggle(e.path) : xSelect(e.path)),
        },
        h("span", { class: "x-chev" }, e.dir ? (isOpen ? "▾" : "▸") : ""),
        h("span", { class: "x-icon" }, e.dir ? "" : iconFor(e.name)),
        h("span", { class: "x-name" }, e.name),
        mark ? h("span", { class: `x-git g${mark === "•" ? "dot" : mark}` }, mark) : null,
      ),
    );
    if (isOpen) out.push(...treeNodes(e.path, depth + 1));
  }
  return out;
}

async function xToggle(p) {
  if (X.open.has(p)) X.open.delete(p);
  else {
    X.open.add(p);
    if (!X.children.has(p)) await xFetchDir(p).catch((e) => alert(e.message));
  }
  xSave();
  renderExplorer();
}

// 에이전트 답의 파일 경로를 누르면: 위 폴더들을 펼치고 그 파일을 엽니다. 폴더면 펼치기만 합니다.
async function xReveal(rel) {
  let kind = "file";
  try {
    await api(`${fileUrl(rel)}&meta=1`);
  } catch {
    try {
      await xFetchDir(rel);
      kind = "dir";
    } catch {
      return alert(`프로젝트에서 ${rel} 을(를) 찾지 못했습니다. 아직 승인 전이거나, 지워졌거나, 다른 폴더 기준 경로일 수 있습니다.`);
    }
  }
  // 도구(플러그인) 화면을 보던 중이면 탐색기 화면으로 넘어가서 그 파일을 보여 줍니다.
  if (typeof UI !== "undefined" && UI.activity !== "explorer") setActivity("explorer");
  const parts = rel.split("/");
  const upto = kind === "dir" ? parts.length : parts.length - 1;
  for (let i = 1; i <= upto; i++) {
    const d = parts.slice(0, i).join("/");
    X.open.add(d);
    if (!X.children.has(d)) await xFetchDir(d).catch(() => {});
  }
  if (kind === "dir") {
    xSave();
    renderExplorer();
  } else xSelect(rel);
  [...document.querySelectorAll("#x-tree .x-row")].find((r) => r.title === rel)?.scrollIntoView({ block: "nearest" });
}

function xSelect(p) {
  if (!confirmLeave()) return;
  X.edit = null;
  X.selected = p;
  X.zoom = "fit";
  xSave();
  renderExplorer();
  renderViewer();
}

function renderExplorer() {
  const box = $("#x-tree");
  if (!box) return;
  const top = box.scrollTop;
  box.replaceChildren(...treeNodes("", 0));
  box.scrollTop = top;
}

const fileUrl = (p) => pj(`/api/project/file?path=${encodeURIComponent(p)}`);
const fmtTime = (ms) => new Date(ms).toLocaleString("ko-KR");

async function renderViewer() {
  const pane = $("#x-view");
  if (!pane) return;
  if (!X.selected) {
    if (!X.overview) return pane.replaceChildren(emptyState());
    pane.replaceChildren(
      h("div", { class: "x-head" }, h("div", { class: "x-crumbs" }, h("b", {}, "에셋 목록 · 도구 결과 가져오기")), h("span", { class: "x-meta" }), h("button", { onclick: () => ((X.overview = false), renderViewer()) }, "닫기")),
      h("div", { class: "x-overview" }, assetsCard(P.data.current), importCard(P.data.current.config)),
    );
    return;
  }
  const p = X.selected;
  let meta;
  try {
    meta = await api(`${fileUrl(p)}&meta=1`);
  } catch {
    X.selected = null;
    xSave();
    return renderViewer();
  }
  const name = p.split("/").pop();
  const crumbs = h(
    "div",
    { class: "x-crumbs" },
    ...p.split("/").flatMap((part, i, all) => [i ? h("span", { class: "sep" }, "/") : null, h(i === all.length - 1 ? "b" : "span", {}, part)]),
  );
  const info = h("span", { class: "x-meta" }, `${fmtSize(meta.size)} · ${fmtTime(meta.mtime)}${X.git?.[p] ? ` · git ${X.git[p]}` : ""}`);
  const tools = h("div", { class: "actions" });
  const body = h("div", { class: "x-body" });
  X.edit = null;
  const head = h(
    "div",
    { class: "x-head" },
    crumbs,
    info,
    tools,
    /\.html?$/i.test(name)
      ? h(
          "button",
          {
            title: "이 HTML 파일을 화면으로 열기 (허브와 다른 주소의 작은 파일 서버로)",
            onclick: async () => {
              try {
                openBrowserView((await post("/api/preview/html", { file: p })).url);
              } catch (e) {
                alertErr(e);
              }
            },
          },
          "화면으로 보기",
        )
      : null,
    h("button", { onclick: () => window.open(fileUrl(p), "_blank") }, "새 창"),
    h("button", { onclick: () => xSelect(null) }, "닫기"),
  );
  pane.replaceChildren(head, body);

  if (meta.kind === "text") {
    const res = await fetch(fileUrl(p));
    if (!res.ok) return body.replaceChildren(h("p", { class: "msg bad" }, (await res.json().catch(() => ({}))).error ?? "열지 못했습니다."));
    const original = (await res.text()).replace(/^﻿/, "").replace(/\r\n/g, "\n");
    openEditor({ p, name, meta, body, tools, crumbs, original });
  } else if (meta.kind === "image") {
    const img = h("img", { src: `${fileUrl(p)}&t=${meta.mtime}`, alt: name });
    const setZoom = (z) => {
      X.zoom = z;
      img.style.width = z === "fit" || !img.naturalWidth ? "" : `${img.naturalWidth * Number(z)}px`;
      img.classList.toggle("fit", z === "fit");
      for (const b of tools.querySelectorAll("button")) b.classList.toggle("on", b.dataset.z === z);
    };
    img.onload = () => {
      info.textContent += ` · ${img.naturalWidth}×${img.naturalHeight}`;
      setZoom(X.zoom);
    };
    for (const z of ["fit", "1", "2", "4"]) tools.append(h("button", { "data-z": z, onclick: () => setZoom(z) }, z === "fit" ? "맞춤" : `${z}배`));
    body.replaceChildren(h("div", { class: "x-image" }, img));
  } else if (meta.kind === "video") {
    body.replaceChildren(h("video", { src: fileUrl(p), controls: true, loop: true, class: "x-media" }));
  } else if (meta.kind === "audio") {
    body.replaceChildren(h("audio", { src: fileUrl(p), controls: true, class: "x-media" }));
  } else if (meta.kind === "model") {
    const view = modelViewUrl(`${fileUrl(p)}&t=${meta.mtime}`, name);
    tools.append(h("button", { onclick: () => window.open(view, "_blank") }, "크게 보기"));
    body.replaceChildren(h("iframe", { class: "x-model", src: view, title: `3D 모델 ${name}` }));
  } else {
    body.replaceChildren(h("p", { class: "msg" }, "여기서 미리 볼 수 없는 파일입니다."));
  }
}

// ---------- 글 파일 고치기 ----------
// 줄 번호 + textarea. Ctrl+S 저장, Tab은 공백 두 칸. 연 뒤에 다른 곳에서 바뀌면 저장할 때 묻습니다.
function openEditor({ p, name, meta, body, tools, crumbs, original }) {
  const ed = { path: p, base: meta.mtime, saved: original, dirty: false };
  X.edit = ed;
  const gutter = h("div", { class: "x-gutter" });
  const gutterInner = h("div");
  gutter.append(gutterInner);
  const area = h("textarea", { class: "x-textarea", spellcheck: "false", wrap: "off", autocomplete: "off" });
  area.value = original;
  const status = h("span", { class: "x-status" }, "");
  const saveBtn = h("button", { class: "primary", disabled: true }, "저장");
  tools.append(status, saveBtn);
  const dot = h("span", { class: "x-dirty", title: "저장하지 않음" }, "●");

  let lineCount = 0;
  const drawGutter = () => {
    const n = area.value.split("\n").length;
    if (n === lineCount) return;
    lineCount = n;
    gutterInner.textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
  };
  const syncScroll = () => (gutterInner.style.transform = `translateY(${-area.scrollTop}px)`);
  const setDirty = (v) => {
    ed.dirty = v;
    saveBtn.disabled = !v;
    status.textContent = v ? "바뀜" : status.textContent === "바뀜" ? "" : status.textContent;
    if (v && !dot.isConnected) crumbs.append(dot);
    if (!v) dot.remove();
  };

  async function save(force = false) {
    if (!ed.dirty && !force) return;
    if (/\.json$/i.test(name)) {
      try {
        JSON.parse(area.value);
      } catch (e) {
        if (!confirm(`JSON 형식이 맞지 않습니다 (${e.message}).\n그래도 저장할까요?`)) return;
      }
    }
    saveBtn.disabled = true;
    status.textContent = "저장 중…";
    const res = await fetch(fileUrl(p), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: area.value, baseMtime: ed.base, force }),
    });
    const r = await res.json().catch(() => ({}));
    if (res.status === 409) {
      status.textContent = "충돌";
      saveBtn.disabled = false;
      if (confirm("이 파일을 연 뒤에 다른 곳에서 바뀌었습니다.\n[확인] 내 내용으로 덮어쓰기\n[취소] 저장하지 않음 (다시 읽으려면 파일을 다시 누르세요)")) return save(true);
      return;
    }
    if (!res.ok) {
      status.textContent = "";
      saveBtn.disabled = false;
      return alert(r.error ?? "저장하지 못했습니다.");
    }
    ed.base = r.mtime;
    ed.saved = area.value;
    setDirty(false);
    status.textContent = `저장했습니다 ${new Date().toLocaleTimeString("ko-KR")}`;
    await xRefresh().catch(() => {});
    renderExplorer();
  }
  ed.save = save;

  area.addEventListener("input", () => {
    drawGutter();
    setDirty(area.value !== ed.saved);
  });
  area.addEventListener("scroll", syncScroll);
  area.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      save();
    } else if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = area;
      area.setRangeText("  ", s, en, "end");
      area.dispatchEvent(new Event("input"));
    }
  });
  saveBtn.onclick = () => save();
  drawGutter();
  body.replaceChildren(h("div", { class: "x-editor" }, gutter, area));
  body.classList.add("no-scroll");
}

// 저장하지 않은 내용이 있으면 다른 파일로 넘어가기 전에 묻습니다.
function confirmLeave() {
  if (!X.edit?.dirty) return true;
  return confirm("저장하지 않은 내용이 있습니다. 버리고 넘어갈까요?");
}
window.mhDirty = () => Boolean(X.edit?.dirty);
window.addEventListener("beforeunload", (e) => {
  if (X.edit?.dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ---------- 작업 화면 (프로젝트를 연 뒤) ----------
function renderWorkbench(cur) {
  const c = cur.config;
  if (X.dir !== cur.dir) {
    X.dir = cur.dir;
    X.open = new Set([""]);
    X.children = new Map();
    X.selected = null;
    X.overview = false;
    xLoad();
  }
  const nameOf = (list, id) => list.find((x) => x.id === id)?.name ?? id;
  $("#sb-left").textContent = c.kind === "plugin" ? `플러그인 작업 폴더   ${cur.dir}` : c.kind === "folder" ? cur.dir : `${nameOf(P.presets.profiles, c.profile)} · ${nameOf(P.presets.genres, c.genre)} · ${nameOf(P.presets.engines, c.engine)}   ${cur.dir}`;
  (async () => {
    await xRefresh().catch(() => {});
    renderExplorer();
    if (!X.edit?.dirty) renderViewer();
  })();
  if (typeof agentPoll === "function") agentPoll(true);
  if (typeof termEnsure === "function" && !$("#term").hidden) termEnsure();
}

$("#x-refresh").addEventListener("click", async () => {
  await xRefresh().catch(() => {});
  renderExplorer();
  if (!X.edit?.dirty) renderViewer(); // 고치던 내용은 지우지 않습니다
});

// 파일을 고르지 않았을 때 본문: 최소한의 안내만
function emptyState() {
  const c = P.data.current.config;
  return h(
    "div",
    { class: "empty" },
    h("h2", {}, c.name),
    h("p", { class: "msg" }, c.kind === "plugin" ? "플러그인 폴더입니다. 왼쪽 탐색기에서 파일을 고르면 여기서 보고 고칩니다. 에이전트에게 기능을 만들어 달라고 할 수 있습니다." : "왼쪽 탐색기에서 파일을 고르면 여기서 보고 고칩니다."),
    c.kind === "plugin"
      ? h(
          "div",
          { class: "empty-links" },
          h("button", { class: "link", onclick: () => openPlugins() }, "플러그인 관리 (검사)"),
          h("button", { class: "link", onclick: () => setActivity("tools") }, "도구 보기"),
        )
      : c.kind === "folder"
      ? h("div", { class: "empty-links" }, h("button", { class: "link", onclick: () => setActivity("tools") }, "도구 보기"))
      : h(
          "div",
          { class: "empty-links" },
          h("button", { class: "link", onclick: () => ((X.overview = true), renderViewer()) }, "에셋 목록 · 도구 결과 가져오기"),
          h("button", { class: "link", onclick: () => setActivity("tools") }, "도구 보기"),
        ),
  );
}

// 다른 창에서 파일을 고치고 돌아오면 다시 읽습니다.
window.addEventListener("focus", async () => {
  if (!X.dir || $("#workbench").hidden || MH.hidden) return;
  await xRefresh().catch(() => {});
  renderExplorer();
});

function assetsCard(cur) {
  return h(
    "div",
    { class: "card" },
    h("h2", {}, `에셋 ${cur.assets.length}개`),
    cur.assets.length
      ? h(
          "table",
          { class: "assets" },
          h("tr", {}, h("th", {}, "분류"), h("th", {}, "이름"), h("th", {}, "상태"), h("th", {}, "버전"), h("th", {}, "도구")),
          cur.assets.map((a) =>
            h("tr", {}, h("td", {}, a.category), h("td", {}, a.title, " ", h("small", {}, a.id)), h("td", {}, { review: "검토 대기", approved: "승인", rejected: "반려" }[a.status] ?? a.status), h("td", {}, `v${a.versions.at(-1)?.v ?? "-"}`), h("td", {}, a.versions.at(-1)?.tool ?? "")),
          ),
        )
      : h("p", { class: "msg" }, "아직 없습니다. 아래에서 도구 결과를 가져오면 여기에 정리됩니다."),
  );
}

function importCard(config) {
  const withOut = tools.filter((t) => t.files.outputDir);
  const toolSel = h("select", {}, h("option", { value: "" }, "도구 고르기"), withOut.map((t) => h("option", { value: t.id }, t.name)));
  const jobBox = h("div");
  const fileBox = h("div", { class: "files" });
  const category = h("select", {}, config.categories.map((c) => h("option", { value: c }, c)));
  const assetId = h("input", { placeholder: "hero-punch", autocomplete: "off" });
  const title = h("input", { placeholder: "주인공 주먹 공격", autocomplete: "off" });
  const msg = h("p", { class: "msg" });
  const btn = h("button", { class: "primary", disabled: true }, "프로젝트로 가져오기");

  const showFiles = (job) => {
    P.imp.job = job;
    fileBox.replaceChildren(
      ...job.files.map((f) =>
        h("label", { class: "file" }, h("input", { type: "checkbox", value: f.path, checked: f.selected }), ` ${f.path} `, h("small", {}, fmtSize(f.size))),
      ),
    );
    btn.disabled = false;
  };

  toolSel.onchange = async () => {
    P.imp.tool = toolSel.value;
    jobBox.replaceChildren();
    fileBox.replaceChildren();
    btn.disabled = true;
    if (!toolSel.value) return;
    const { outputs } = await api(`/api/tools/${toolSel.value}/outputs`);
    P.imp.outputs = outputs;
    if (!outputs.length) return jobBox.replaceChildren(h("p", { class: "msg" }, "이 도구의 결과 폴더에 가져올 것이 없습니다."));
    const jobSel = h(
      "select",
      {},
      outputs.map((o, i) => h("option", { value: i }, `${o.job} · ${new Date(o.modified).toLocaleString("ko-KR")} · 파일 ${o.files.length}개`)),
    );
    jobSel.onchange = () => showFiles(outputs[Number(jobSel.value)]);
    jobBox.replaceChildren(field("작업 (최근 것 먼저)", jobSel));
    showFiles(outputs[0]);
  };

  btn.onclick = async () => {
    const files = [...fileBox.querySelectorAll("input:checked")].map((x) => x.value);
    msg.className = "msg";
    try {
      const r = await post("/api/project/import", {
        tool: P.imp.tool,
        job: P.imp.job.job,
        files,
        category: category.value,
        assetId: assetId.value.trim(),
        title: title.value.trim(),
      });
      msg.textContent = `가져왔습니다: assets/${category.value}/${assetId.value.trim()}/v${r.version} (파일 ${r.files.length}개). 도구 쪽 원본은 그대로 둡니다.`;
      await loadProject();
    } catch (err) {
      msg.className = "msg bad";
      msg.textContent = err.message;
    }
  };

  return h(
    "div",
    { class: "card" },
    h("h2", {}, "도구 결과 가져오기"),
    h("p", { class: "msg" }, "도구가 자기 폴더에 만든 결과에서 파일을 골라 이 프로젝트의 에셋으로 복사합니다. 같은 에셋 이름으로 다시 가져오면 새 버전이 됩니다."),
    field("도구", toolSel),
    jobBox,
    fileBox,
    h("div", { class: "grid2" }, field("분류", category), field("에셋 이름 (폴더)", assetId, "영문 소문자, 숫자, -"), field("보이는 이름", title)),
    h("div", { class: "actions" }, btn),
    msg,
  );
}

loadProject().then(() => {
  const p = parent.MHShell.takePrompt?.(PJ.dir);
  if (p) agentPrefill(p);
}).catch((e) => {
  $("#welcome").hidden = false;
  $("#welcome").replaceChildren(h("p", { class: "msg bad" }, `허브에 연결하지 못했습니다: ${e.message}`));
});
