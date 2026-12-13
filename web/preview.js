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

// 화면 크기: "창에 맞춤"이거나 가로×세로 고정. 고정 크기가 창보다 크면 비율을 지켜 줄여서 다 보이게 합니다.
const PV_SIZE_KEY = "makerhub.previewSize";
const pvFit = (w, hgt) => {
  const stage = $("#pv-stage");
  const s = Math.min(1, (stage.clientWidth - 16) / w, (stage.clientHeight - 16) / hgt);
  return s > 0 ? s : 1;
};
// 고정 크기 w×hgt를 비율 s로 줄여 가운데에 그리고, 끌기 손잡이(오른쪽·아래·모서리)를 화면 가장자리에 둡니다.
function previewDraw(w, hgt, s) {
  const stage = $("#pv-stage");
  const f = $("#pv-frame");
  const W = stage.clientWidth;
  const H = stage.clientHeight;
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (w) {
    f.style.width = `${w}px`;
    f.style.height = `${hgt}px`;
    f.style.transform = `translate(-50%, -50%) scale(${s})`;
    x0 = W / 2 - (w * s) / 2;
    x1 = W / 2 + (w * s) / 2;
    y0 = H / 2 - (hgt * s) / 2;
    y1 = H / 2 + (hgt * s) / 2;
  } else f.style.width = f.style.height = f.style.transform = "";
  const r = Math.min(x1, W - 8);
  const b = Math.min(y1, H - 8);
  const put = (sel, st) => Object.assign(stage.querySelector(sel).style, st);
  put(".pv-grip.r", { left: `${r}px`, top: `${y0}px`, height: `${y1 - y0}px` });
  put(".pv-grip.b", { left: `${x0}px`, top: `${b}px`, width: `${x1 - x0}px` });
  put(".pv-grip.c", { left: `${Math.min(x1, W - 14)}px`, top: `${Math.min(y1, H - 14)}px` });
}
function previewSizeApply() {
  const stage = $("#pv-stage");
  const m = /^(\d+)x(\d+)$/.exec($("#pv-size").value);
  $("#pv-rotate").hidden = !m;
  stage.classList.toggle("fixed", Boolean(m));
  if (!m) {
    $("#pv-scale").textContent = "";
    return previewDraw(0, 0, 1);
  }
  const w = Number(m[1]);
  const hgt = Number(m[2]);
  const s = pvFit(w, hgt);
  previewDraw(w, hgt, s);
  $("#pv-scale").textContent = s < 1 ? `${Math.round(s * 100)}%` : "";
}
function previewSizeSet(v) {
  const sel = $("#pv-size");
  // 목록에 없는 크기(직접 입력, 끌기, 돌리기)는 "직접" 칸 하나에 넣어 목록이 늘어나지 않게 합니다.
  if (/^\d+x\d+$/.test(v) && ![...sel.options].some((o) => o.value === v)) {
    const [w, hgt] = v.split("x");
    let free = sel.querySelector("option[data-free]");
    if (!free) sel.insertBefore((free = h("option", { "data-free": "1" })), sel.querySelector('option[value="custom"]'));
    free.value = v;
    free.textContent = `${w}×${hgt}`;
  }
  sel.value = [...sel.options].some((o) => o.value === v) ? v : "fill";
  store(PV_SIZE_KEY, sel.value);
  previewSizeApply();
}
$("#pv-size").addEventListener("change", (e) => {
  if (e.target.value !== "custom") return previewSizeSet(e.target.value);
  const last = store(PV_SIZE_KEY);
  const t = prompt("화면 크기를 가로x세로로 넣어 주세요 (예: 1024x768)", /^\d+x\d+$/.test(last ?? "") ? last : "1024x768");
  const m = /^\s*(\d{2,5})\s*[x×*,\s]\s*(\d{2,5})\s*$/i.exec(t ?? "");
  previewSizeSet(m ? `${m[1]}x${m[2]}` : last ?? "fill");
});
$("#pv-rotate").addEventListener("click", () => {
  const m = /^(\d+)x(\d+)$/.exec($("#pv-size").value);
  if (m) previewSizeSet(`${m[2]}x${m[1]}`);
});
// 손잡이 끌기: 화면은 가운데에 있으므로 끈 거리의 두 배만큼(줄인 비율만큼 나눠) 크기가 바뀝니다.
// 끄는 동안은 비율을 고정하고, 놓으면 그 크기로 정합니다. "창에 맞춤"에서 끌면 지금 칸 크기에서 시작합니다.
for (const g of document.querySelectorAll(".pv-grip"))
  g.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const stage = $("#pv-stage");
    const m = /^(\d+)x(\d+)$/.exec($("#pv-size").value);
    const w0 = m ? Number(m[1]) : stage.clientWidth;
    const h0 = m ? Number(m[2]) : stage.clientHeight;
    const s = m ? pvFit(w0, h0) : 1;
    const k = 2 / s;
    const sx = e.clientX;
    const sy = e.clientY;
    const kind = g.dataset.grip;
    let w = w0, hgt = h0;
    stage.classList.add("dragging", "fixed");
    g.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (kind !== "b") w = Math.round(Math.max(200, Math.min(4000, w0 + (ev.clientX - sx) * k)));
      if (kind !== "r") hgt = Math.round(Math.max(150, Math.min(4000, h0 + (ev.clientY - sy) * k)));
      previewDraw(w, hgt, s);
      $("#pv-scale").textContent = `${w}×${hgt}`;
    };
    const up = () => {
      g.removeEventListener("pointermove", move);
      g.removeEventListener("pointerup", up);
      g.removeEventListener("pointercancel", up);
      stage.classList.remove("dragging");
      previewSizeSet(`${w}x${hgt}`);
    };
    g.addEventListener("pointermove", move);
    g.addEventListener("pointerup", up);
    g.addEventListener("pointercancel", up);
  });
new ResizeObserver(() => previewSizeApply()).observe($("#pv-stage"));
previewSizeSet(store(PV_SIZE_KEY) ?? "fill");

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
