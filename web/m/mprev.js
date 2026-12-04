// 휴대폰 [브라우저] 탭: PC에서 켠 화면(http://localhost:포트)을 MakerHub 안에서 봅니다.
// 터미널·에이전트 답에 나온 주소와 HTML 파일의 [화면으로 보기]도 여기서 열립니다.
// 화면은 PC 포트마다 따로 열리는 통로를 거쳐 옵니다. 통로마다 주소가 달라서 화면끼리 섞이지 않고,
// 페이지 코드가 허브의 승인·설정을 건드릴 수 없습니다.
// m.js의 $, h, put, api, post, main, M, showTab, handleErr를 씁니다.
const MB = { frame: null, input: null, list: null, empty: null, phoneUrl: "" };
const M_LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2}):\d{2,5}[^\s'"`<>)\]]*/gi;

// 다른 탭에 다녀와도 보던 화면이 처음으로 돌아가지 않게, 지우지 않고 숨기기만 합니다.
function mbShow(on) {
  $("#m-browser").hidden = !on;
  main.hidden = on;
  if (!on) mbBig(false);
}
function mbBig(on) {
  $("#m-browser").classList.toggle("big", on);
}

function mbBuild() {
  if (MB.frame) return;
  MB.input = h("input", { type: "text", inputmode: "url", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: "PC 주소나 포트 (예: 5173)", enterkeyhint: "go" });
  MB.input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    MB.input.blur();
    const v = MB.input.value.trim();
    if (v) openInBrowser(/^\d{2,5}(\/|$)/.test(v) ? `http://localhost:${v}` : /^https?:\/\//i.test(v) ? v : `http://${v}`);
  });
  MB.list = h("div", { class: "mt-urls", hidden: true });
  // 페이지 코드가 MakerHub 화면을 다른 주소로 바꾸지 못하게 sandbox로 가둡니다.
  MB.frame = h("iframe", {
    title: "PC 화면",
    sandbox: "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads",
    allow: "fullscreen; autoplay; gamepad",
    hidden: true,
  });
  MB.empty = h("p", { class: "msg mb-empty" }, "PC에서 켠 화면을 여기서 봅니다. 위 주소를 누르거나 포트 번호를 적어 주세요.");
  put(
    $("#m-browser"),
    h(
      "div",
      { class: "mb-bar" },
      MB.input,
      h("button", { "aria-label": "새로고침", onclick: () => MB.phoneUrl && (MB.frame.src = MB.phoneUrl) }, "↻"),
      h("button", { "aria-label": "크게 보기", onclick: () => mbBig(true) }, "⛶"),
      h("button", { "aria-label": "휴대폰 브라우저로 열기", onclick: () => MB.phoneUrl && window.open(MB.phoneUrl, "_blank", "noopener") }, "↗"),
      h("button", { "aria-label": "닫기", onclick: mbClose }, "×"),
    ),
    MB.list,
    MB.empty,
    MB.frame,
    h("button", { class: "mb-small", onclick: () => mbBig(false) }, "작게"),
  );
}

function mbClose() {
  MB.phoneUrl = MB.input.value = "";
  MB.frame.src = "about:blank";
  MB.frame.hidden = true;
  MB.empty.hidden = false;
}

function renderBrowser() {
  mbBuild();
  drawUrlChips(MB.list);
}

// PC 주소(또는 주소를 주는 Promise)를 브라우저 탭에서 엽니다.
async function openInBrowser(pcUrlOrPromise) {
  try {
    const pcUrl = await pcUrlOrPromise;
    const r = await post("/api/preview/open", { url: pcUrl });
    showTab("browser");
    MB.input.value = pcUrl;
    MB.phoneUrl = `${location.protocol}//${location.hostname}:${r.port}${r.path}`;
    MB.frame.hidden = false;
    MB.empty.hidden = true;
    MB.frame.src = MB.phoneUrl;
  } catch (e) {
    handleErr(e);
  }
}

// 글 속 이 PC 주소를 누를 수 있는 링크로 바꿉니다.
function mLocalLinks(text) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(M_LOCAL_URL_RE)) {
    const u = m[0].replace(/[.,;:]+$/, "");
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h("a", { class: "local-link", href: "#", onclick: (e) => (e.preventDefault(), openInBrowser(u)) }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length ? out : [text];
}

// 터미널 탭과 브라우저 탭 위: PC 터미널에 나온 주소 목록
async function drawUrlChips(box) {
  try {
    const r = await api("/api/preview/urls");
    put(box, ...(r.urls ?? []).map((x) => h("button", { class: "mt-url", title: `${x.from}에 나온 주소`, onclick: () => openInBrowser(x.url) }, `열기 ${x.url.replace(/^https?:\/\//, "")}`)));
    box.hidden = !(r.urls ?? []).length;
  } catch {}
}
