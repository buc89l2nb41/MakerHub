// 에이전트 창 (작업 화면 오른쪽). app.js의 h, $, api, post를 씁니다.
// 허브의 /api/agent/* 를 짧은 간격으로 읽어 새 사건(event)만 그립니다.
const A = { attach: [], refs: [], conv: null, after: 0, engines: null, engine: store("makerhub.agent.engine") || "claude", running: false, items: new Map(), curText: null, timer: null, project: null };

const TOOL_LABEL = { mcp__makerhub__plugin_call: "플러그인 실행", mcp__makerhub__plugin_list: "플러그인 목록 보기", Read: "읽음", Glob: "파일 찾기", Grep: "내용 찾기", LS: "목록", Edit: "고치기", Write: "쓰기", MultiEdit: "여러 곳 고치기", read: "읽음", glob: "파일 찾기", grep: "내용 찾기", ls: "목록" };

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

// 아주 작은 글 꾸미기: ``` 코드 블록, `코드`, **굵게**, 줄바꿈. 나머지는 글 그대로 (HTML은 넣지 않음).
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
  // 글과 ```언어\n코드``` 블록을 차례로 나눕니다. 답이 오는 중이라 닫히지 않은 블록도 끝까지 코드로 봅니다.
  const out = [];
  const para = (part) => {
    if (!part.trim()) return;
    const p = h("div", { class: "ag-p" });
    for (const seg of part.replace(/^\n+|\n+$/g, "").split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
      if (!seg) continue;
      if (seg.startsWith("`") && seg.endsWith("`")) p.append(h("code", {}, seg.slice(1, -1)));
      else if (seg.startsWith("**") && seg.endsWith("**")) p.append(h("b", {}, seg.slice(2, -2)));
      else p.append(seg);
    }
    out.push(p);
  };
  let last = 0;
  for (const m of text.matchAll(/```([^\n`]*)\n([\s\S]*?)(?:\n?```|$)/g)) {
    para(text.slice(last, m.index));
    out.push(codeBlock(m[1] ?? "", m[2].replace(/\n$/, "")));
    last = m.index + m[0].length;
  }
  para(text.slice(last));
  el.replaceChildren(...out);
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
    others.length ? h("p", { class: "msg" }, others.map((f) => f.name).join(", ")) : null,
  );
}

function approvalCard(ev) {
  if (ev.tool === "mcp__makerhub__plugin_call") return pluginApprovalCard(ev);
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

function relPath(p) {
  const root = (P.data?.current?.dir ?? "").replace(/\\/g, "/").toLowerCase();
  const n = String(p).replace(/\\/g, "/");
  return root && n.toLowerCase().startsWith(root + "/") ? n.slice(root.length + 1) : n;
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
  const log = $("#ag-log");
  if (ev.kind === "text") {
    if (!A.curText) {
      A.curText = { el: h("div", { class: "ag-msg ai" }), text: "" };
      log.append(A.curText.el);
    }
    A.curText.text += ev.text;
    renderRich(A.curText.el, A.curText.text.replace(/^\s+/, ""));
    return;
  }
  if (ev.kind !== "turn") A.curText = null;
  if (ev.kind === "turn") return;
  if (ev.kind === "user") {
    log.append(
      h(
        "div",
        { class: "ag-msg user" },
        h("div", { class: "ag-who" }, ev.engine === "cursor" ? "나 → Cursor" : "나 → Claude"),
        h("div", { class: "ag-p" }, ev.text),
        ev.files?.length ? h("div", { class: "ag-thumbs" }, ev.files.map((f) => (f.image ? h("a", { href: attachUrl(f.name), target: "_blank", rel: "noopener" }, h("img", { src: attachUrl(f.name), alt: f.label, loading: "lazy" })) : h("span", { class: "ag-chip" }, "📄 ", f.label)))) : null,
      ),
    );
  } else if (ev.kind === "tool") {
    log.append(h("div", { class: "ag-tool" }, h("span", { class: "ag-tool-name" }, TOOL_LABEL[ev.name] ?? ev.name), " ", h("span", {}, relPath(ev.detail ?? ""))));
  } else if (ev.kind === "tool-error") {
    log.append(h("div", { class: "ag-tool bad" }, ev.text));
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
  if (mbox && mbox.dataset.engine !== `${A.engine}|${e[A.engine]?.loggedIn}`) {
    mbox.dataset.engine = `${A.engine}|${e[A.engine]?.loggedIn}`;
    mbox.replaceChildren(e[A.engine]?.loggedIn && typeof modelPicker === "function" ? modelPicker(A.engine, (t, bad) => bad && alertErr(new Error(t))) : "");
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
  btn.textContent = A.running ? "멈추기" : "보내기";
  btn.className = A.running ? "" : "primary";
  $("#ag-busy").hidden = !A.running;
}

async function agentPoll(fresh = false) {
  clearTimeout(A.timer);
  A.timer = null;
  if ($("#workbench").hidden || !P.data?.current) return;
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
    let s = await api(`/api/agent/state?after=${A.after}${fresh ? "&fresh=1" : ""}`);
    // 다른 대화로 바뀌었으면(이 창, 다른 창, 휴대폰 어디서든) 처음부터 다시 그립니다.
    if (s.conv?.id && A.conv !== s.conv.id) {
      const first = A.conv === null;
      A.conv = s.conv.id;
      if (!first || A.after) {
        A.after = 0;
        A.items.clear();
        A.curText = null;
        $("#ag-log").replaceChildren();
        s = await api(`/api/agent/state?after=0`);
      }
      if (!$("#ag-list").hidden) agentList();
    }
    $("#ag-title").textContent = s.conv?.title ?? "";
    if (JSON.stringify(s.refs ?? []) !== JSON.stringify(A.refs)) {
      A.refs = s.refs ?? [];
      renderRefs();
    }
    A.engines = s.engines;
    if (A.after === 0 && s.engine) A.engine = store("makerhub.agent.engine") || s.engine;
    renderEngines();
    for (const ev of s.events) {
      if (ev.seq <= A.after) continue; // 동시에 두 번 읽었을 때 같은 사건을 두 번 그리지 않게
      agentAppend(ev);
      A.after = ev.seq;
    }
    if (s.events.length) agentScrollBottom(false);
    A.running = s.running;
    renderRunning();
  } catch {}
  A.timer = setTimeout(agentPoll, A.running ? 350 : 2000);
}

async function agentSend() {
  if (A.running) {
    await post("/api/agent/stop").catch(alertErr);
    return agentPoll();
  }
  const box = $("#ag-input");
  const text = box.value.trim();
  if (!text) return;
  try {
    await post("/api/agent/send", { engine: A.engine, text, attachments: A.attach.map((x) => x.name) });
    box.value = "";
    A.attach = [];
    renderAttach();
    A.running = true;
    renderRunning();
    agentPoll();
    setTimeout(() => agentScrollBottom(true), 400);
  } catch (e) {
    $("#ag-log").append(h("div", { class: "ag-note bad" }, e.message));
    agentScrollBottom(true);
  }
}

$("#ag-send").addEventListener("click", agentSend);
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
        h("div", { class: "t" }, h("b", {}, c.title), h("small", {}, [agTime(c.updated), c.messages ? `메시지 ${c.messages}개` : "비어 있음", c.engine === "cursor" ? "Cursor" : c.engine === "claude" ? "Claude" : null].filter(Boolean).join(" · "))),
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
const attachUrl = (name) => `/api/agent/attach-file?name=${encodeURIComponent(name)}`;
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
            title: "이 대화에서 빼기",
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
      const dir = await browseFolder("에이전트가 참고할 폴더를 고르세요 (이 대화에서 읽을 수 있게 됩니다)", P.data?.current?.dir);
      if (dir) await addRef(dir);
    } catch (e) {
      agentNote(e.message, true);
    }
  };
})();
