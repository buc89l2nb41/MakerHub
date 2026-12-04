// 휴대폰 알림 설정 (오른쪽 위 🔔). 지금 막힌 단계만 보여 줍니다: https 주소로 열기 → 홈 화면에 추가 → 알림 허용.
// m.js의 $, h, put, api, post, main, M, showTab, showHome, openProject, handleErr를 씁니다.
const N = { key: null };
const canPush = () => window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = () => /iP(hone|ad|od)/.test(navigator.userAgent);

async function pushReg() {
  await navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" });
  return navigator.serviceWorker.ready;
}

// 켤 때마다 알림 주소를 허브에 다시 알려 둡니다 (허브 기록이 지워졌거나 주소가 바뀐 경우).
async function notifyStart() {
  if (!canPush()) return;
  try {
    await pushReg();
    N.key = (await api("/api/notify/info")).key;
    if (Notification.permission === "granted" && (await (await pushReg()).pushManager.getSubscription())) await notifyOn();
  } catch {}
}

async function notifyOn() {
  const reg = await pushReg();
  const key = Uint8Array.from(atob(N.key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  const old = sub?.options?.applicationServerKey;
  if (old && String(new Uint8Array(old)) !== String(key)) {
    await sub.unsubscribe(); // 허브의 열쇠가 바뀌었으면 새로 받습니다
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await post("/api/notify/subscribe", { sub: sub.toJSON() });
}

navigator.serviceWorker?.addEventListener("message", (e) => {
  if (!e.data?.open) return;
  M.tab = "agent";
  openProject(e.data.open);
});

async function renderNotify() {
  clearTimeout(M.timer);
  mbShow(false);
  const msg = h("p", { class: "msg" });
  const back = h("button", { onclick: () => (M.view === "project" ? showTab(M.tab) : showHome()) }, "돌아가기");
  const page = (...kids) => put(main, h("div", { class: "m-head" }, "알림"), ...kids, msg, h("div", { class: "row" }, back));
  const again = () => h("button", { class: "primary", onclick: renderNotify }, "다시 확인");
  const steps = (...list) => h("ol", { class: "m-steps" }, list.map((x) => h("li", {}, x)));
  page(h("p", { class: "msg" }, "확인하는 중…"));
  let info;
  try {
    info = await api("/api/notify/info");
    N.key = info.key;
  } catch (e) {
    return handleErr(e);
  }
  if (!window.isSecureContext) {
    if (info.url)
      return page(
        h("p", {}, "알림은 새 주소에서만 됩니다. 아래 단추로 연 뒤 다시 🔔를 눌러 주세요."),
        h("div", { class: "row" }, h("button", { class: "primary", onclick: () => (location.href = info.url) }, "새 주소로 열기")),
      );
    return page(
      info.why === "off"
        ? steps("PC에서 MakerHub의 [휴대폰] 창을 엽니다.", "'휴대폰 알림'에 있는 Tailscale 관리 페이지를 열고 Enable HTTPS를 누릅니다.", "1분쯤 뒤 아래 단추를 누릅니다.")
        : h("p", {}, info.why ?? "PC에서 준비하는 중입니다. 1분쯤 뒤 다시 확인해 주세요."),
      h("div", { class: "row" }, again()),
    );
  }
  if (!canPush()) {
    if (isIos() && !navigator.standalone)
      return page(h("p", {}, "아이폰은 홈 화면에 추가한 앱에서만 알림을 받을 수 있습니다 (iOS 16.4 이상)."), steps("Safari로 이 화면을 엽니다.", "아래쪽 공유 단추(네모에서 화살표가 나가는 그림)를 누릅니다.", "[홈 화면에 추가]를 누릅니다.", "홈 화면의 MakerHub를 열고 🔔를 다시 누릅니다."));
    return page(h("p", {}, isIos() ? "iOS가 16.4보다 낮아 알림을 받을 수 없습니다. 설정 → 일반 → 소프트웨어 업데이트에서 올려 주세요." : "이 브라우저는 알림을 받을 수 없습니다."));
  }
  const sub = await (await pushReg()).pushManager.getSubscription();
  if (Notification.permission === "denied") return page(h("p", {}, "알림이 꺼져 있습니다. 휴대폰 설정 → 알림 → MakerHub에서 알림 허용을 켠 뒤 다시 확인해 주세요."), h("div", { class: "row" }, again()));
  const act = (label, fn, primary) =>
    h(
      "button",
      {
        class: primary ? "primary" : "",
        onclick: async (e) => {
          e.target.disabled = true;
          msg.textContent = "";
          try {
            await fn();
          } catch (err) {
            msg.textContent = err.message;
          }
          e.target.disabled = false;
        },
      },
      label,
    );
  if (Notification.permission !== "granted" || !sub)
    return page(
      h("p", {}, "맡긴 일이 끝났을 때, 승인을 기다릴 때, 오류로 멈췄을 때 알려 줍니다."),
      h(
        "div",
        { class: "row" },
        act(
          "알림 받기",
          async () => {
            if ((await Notification.requestPermission()) !== "granted") throw new Error("알림을 허용하지 않았습니다.");
            await notifyOn();
            renderNotify();
          },
          true,
        ),
      ),
    );
  page(
    h("p", {}, "알림이 켜져 있습니다. 맡긴 일이 끝났을 때, 승인을 기다릴 때, 오류로 멈췄을 때 알려 줍니다."),
    h(
      "div",
      { class: "row" },
      act("시험 알림 보내기", async () => {
        await post("/api/notify/test");
        msg.textContent = "보냈습니다. 몇 초 안에 알림이 옵니다.";
      }, true),
      act("알림 끄기", async () => {
        await post("/api/notify/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
        renderNotify();
      }),
    ),
  );
}
document.getElementById("m-bell").onclick = renderNotify;
