// 처음 설정: 아무 설정도 안 한 채 처음 켰을 때 "AI 엔진에 로그인할까요?" 창을 띄웁니다.
// 로그인은 각 CLI가 새 PowerShell 창에서 직접 합니다(브라우저로 계정 확인). MakerHub는 로그인 정보를 보관하지 않습니다.
// app.js의 h, $, api, post를 씁니다.
let setupShownOnce = false;
let setupFirstRun = false; // 처음 켰을 때만 "로그인할까요?"로 묻고, 그 뒤에는 "AI 로그인 설정"

async function maybeSetup() {
  if (setupShownOnce) return;
  setupShownOnce = true;
  try {
    const s = await api("/api/setup");
    if (!s.onboarded) wizard(s.engines);
  } catch {}
}

// Cursor API 키로 로그인 (브라우저 로그인 대신). 키는 이 PC의 허브 설정에만 저장하고 화면에는 다시 보이지 않습니다.
function cursorKeyBox(e, say, onSaved) {
  const input = h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: e.apiKey ? "새 키로 바꾸려면 붙여 넣기" : "Cursor API 키 붙여 넣기" });
  const save = h("button", { class: "primary" }, "저장");
  const clear = e.apiKey ? h("button", {}, "키 지우기") : null;
  const done = async (key, text) => {
    save.disabled = true;
    if (clear) clear.disabled = true;
    try {
      const r = await post("/api/setup/cursor-key", { key });
      input.value = "";
      say(text);
      onSaved?.(r.engines);
    } catch (err) {
      say(err.message, true);
    } finally {
      save.disabled = false;
      if (clear) clear.disabled = false;
    }
  };
  save.onclick = () => {
    if (!input.value.trim()) return say("키를 붙여 넣어 주세요.", true);
    done(input.value.trim(), "Cursor API 키를 저장했습니다. 다음 메시지부터 이 키로 실행합니다.");
  };
  if (clear) clear.onclick = () => confirm("저장한 Cursor API 키를 지울까요?") && done(null, "Cursor API 키를 지웠습니다.");
  return h(
    "details",
    { class: "wz-key" },
    h("summary", {}, e.apiKey ? "API 키로 로그인함 · 바꾸기" : "API 키로 로그인"),
    h("p", { class: "msg" }, "Cursor 대시보드(Integrations)에서 만든 API 키를 넣으면 브라우저 로그인 없이 씁니다. 키는 이 PC의 data/settings.local.json에만 저장되고, 실행할 때 CURSOR_API_KEY로만 넘깁니다."),
    h("div", { class: "wz-key-row" }, input, save, clear),
  );
}

function setupDialog(engines) {
  if ($("dialog.setup")) return;
  const dlg = h("dialog", { class: "dlg setup" });
  const list = h("div", { class: "setup-list" });
  const note = h("p", { class: "msg" });

  const NOTE = {
    claude: "읽기는 바로, 파일 고치기는 화면에서 승인한 것만 합니다. Claude 계정(구독)으로 로그인합니다.",
    cursor: "프로젝트 복사본에서 일하고, 끝난 뒤 바뀐 파일을 승인한 것만 적용합니다. Cursor 계정으로 로그인합니다.",
  };

  const render = (eng) => {
    list.replaceChildren(
      ...Object.entries(eng).map(([id, e]) => {
        const state = !e.available ? "none" : e.loggedIn ? "ok" : "need";
        const badge = h("span", { class: `setup-badge ${state}` }, state === "ok" ? "로그인됨" : state === "need" ? "로그인 필요" : "이 PC에 없음");
        if (state === "ok") {
          // 로그인된 엔진은 로그아웃 버튼
          const out = h("button", {}, "로그아웃");
          out.onclick = async () => {
            if (!confirm(`${e.name}에서 로그아웃할까요?\n이 PC의 ${e.name} 로그인이 풀립니다. 다시 쓰려면 다시 로그인해야 합니다.`)) return;
            out.disabled = true;
            note.className = "msg";
            note.textContent = `${e.name} 로그아웃 중…`;
            try {
              const r = await post("/api/setup/logout", { engine: id });
              render(r.engines);
              note.textContent = `${e.name}에서 로그아웃했습니다.`;
            } catch (err) {
              note.className = "msg bad";
              note.textContent = err.message;
              out.disabled = false;
            }
          };
          return h(
            "div",
            { class: "setup-row" },
            h(
              "div",
              { class: "setup-main" },
              h("div", { class: "setup-name" }, e.name, badge),
              h("p", { class: "msg" }, NOTE[id] ?? ""),
              id === "cursor" ? cursorKeyBox(e, (t, bad) => ((note.className = bad ? "msg bad" : "msg"), (note.textContent = t)), render) : null,
              h(
                "label",
                { class: "wz-model" },
                h("span", {}, "모델"),
                modelPicker(id, (t, bad) => {
                  note.className = bad ? "msg bad" : "msg";
                  note.textContent = t;
                }),
              ),
            ),
            out,
          );
        }
        const btn = h("button", { class: state === "need" ? "primary" : "", disabled: state !== "need" }, "로그인");
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await post("/api/setup/login", { engine: id });
            note.className = "msg";
            note.textContent = `${e.name} 로그인 창(PowerShell)을 열었습니다. 그 창의 안내대로 브라우저에서 로그인한 뒤, 여기서 [다시 확인]을 누릅니다.`;
          } catch (err) {
            note.className = "msg bad";
            note.textContent = err.message;
          } finally {
            btn.disabled = false;
          }
        };
        return h(
          "div",
          { class: "setup-row" },
          h(
            "div",
            { class: "setup-main" },
            h("div", { class: "setup-name" }, e.name, badge),
            h("p", { class: "msg" }, state === "none" ? "설치되어 있지 않아 쓸 수 없습니다." : NOTE[id] ?? ""),
            id === "cursor" && state === "need" ? cursorKeyBox(e, (t, bad) => ((note.className = bad ? "msg bad" : "msg"), (note.textContent = t)), render) : null,
          ),
          btn,
        );
      }),
    );
  };

  const recheck = h("button", {}, "다시 확인");
  recheck.onclick = async () => {
    recheck.disabled = true;
    try {
      const s = await api("/api/setup?fresh=1");
      render(s.engines);
      const any = Object.values(s.engines).some((e) => e.loggedIn);
      note.className = "msg";
      note.textContent = any ? "로그인을 확인했습니다. [완료]를 누르면 다음부터는 이 창이 뜨지 않습니다." : "아직 로그인된 엔진이 없습니다.";
    } finally {
      recheck.disabled = false;
    }
  };
  const finish = async () => {
    await post("/api/setup/done").catch(() => {});
    setupFirstRun = false;
    dlg.close();
    if (typeof agentPoll === "function") agentPoll(true); // 에이전트 창의 엔진 표시도 새로
  };

  dlg.append(
    h("h2", {}, setupFirstRun ? "AI 에이전트에 로그인할까요?" : "AI 설정"),
    h(
      "p",
      { class: "setup-lead" },
      "에이전트 창은 이 PC에 있는 Claude Code나 Cursor Agent를 그대로 씁니다. 한 번 로그인하면 계속 유지되고, 로그인 정보는 각 프로그램이 저장합니다(MakerHub는 보관하지 않음). 나중에 처음 화면의 [AI 로그인 설정]에서 다시 열 수 있습니다.",
    ),
    list,
    autoWriteBox(),
    autoRunBox(),
    autoPluginBox(),
    note,
    h("div", { class: "dlg-actions" }, recheck, h("span", { class: "grow" }), h("button", { onclick: finish }, "나중에 하기"), h("button", { class: "primary", onclick: finish }, "완료")),
  );
  dlg.addEventListener("cancel", (e) => e.preventDefault()); // Esc로 닫지 않고 버튼으로 고르게 합니다
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  render(engines);
  dlg.showModal();
}

// 설정 창의 "파일 자동 승인" (연 프로젝트마다 따로 기억)
function autoWriteBox() {
  if ($("#workbench")?.hidden !== false || !P.data?.current) return null;
  const box = h("input", { type: "checkbox" });
  const msg = h("p", { class: "msg" });
  api("/api/agent/state?after=999999999")
    .then((s) => (box.checked = s.autoWrite === true))
    .catch(() => {});
  box.addEventListener("change", async () => {
    try {
      box.checked = (await post("/api/agent/auto-write", { on: box.checked })).autoWrite;
      msg.textContent = box.checked ? "켰습니다. 이 프로젝트에서는 파일을 바꿀 때 묻지 않습니다." : "껐습니다. 파일을 바꿀 때마다 묻습니다.";
    } catch (e) {
      box.checked = !box.checked;
      msg.textContent = e.message;
    }
  });
  return h(
    "div",
    { class: "setup-row setup-auto" },
    h(
      "div",
      { class: "setup-main" },
      h("label", { class: "setup-name" }, box, " 파일 자동 승인", h("span", { class: "setup-badge" }, P.data.current.config?.name ?? "이 프로젝트")),
      h("p", { class: "msg" }, "켜면 에이전트가 이 프로젝트 폴더 안에서 파일을 만들고, 고치고, 지울 때 묻지 않고 바로 적용합니다. 지운 파일은 MakerHub 보관함(data/agent-trash)에 먼저 복사해 둡니다. 프로젝트 바깥 폴더, .makerhub·.git, 플러그인 실행은 계속 묻습니다."),
      msg,
    ),
  );
}

// 설정 창의 "터미널 명령 자동 승인" (연 프로젝트마다 따로 기억)
function autoRunBox() {
  if ($("#workbench")?.hidden !== false || !P.data?.current) return null;
  const box = h("input", { type: "checkbox" });
  const msg = h("p", { class: "msg" });
  api("/api/agent/state?after=999999999")
    .then((s) => (box.checked = s.autoRun === true))
    .catch(() => {});
  box.addEventListener("change", async () => {
    try {
      box.checked = (await post("/api/agent/auto-run", { on: box.checked })).autoRun;
      msg.textContent = box.checked ? "켰습니다. 이 프로젝트에서는 보통 명령을 묻지 않고 실행합니다." : "껐습니다. 명령을 실행할 때마다 묻습니다.";
    } catch (e) {
      box.checked = !box.checked;
      msg.textContent = e.message;
    }
  });
  return h(
    "div",
    { class: "setup-row setup-auto" },
    h(
      "div",
      { class: "setup-main" },
      h("label", { class: "setup-name" }, box, " 터미널 명령 자동 승인", h("span", { class: "setup-badge" }, P.data.current.config?.name ?? "이 프로젝트")),
      h("p", { class: "msg" }, "켜면 에이전트가 터미널에서 명령(npm.cmd run dev 등)을 실행할 때 묻지 않고 바로 실행합니다. 지우기·옮기기·덮어쓰기, git push·reset 같은 되돌리기, 전역 설치, 프로그램 끄기, 관리자 권한 같은 위험한 명령은 계속 묻습니다."),
      msg,
    ),
  );
}

// 설정 창의 "플러그인 자동 승인" (연 프로젝트마다 따로 기억). 유료 도구는 계속 묻습니다.
function autoPluginBox() {
  if ($("#workbench")?.hidden !== false || !P.data?.current) return null;
  const box = h("input", { type: "checkbox" });
  const msg = h("p", { class: "msg" });
  api("/api/agent/state?after=999999999")
    .then((s) => (box.checked = s.autoPlugin === true))
    .catch(() => {});
  box.addEventListener("change", async () => {
    try {
      box.checked = (await post("/api/agent/auto-plugin", { on: box.checked })).autoPlugin;
      msg.textContent = box.checked ? "켰습니다. 이 프로젝트에서는 무료 플러그인 도구를 묻지 않고 실행합니다." : "껐습니다. 플러그인 도구를 실행할 때마다 묻습니다.";
    } catch (e) {
      box.checked = !box.checked;
      msg.textContent = e.message;
    }
  });
  return h(
    "div",
    { class: "setup-row setup-auto" },
    h(
      "div",
      { class: "setup-main" },
      h("label", { class: "setup-name" }, box, " 플러그인 자동 승인", h("span", { class: "setup-badge" }, P.data.current.config?.name ?? "이 프로젝트")),
      h("p", { class: "msg" }, "켜면 에이전트가 MapSmith 같은 무료 플러그인 도구를 부를 때 묻지 않고 바로 실행합니다. 돈이 드는(유료) 도구는 켜 두어도 계속 묻습니다."),
      msg,
    ),
  );
}

// 처음 화면의 [AI 로그인 설정]에서 다시 엽니다.
async function openSetup() {
  try {
    const s = await api("/api/setup"); // 저장해 둔 상태로 바로 열고
    setupDialog(s.engines);
    [...document.querySelectorAll("dialog.setup button")].find((b) => b.textContent === "다시 확인")?.click(); // 뒤에서 다시 확인
  } catch (e) {
    alertErr(e);
  }
}

// ---------- 처음 설정 마법사 ----------
// Claude Code → Cursor Agent → Tailscale → 제작 도구 → 끝. 단계마다 [건너뛰기]가 있습니다.
// replaceChildren은 null을 "null" 글자로 넣으므로 빈 칸을 빼고 넣습니다.
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null));

function wizard(engines) {
  if ($("dialog.wizard")) return;
  const dlg = h("dialog", { class: "dlg wizard" });
  const STEPS = [
    { id: "engines", title: "AI 에이전트 연결 (Claude · Cursor)" },
    { id: "tailscale", title: "휴대폰 접속 통로 (Tailscale)" },
    { id: "tools", title: "제작 도구 연결" },
    { id: "done", title: "준비 끝" },
  ];
  const W = { i: 0, engines, ts: null, catalog: null, picks: new Map(), log: {} };
  const dots = h("div", { class: "wz-dots" });
  const head = h("div", { class: "wz-head" });
  const body = h("div", { class: "wz-body" });
  const note = h("p", { class: "msg wz-note" });
  const foot = h("div", { class: "dlg-actions" });
  dlg.append(dots, head, body, note, foot);
  dlg.addEventListener("cancel", (e) => e.preventDefault());
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();

  const say = (text, bad) => {
    note.className = `msg wz-note${bad ? " bad" : ""}`;
    note.textContent = text ?? "";
  };
  const go = (n) => {
    W.i = n;
    say("");
    draw();
  };
  const next = () => go(Math.min(W.i + 1, STEPS.length - 1));
  const btn = (label, on, cls = "") => h("button", { class: cls, onclick: on }, label);

  // AI 에이전트 단계: Claude Code와 Cursor Agent를 한 화면에서 로그인하고 모델을 고릅니다.
  const ENGINE_WHAT = {
    claude: "프로젝트 파일을 읽고, 고칠 때마다 화면에서 승인한 것만 적용합니다. Claude 계정(구독)으로 로그인합니다.",
    cursor: "프로젝트 복사본에서 일하고, 끝난 뒤 바뀐 파일을 승인한 것만 프로젝트에 적용합니다. Cursor 계정으로 로그인합니다.",
  };
  function enginesStep() {
    const rows = ["claude", "cursor"].map((id) => {
      const e = W.engines[id];
      const state = !e?.available ? "none" : e.loggedIn ? "ok" : "need";
      const badgeText = state === "ok" ? "로그인됨" : state === "need" ? "로그인 필요" : "이 PC에 없음";
      W.log[id] = state === "ok" ? "로그인됨" : state === "none" ? "없음" : "건너뜀";
      const login =
        state === "need"
          ? btn(
              "로그인",
              async () => {
                try {
                  await post("/api/setup/login", { engine: id });
                  say(`${e.name} 로그인 창(PowerShell)을 열었습니다. 그 창의 안내대로 브라우저에서 로그인한 뒤 [다시 확인]을 누릅니다.`);
                } catch (err) {
                  say(err.message, true);
                }
              },
              "primary",
            )
          : null;
      const model = state === "ok" ? modelPicker(id, (t, bad) => say(t, bad)) : null;
      return h(
        "div",
        { class: "setup-row wz-engine" },
        h(
          "div",
          { class: "setup-main" },
          h("div", { class: "setup-name" }, e?.name ?? id, h("span", { class: `setup-badge ${state}` }, badgeText)),
          h("p", { class: "msg" }, state === "none" ? "이 PC에 설치되어 있지 않습니다. 건너뛰어도 됩니다." : ENGINE_WHAT[id]),
          model ? h("label", { class: "wz-model" }, h("span", {}, "모델"), model) : null,
          id === "cursor" && state !== "none"
            ? cursorKeyBox(e, (t, bad) => say(t, bad), (eng) => {
                W.engines = eng;
                draw();
              })
            : null,
        ),
        login,
      );
    });
    const anyNeed = ["claude", "cursor"].some((id) => W.engines[id]?.available && !W.engines[id]?.loggedIn);
    const anyOk = ["claude", "cursor"].some((id) => W.engines[id]?.loggedIn);
    put(
      body,
      h("p", { class: "wz-lead" }, "에이전트 창에서 쓸 AI입니다. 둘 중 하나만 있어도 되고, 둘 다 없으면 건너뜁니다. 한 번 로그인하면 계속 유지되고, 로그인 정보는 그 프로그램이 저장합니다(MakerHub는 보관하지 않음). 모델은 나중에 에이전트 창에서도 바꿀 수 있습니다."),
      h("div", { class: "setup-list" }, rows),
    );
    put(
      foot,
      anyNeed ? btn("다시 확인", recheckEngines) : null,
      h("span", { class: "grow" }),
      W.i > 0 ? btn("이전", () => go(W.i - 1), "ghost") : null,
      btn(anyOk ? "다음" : "건너뛰기", next, anyOk ? "primary" : ""),
    );
  }
  async function recheckEngines() {
    say("확인 중…");
    const s = await api("/api/setup?fresh=1").catch(() => null);
    if (s) W.engines = s.engines;
    draw();
    const ok = ["claude", "cursor"].filter((id) => W.engines[id]?.loggedIn).map((id) => W.engines[id].name);
    say(ok.length ? `로그인됨: ${ok.join(", ")}` : "아직 로그인되지 않았습니다.");
  }

  // Tailscale 단계
  async function tailscaleStep() {
    put(body, h("p", { class: "msg" }, "Tailscale 상태를 확인하는 중…"));
    put(foot, );
    if (!W.ts) W.ts = await api("/api/setup/tailscale").catch(() => ({ installed: false, state: "none" }));
    const ts = W.ts;
    const badge = ts.state === "running" ? ["ok", "연결됨"] : ts.state === "needs-login" ? ["need", "로그인 필요"] : ts.installed ? ["need", "꺼져 있음"] : ["none", "설치 안 됨"];
    const recheck = async () => {
      say("확인 중…");
      W.ts = await api("/api/setup/tailscale").catch(() => W.ts);
      draw();
    };
    const sub =
      ts.state === "running"
        ? `이 PC 이름: ${ts.name ?? "?"}  ·  주소: ${(ts.ips ?? []).find((x) => x.includes(".")) ?? "?"}`
        : ts.installed
          ? "설치되어 있습니다. [연결]을 누르면 새 창에서 로그인 주소가 나옵니다."
          : "PC에 Tailscale을 설치하고, 휴대폰에도 Tailscale 앱을 깔아 같은 계정으로 로그인합니다.";
    let action = null;
    if (!ts.installed)
      action = btn(
        "설치 페이지 열기",
        async () => {
          await post("/api/setup/open", { page: "tailscale-download" }).catch((e) => say(e.message, true));
          say("브라우저에서 Tailscale 설치 페이지를 열었습니다. 설치를 마치고 [다시 확인]을 누릅니다.");
        },
        "primary",
      );
    else if (ts.state !== "running")
      action = btn(
        "연결",
        async () => {
          await post("/api/setup/tailscale/login").catch((e) => say(e.message, true));
          say("Tailscale 연결 창을 열었습니다. 창에 나온 주소로 로그인한 뒤 [다시 확인]을 누릅니다.");
        },
        "primary",
      );
    put(body, 
      h(
        "p",
        { class: "wz-lead" },
        "집 밖(지하철 등)에서 휴대폰으로 이 PC의 MakerHub에 들어올 때 쓰는 개인용 통로입니다. 내 기기끼리만 암호화해서 연결하고, 공유기 설정은 필요 없습니다. 개인 용도는 무료입니다. 집 Wi-Fi에서만 쓰거나 휴대폰 접속이 필요 없으면 건너뛰어도 됩니다.",
      ),
      h("div", { class: "setup-row" }, h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, "Tailscale", h("span", { class: `setup-badge ${badge[0]}` }, badge[1])), h("p", { class: "msg" }, sub)), action),
      h("p", { class: "msg wz-small" }, "휴대폰 전용 화면과 기기 연결(QR)은 다음 업데이트에서 이 통로로 열립니다."),
    );
    put(foot, 
      btn("다시 확인", recheck),
      h("span", { class: "grow" }),
      btn("이전", () => go(W.i - 1), "ghost"),
      ts.state === "running" ? btn("다음", () => ((W.log.tailscale = "연결됨"), next()), "primary") : btn("건너뛰기", () => ((W.log.tailscale = "건너뜀"), next())),
    );
  }

  // 제작 도구 단계
  async function toolsStep() {
    put(body, h("p", { class: "msg" }, "이 PC에서 도구를 찾는 중…"));
    put(foot, );
    if (!W.catalog) {
      W.catalog = (await api("/api/setup/catalog").catch(() => ({ tools: [] }))).tools;
      for (const t of W.catalog) if (t.ready) W.picks.set(t.id, { on: true, dir: t.dir });
    }
    const list = h("div", { class: "setup-list" });
    for (const t of W.catalog) {
      const pick = W.picks.get(t.id);
      const check = h("input", { type: "checkbox", checked: Boolean(pick?.on), disabled: !pick });
      check.onchange = () => (W.picks.get(t.id).on = check.checked);
      const browse = btn("폴더 찾기…", async (ev) => {
        ev.preventDefault();
        const picked = await browseFolder(`${t.name} 폴더를 고르세요 (makerhub-plugin.json이 있는 폴더)`, t.dir ?? "");
        if (!picked) return;
        W.picks.set(t.id, { on: true, dir: picked });
        draw();
      });
      const badges = [t.connected ? h("span", { class: "setup-badge ok" }, "연결됨") : null, t.paid ? h("span", { class: "setup-badge need" }, "유료 단계 있음") : null];
      list.append(
        h(
          "label",
          { class: `setup-row tool-pick${pick ? "" : " off"}` },
          check,
          h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, t.name, ...badges), h("p", { class: "msg" }, t.summary), h("p", { class: "msg wz-small" }, pick?.dir ?? t.note)),
          !t.dir ? browse : null,
        ),
      );
    }
    put(body, 
      h("p", { class: "wz-lead" }, "직접 만든 제작 도구 중 MakerHub에 붙일 것을 고릅니다. 고른 도구만 '도구' 목록에 나오고, 켜기 전에는 실행되지 않습니다. 나중에 도구 목록의 + 로 더 붙일 수 있습니다."),
      list,
    );
    const connectNext = async () => {
      const connect = [];
      const disconnect = [];
      for (const t of W.catalog) {
        const p = W.picks.get(t.id);
        if (p?.on && !t.connected) connect.push(p.dir);
        if (t.connected && p && !p.on) disconnect.push(t.id);
      }
      say("연결하는 중…");
      try {
        const r = await post("/api/setup/tools", { connect, disconnect });
        W.log.tools = `${r.connected.length}개 연결${r.disconnected.length ? `, ${r.disconnected.length}개 뺌` : ""}`;
        W.catalog = null;
        if (r.errors.length) return say(r.errors.join(" / "), true);
        next();
      } catch (e) {
        say(e.message, true);
      }
    };
    put(foot, h("span", { class: "grow" }), btn("이전", () => go(W.i - 1), "ghost"), btn("건너뛰기", () => ((W.log.tools = "건너뜀"), next())), btn("연결하고 다음", connectNext, "primary"));
  }

  function doneStep() {
    const rows = [
      ["Claude Code", (W.log.claude ?? "건너뜀") + (W.models?.claude ? ` · ${W.models.claude}` : "")],
      ["Cursor Agent", (W.log.cursor ?? "건너뜀") + (W.models?.cursor ? ` · ${W.models.cursor}` : "")],
      ["Tailscale", W.log.tailscale ?? "건너뜀"],
      ["제작 도구", W.log.tools ?? "건너뜀"],
    ];
    put(body, 
      h("p", { class: "wz-lead" }, "설정을 마쳤습니다. 건너뛴 것은 나중에 처음 화면의 [처음 설정 다시 하기]나 [AI 로그인 설정]에서 할 수 있습니다."),
      h("table", { class: "assets" }, rows.map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", {}, v)))),
    );
    put(foot, 
      h("span", { class: "grow" }),
      btn("이전", () => go(W.i - 1), "ghost"),
      btn(
        "시작하기",
        async () => {
          await post("/api/setup/done").catch(() => {});
          dlg.close();
          if (typeof refresh === "function") refresh();
        },
        "primary",
      ),
    );
  }

  function draw() {
    put(dots, ...STEPS.map((s, i) => h("span", { class: `wz-dot${i === W.i ? " on" : i < W.i ? " past" : ""}`, title: s.title })));
    put(head, h("span", { class: "wz-step" }, `${W.i + 1} / ${STEPS.length}`), h("h2", {}, STEPS[W.i].title));
    const id = STEPS[W.i].id;
    if (id === "engines") enginesStep();
    else if (id === "tailscale") tailscaleStep();
    else if (id === "tools") toolsStep();
    else doneStep();
  }
  draw();
}

// 처음 화면의 [처음 설정 다시 하기]: 로그인·연결은 그대로 두고 마법사만 다시 띄웁니다.
async function redoSetup() {
  try {
    await post("/api/setup/reset");
    const s = await api("/api/setup");
    wizard(s.engines);
  } catch (e) {
    alertErr(e);
  }
}

// 엔진별 모델 고르기 (마법사·AI 로그인 설정·에이전트 창이 같이 씀). 바꾸면 바로 저장합니다.
let MODELS = null;
async function loadModels(fresh = false) {
  if (!MODELS || fresh) MODELS = await api(`/api/agent/models${fresh ? "?fresh=1" : ""}`);
  return MODELS;
}
function modelPicker(engine, say, onChange) {
  const sel = h("select", { class: "model-pick", title: "모델" }, h("option", { value: "" }, "불러오는 중…"));
  loadModels()
    .then((m) => {
      const info = m[engine];
      const list = info.list.length ? info.list : [{ id: "", label: "기본" }];
      sel.replaceChildren(...list.map((x) => h("option", { value: x.id }, x.label)));
      if (info.current && !list.some((x) => x.id === info.current)) sel.append(h("option", { value: info.current }, info.current));
      sel.value = info.current ?? "";
      if (info.error) say?.(`${engine === "cursor" ? "Cursor" : "Claude"} 모델: ${info.error}`, true);
    })
    .catch((e) => say?.(e.message, true));
  sel.onchange = async () => {
    try {
      await post("/api/agent/model", { engine, model: sel.value });
      if (MODELS) MODELS[engine].current = sel.value;
      say?.(`${engine === "cursor" ? "Cursor Agent" : "Claude Code"} 모델: ${sel.options[sel.selectedIndex]?.text ?? sel.value}. 다음 메시지부터 씁니다.`);
      onChange?.(sel.value);
    } catch (e) {
      say?.(e.message, true);
    }
  };
  return sel;
}
