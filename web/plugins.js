// PC 화면의 "플러그인 관리" 창: 붙인 도구 점검·설치·키 설정·검사·떼기, 그리고 새로 붙이기
// (추천 플러그인 / MakerHub 플러그인 폴더). 다른 프로그램을 플러그인으로 바꾸는 AI용 안내서를 보고 복사합니다.
// app.js의 h, $, api, post, refresh, browseFolder를 씁니다.
const KIND_TEXT = { mcp: "MCP 플러그인", web: "웹 화면 도구", app: "PC 프로그램" };

async function openPlugins(startTab = null) {
  if ($("dialog.plugins")) return;
  const dlg = h("dialog", { class: "dlg plugins" });
  const listBox = h("div", { class: "pl-list" });
  const addBox = h("div", { class: "pl-add" });
  const note = h("p", { class: "msg wz-note" });
  dlg.append(
    h("h2", {}, "플러그인 관리"),
    h("div", { class: "w-recent-head" }, "붙인 플러그인"),
    listBox,
    h("div", { class: "w-recent-head pl-add-head" }, "붙이기"),
    addBox,
    note,
    h("div", { class: "dlg-actions" }, h("button", { onclick: () => dlg.close() }, "닫기")),
  );
  dlg.addEventListener("close", () => {
    clearInterval(timer);
    dlg.remove();
    refresh();
  });
  document.body.append(dlg);
  dlg.showModal();

  let data = null;
  let timer = null;
  const openEnv = new Set(); // 키 설정을 펼친 도구
  const checks = new Map(); // id → { running, result, paid }
  let tab = startTab ?? "catalog";
  const say = (t, bad) => {
    note.className = `msg wz-note${bad ? " bad" : ""}`;
    note.textContent = t ?? "";
  };
  const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null));
  const busy = () => dlg.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);

  async function load(force, redrawAdd = force) {
    if (!force && busy()) return; // 입력하는 중에는 다시 그리지 않습니다
    try {
      data = await api("/api/plugins");
    } catch (e) {
      return say(e.message, true);
    }
    drawList();
    if (redrawAdd || !addBox.firstChild) drawAdd();
  }

  // 실패하면 입력한 칸은 그대로 둡니다.
  async function act(fn, done) {
    let ok = false;
    try {
      await fn();
      ok = true;
      if (done) say(done);
    } catch (e) {
      say(e.message, true);
    }
    await load(true, ok);
  }

  // ---------- 붙인 플러그인 ----------
  function drawList() {
    const rows = data.tools.map((t) => {
      const problems = t.check?.problems ?? [];
      const badges = [h("span", { class: "setup-badge" }, KIND_TEXT[t.kind] ?? t.kind), t.external ? h("span", { class: "setup-badge" }, "외부 프로그램") : null];
      const btns = [];
      if (t.install?.command && !t.installed) btns.push(h("button", { onclick: () => act(() => post(`/api/tools/${t.id}/install`), `${t.name} 설치를 시작했습니다. 끝나면 상태가 바뀝니다.`) }, "설치"));
      if (t.env.length) {
        const n = t.env.filter((e) => e.set).length;
        btns.push(
          h(
            "button",
            {
              onclick: () => {
                openEnv.has(t.id) ? openEnv.delete(t.id) : openEnv.add(t.id);
                drawList();
              },
            },
            `키 ${n}/${t.env.length}`,
          ),
        );
      }
      if (t.kind === "mcp") btns.push(h("button", { disabled: checks.get(t.id)?.running, onclick: () => runCheck(t, false) }, checks.get(t.id)?.running ? "검사 중…" : "검사"));
      if (!t.external) btns.push(h("button", { title: "탐색기·편집기·에이전트로 이 플러그인 폴더를 엽니다", onclick: () => openWorkspace(t.dir) }, "폴더 열기"));
      btns.push(
        h(
          "button",
          {
            onclick: () => {
              const what = t.external ? "목록에서 빼고 허브가 적어 둔 실행 정보도 지웁니다. 프로그램 자체는 그대로입니다." : "목록에서만 뺍니다. 도구 폴더는 그대로입니다.";
              if (confirm(`${t.name}을(를) 뗄까요? ${what}`)) act(() => post("/api/plugins/remove", { id: t.id }), `${t.name}을(를) 뗐습니다.`);
            },
          },
          "떼기",
        ),
      );
      const env = openEnv.has(t.id)
        ? h(
            "div",
            { class: "pl-env" },
            t.env.map((e) => {
              const input = h("input", { type: e.secret ? "password" : "text", autocomplete: "off", placeholder: e.set ? "저장됨 (바꾸려면 새 값)" : "비어 있음" });
              const save = h("button", { onclick: () => act(() => post(`/api/tools/${t.id}/settings`, { env: { [e.name]: input.value } }), input.value ? `${e.label}을(를) 저장했습니다. 켜져 있으면 다시 켜야 들어갑니다.` : `${e.label}을(를) 비웠습니다.`) }, "저장");
              return h("div", { class: "env-row" }, h("label", {}, e.label, e.required ? " *" : ""), input, save, e.note ? h("span", { class: "note" }, `${e.name} · ${e.note}`) : h("span", { class: "note" }, e.name));
            }),
            h("p", { class: "msg" }, "값은 이 PC의 허브 설정에만 저장되고, 켤 때 환경 변수로 넘어갑니다. 빈 칸으로 저장하면 지웁니다."),
          )
        : null;
      return h(
        "div",
        { class: "pl-item" },
        h(
          "div",
          { class: "setup-row" },
          h("span", { class: `dot ${t.state}` }),
          h(
            "div",
            { class: "setup-main" },
            h("div", { class: "setup-name" }, t.name, ...badges.filter(Boolean)),
            h("p", { class: "msg" }, t.summary || (t.external ? t.run.command : t.dir)),
            problems.length ? h("ul", { class: "pl-problems" }, problems.map((p) => h("li", {}, p))) : h("p", { class: "msg pl-ok" }, "점검 이상 없음"),
          ),
          h("div", { class: "pl-btns" }, btns),
        ),
        env,
        checkBox(t),
      );
    });
    const errs = (data.loadErrors ?? []).map((e) => h("div", { class: "setup-row" }, h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, "읽지 못한 폴더"), h("p", { class: "msg bad" }, `${e.dir}: ${e.error}`))));
    put(listBox, rows.length || errs.length ? h("div", { class: "setup-list" }, rows, errs) : h("p", { class: "msg" }, "아직 붙인 플러그인이 없습니다. 아래에서 붙입니다."));
  }

  // ---------- 붙이기 ----------
  function drawAdd() {
    const tabs = [
      ["catalog", "추천 플러그인"],
      ["folder", "MakerHub 플러그인"],
    ];
    const bar = h(
      "div",
      { class: "pl-tabs" },
      tabs.map(([k, label]) =>
        h(
          "button",
          {
            class: tab === k ? "on" : "",
            onclick: () => {
              tab = k;
              say("");
              drawAdd();
            },
          },
          label,
        ),
      ),
    );
    if (tab !== "catalog" && tab !== "folder") tab = "catalog";
    put(addBox, bar, tab === "catalog" ? catalogPane() : folderPane());
  }

  function catalogPane() {
    const items = data.catalog.filter((c) => !c.connected);
    if (!items.length) return h("p", { class: "msg" }, "추천 플러그인을 모두 붙였습니다.");
    return h(
      "div",
      { class: "setup-list" },
      items.map((c) =>
        h(
          "div",
          { class: "setup-row" },
          h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, c.name, c.paid ? h("span", { class: "setup-badge need" }, "유료 기능 있음") : null), h("p", { class: "msg" }, c.summary), c.note ? h("p", { class: "msg" }, c.note) : null),
          c.ready ? h("button", { onclick: () => act(() => post("/api/plugins/connect", { dir: c.dir }), `${c.name}을(를) 붙였습니다.`) }, "붙이기") : null,
        ),
      ),
    );
  }

  function folderPane() {
    const dir = h("input", { placeholder: "D:\\Plugins\\some-plugin", autocomplete: "off" });
    const pick = h(
      "button",
      {
        onclick: async () => {
          const p = await browseFolder("붙일 플러그인 폴더를 고르세요 (makerhub-plugin.json이 있는 폴더)", dir.value);
          if (p) dir.value = p;
        },
      },
      "폴더 고르기…",
    );
    const add = h("button", { class: "primary", onclick: () => dir.value.trim() && act(() => post("/api/plugins/connect", { dir: dir.value.trim() }), "붙였습니다.") }, "붙이기");
    return h(
      "div",
      { class: "pl-form" },
      h("p", { class: "msg" }, "MakerHub용으로 만들어진 플러그인을 붙입니다. 내가 만든 것이든 다른 사람이 나눠 준 것이든, 폴더 맨 위에 makerhub-plugin.json(예전 이름 tool.json)이 있으면 됩니다. 받은 플러그인은 붙인 뒤 [검사]로 먼저 확인해 보세요."),
      h("div", { class: "pl-line" }, dir, pick, add),
      h(
        "div",
        { class: "pl-convert" },
        h("b", {}, "다른 프로그램을 MakerHub 플러그인으로 바꾸려면"),
        h("p", { class: "msg" }, "아래 안내서를 복사해 그 프로그램 폴더에서 쓰는 AI 에이전트(Claude Code, Cursor 등)에게 붙여 넣으면, 에이전트가 MakerHub에 맞는 설명 파일과 MCP 서버를 더해 줍니다. 끝나면 위 칸에 그 폴더를 넣어 붙이고 [검사]로 확인합니다."),
        h("div", { class: "pl-line" }, h("button", { onclick: () => agentGuideDialog(say) }, "AI용 안내서 보기"), h("button", { onclick: () => copyAgentGuide(say) }, "안내서 복사"), h("span", { class: "grow" })),
      ),
    );
  }

  // ---------- 검사 ----------
  async function runCheck(t, paid) {
    checks.set(t.id, { running: true, paid });
    drawList();
    say(`${t.name} 검사 중입니다. 설치가 필요하면 몇 분 걸릴 수 있습니다…`);
    try {
      const r = await post("/api/plugins/check", { id: t.id, paid });
      checks.set(t.id, { running: false, result: r, paid });
      say(r.ok ? `${t.name} 검사를 통과했습니다.` : `${t.name} 검사에서 실패한 항목이 있습니다.`, !r.ok);
    } catch (e) {
      checks.set(t.id, { running: false, result: { ok: false, output: e.message }, paid });
      say(e.message, true);
    }
    drawList();
  }

  function checkBox(t) {
    const c = checks.get(t.id);
    if (!c?.result) return null;
    const lines = c.result.output.split(/\r?\n/).filter((l) => /^(통과|실패|주의|정보)/.test(l.trim()));
    const hasPaid = Object.values(t.actions ?? {}).some((a) => a.paid);
    return h(
      "div",
      { class: "pl-check" },
      h(
        "div",
        { class: "pl-check-lines" },
        (lines.length ? lines : [c.result.output.trim().slice(-2000) || "결과가 없습니다."]).map((l) => h("div", { class: /^실패/.test(l) ? "bad" : /^주의/.test(l) ? "warn" : /^통과/.test(l) ? "ok" : "" }, l)),
      ),
      hasPaid && !c.paid
        ? h(
            "div",
            { class: "pl-line" },
            h("p", { class: "msg grow" }, "유료 거부 검사는 건너뛰었습니다. 유료 도구를 승인 없이 불러서 거부하는지 보는 검사입니다. 약속을 지킨 플러그인이면 돈이 나가지 않지만, 믿을 수 있는 플러그인에만 하세요."),
            h(
              "button",
              {
                onclick: () => {
                  if (confirm(`${t.name}의 유료 도구를 승인 없이 불러 거부하는지 검사합니다. 플러그인이 약속을 어기면 실제로 돈이 나갈 수 있습니다. 할까요?`)) runCheck(t, true);
                },
              },
              "유료 거부 검사까지",
            ),
          )
        : null,
    );
  }

  // ---------- 플러그인 폴더를 작업 폴더로 열기 ----------
  async function openWorkspace(dir, prompt) {
    try {
      if (typeof confirmLeave === "function" && !confirmLeave()) return;
      await post("/api/projects/open", { dir });
      dlg.close();
      await loadProject();
      setActivity("explorer");
      if (prompt) {
        agentOpen(true);
        const box = $("#ag-input");
        if (box) {
          box.value = prompt;
          box.dispatchEvent(new Event("input"));
          box.focus();
        }
      }
    } catch (e) {
      say(e.message, true);
    }
  }

  await load(true);
  timer = setInterval(() => load(false), 3000);
}

// 안내서(마크다운)를 화면 요소로 그립니다. 제목, 문단, 목록, 인용, 코드 블록, 표, `코드`, **굵게**, [링크](주소)만 다룹니다.
function mdRender(text) {
  const root = h("div", { class: "md" });
  const inline = (s) => {
    const out = [];
    const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\([^)]+\)/g;
    let last = 0;
    for (const m of s.matchAll(re)) {
      if (m.index > last) out.push(s.slice(last, m.index));
      out.push(m[1] != null ? h("code", {}, m[1]) : m[2] != null ? h("b", {}, ...inline(m[2])) : m[3]);
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (l.startsWith("```")) {
      const buf = [];
      while (++i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i]);
      root.append(h("pre", {}, buf.join("\n")));
    } else if (/^#{1,4} /.test(l)) {
      const n = l.match(/^#+/)[0].length;
      root.append(h(`h${Math.min(n + 2, 6)}`, {}, ...inline(l.replace(/^#+ /, ""))));
    } else if (l.startsWith("|")) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith("|"); i++) if (!/^\|[\s:-]+\|/.test(lines[i]) || /[^\s|:-]/.test(lines[i])) rows.push(lines[i]);
      i--;
      const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      root.append(h("table", {}, rows.map((r, k) => h("tr", {}, cells(r).map((c) => h(k ? "td" : "th", {}, ...inline(c)))))));
    } else if (/^(\d+\.|-) /.test(l)) {
      const ordered = /^\d+\./.test(l);
      const list = h(ordered ? "ol" : "ul", {});
      for (; i < lines.length && /^(\d+\.|-) /.test(lines[i]); i++) list.append(h("li", {}, ...inline(lines[i].replace(/^(\d+\.|-) /, ""))));
      i--;
      root.append(list);
    } else if (l.startsWith(">")) root.append(h("blockquote", {}, ...inline(l.replace(/^>\s?/, ""))));
    else root.append(h("p", {}, ...inline(l)));
  }
  return root;
}

// ---------- AI용 안내서 (다른 프로그램을 MakerHub 플러그인으로 바꾸기) ----------
async function loadAgentGuide() {
  return (await api("/api/plugins/agent-guide")).text;
}
async function copyAgentGuide(say) {
  try {
    await navigator.clipboard.writeText(await loadAgentGuide());
    say?.("안내서를 복사했습니다. 그 프로그램 폴더에서 쓰는 AI 에이전트에게 붙여 넣으세요.");
  } catch (e) {
    say?.(`복사하지 못했습니다: ${e.message}. [AI용 안내서 보기]에서 원문을 골라 복사해 주세요.`, true);
  }
}
async function agentGuideDialog(say) {
  let text;
  try {
    text = await loadAgentGuide();
  } catch (e) {
    return say?.(e.message, true);
  }
  const dlg = h("dialog", { class: "dlg guide-dlg" });
  const view = h("div", { class: "guide-view" }, mdRender(text));
  const raw = h("textarea", { class: "guide-raw", readonly: true, spellcheck: "false" });
  raw.value = text;
  raw.hidden = true;
  const note = h("span", { class: "msg grow" });
  const toggle = h(
    "button",
    {
      onclick: () => {
        raw.hidden = !raw.hidden;
        view.hidden = !raw.hidden;
        toggle.textContent = raw.hidden ? "원문 보기" : "읽기 좋게 보기";
      },
    },
    "원문 보기",
  );
  const copy = h(
    "button",
    {
      class: "primary",
      onclick: () =>
        navigator.clipboard
          .writeText(text)
          .then(() => (note.textContent = "복사했습니다."))
          .catch(() => {
            raw.hidden = false;
            view.hidden = true;
            raw.select();
            note.textContent = "자동 복사가 안 돼서 원문을 골라 두었습니다. Ctrl+C로 복사하세요.";
          }),
    },
    "전체 복사",
  );
  dlg.append(
    h("h2", {}, "MakerHub 플러그인으로 바꾸기 (AI 에이전트용)"),
    h("p", { class: "msg" }, "이 안내서를 통째로 복사해, 바꾸려는 프로그램 폴더에서 일하는 AI 에이전트에게 붙여 넣습니다. 경로는 이 PC에 맞게 채워져 있습니다."),
    view,
    raw,
    h("div", { class: "dlg-actions" }, note, toggle, copy, h("button", { onclick: () => dlg.close() }, "닫기")),
  );
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
