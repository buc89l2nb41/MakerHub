// 휴대폰에서 화면으로 보기: 터미널·에이전트 답에 나온 http://localhost:포트 주소의 [열기],
// HTML 파일의 [화면으로 보기]를 누르면 휴대폰 브라우저 새 탭에서 엽니다.
// 화면은 허브와 다른 포트(미리보기 통로)를 거쳐 PC의 그 포트로 갑니다. 그래서 페이지 코드가
// 허브의 승인·설정을 건드릴 수 없고, PC 터미널에 실제로 나온 주소만 열 수 있습니다.
// m.js의 h, api, post, handleErr를 씁니다.
const MP = { phonePort: null };
const M_LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d{2,5}[^\s'"`<>)\]]*/gi;

async function phonePreviewPort() {
  if (MP.phonePort) return MP.phonePort;
  const r = await api("/api/preview/urls");
  MP.phonePort = r.phonePort;
  return MP.phonePort;
}

// PC 주소 → 미리보기 통로 주소 (먼저 통로가 그 포트를 기억하게 하고 경로로 보냄)
function tunnelUrl(pcUrl, port) {
  const u = new URL(String(pcUrl).replace("0.0.0.0", "localhost"));
  const q = new URLSearchParams({ __mh_port: u.port || "80", __mh_path: u.pathname + u.search });
  return `${location.protocol}//${location.hostname}:${port}/?${q}`;
}

// 누르는 순간 새 탭을 열어 둬야 휴대폰 브라우저가 막지 않습니다. 주소는 그다음에 넣습니다.
async function openOnPhone(pcUrlOrPromise) {
  const w = window.open("about:blank", "_blank");
  try {
    const [pcUrl, port] = await Promise.all([pcUrlOrPromise, phonePreviewPort()]);
    if (!port) throw new Error("휴대폰 미리보기 통로가 열리지 않았습니다. PC에서 MakerHub를 다시 켜 주세요.");
    const to = tunnelUrl(pcUrl, port);
    if (w) {
      w.opener = null;
      w.location.href = to;
    } else location.href = to;
  } catch (e) {
    w?.close();
    handleErr(e);
  }
}

// 글 속 이 PC 주소를 [열기] 링크로 바꿉니다.
function mLocalLinks(text) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(M_LOCAL_URL_RE)) {
    const u = m[0].replace(/[.,;:]+$/, "");
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h("a", { class: "local-link", href: "#", onclick: (e) => (e.preventDefault(), openOnPhone(u)) }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length ? out : [text];
}

// 터미널 탭 위: PC 터미널에 나온 주소 목록
async function drawUrlChips(box) {
  try {
    const r = await api("/api/preview/urls");
    MP.phonePort = r.phonePort;
    put(box, ...(r.urls ?? []).map((x) => h("button", { class: "mt-url", title: `${x.from}에 나온 주소`, onclick: () => openOnPhone(x.url) }, `열기 ${x.url.replace(/^https?:\/\//, "")}`)));
    box.hidden = !(r.urls ?? []).length;
  } catch {}
}
