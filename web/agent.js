// 에이전트 창 (작업 화면 오른쪽). app.js의 h, $, api, post를 씁니다.
// 허브의 /api/agent/* 를 짧은 간격으로 읽어 새 사건(event)만 그립니다.
const AG_FIRST = 20; // 처음에 보여 줄 대화 사건 수 (빨리 켜지게 조금만)
const AG_PAGE = 100; // 위로 올릴 때 더 불러오는 수
const A = { attach: [], refs: [], conv: null, after: 0, engines: null, engine: store("makerhub.agent.engine") || "claude", running: false, items: new Map(), curText: null, timer: null, project: null };

const TOOL_LABEL = { mcp__makerhub__browser_open: "Chrome에서 열기", mcp__makerhub__browser_screenshot: "Chrome 화면 보기", mcp__makerhub__browser_act: "Chrome 조작", mcp__makerhub__browser_read: "Chrome 글·콘솔 읽기", mcp__makerhub__browser_eval: "Chrome에서 JS 실행", mcp__makerhub__browser_close: "Chrome 탭 닫기", mcp__makerhub__browser_wait: "승인·결과 기다림", mcp__makerhub__chat_list: "다른 대화 목록 보기", mcp__makerhub__chat_read: "다른 대화 읽기", mcp__makerhub__chat_send: "다른 대화에 보내기", mcp__makerhub__chat_new: "새 대화 열기", mcp__makerhub__terminal_run: "명령 실행", mcp__makerhub__terminal_read: "터미널 출력 보기", mcp__makerhub__terminal_close: "터미널 닫기", mcp__makerhub__terminal_wait: "승인·결과 기다림", mcp__makerhub__plugin_wait: "승인·결과 기다림", mcp__makerhub__plugin_call: "플러그인 실행", mcp__makerhub__plugin_list: "플러그인 목록 보기", Read: "읽음", Glob: "파일 찾기", Grep: "내용 찾기", LS: "목록", Edit: "고치기", Write: "쓰기", MultiEdit: "여러 곳 고치기", read: "읽음", glob: "파일 찾기", grep: "내용 찾기", ls: "목록" };

function agentOpen(open) {
  $(".wb").classList.toggle("agent-open", open);
  $("#tb-agent").classList.toggle("on", open);
  store("makerhub.agent.open", open ? "1" : "0");
  if (open) setTimeout(() => $("#ag-input")?.focus());
}
$("#tb-agent").addEventListener("click", () => agentOpen(!$(".wb").classList.contains("agent-open")));
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l" && !$("#workbench").hidden && !document.activeElement?.closest?.("#term")) {
    e.preventDefault();
    agentOpen(true);
  }
});

// 답 글 꾸미기는 m/md.js가 합니다. 여기는 코드 블록의 [복사]와 [터미널에서 실행]입니다.
const SHELL_LANG = /^(powershell|pwsh|ps1?|shell|sh|bash|zsh|cmd|bat|console|terminal)$/i;
const RISKY_CMD = /\b(Remove-Item|rm|rmdir|rd|del|erase|Format-Volume|format|Stop-Computer|Restart-Computer|shutdown|Clear-Content|Set-ExecutionPolicy|reg\s+delete)\b|\bgit\s+(push|reset|clean|checkout\s+--)|\bnpm\s+publish\b|\s-rf?\b|\s-Force\b|\s-Recurse\b/i;

// 명령 코드 블록: 프롬프트 표시(PS>, $)를 떼고 줄마다 나눕니다.
function cmdLines(code) {
  return code
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(PS[^>]*>|\$|>)\s+/, ""))
    .filter((l) => l.trim() && !/^\s*#/.test(l));
}

function codeBlock(lang, code) {
  const pre = h("pre", { class: "ag-code" }, code);
  const copy = h(
    "button",
    {
      class: "ag-code-btn",
      onclick: () =>
        navigator.clipboard
          ?.writeText(code)
          .then(() => {
            copy.textContent = "복사함";
            setTimeout(() => (copy.textContent = "복사"), 1200);
          })
          .catch(() => {}),
    },
    "복사",
  );
  const shell = SHELL_LANG.test(lang.trim());
  const run = shell
    ? h(
        "button",
        {
          class: "ag-code-btn primary",
          title: "아래 터미널에서 이 명령을 실행합니다. 실행 화면은 터미널에 그대로 보입니다.",
          onclick: async () => {
            const lines = cmdLines(code);
            if (!lines.length) return;
            const head = lines.length > 1 ? `명령 ${lines.length}줄을 차례로 실행합니다.\n\n${lines.join("\n")}` : lines[0];
            if (RISKY_CMD.test(lines.join("\n")) && !confirm(`지우기·덮어쓰기·되돌리기처럼 되돌리기 어려울 수 있는 명령이 들어 있습니다. 실행할까요?\n\n${head}`)) return;
            if (lines.length > 1 && !RISKY_CMD.test(lines.join("\n")) && !confirm(head)) return;
            try {
              await termRun(lines.join("\r"));
              run.textContent = "실행함";
              setTimeout(() => (run.textContent = "터미널에서 실행"), 1500);
            } catch (e) {
              alertErr(e);
            }
          },
        },
        "터미널에서 실행",
      )
    : null;
  return h("div", { class: "ag-codebox" }, h("div", { class: "ag-code-bar" }, h("span", { class: "ag-code-lang" }, lang.trim() || "코드"), h("span", { class: "grow" }), run, copy), pre);
}

function renderRich(el, text) {
  el.replaceChildren(...mdNodes(text, { code: codeNode, block: codeBlock, local: localLinkNodes }));
}

function agentScrollBottom(force) {
  const box = $("#ag-log");
  if (force || box.scrollTop + box.clientHeight >= box.scrollHeight - 80) box.scrollTop = box.scrollHeight;
}

// 플러그인 도구 실행 승인: 무엇을(무료/유료, 예상 비용) 어떤 입력으로 부르는지 보여 줍니다.
function pluginApprovalCard(ev) {
  const info = ev.plugin ?? {};
  const inp = ev.input ?? {};
  const status = h("span", { class: "ag-status" });
  const yes = h("button", { class: "primary", onclick: () => decide(ev.id, true) }, info.paid ? "승인하고 실행 (유료)" : "승인");
  const no = h("button", { onclick: () => decide(ev.id, false) }, "거절");
  const keep = info.paid ? null : h("button", { title: "이 대화에서 이 도구는 다시 묻지 않습니다", onclick: () => decide(ev.id, true, true) }, "이 대화에서 계속 허락");
  const cost = info.paid ? (info.costHint?.note ? `예상 비용: ${info.costHint.note}${info.costHint.source ? ` (출처: ${info.costHint.source})` : ""}` : "예상 비용: 설명 파일에 적혀 있지 않습니다.") : "무료 도구입니다.";
  const card = h(
    "div",
    { class: `ag-approval${info.paid ? " paid" : ""}` },
    h("div", { class: "ag-ap-head" }, h("b", {}, info.paid ? "유료 · 승인 필요" : "승인 필요"), h("span", {}, `${info.pluginName ?? inp.plugin} · ${info.toolTitle ?? inp.tool}을(를) 실행하려고 합니다`)),
    h("p", { class: "msg" }, cost),
    h("pre", { class: "ag-code" }, JSON.stringify(inp.arguments ?? {}, null, 2).slice(0, 3000)),
    h("div", { class: "actions" }, yes, keep, no, status),
  );
  return { card, yes, no, keep, status };
}

// 플러그인 실행 결과: 그림은 바로 보이고, 나머지는 파일 이름만
function pluginResult(ev) {
  const url = (name) => `/api/tools/${ev.plugin}/jobs/${ev.job}/file?name=${encodeURIComponent(name)}`;
  const imgs = (ev.files ?? []).filter((f) => f.type?.startsWith("image/")).slice(0, 6);
  const others = (ev.files ?? []).filter((f) => !f.type?.startsWith("image/"));
  return h(
    "div",
    { class: `ag-plugin-result ${ev.state}` },
    h("div", { class: "ag-ap-head" }, h("b", {}, ev.state === "done" ? "결과" : ev.state === "cancelled" ? "취소됨" : "실패"), h("span", {}, `${ev.pluginName} · ${ev.tool}`), ev.state !== "done" ? h("span", { class: "msg" }, ev.message ?? "") : null),
    imgs.length ? h("div", { class: "ag-thumbs" }, imgs.map((f) => h("a", { href: url(f.name), target: "_blank", rel: "noopener" }, h("img", { src: url(f.name), alt: f.name, loading: "lazy" })))) : null,
    others.length ? h("p", { class: "msg ag-files" }, ...others.flatMap((f, i) => [i ? ", " : "", MODEL_EXT.test(f.name) ? h("a", { class: "file-link", href: modelViewUrl(url(f.name), f.name), target: "_blank", rel: "noopener", title: "3D 모델 돌려 보기" }, f.name) : h("a", { class: "file-link", href: url(f.name), target: "_blank", rel: "noopener", title: "열기 (브라우저가 못 여는 파일은 내려받음)" }, f.name)])) : null,
  );
}

function approvalCard(ev) {
  if (ev.tool === "mcp__makerhub__plugin_call") return pluginApprovalCard(ev);
  if (ev.tool === "terminal_run") return termApprovalCard(ev);
  if (ev.tool === "browser") return browserApprovalCard(ev);
  const inp = ev.input ?? {};
  const file = inp.file_path ?? inp.path ?? inp.notebook_path ?? "";
  const preview = h("div", { class: "ag-preview" });
  if (ev.tool === "Edit" || ev.tool === "MultiEdit") {
    const edits = ev.tool === "MultiEdit" ? inp.edits ?? [] : [inp];
    for (const e of edits.slice(0, 5))
      preview.append(h("pre", { class: "ag-diff del" }, String(e.old_string ?? "").slice(0, 3000)), h("pre", { class: "ag-diff add" }, String(e.new_string ?? "").slice(0, 3000)));
  } else if (ev.tool === "Write") {
    preview.append(h("pre", { class: "ag-diff add" }, String(inp.content ?? "").slice(0, 4000)));
  } else if (ev.tool === "Delete") {
    preview.append(h("pre", { class: "ag-diff del" }, String(inp.content ?? "").slice(0, 3000) || "(빈 파일)"));
  } else if (ev.tool === "Binary") {
    preview.append(h("p", { class: "msg" }, inp.note ?? "글이 아닌 파일입니다."));
  } else {
    preview.append(h("pre", { class: "ag-code" }, JSON.stringify(inp, null, 2).slice(0, 3000)));
  }
  const status = h("span", { class: "ag-status" });
  const yes = h("button", { class: "primary", onclick: () => decide(ev.id, true) }, "승인");
  const no = h("button", { onclick: () => decide(ev.id, false) }, "거절");
  const verb =
    ev.tool === "Write" ? "새로 쓰려고 합니다" : ev.tool === "Edit" || ev.tool === "MultiEdit" ? "고치려고 합니다" : ev.tool === "Delete" ? "지우려고 합니다" : ev.tool === "Binary" ? (ev.op === "add" ? "새로 만들려고 합니다" : "바꾸려고 합니다") : `${ev.tool}을(를) 쓰려고 합니다`;
  const card = h(
    "div",
    { class: "ag-approval" },
    h("div", { class: "ag-ap-head" }, h("b", {}, "승인 필요"), h("span", {}, file ? `${relPath(file)} 파일을 ${verb}` : verb)),
    preview,
    h("div", { class: "actions" }, yes, no, status),
  );
  return { card, yes, no, status };
}

// 에이전트가 터미널에서 명령을 실행하려 할 때: 명령을 그대로 보여 주고 승인을 받습니다.
function termApprovalCard(ev) {
  const status = h("span", { class: "ag-status" });
  const yes = h("button", { class: "primary", onclick: () => decide(ev.id, true) }, "승인하고 실행");
  const no = h("button", { onclick: () => decide(ev.id, false) }, "거절");
  const card = h(
    "div",
    { class: "ag-approval" },
    h("div", { class: "ag-ap-head" }, h("b", {}, "승인 필요"), h("span", {}, "터미널에서 명령을 실행하려고 합니다")),
    h("pre", { class: "ag-code ag-cmd" }, String(ev.input?.command ?? "")),
    h("p", { class: "msg" }, `실행 위치: ${ev.input?.cwd ?? ""} · 에이전트 터미널 탭에서 실행되고, 거기서 Ctrl+C로 멈출 수 있습니다.`),
    h("div", { class: "actions" }, yes, no, status),
  );
  return { card, yes, no, status };
}

// 확인용 Chrome: 바깥 사이트를 처음 열 때, 페이지 안에서 JS를 실행할 때
function browserApprovalCard(ev) {
  const inp = ev.input ?? {};
  const status = h("span", { class: "ag-status" });
  const yes = h("button", { class: "primary", onclick: () => decide(ev.id, true) }, "승인");
  const no = h("button", { onclick: () => decide(ev.id, false) }, "거절");
  const site = inp.action === "바깥 사이트 열기";
  const card = h(
    "div",
    { class: "ag-approval" },
    h("div", { class: "ag-ap-head" }, h("b", {}, "승인 필요"), h("span", {}, site ? "확인용 Chrome에서 바깥 사이트를 열려고 합니다" : "확인용 Chrome의 페이지 안에서 JS를 실행하려고 합니다")),
    h("pre", { class: "ag-code ag-cmd" }, site ? String(inp.url ?? "") : String(inp.code ?? "").slice(0, 4000)),
    h("p", { class: "msg" }, site ? "승인하면 이 프로젝트에서 이 사이트는 다시 묻지 않습니다. 페이지에 적힌 글이 에이전트를 속이려 할 수 있어, 이번 일에서는 명령 실행을 자동으로 승인하지 않습니다." : `페이지: ${inp.url ?? ""}`),
    h("div", { class: "actions" }, yes, no, status),
  );
  return { card, yes, no, status };
}

// 에이전트 명령이 실행된 터미널 탭을 엽니다.
function termOpenButton(tab) {
  return h("button", { class: "link", onclick: () => termShowTab(tab) }, "터미널 보기");
}

function relPath(p) {
  const root = (P.data?.current?.dir ?? "").replace(/\\/g, "/").toLowerCase();
  const n = String(p).replace(/\\/g, "/");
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

// `코드` 조각: 프로젝트 파일 경로면 누르면 왼쪽 탐색기에서 엽니다.

// 경로가 프로젝트에 실제로 있는지 (파일이면 "file", 폴더면 "dir", 없으면 null). 답이 오는 동안 같은 경로를 여러 번 물으므로 기억해 둡니다.
const PATH_SEEN = new Map();
// 답이 `v1/a.glb`, `collision.glb`처럼 경로 끝부분만 쓴 파일은 프로젝트에서 그 끝으로 끝나는 파일을 찾아 잇습니다.
// 돌려주는 값: { kind: "file" | "dir", rel: 실제 경로 } 또는 null
function pathKind(rel) {
  const key = `${P.data?.current?.dir ?? ""}|${rel}`;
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
function codeNode(text) {
  return fileCode(text, xReveal, (rel) => `탐색기에서 열기: ${rel}`) ?? h("code", {}, ...localLinkNodes(text));
}

async function decide(id, allow, remember = false) {
  try {
    await post("/api/agent/decide", { id, allow, remember });
    agentPoll();
  } catch (e) {
    alertErr(e);
  }
}

function agentAppend(ev) {
  const log = A.logEl ?? $("#ag-log");
  if (ev.kind === "text") {
    closeSteps();
    A.lastStep = "답을 쓰는 중";
    if (!A.curText) {
      A.curText = { el: h("div", { class: "ag-msg ai md" }), text: "" };
      log.append(A.curText.el);
    }
    A.curText.text += ev.text;
    renderRich(A.curText.el, A.curText.text.replace(/^\s+/, ""));
    return;
  }
  if (ev.kind !== "turn") A.curText = null;
  if (!["turn", "tool", "tool-error", "approval-result", "auto", "image"].includes(ev.kind)) closeSteps();
  // 에이전트가 읽은 그림: 이어서 읽은 것끼리 한 줄에 모읍니다. 누르면 크게 열립니다.
  if (ev.kind === "image") {
    if (!A.seenBox?.isConnected || log.lastElementChild !== A.seenBox) {
      A.seenThumbs = h("div", { class: "ag-thumbs" });
      A.seenBox = h("div", { class: "ag-seen" }, h("div", { class: "ag-seen-head" }, "에이전트가 본 그림"), A.seenThumbs);
      log.append(A.seenBox);
    }
    A.seenThumbs.append(h("a", { href: attachUrl(ev.name), target: "_blank", rel: "noopener", title: ev.from ?? ev.label }, h("img", { src: attachUrl(ev.name), alt: ev.label, loading: "lazy" })));
    return;
  } // 승인 카드·알림이 끼면 다음 과정은 새 묶음으로
  if (ev.kind === "turn") return;
  if (ev.kind === "user") {
    closeSteps();
    A.turnStart = ev.t;
    A.lastStep = "시작하는 중";
    log.append(
      h(
        "div",
        { class: `ag-msg user${ev.from ? " from-chat" : ""}` },
        h("div", { class: "ag-who" }, ev.from ? `↪ ${ev.from.projectName} · ${ev.from.title} ${ev.from.created ? "대화가 이 일을 맡기려고 연 새 대화" : "대화에서 온 메시지"}` : ev.engine === "cursor" ? "나 → Cursor" : "나 → Claude"),
        h("div", { class: "ag-p" }, ev.text),
        ev.refs?.length ? h("div", { class: "ag-thumbs" }, ev.refs.map((d) => h("span", { class: "ag-chip", title: d }, "📁 ", baseName(d)))) : null,
        ev.files?.length ? h("div", { class: "ag-thumbs" }, ev.files.map((f) => (f.image ? h("a", { href: attachUrl(f.name), target: "_blank", rel: "noopener" }, h("img", { src: attachUrl(f.name), alt: f.label, loading: "lazy" })) : h("span", { class: "ag-chip" }, "📄 ", f.label)))) : null,
      ),
    );
  } else if (ev.kind === "tool") {
    const label = `${TOOL_LABEL[ev.name] ?? ev.name} ${relPath(ev.detail ?? "")}`.trim();
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool", title: label }, h("span", { class: "ag-tool-name" }, TOOL_LABEL[ev.name] ?? ev.name), " ", h("span", {}, relPath(ev.detail ?? ""))), label);
  } else if (ev.kind === "skip") {
    const label = `건너뜀 · ${ev.what} (${ev.why})`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto del", title: label }, h("span", { class: "ag-tool-name" }, "건너뜀"), " ", h("code", {}, ev.what), ` · ${ev.why}`), label);
  } else if (ev.kind === "auto" && ev.tool === "plugin") {
    const what = ev.paid ? "자동 승인 · 유료 플러그인" : "자동 승인 · 플러그인";
    const label = `${what} ${ev.plugin ?? ""}${ev.cost ? ` (${ev.cost})` : ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto", title: label }, h("span", { class: "ag-tool-name" }, what), " ", h("span", {}, ev.plugin ?? ""), ev.cost ? ` · ${ev.cost}` : null), label);
  } else if (ev.kind === "auto" && ev.tool === "terminal_run") {
    const label = `자동 승인 · 명령 ${ev.command ?? ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto", title: label }, h("span", { class: "ag-tool-name" }, "자동 승인 · 명령"), " ", h("code", {}, ev.command ?? "")), label);
  } else if (ev.kind === "auto" && ev.tool === "browser") {
    const label = `자동 승인 · Chrome ${ev.command ?? ""}`;
    A.lastStep = label;
    addStep(h("div", { class: "ag-tool auto", title: label }, h("span", { class: "ag-tool-name" }, "자동 승인 · Chrome"), " ", h("code", {}, ev.command ?? "")), label);
  } else if (ev.kind === "auto") {
    const verb = { Write: "쓰기", Delete: "지우기", Edit: "고치기" }[ev.tool] ?? "고치기";
    const label = `자동 승인 · ${verb} ${relPath(ev.file ?? "")}`;
    A.lastStep = label;
    addStep(h("div", { class: `ag-tool auto${ev.tool === "Delete" ? " del" : ""}`, title: ev.kept ? `${label}\n보관: ${ev.kept}` : label }, h("span", { class: "ag-tool-name" }, "자동 승인"), " ", h("span", {}, `${verb} ${relPath(ev.file ?? "")}${ev.kept ? " (보관함에 둠)" : ""}`)), label);
  } else if (ev.kind === "tool-error") {
    addStep(h("div", { class: "ag-tool bad" }, ev.text), ev.text);
  } else if (ev.kind === "done") {
    closeSteps();
    const sec = A.turnStart ? Math.max(0, Math.round((ev.t - A.turnStart) / 1000)) : null;
    const word = { ok: "✓ 답장 완료", stopped: "■ 멈춤", error: "✕ 오류로 끝남" }[ev.result] ?? "✓ 끝";
    log.append(h("div", { class: `ag-done ${ev.result ?? "ok"}` }, h("span", {}, word + (sec !== null ? ` · ${fmtSec(sec)}` : ""))));
    A.turnStart = null;
  } else if (ev.kind === "approval") {
    const c = approvalCard(ev);
    A.items.set(ev.id, c);
    log.append(c.card);
  } else if (ev.kind === "approval-result") {
    const c = A.items.get(ev.id);
    if (c) {
      c.yes.remove();
      c.no.remove();
      c.keep?.remove();
      c.status.textContent = ev.allow ? (ev.remembered ? "승인했습니다 (이 대화에서 계속 허락)" : "승인했습니다") : ev.by === "user" ? "거절했습니다" : ev.by === "timeout" ? "시간이 지나 거절됐습니다" : "멈춰서 거절됐습니다";
      c.status.className = `ag-status ${ev.allow ? "ok" : "bad"}`;
    }
  } else if (ev.kind === "error") {
    log.append(h("div", { class: "ag-note bad" }, ev.text));
  } else if (ev.kind === "info") {
    log.append(h("div", { class: "ag-note" }, ev.text));
  } else if (ev.kind === "term") {
    log.append(h("div", { class: "ag-note ag-term" }, `${ev.label}에서 실행: `, h("code", {}, ev.command), " ", termOpenButton(ev.tab)));
    // 방금 일어난 일이면 터미널 탭 목록을 새로 받고, 터미널이 열려 있으면 그 탭을 보여 줍니다.
    if (!A.logEl && Date.now() - (ev.t ?? 0) < 15000 && typeof ptyTabs === "function") {
      if (!$("#term").hidden) termShowTab(ev.tab);
      else ptyTabs();
    }
  } else if (ev.kind === "term-end") {
    const word = { ok: "명령 끝 · 성공", failed: "명령 끝 · 실패", running: "명령이 계속 실행 중", closed: "터미널 닫음" }[ev.state] ?? "명령 끝";
    log.append(h("div", { class: `ag-note ag-term ${ev.state === "failed" ? "bad" : ""}` }, `${ev.label} · ${word}`, ...(ev.urls ?? []).flatMap((u) => [" ", ...localLinkNodes(u)]), ...(ev.state === "closed" ? [] : [" ", termOpenButton(ev.tab)])));
  } else if (ev.kind === "plugin-result") {
    log.append(pluginResult(ev));
  }
}

function renderEngines() {
  const sel = $("#ag-engine");
  const e = A.engines;
  if (!e) return;
  const opts = Object.entries(e).map(([id, x]) => [id, !x.available, `${x.name}${!x.available ? " (없음)" : !x.loggedIn ? " (로그인 필요)" : ""}${x.canWrite ? "" : " · 읽기 전용"}`]);
  const optKey = JSON.stringify(opts);
  if (sel.dataset.key !== optKey) {
    sel.dataset.key = optKey;
    sel.replaceChildren(...opts.map(([id, off, label]) => h("option", { value: id, disabled: off }, label)));
  }
  if (!e[A.engine]?.available) A.engine = Object.keys(e).find((k) => e[k].available) ?? "claude";
  sel.value = A.engine;
  // 엔진 옆 모델 고르기 (로그인한 엔진만)
  const mbox = $("#ag-model-box");
  // 모델은 대화마다 기억합니다. 대화를 바꾸면 그 대화의 모델이 보입니다.
  const mkey = `${A.engine}|${e[A.engine]?.loggedIn}|${A.conv}|${A.models?.[A.engine] ?? ""}`;
  if (mbox && mbox.dataset.engine !== mkey) {
    mbox.dataset.engine = mkey;
    const onPick = (m) => {
      (A.models ??= {})[A.engine] = m;
      mbox.dataset.engine = `${A.engine}|${e[A.engine]?.loggedIn}|${A.conv}|${m}`;
    };
    mbox.replaceChildren(e[A.engine]?.loggedIn && typeof modelPicker === "function" ? modelPicker(A.engine, (t, bad) => bad && alertErr(new Error(t)), onPick, { chat: A.conv, current: A.models?.[A.engine] ?? "" }) : "");
  }
  const cur = e[A.engine];
  const hint = $("#ag-hint");
  // 바뀐 것이 없으면 다시 그리지 않습니다 (2초마다 다시 그리면 버튼 누르는 중에 사라집니다).
  const hintKey = `${A.engine}|${cur?.available}|${cur?.loggedIn}|${cur?.canWrite}|${cur?.loginCommand}`;
  if (hint.dataset.key === hintKey) return;
  hint.dataset.key = hintKey;
  if (cur && cur.available && !cur.loggedIn) {
    hint.hidden = false;
    const msg = h("p", { class: "ag-hint-msg" }, A.loginWatch?.engine === A.engine ? "터미널에서 로그인하는 중입니다. 끝나면 여기서 자동으로 확인합니다." : "");
    const run = h(
      "button",
      {
        class: "primary",
        onclick: async () => {
          try {
            await termRun(cur.loginCommand ?? "");
            loginWatch(A.engine);
            msg.textContent = "아래 터미널에서 로그인 명령을 실행했습니다. 열리는 브라우저에서 로그인하면 여기서 자동으로 확인합니다.";
          } catch (e) {
            msg.textContent = e.message;
          }
        },
      },
      "터미널에서 실행",
    );
    const copy = h(
      "button",
      {
        onclick: () =>
          navigator.clipboard
            ?.writeText(cur.loginCommand ?? "")
            .then(() => (msg.textContent = "명령을 복사했습니다. 다른 PowerShell에 붙여 넣어 실행해도 됩니다."))
            .catch(() => (msg.textContent = "복사하지 못했습니다. 위 명령을 직접 골라 복사해 주세요.")),
      },
      "명령 복사",
    );
    hint.replaceChildren(
      h("b", {}, `${cur.name} 로그인이 필요합니다.`),
      h("p", {}, "[터미널에서 실행]을 누르면 아래 터미널 창에서 이 명령이 실행되고, 열리는 브라우저에서 로그인하면 됩니다."),
      h("pre", { class: "ag-code" }, cur.loginCommand ?? ""),
      h("div", { class: "ag-hint-btns" }, run, copy),
      msg,
    );
  } else if (cur && !cur.canWrite) {
    hint.hidden = false;
    hint.replaceChildren(h("p", {}, `${cur.name}는 읽기 전용입니다. 파일을 읽고 답하거나 제안만 합니다.`));
  } else hint.hidden = true;
}

// 터미널에서 로그인 명령을 실행한 뒤 5분 동안 4초마다 로그인됐는지 봅니다.
function loginWatch(engine) {
  clearInterval(A.loginWatch?.timer);
  const started = Date.now();
  A.loginWatch = {
    engine,
    timer: setInterval(async () => {
      if (Date.now() - started > 5 * 60 * 1000) {
        clearInterval(A.loginWatch.timer);
        A.loginWatch = null;
        return;
      }
      try {
        const s = await api("/api/agent/state?after=999999999&fresh=1");
        A.engines = s.engines;
        if (s.engines?.[engine]?.loggedIn) {
          clearInterval(A.loginWatch.timer);
          A.loginWatch = null;
          renderEngines();
          $("#ag-log").append(h("div", { class: "ag-note" }, `${s.engines[engine].name}에 로그인했습니다. 이제 보낼 수 있습니다.`));
          agentScrollBottom(true);
        }
      } catch {}
    }, 4000),
  };
}

function renderRunning() {
  const btn = $("#ag-send");
  btn.textContent = A.running ? "대기열에 넣기" : "보내기";
  btn.title = A.running ? "지금 작업이 끝나면 이어서 보냅니다 (Enter)" : "";
  $("#ag-working").hidden = !A.running;
  $(".agent")?.classList.toggle("ag-is-running", A.running);
  if (A.running) {
    $("#ag-working-time").textContent = A.turnStart ? fmtSec(Math.max(0, Math.round((Date.now() - A.turnStart) / 1000))) : "";
    $("#ag-working-last").textContent = A.lastStep ?? "";
    if (!A.tick) A.tick = setInterval(renderRunning, 1000);
  } else {
    clearInterval(A.tick);
    A.tick = null;
  }
}

const fmtSec = (s) => (s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`);

// 에이전트가 파일을 읽고 찾는 과정은 한 묶음으로 모읍니다 (Cursor처럼 접었다 폈다).
// 작업하는 동안은 펼쳐 두고, 답 글이 나오거나 끝나면 접습니다. 사용자가 직접 연 묶음은 그대로 둡니다.
function addStep(node, label) {
  if (!A.steps?.el.isConnected) {
    const title = h("span", { class: "ag-steps-title" });
    const last = h("span", { class: "ag-steps-last" });
    const body = h("div", { class: "ag-steps-body" });
    const el = h("details", { class: "ag-steps" }, h("summary", { onclick: () => (el.dataset.user = "1") }, title, last), body);
    el.open = true;
    (A.logEl ?? $("#ag-log")).append(el);
    A.steps = { el, body, title, last, n: 0 };
  }
  const g = A.steps;
  g.body.append(node);
  g.n++;
  g.title.textContent = `작업 과정 · ${g.n}단계`;
  g.last.textContent = label;
  g.body.scrollTop = g.body.scrollHeight;
}

function closeSteps() {
  if (A.steps?.el.isConnected && !A.steps.el.dataset.user) A.steps.el.open = false;
  A.steps = null;
}

async function agentPoll(fresh = false) {
  clearTimeout(A.timer);
  A.timer = null;
  if ($("#workbench").hidden || !P.data?.current || MH.hidden) return;
  // 프로젝트가 바뀌면 처음부터 다시 그립니다.
  if (A.project !== P.data.current.dir) {
    A.project = P.data.current.dir;
    A.after = 0;
    A.items.clear();
    A.curText = null;
    A.attach = [];
    renderAttach();
    $("#ag-log").replaceChildren();
  }
  try {
    let s = await api(`/api/agent/state?after=${A.after}&limit=${AG_FIRST}${fresh ? "&fresh=1" : ""}`);
    // 다른 대화로 바뀌었으면(이 창, 다른 창, 휴대폰 어디서든) 처음부터 다시 그립니다.
    if (s.conv?.id && A.conv !== s.conv.id) {
      const first = A.conv === null;
      A.conv = s.conv.id;
      if (!first || A.after) {
        A.after = 0;
        A.items.clear();
        A.curText = null;
        $("#ag-log").replaceChildren();
        s = await api(`/api/agent/state?after=0&limit=${AG_FIRST}`);
      }
      if (!$("#ag-list").hidden) agentList();
    }
    PJ.chat = A.conv;
    $("#ag-title").textContent = s.conv?.title ?? "";
    renderOthers(s.others ?? []);
    if (JSON.stringify(s.refs ?? []) !== JSON.stringify(A.refs)) {
      A.refs = s.refs ?? [];
      renderRefs();
    }
    A.engines = s.engines;
    if (s.models) A.models = s.models;
    if (A.after === 0 && s.engine) A.engine = store("makerhub.agent.engine") || s.engine;
    renderEngines();
    if (A.after === 0) {
      A.hasMore = s.hasMore === true;
      A.firstSeq = s.events[0]?.seq ?? null;
      A.justLoaded = s.events.length > 0; // 처음 열면 맨 아래(최근)부터 보여 줌
    }
    A.pending = new Set(s.pending ?? []);
    for (const ev of s.events) {
      if (ev.seq <= A.after) continue; // 동시에 두 번 읽었을 때 같은 사건을 두 번 그리지 않게
      agentAppend(ev);
      A.after = ev.seq;
    }
    if (s.events.length) agentScrollBottom(A.justLoaded);
    A.justLoaded = false;
    // 처음 몇 개가 화면을 다 채우지 못하면 위로 올릴 수가 없으니 바로 더 불러옵니다.
    const lg = $("#ag-log");
    if (A.hasMore && lg.scrollHeight <= lg.clientHeight + 80) agentLoadOlder();
    A.running = s.running;
    renderRunning();
    renderQueue(s.queue);
    renderMode(s);
  } catch {}
  A.timer = setTimeout(agentPoll, A.running ? 350 : 2000);
}

// 실행 방식 (Cursor의 Run Mode처럼, 이 프로젝트만)
const RUN_MODES = [
  ["ask", "매번 묻기", "파일을 바꾸거나 명령을 실행할 때마다 묻습니다."],
  ["safe", "안전한 것만 자동", "파일 고치기, 보통 명령, 무료 플러그인은 바로 합니다. 프로젝트 밖 파일, git push·reset, 배포, 유료 도구처럼 위험한 일만 묻습니다."],
  ["skip", "위험하면 건너뛰기", "승인 창이 뜨지 않습니다. 위험한 일과 유료 도구는 건너뛰고 다음 일로 넘어갑니다. 걸어 두고 잘 때 알맞습니다."],
  ["all", "전부 실행", "승인 창이 뜨지 않고 위험한 일과 유료 도구도 모두 실행합니다(프로젝트 밖 파일 지우기, git push, 돈이 드는 생성 포함). 되돌리지 못하고 돈이 나갈 수 있습니다. 드라이브나 프로젝트 통째로 지우기, PC·MakerHub 끄기만 건너뜁니다."],
];
for (const [id, name, help] of RUN_MODES) $("#ag-mode").append(h("option", { value: id, title: help }, name));
// 인터넷 사용 (이 프로젝트): 켜면 에이전트가 확인용 Chrome으로 바깥 사이트를 엽니다.
const NET_HELP = "인터넷 사용 (이 프로젝트)\n\n켜면 에이전트가 확인용 Chrome으로 바깥 사이트를 열어 볼 수 있습니다. 매번 묻기에서는 처음 여는 사이트마다 묻습니다. 바깥 페이지를 본 뒤에는 명령을 자동으로 실행하지 않습니다.\n꺼져 있어도 이 PC 주소(localhost)의 게임·페이지는 열어 확인합니다.";
function renderNet(on) {
  const b = $("#ag-net");
  A.net = Boolean(on);
  b.classList.toggle("on", A.net);
  b.textContent = A.net ? "🌐 인터넷 켜짐" : "🌐";
  b.title = `${NET_HELP}\n\n지금: ${A.net ? "켜짐" : "꺼짐"} (누르면 ${A.net ? "끔" : "켬"})`;
}
$("#ag-net").addEventListener("click", async () => {
  if (!A.net && !confirm("이 프로젝트에서 인터넷 사용을 켤까요?\n\n에이전트가 확인용 Chrome으로 바깥 사이트를 열어 볼 수 있습니다. 매번 묻기에서는 처음 여는 사이트마다 묻고, 바깥 페이지를 본 뒤에는 명령을 자동으로 실행하지 않습니다.")) return;
  try {
    renderNet((await post("/api/agent/net", { net: !A.net })).net);
  } catch (err) {
    alertErr(err);
  }
});
$("#ag-chrome").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    await post("/api/browser/show", {});
  } catch (err) {
    alertErr(err);
  } finally {
    b.disabled = false;
  }
});
function renderMode(s) {
  if ("net" in s) renderNet(s.net);
  const b = $("#ag-mode");
  A.mode = s.mode;
  if (document.activeElement !== b) b.value = s.mode;
  b.className = `ag-mode ${s.mode}`;
  b.title = `실행 방식 (이 프로젝트)\n\n${RUN_MODES.map(([, name, help]) => `${name}: ${help}`).join("\n\n")}`;
}
$("#ag-mode").addEventListener("change", async (e) => {
  const b = e.target;
  const mode = b.value;
  b.blur();
  if (mode === "all" && !confirm("전부 실행으로 바꿀까요?\n\n프로젝트 밖 파일 지우기, git push·reset, 배포, PC 설정 바꾸기, 돈이 드는 유료 도구까지 묻지 않고 실행합니다. 되돌리지 못하고 돈이 나갈 수 있습니다.")) return void (b.value = A.mode);
  try {
    renderMode(await post("/api/agent/mode", { mode }));
  } catch (err) {
    b.value = A.mode;
    alertErr(err);
  }
});

// 대기 중인 메시지: 지금 답이 끝나면 차례로 보냅니다. 보내기 전에는 [취소]할 수 있습니다.
// 같은 프로젝트에서 일하는 중이거나 승인을 기다리는 다른 대화. 누르면 그 대화로 갑니다.
function renderOthers(others) {
  let box = $("#ag-others");
  if (!box) {
    box = h("div", { id: "ag-others", class: "ag-others" });
    $("#ag-title").after(box);
  }
  const key = JSON.stringify(others);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = !others.length;
  box.replaceChildren(
    h("span", { class: "ag-others-label" }, "다른 대화"),
    ...others.map((c) =>
      h(
        "button",
        { class: `ag-other ${c.pending ? "pending" : c.running ? "running" : "queued"}`, title: `${c.title}
${c.pending ? "승인을 기다립니다" : c.running ? "일하는 중" : "자리가 나기를 기다리는 중"} · 누르면 이 대화로 갑니다`, onclick: () => post("/api/agent/switch", { id: c.id }).then(() => agentPoll(), alertErr) },
        h("i", { class: "dot" }),
        c.title,
        c.pending ? ` · 승인 ${c.pending}` : "",
      ),
    ),
  );
}

function renderQueue(queue = []) {
  const box = $("#ag-queue");
  if (!box) return;
  const key = JSON.stringify(queue);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = !queue.length;
  box.replaceChildren(
    ...queue.map((q, i) =>
      h(
        "div",
        { class: "ag-queue-item" },
        h("span", { class: "ag-queue-tag" }, i ? `대기 ${i + 1}` : "다음에 보냄"),
        h("span", { class: "ag-queue-text", title: q.text }, (q.from ? `↪ ${q.from.title}: ` : "") + q.text + (q.files ? ` (파일 ${q.files}개)` : "")),
        h("button", { class: "link", onclick: async () => renderQueue((await post("/api/agent/unqueue", { id: q.id }).catch(alertErr))?.queue ?? []) }, "취소"),
      ),
    ),
  );
}

async function agentSend() {
  const box = $("#ag-input");
  const text = box.value.trim();
  if (!text) return;
  // 보내는 동안(Cursor는 몇 초 걸릴 수 있음) 친 글이 지워지지 않게, 입력칸은 보내기 전에 비웁니다.
  // 앞 메시지를 아직 보내는 중이어도 막지 않습니다. 허브가 대기열에 넣습니다.
  box.value = "";
  const files = A.attach;
  A.attach = [];
  renderAttach();
  try {
    const r = await post("/api/agent/send", { engine: A.engine, text, attachments: files.map((x) => x.name) });
    if (r.queued) renderQueue(r.queue);
    else {
      A.refs = [];
      renderRefs();
      A.running = true;
      renderRunning();
    }
    agentPoll();
    setTimeout(() => agentScrollBottom(true), 400);
  } catch (e) {
    // 못 보냈으면 글을 되돌립니다 (그사이 친 글은 뒤에 붙임).
    box.value = box.value.trim() ? `${text}\n${box.value}` : text;
    A.attach = [...files, ...A.attach];
    renderAttach();
    $("#ag-log").append(h("div", { class: "ag-note bad" }, e.message));
    agentScrollBottom(true);
  }
}

$("#ag-send").addEventListener("click", agentSend);
$("#ag-stop").addEventListener("click", async () => {
  await post("/api/agent/stop").catch(alertErr);
  agentPoll();
});
$("#ag-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    agentSend();
  }
});
$("#ag-engine").addEventListener("change", (e) => {
  A.engine = e.target.value;
  store("makerhub.agent.engine", A.engine);
  renderEngines();
});
$("#ag-new").addEventListener("click", async () => {
  try {
    await post("/api/agent/new");
    agentPoll();
    if (!$("#ag-list").hidden) agentList();
  } catch (e) {
    alertErr(e);
  }
});

// ---------- 대화 목록 ----------
const agTime = (ms) => {
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
};
async function agentList() {
  const box = $("#ag-list");
  let list;
  try {
    list = (await api("/api/agent/sessions")).sessions;
  } catch (e) {
    box.replaceChildren(h("p", { class: "msg bad" }, e.message));
    return;
  }
  const act = async (path, b) => {
    try {
      await post(path, b);
      await agentPoll();
      await agentList();
    } catch (e) {
      alertErr(e);
    }
  };
  box.replaceChildren(
    h("div", { class: "ag-list-head" }, h("span", {}, `대화 ${list.filter((c) => !c.empty).length}개`), h("span", { class: "grow" }), h("button", { onclick: () => act("/api/agent/new") }, "＋ 새 대화")),
    ...list.map((c) =>
      h(
        "div",
        { class: `ag-conv${c.current ? " on" : ""}`, onclick: () => !c.current && act("/api/agent/switch", { id: c.id }).then(() => ($("#ag-list").hidden = true)) },
        h("i", { class: `ag-conv-dot${c.pending ? " pending" : c.running ? " running" : c.queue ? " queued" : ""}`, title: c.pending ? "승인 기다리는 중" : c.running ? "일하는 중" : c.queue ? "보낼 메시지가 기다리는 중" : "" }),
        h("div", { class: "t" }, h("b", {}, c.title), h("small", {}, [c.pending ? "승인 필요" : c.running ? "일하는 중" : null, agTime(c.updated), c.messages ? `메시지 ${c.messages}개` : "비어 있음", c.engine === "cursor" ? "Cursor" : c.engine === "claude" ? "Claude" : null].filter(Boolean).join(" · "))),
        c.empty
          ? null
          : h(
              "button",
              {
                class: "icon",
                title: "이름 바꾸기",
                onclick: (e) => {
                  e.stopPropagation();
                  const t = prompt("대화 이름", c.title);
                  if (t != null) act("/api/agent/rename", { id: c.id, title: t });
                },
              },
              "✎",
            ),
        c.empty
          ? null
          : h(
              "button",
              {
                class: "icon",
                title: "지우기",
                onclick: (e) => {
                  e.stopPropagation();
                  if (confirm(`"${c.title}" 대화를 지울까요? 되돌릴 수 없습니다.`)) act("/api/agent/delete", { id: c.id });
                },
              },
              "🗑",
            ),
      ),
    ),
  );
}
$("#ag-list-btn").addEventListener("click", () => {
  const box = $("#ag-list");
  box.hidden = !box.hidden;
  $("#ag-list-btn").classList.toggle("on", !box.hidden);
  if (!box.hidden) agentList();
});
$("#ag-refresh").addEventListener("click", () => agentPoll(true));

agentOpen(store("makerhub.agent.open") !== "0");
setInterval(() => {
  if (!A.timer) agentPoll();
}, 3000);
agentPoll();


// ---------- 그림·파일 붙이기, 참고 폴더 ----------
const attachUrl = (name) => pj(`/api/agent/attach-file?name=${encodeURIComponent(name)}`);
const baseName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() ?? p;

function agentNote(text, bad = false) {
  $("#ag-log").append(h("div", { class: `ag-note${bad ? " bad" : ""}` }, text));
  agentScrollBottom(true);
}

function renderAttach() {
  const box = $("#ag-attach");
  box.hidden = !A.attach.length;
  box.replaceChildren(
    ...A.attach.map((x, i) =>
      h(
        "span",
        { class: "ag-chip", title: x.label },
        x.image ? h("img", { src: attachUrl(x.name), alt: "" }) : "📄",
        h("span", { class: "ag-chip-name" }, x.label),
        h("button", { class: "ag-chip-x", title: "빼기", onclick: () => (A.attach.splice(i, 1), renderAttach()) }, "×"),
      ),
    ),
  );
}

function renderRefs() {
  const box = $("#ag-refs");
  box.hidden = !A.refs.length;
  box.replaceChildren(
    h("span", { class: "ag-chips-label" }, "참고 폴더"),
    ...A.refs.map((d) =>
      h(
        "span",
        { class: "ag-chip", title: d },
        "📁 ",
        h("span", { class: "ag-chip-name" }, baseName(d)),
        h(
          "button",
          {
            class: "ag-chip-x",
            title: "빼기",
            onclick: async () => {
              try {
                A.refs = (await post("/api/agent/refs", { dir: d, on: false })).refs;
                renderRefs();
              } catch (e) {
                agentNote(e.message, true);
              }
            },
          },
          "×",
        ),
      ),
    ),
  );
}

// 다른 화면(플러그인 관리)이 에이전트 입력칸에 글을 넣습니다. 보내기는 사람이 누릅니다.
function agentPrefill(text) {
  setActivity("explorer");
  agentOpen(true);
  const box = $("#ag-input");
  box.value = text;
  box.dispatchEvent(new Event("input"));
  box.focus();
}

async function uploadFile(file) {
  const res = await fetch(`/api/agent/attach?name=${encodeURIComponent(file.name || "image.png")}`, { method: "POST", body: file });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error ?? `HTTP ${res.status}`);
  A.attach.push(r);
  renderAttach();
}

async function addRef(dir) {
  const r = await post("/api/agent/refs", { dir, on: true });
  A.refs = r.refs;
  renderRefs();
}

// 데스크톱 앱: Windows 탐색기에서 끌어다 놓은 파일·폴더의 실제 경로가 옵니다 (src-tauri/src/main.rs).
window.makerhubDrop = async (paths) => {
  if ($("#workbench").hidden || !P.data?.current) return;
  if (!$(".wb").classList.contains("agent-open")) agentOpen(true);
  for (const p of paths ?? []) {
    try {
      const r = await post("/api/agent/attach-path", { path: p });
      if (r.ref) {
        A.refs = r.refs;
        renderRefs();
      } else {
        A.attach.push(r);
        renderAttach();
      }
    } catch (e) {
      agentNote(e.message, true);
    }
  }
};

(() => {
  const panel = $("#agent");
  panel.addEventListener("dragover", (e) => {
    e.preventDefault();
    panel.classList.add("ag-drop");
  });
  panel.addEventListener("dragleave", (e) => {
    if (!panel.contains(e.relatedTarget)) panel.classList.remove("ag-drop");
  });
  panel.addEventListener("drop", async (e) => {
    e.preventDefault();
    panel.classList.remove("ag-drop");
    // MakerHub 탐색기에서 끌어 온 파일·폴더: 경로를 입력칸에 넣습니다.
    const inner = e.dataTransfer.getData("text/x-makerhub-path");
    if (inner) {
      const box = $("#ag-input");
      const ins = `\`${inner}\` `;
      const at = box.selectionStart ?? box.value.length;
      box.value = box.value.slice(0, at) + ins + box.value.slice(at);
      box.focus();
      return;
    }
    const items = [...(e.dataTransfer.items ?? [])];
    const files = [...(e.dataTransfer.files ?? [])];
    for (let i = 0; i < files.length; i++) {
      const entry = items[i]?.webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        agentNote(`"${files[i].name}" 폴더: 브라우저에서는 폴더 위치를 알 수 없습니다. 아래 📁 버튼으로 고르거나, 데스크톱 앱에서 끌어다 놓아 주세요.`, true);
        continue;
      }
      try {
        await uploadFile(files[i]);
      } catch (err) {
        agentNote(`${files[i].name}: ${err.message}`, true);
      }
    }
  });
  $("#ag-input").addEventListener("paste", async (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) {
      try {
        await uploadFile(f);
      } catch (err) {
        agentNote(err.message, true);
      }
    }
  });
  const picker = h("input", { type: "file", multiple: true, hidden: true });
  picker.onchange = async () => {
    for (const f of picker.files) {
      try {
        await uploadFile(f);
      } catch (err) {
        agentNote(`${f.name}: ${err.message}`, true);
      }
    }
    picker.value = "";
  };
  document.body.append(picker);
  $("#ag-add-file").onclick = () => picker.click();
  $("#ag-add-ref").onclick = async () => {
    try {
      const dir = await browseFolder("에이전트가 참고할 폴더를 고르세요 (다음에 보내는 메시지에만 붙습니다)", P.data?.current?.dir);
      if (dir) await addRef(dir);
    } catch (e) {
      agentNote(e.message, true);
    }
  };
})();

// ---------- 오래된 대화 나눠 불러오기 (위로 올리면 더 나옴) ----------
async function agentLoadOlder() {
  if (A.loadingOlder || !A.hasMore || !A.firstSeq) return;
  A.loadingOlder = true;
  const log = $("#ag-log");
  const note = h("div", { class: "ag-note ag-older" }, "이전 대화를 불러오는 중…");
  log.prepend(note);
  const conv = A.conv;
  try {
    const r = await api(`/api/agent/older?before=${A.firstSeq}&limit=${AG_PAGE}`);
    if (A.conv !== conv) return;
    // 지금 그리던 상태를 잠깐 치워 두고, 오래된 것을 따로 그린 뒤 맨 위에 붙입니다.
    const keep = { curText: A.curText, steps: A.steps, turnStart: A.turnStart, lastStep: A.lastStep };
    const box = h("div");
    A.logEl = box;
    A.curText = null;
    A.steps = null;
    const ids = [];
    try {
      for (const ev of r.events) {
        agentAppend(ev);
        if (ev.kind === "approval") ids.push(ev.id);
      }
      if (typeof closeSteps === "function") closeSteps();
    } finally {
      A.logEl = null;
      Object.assign(A, keep);
    }
    // 이미 끝난 승인 요청은 단추를 치웁니다.
    for (const id of ids) {
      const c = A.items.get(id);
      if (!c || A.pending?.has(id) || !c.yes?.isConnected) continue;
      c.yes.remove();
      c.no.remove();
      c.keep?.remove();
      if (!c.status.textContent) c.status.textContent = "끝난 요청";
    }
    const oldH = log.scrollHeight;
    const oldTop = log.scrollTop;
    note.remove();
    log.prepend(...box.childNodes);
    log.scrollTop = oldTop + (log.scrollHeight - oldH);
    A.hasMore = r.hasMore === true;
    A.firstSeq = r.events[0]?.seq ?? A.firstSeq;
  } catch (e) {
    note.textContent = `이전 대화를 불러오지 못했습니다: ${e.message}`;
    setTimeout(() => note.remove(), 3000);
  } finally {
    note.remove();
    A.loadingOlder = false;
  }
}
$("#ag-log").addEventListener("scroll", (e) => {
  if (e.target.scrollTop < 80) agentLoadOlder();
});
