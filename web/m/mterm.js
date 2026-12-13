// 휴대폰 터미널: PC와 같은 PowerShell 탭을 휴대폰에서 보고 칩니다.
// - 화면은 xterm.js (PC와 같은 것). 휴대폰 폭에 맞춰 줄 길이를 바꿔서 좌우로 밀리지 않습니다.
//   (같은 터미널을 PC에서 다시 만지면 PC 폭으로 돌아갑니다.)
// - 휴대폰 자판으로 화면에 바로 치기 어려우므로 아래 입력칸 + 자주 쓰는 키 단추를 둡니다.
// m.js의 h, put, api, post, main, M, handleErr를 씁니다.
const MT = { term: null, fit: null, es: null, tab: 1, tabs: [1], max: 8, lastSize: "", sizeTimer: null, ro: null };

function mtermStop() {
  clearInterval(MT.urlTimer);
  MT.es?.close();
  MT.es = null;
  MT.ro?.disconnect();
  MT.ro = null;
  clearTimeout(MT.sizeTimer);
  try {
    MT.term?.dispose();
  } catch {}
  MT.term = null;
}

// 키는 순서대로 한 번에 하나씩 보냅니다 (동시에 보내면 순서가 바뀌거나 빠질 수 있음).
MT.q = "";
async function mtSend(data) {
  MT.q += data;
  if (MT.sending) return;
  MT.sending = true;
  try {
    while (MT.q) {
      const d = MT.q;
      MT.q = "";
      try {
        await post(`/api/pty/input?tab=${MT.tab}`, { data: d });
      } catch {
        await new Promise((r) => setTimeout(r, 300));
        await post(`/api/pty/input?tab=${MT.tab}`, { data: d }).catch(handleErr);
      }
    }
  } finally {
    MT.sending = false;
  }
}

function mtFit(force = false) {
  clearTimeout(MT.sizeTimer);
  MT.sizeTimer = setTimeout(() => {
    if (!MT.term || !MT.fit) return;
    try {
      MT.fit.fit();
    } catch {
      return;
    }
    const size = `${MT.term.cols}x${MT.term.rows}`;
    if (!force && size === MT.lastSize) return;
    MT.lastSize = size;
    post(`/api/pty/resize?tab=${MT.tab}`, { cols: MT.term.cols, rows: MT.term.rows }).catch(() => {});
  }, 80);
}

async function renderTerm() {
  mtermStop();
  clearTimeout(M.timer);
  if (!window.Terminal || !window.FitAddon) {
    put(main, h("p", { class: "msg bad" }, "터미널 화면 파일을 불러오지 못했습니다. 페이지를 새로고침해 주세요."));
    return;
  }
  try {
    const r = await api("/api/pty/tabs");
    MT.tabs = r.tabs;
    MT.max = r.max ?? 8;
    MT.agentTabs = r.agentTabs ?? [];
    MT.busy = r.busy ?? [];
  } catch (e) {
    put(main, h("p", { class: "msg bad" }, e.message));
    return;
  }
  if (!MT.tabs.includes(MT.tab)) MT.tab = MT.tabs[0];

  const tabsRow = h("div", { class: "mt-tabs" });
  const drawTabs = () =>
    put(
      tabsRow,
      ...MT.tabs.map((n, i) =>
        h(
          "span",
          { class: `mt-tab${n === MT.tab ? " on" : ""}${MT.agentTabs?.includes(n) ? " agent" : ""}${MT.busy?.includes(n) ? " busy" : ""}` },
          h("button", { onclick: () => ((MT.tab = n), renderTerm()) }, MT.agentTabs?.includes(n) ? `${i + 1} 에이전트` : `PS ${i + 1}`),
          n === MT.tab
            ? h(
                "button",
                {
                  class: "mt-x",
                  title: "이 터미널 닫기",
                  onclick: async () => {
                    if (!confirm("이 터미널을 닫을까요? 안에서 돌던 프로그램도 꺼집니다.")) return;
                    try {
                      MT.tabs = (await post(`/api/pty/close?tab=${n}`)).tabs;
                      MT.tab = MT.tabs.at(-1);
                      renderTerm();
                    } catch (e) {
                      handleErr(e);
                    }
                  },
                },
                "×",
              )
            : null,
        ),
      ),
      MT.tabs.length > 1
        ? h(
            "button",
            {
              class: "mt-add",
              title: "쉬는 터미널 닫기 (첫 터미널과 프로그램이 도는 터미널은 남김)",
              onclick: async () => {
                if (!confirm("아무것도 실행하지 않는 터미널을 모두 닫을까요? 첫 터미널과 서버 등이 도는 터미널은 남깁니다.")) return;
                try {
                  const r = await post("/api/pty/close-idle");
                  MT.tabs = r.tabs;
                  MT.busy = r.busy;
                  if (!MT.tabs.includes(MT.tab)) MT.tab = MT.tabs[0];
                  renderTerm();
                  if (!r.closed) alert("닫을 쉬는 터미널이 없습니다.");
                } catch (e) {
                  handleErr(e);
                }
              },
            },
            "정리",
          )
        : null,
      MT.tabs.length < MT.max
        ? h(
            "button",
            {
              class: "mt-add",
              title: "새 터미널",
              onclick: async () => {
                try {
                  const r = await post("/api/pty/new");
                  MT.tabs = r.tabs;
                  MT.tab = r.tab;
                  renderTerm();
                } catch (e) {
                  handleErr(e);
                }
              },
            },
            "+",
          )
        : null,
    );
  drawTabs();

  const screen = h("div", { class: "mt-screen" });
  const input = h("input", { class: "mt-input", type: "text", placeholder: "명령 입력 후 실행", autocapitalize: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "send" });
  const run = h("button", { class: "primary" }, "실행");
  const go = async () => {
    const v = input.value;
    input.value = "";
    mtFit();
    // 이 터미널에서 프로그램(개발 서버 등)이 돌고 있으면 명령이 그 프로그램에 들어가 버립니다. 어디로 보낼지 묻습니다.
    let busy = false;
    try {
      busy = (await api("/api/pty/tabs")).busy?.includes(MT.tab);
    } catch {}
    if (busy && v.trim() && confirm(`이 터미널에서는 프로그램이 실행 중입니다.\n\n[확인] 다른 터미널에서 실행 (없으면 새로 엶)\n[취소] 실행 중인 프로그램에 입력으로 보내기\n\n${v}`)) {
      try {
        const r = await post("/api/pty/run", { data: v + "\r", tab: MT.tab });
        MT.tab = r.tab;
        renderTerm();
      } catch (e) {
        input.value = v;
        handleErr(e);
      }
      return;
    }
    mtSend(v + "\r");
  };
  run.onclick = go;
  // 에이전트 답의 [입력칸에 넣기]로 온 명령
  if (MT.prefill) {
    input.value = MT.prefill;
    MT.prefill = "";
  }
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      go();
    }
  });
  const key = (label, data, title) => h("button", { class: "mt-key", title, onclick: () => (mtSend(data), MT.term?.scrollToBottom()) }, label);
  const keys = h(
    "div",
    { class: "mt-keys" },
    key("Ctrl+C", "\x03", "실행 중인 것 멈추기"),
    key("Tab", "\t", "자동 완성"),
    key("↑", "\x1b[A", "이전 명령"),
    key("↓", "\x1b[B", "다음 명령"),
    key("Esc", "\x1b", "입력 지우기"),
    key("Enter", "\r", "Enter"),
    // 붙여넣기: 휴대폰(http)에서는 브라우저가 클립보드 읽기를 막아서, 입력칸을 길게 눌러 붙여넣도록 안내합니다.
    h(
      "button",
      {
        class: "mt-key",
        title: "클립보드 붙여넣기",
        onclick: async () => {
          try {
            if (!navigator.clipboard?.readText || !window.isSecureContext) throw new Error();
            input.value += await navigator.clipboard.readText();
            input.focus();
          } catch {
            input.focus();
            alert("이 화면에서는 단추로 붙여넣을 수 없습니다. 아래 입력칸을 길게 눌러 [붙여넣기]를 고르세요.");
          }
        },
      },
      "붙여넣기",
    ),
    h("button", { class: "mt-key", title: "다시 시작 (PowerShell을 새로 켬)", onclick: async () => confirm("이 터미널을 다시 시작할까요? 안에서 돌던 프로그램도 꺼집니다.") && post(`/api/pty/restart?tab=${MT.tab}`).catch(handleErr) }, "다시 시작"),
  );
  // PC 터미널에 나온 localhost 주소: 누르면 휴대폰에서 엽니다
  const urls = h("div", { class: "mt-urls", hidden: true });
  drawUrlChips(urls);
  MT.urlTimer = setInterval(() => (urls.isConnected ? drawUrlChips(urls) : clearInterval(MT.urlTimer)), 3000);
  put(main, h("div", { class: "mt" }, tabsRow, urls, screen, keys, h("div", { class: "mt-in" }, input, run)));

  MT.term = new window.Terminal({
    cursorBlink: false,
    fontFamily: "Consolas, 'D2Coding', monospace",
    fontSize: 12,
    lineHeight: 1.1,
    scrollback: 3000,
    theme: { background: "#141414", foreground: "#cccccc", cursor: "#cccccc", selectionBackground: "#3a4a66" },
  });
  MT.fit = new window.FitAddon.FitAddon();
  MT.term.loadAddon(MT.fit);
  MT.term.open(screen);
  // 화면을 눌러 바로 치는 것도 됩니다 (영문·기호는 잘 되고, 한글은 아래 입력칸이 낫습니다).
  MT.term.onData((d) => mtSend(d));
  MT.ro = new ResizeObserver(() => mtFit());
  MT.ro.observe(screen);
  MT.lastSize = "";
  mtFit(true);

  MT.es = new EventSource(`/api/pty/stream?tab=${MT.tab}`);
  MT.es.addEventListener("data", (e) => MT.term?.write(JSON.parse(e.data)));
  MT.es.addEventListener("reset", () => MT.term?.reset());
  MT.es.onerror = () => MT.term?.reset();
}
