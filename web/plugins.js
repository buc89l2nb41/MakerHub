// PC 화면의 "플러그인 관리" 창: 붙인 도구 점검·설치·키 설정·검사·떼기, 그리고 새로 붙이기
// (추천 플러그인 / MakerHub 플러그인 폴더 / 일반 프로그램)와 플러그인 만들기(틀, AI, 안내서).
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
      ["external", "일반 프로그램"],
      ["create", "플러그인 만들기"],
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
    put(addBox, bar, tab === "catalog" ? catalogPane() : tab === "folder" ? folderPane() : tab === "external" ? externalPane() : createPane());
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
    );
  }

  function externalPane() {
    const kind = h("select", {}, h("option", { value: "app" }, "PC 프로그램 (.exe) — 켜고 끄기만"), h("option", { value: "web" }, "웹 화면이 있는 프로그램 — 명령 + 포트"), h("option", { value: "mcp" }, "MCP 서버 — 에이전트용 도구"));
    const f = {
      name: h("input", { placeholder: "예: Blender", autocomplete: "off" }),
      summary: h("input", { placeholder: "한 줄 설명 (선택)", autocomplete: "off" }),
      path: h("input", { placeholder: "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe", autocomplete: "off" }),
      args: h("input", { placeholder: "실행할 때 넣을 인자 (선택)", autocomplete: "off" }),
      command: h("input", { placeholder: "예: python main.py --listen", autocomplete: "off" }),
      cwd: h("input", { placeholder: "D:\\Tools\\ComfyUI", autocomplete: "off" }),
      port: h("input", { type: "number", min: 1, max: 65535, placeholder: "8188" }),
      page: h("input", { placeholder: "/ (처음 열 주소, 선택)", autocomplete: "off" }),
      env: h("input", { placeholder: "API 키 이름 (선택, 예: OPENAI_API_KEY)", autocomplete: "off" }),
    };
    const pickDir = h(
      "button",
      {
        onclick: async () => {
          const p = await browseFolder("실행 폴더를 고르세요", f.cwd.value);
          if (p) f.cwd.value = p;
        },
      },
      "폴더…",
    );
    const help = h("p", { class: "msg" });
    const fields = h("div", { class: "pl-fields" });
    const row = (label, ...el) => h("label", { class: "pl-field" }, h("span", {}, label), h("div", { class: "pl-line" }, ...el));
    function drawFields() {
      const k = kind.value;
      help.textContent =
        k === "app"
          ? "Blender, Aseprite처럼 창이 뜨는 프로그램입니다. MakerHub에서 켜고 끌 수 있고, 휴대폰에서도 켤 수 있습니다. 에이전트가 직접 조작하지는 않습니다."
          : k === "web"
            ? "ComfyUI처럼 명령으로 켜면 이 PC의 포트에 웹 화면이 뜨는 프로그램입니다. 켜지면 MakerHub 탭에서 그 화면을 엽니다."
            : "MCP 서버를 붙이면 그 안의 도구 목록을 볼 수 있습니다. 비용·영향을 허브가 모르기 때문에 실행할 때마다 한 번 더 확인합니다.";
      put(
        fields,
        row("이름", f.name),
        row("설명", f.summary),
        k === "app" ? [row("실행 파일", f.path), row("인자", f.args), row("실행 폴더 (선택)", f.cwd, pickDir)] : [row("실행 명령", f.command), row("실행 폴더", f.cwd, pickDir)],
        k === "web" ? [row("포트", f.port), row("처음 열 주소", f.page)] : null,
        row("키 이름", f.env),
      );
    }
    kind.onchange = drawFields;
    drawFields();
    const add = h(
      "button",
      {
        class: "primary",
        onclick: () => {
          const b = { kind: kind.value };
          for (const [k, el] of Object.entries(f)) b[k] = el.value;
          act(async () => {
            const r = await post("/api/plugins/external", b);
            for (const el of Object.values(f)) el.value = "";
            say(`붙였습니다 (id: ${r.id}). 위 목록에서 확인하고, 도구 목록에서 켭니다.`);
          });
        },
      },
      "붙이기",
    );
    return h(
      "div",
      { class: "pl-form" },
      h("p", { class: "msg" }, "MakerHub용으로 만들어지지 않은 보통 프로그램(Blender, ComfyUI, 남이 만든 MCP 서버 등)을 켜고 끄는 정도로 붙입니다. 실행 정보는 허브가 이 PC의 data/plugins 폴더에 대신 적어 두고, 프로그램 폴더는 건드리지 않습니다."),
      row("종류", kind),
      help,
      fields,
      h("div", { class: "dlg-actions" }, add),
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

  // ---------- 플러그인 만들기 ----------
  function createPane() {
    const name = h("input", { placeholder: "예: 픽셀 아이콘 만들기", autocomplete: "off" });
    const id = h("input", { placeholder: "pixel-icons (영문, 비우면 이름에서 만듦)", autocomplete: "off" });
    const lang = h("select", {}, h("option", { value: "ts" }, "TypeScript — 웹·3D·파일 처리"), h("option", { value: "python" }, "Python — AI 모델·이미지·영상 처리"));
    const summary = h("input", { placeholder: "한 줄 설명 (선택)", autocomplete: "off" });
    const parent = h("input", { value: data.pluginRoot ?? "", autocomplete: "off" });
    const idea = h("textarea", { rows: 4, placeholder: "AI에게 맡길 때만: 만들고 싶은 기능을 적습니다.\n예) 글자 하나를 받아 32x32 픽셀 아이콘 PNG를 만들고, 색상 수를 고를 수 있게 해 줘. 돈이 드는 기능은 없음." });
    const pick = h(
      "button",
      {
        onclick: async () => {
          const p = await browseFolder("플러그인을 만들 위치를 고르세요", parent.value);
          if (p) parent.value = p;
        },
      },
      "폴더…",
    );
    const row = (label, ...el) => h("label", { class: "pl-field" }, h("span", {}, label), h("div", { class: "pl-line" }, ...el));
    const body = () => ({ name: name.value, id: id.value, lang: lang.value, summary: summary.value, parent: parent.value });

    const make = h(
      "button",
      {
        onclick: () =>
          act(async () => {
            const r = await post("/api/plugins/create", body());
            say(`만들었습니다: ${r.dir}  위 목록의 [폴더 열기]로 열어 고치고, [검사]로 확인합니다.`);
          }),
      },
      "틀로 만들기",
    );
    const ai = h(
      "button",
      {
        class: "primary",
        onclick: async () => {
          if (!idea.value.trim()) return say("AI에게 맡길 기능을 적어 주세요.", true);
          try {
            const r = await post("/api/plugins/create", body());
            const prompt = [
              `이 폴더는 방금 만든 MakerHub 플러그인 시작 틀입니다 (id: ${r.id}, 언어: ${lang.value === "ts" ? "TypeScript" : "Python"}).`,
              `docs/makerhub/plugin-guide.md와 docs/makerhub/plugin-contract.md를 먼저 읽고 약속을 지켜 주세요.`,
              ``,
              `만들 기능:`,
              idea.value.trim(),
              ``,
              `할 일:`,
              `1. 예제 도구(make_swatch, paid_demo)를 위 기능의 도구로 바꿉니다. 약속 공통 코드(hub 파일)는 고치지 않습니다.`,
              `2. makerhub-plugin.json의 summary, env, files, actions를 맞춥니다. 돈이 드는 도구는 "paid": true로 적고 test 대신 paidTest를 넣습니다.`,
              `3. README.md를 이 플러그인 설명으로 고칩니다.`,
              `4. 끝나면 무엇을 바꿨는지와, MakerHub의 플러그인 관리에서 [검사]를 눌러 확인하라고 알려 주세요.`,
            ].join("\n");
            await openWorkspace(r.dir, prompt);
          } catch (e) {
            say(e.message, true);
          }
        },
      },
      "AI에게 맡기기",
    );

    const guide = h("div", { class: "pl-guide", hidden: true });
    const guideBtn = h(
      "button",
      {
        class: "link",
        onclick: async () => {
          if (!guide.hidden) return (guide.hidden = true), (guideBtn.textContent = "안내서 보기");
          try {
            const g = await api("/api/plugins/guide");
            put(guide, mdRender(g.text), h("p", { class: "msg" }, `파일: ${g.path}`));
          } catch (e) {
            put(guide, h("p", { class: "msg bad" }, e.message));
          }
          guide.hidden = false;
          guideBtn.textContent = "안내서 닫기";
        },
      },
      "안내서 보기",
    );

    return h(
      "div",
      { class: "pl-form" },
      h("p", { class: "msg" }, "MakerHub 플러그인을 새로 만듭니다. 시작 틀을 복사해 이름을 채우고 바로 붙입니다. [AI에게 맡기기]는 틀을 만든 뒤 그 폴더를 열고, 에이전트 입력칸에 요청을 넣어 둡니다(보내기는 직접 누릅니다)."),
      h("div", {}, guideBtn),
      guide,
      row("이름", name),
      row("영문 id", id),
      row("언어", lang),
      row("설명", summary),
      row("만들 위치", parent, pick),
      row("만들 기능", idea),
      h("div", { class: "dlg-actions" }, make, ai),
    );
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
