// PC 화면의 "휴대폰 연결" 창: 켜고 끄기, QR로 연결, 들어올 수 있는 Tailscale 기기 체크.
// app.js의 h, $, api, post를 씁니다. QR은 /vendor/qrcode.js(qrcode-generator).
const OS_NAME = { iOS: "iPhone·iPad", android: "Android", windows: "Windows", macOS: "Mac", linux: "Linux" };

async function openPhone() {
  if ($("dialog.phone")) return;
  const dlg = h("dialog", { class: "dlg phone" });
  const body = h("div", { class: "ph-body" });
  const note = h("p", { class: "msg wz-note" });
  const foot = h("div", { class: "dlg-actions" });
  dlg.append(h("h2", {}, "휴대폰 연결"), body, note, foot);
  dlg.addEventListener("close", () => {
    clearInterval(timer);
    dlg.remove();
  });
  document.body.append(dlg);
  dlg.showModal();

  let st = null;
  let timer = null;
  let busy = false;
  let qr = null; // { url, expires, allowedBefore }
  const allowedCount = () => (st?.devices ?? []).filter((d) => d.allowed).length;
  const say = (t, bad) => {
    note.className = `msg wz-note${bad ? " bad" : ""}`;
    note.textContent = t ?? "";
  };
  const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null));

  async function load() {
    if (busy) return;
    st = await api("/api/remote/status").catch((e) => ({ error: e.message }));
    // QR을 띄운 뒤 체크된 기기가 늘면 연결된 것입니다.
    if (qr && allowedCount() > qr.allowedBefore) {
      qr = null;
      say("연결됐습니다. 휴대폰 화면을 확인해 주세요.");
    } else if (qr && qr.expires < Date.now()) {
      qr = null;
      say("QR 시간이 지났습니다. 다시 띄워 주세요.");
    }
    draw();
  }

  function draw() {
    const ts = st?.tailscale ?? {};
    const tsText = !ts.installed ? "이 PC에 Tailscale이 없습니다" : ts.state === "running" ? "켜져 있음" : "꺼져 있거나 로그인 필요";
    const sw = h("input", { type: "checkbox", checked: Boolean(st?.enabled) });
    sw.onchange = async () => {
      sw.disabled = true;
      busy = true;
      say(sw.checked ? "여는 중…" : "닫는 중…");
      try {
        st = { ...st, ...(await post("/api/remote/enable", { on: sw.checked })) };
        say(sw.checked ? "휴대폰 연결을 열었습니다. 아래에서 들어올 기기를 체크해 주세요." : "휴대폰 연결을 닫았습니다.");
      } catch (e) {
        say(e.message, true);
      }
      busy = false;
      load();
    };
    const parts = [
      h(
        "p",
        { class: "wz-lead" },
        "Tailscale 주소로만 여는 휴대폰 전용 입구입니다. 휴대폰과 이 PC 모두 같은 계정으로 Tailscale이 켜져 있어야 하고, 아래에서 체크한 기기만 들어올 수 있습니다. 휴대폰에서는 에이전트 대화·승인, 파일 보기, 도구 켜기·끄기만 됩니다(터미널은 안 됨).",
      ),
      h(
        "div",
        { class: "setup-row" },
        h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, "Tailscale", h("span", { class: `setup-badge ${ts.state === "running" ? "ok" : "need"}` }, tsText)), h("p", { class: "msg" }, st?.running ? `휴대폰에서 열 주소: ${st.url}` : st?.error ? st.error : "꺼져 있습니다.")),
        h("label", { class: "ph-switch" }, sw, h("span", {}, "휴대폰 연결")),
      ),
    ];
    if (st?.running)
      parts.push(
        h(
          "div",
          { class: "setup-row" },
          h(
            "div",
            { class: "setup-main" },
            h("div", { class: "setup-name" }, "휴대폰 알림", h("span", { class: `setup-badge ${st.secure ? "ok" : "need"}` }, st.secure ? "쓸 수 있음" : "준비 필요")),
            st.secure
              ? h("p", { class: "msg" }, "휴대폰에서 위 주소를 열고 오른쪽 위 🔔를 누르면 순서대로 안내합니다.")
              : st.secureWhy === "off"
                ? h("p", { class: "msg" }, h("a", { href: "https://login.tailscale.com/admin/dns", target: "_blank", rel: "noopener" }, "Tailscale 관리 페이지"), " 맨 아래 HTTPS Certificates에서 [Enable HTTPS]를 한 번 눌러 주세요. 켜면 여기가 저절로 바뀝니다.")
                : h("p", { class: "msg" }, st.secureWhy ?? "준비하는 중입니다. 처음에는 1분쯤 걸릴 수 있습니다."),
          ),
        ),
      );
    if (st?.running && qr) {
      let svg = "";
      try {
        const q = window.qrcode(0, "M");
        q.addData(qr.url);
        q.make();
        svg = q.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
      } catch {}
      const box = h("div", { class: "ph-qr" });
      box.innerHTML = svg; // qrcode-generator가 만든 SVG만 넣습니다
      const left = Math.max(0, Math.round((qr.expires - Date.now()) / 1000));
      parts.push(
        h(
          "div",
          { class: "ph-qr-wrap" },
          box,
          h(
            "div",
            { class: "ph-qr-side" },
            h("b", {}, "휴대폰 카메라로 찍습니다"),
            h("p", { class: "msg" }, "휴대폰의 Tailscale을 켠 상태에서 찍으면, 그 휴대폰이 아래 목록에 자동으로 체크됩니다. 이 QR은 한 번만 쓸 수 있습니다."),
            h("p", { class: "msg" }, `남은 시간 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`),
            h("button", { onclick: () => ((qr = null), say(""), draw()) }, "QR 닫기"),
          ),
        ),
      );
    } else if (st?.running)
      parts.push(
        h(
          "div",
          { class: "ph-url" },
          h(
            "button",
            {
              class: "primary",
              onclick: async () => {
                try {
                  const r = await post("/api/remote/pair-start");
                  qr = { url: r.url, expires: r.expires, allowedBefore: allowedCount() };
                  say("");
                  draw();
                } catch (e) {
                  say(e.message, true);
                }
              },
            },
            "QR로 연결",
          ),
          h("p", { class: "msg grow" }, "또는 휴대폰 브라우저에서 위 주소를 열고, 아래 목록에서 그 휴대폰에 체크합니다."),
          h("button", { onclick: () => navigator.clipboard?.writeText(st.url).then(() => say("주소를 복사했습니다.")) }, "주소 복사"),
        ),
      );

    const devs = st?.devices ?? [];
    parts.push(h("div", { class: "w-recent-head ph-devs-head" }, "들어올 수 있는 기기"));
    if (!devs.length) parts.push(h("p", { class: "msg" }, ts.state === "running" ? "이 계정 Tailscale에 다른 기기가 없습니다. 휴대폰에 Tailscale을 설치하고 같은 계정으로 로그인해 주세요." : "Tailscale이 켜져 있어야 기기 목록이 보입니다."));
    else
      parts.push(
        h(
          "div",
          { class: "setup-list" },
          devs.map((d) => {
            const box = h("input", { type: "checkbox", checked: d.allowed });
            box.onchange = async () => {
              if (box.checked && !d.mine && !confirm(`${d.name}은(는) 다른 사람이 공유한 기기입니다. 이 기기가 내 PC의 에이전트를 쓸 수 있게 할까요?`)) {
                box.checked = false;
                return;
              }
              box.disabled = true;
              busy = true;
              try {
                st = { ...st, ...(await post("/api/remote/allow", { id: d.id, on: box.checked })) };
                say(box.checked ? `${d.name}이(가) 들어올 수 있습니다.` : `${d.name}은(는) 이제 들어올 수 없습니다.`);
              } catch (e) {
                say(e.message, true);
              }
              busy = false;
              draw();
            };
            const info = [OS_NAME[d.os] ?? d.os, d.gone ? "지금 Tailscale 목록에 없음" : d.online ? "켜져 있음" : "꺼져 있음", d.mine ? null : "다른 사람이 공유한 기기", d.lastSeen ? `마지막 접속 ${new Date(d.lastSeen).toLocaleString("ko-KR")}` : null].filter(Boolean).join(" · ");
            return h("label", { class: "setup-row ph-dev" }, box, h("div", { class: "setup-main" }, h("div", { class: "setup-name" }, d.name), h("p", { class: "msg" }, info)));
          }),
        ),
      );
    put(body, ...parts);
    put(foot, h("span", { class: "grow" }), h("button", { onclick: () => dlg.close() }, "닫기"));
  }

  await load();
  timer = setInterval(load, 2000);
}
