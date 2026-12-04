// 휴대폰 알림 받기. 화면이 꺼져 있어도 휴대폰이 이 파일을 깨워 알림을 띄웁니다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try {
    m = e.data.json();
  } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "MakerHub", { body: m.body || "", icon: "icon-256.png", tag: m.dir || "makerhub", renotify: true, data: { dir: m.dir || "" } }));
});

// 누르면 그 프로젝트의 에이전트 화면을 엽니다.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const dir = e.notification.data?.dir || "";
  e.waitUntil(
    (async () => {
      const [w] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!w) return self.clients.openWindow(`/m/${dir ? `?open=${encodeURIComponent(dir)}` : ""}`);
      w.postMessage({ open: dir });
      return w.focus();
    })(),
  );
});
