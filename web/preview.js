// 화면으로 보기 (Cursor처럼): 터미널이나 에이전트 답에 나온 http://localhost:포트 주소를 누르거나,
// HTML 파일의 [화면으로 보기]를 누르면 본문 자리에 그 화면을 엽니다. 따로 실행 단추는 없습니다.
// 실행은 터미널에서 합니다 (npm run dev, python -m http.server 등 무엇이든).
// app.js의 h, $, api, post를 씁니다.
const PV = { url: null };

// 이 PC 주소인지 (localhost, 랜·Tailscale IP. 0.0.0.0은 localhost로 바꿔 엶)
const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2}):\d{2,5}[^\s'"`<>)\]]*/gi;
const cleanLocalUrl = (u) => String(u).replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, "");

function previewShow(show) {
  $("#main-preview").hidden = !show;
  if (show) {
    $("#main-explorer").hidden = true;
    $("#main-tools").hidden = true;
  } else setActivity(UI.activity ?? "explorer");
}

function openBrowserView(url) {
  url = cleanLocalUrl(url);
  previewShow(true);
  PV.url = url;
  $("#pv-url").value = url;
  $("#pv-frame").src = url;
}

// 글 속 이 PC 주소를 누를 수 있는 링크로 바꿉니다 (에이전트 답 등).
function localLinkNodes(text) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(LOCAL_URL_RE)) {
    const u = cleanLocalUrl(m[0]);
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h("a", { class: "local-link", href: u, title: "MakerHub 안에서 열기", onclick: (e) => (e.preventDefault(), openBrowserView(u)) }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length ? out : [text];
}

$("#pv-reload").addEventListener("click", () => {
  const f = $("#pv-frame");
  if (f.getAttribute("src")) f.src = f.src;
});
$("#pv-close").addEventListener("click", () => previewShow(false));
$("#pv-external").addEventListener("click", async () => {
  if (!PV.url) return;
  try {
    await post("/api/open-url", { url: $("#pv-url").value || PV.url });
  } catch (e) {
    alertErr(e);
  }
});
$("#pv-url").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const v = e.target.value.trim();
  if (v.search(LOCAL_URL_RE) !== 0) return alertErr(new Error("이 PC의 주소(http://localhost:포트 또는 http://127.0.0.1:포트)만 열 수 있습니다."));
  openBrowserView(v);
});
