// 알림: 맡긴 일이 끝났을 때, 승인을 기다릴 때, 오류로 멈췄을 때 휴대폰(웹 푸시)과 PC(Windows 알림)에 알립니다.
// 웹 푸시는 애플·구글의 알림 서버를 거치지만, 내용은 휴대폰만 풀 수 있게 암호화해서 보냅니다 (RFC 8291).
import { createECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";

const b64 = (b) => Buffer.from(b).toString("base64url");
const raw = (s) => Buffer.from(String(s), "base64url");

// 휴대폰이 알려 준 주소로 보내므로, 실제 알림 서버만 허락합니다.
const PUSH_HOST = /^([a-z0-9-]+\.)*push\.apple\.com$|^fcm\.googleapis\.com$|^([a-z0-9-]+\.)*push\.services\.mozilla\.com$|^([a-z0-9-]+\.)*notify\.windows\.com$/;

// 내용 암호화 (aes128gcm). salt·key는 시험할 때만 넣습니다.
export function encryptPush(keys, text, { salt = randomBytes(16), key } = {}) {
  const me = createECDH("prime256v1");
  if (key) me.setPrivateKey(key);
  else me.generateKeys();
  const mine = me.getPublicKey();
  const theirs = raw(keys.p256dh);
  const ikm = Buffer.from(hkdfSync("sha256", me.computeSecret(theirs), raw(keys.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const head = Buffer.alloc(21);
  salt.copy(head);
  head.writeUInt32BE(4096, 16);
  head[20] = mine.length;
  return Buffer.concat([head, mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

export class Notifier {
  // allowed(): 지금 허락된 휴대폰 id 목록, url(): PC 화면 주소, desktop: 데스크톱 앱이 켠 허브인지
  constructor({ file, allowed, url, desktop }) {
    Object.assign(this, { file, allowed, url, desktop });
    this.timers = new Map();
    this.pcSeen = 0; // PC 화면을 보고 있던 마지막 시각
    this.pcOpen = 0; // 브라우저 알림을 허락한 PC 화면이 열려 있던 마지막 시각
    this.pcNotes = []; // 그 화면이 가져가 브라우저 알림으로 띄울 것 (누르면 열려 있던 그 창으로 감)
    this.noteId = 0;
    this.data = { subs: [] };
    try {
      if (existsSync(file)) this.data = JSON.parse(readFileSync(file, "utf8"));
    } catch {}
    this.data.subs ??= [];
  }

  save() {
    writeFileSync(this.file, JSON.stringify(this.data, null, 2) + "\n");
  }

  // 알림 서버에 보내는 쪽을 증명하는 열쇠. 처음 쓸 때 한 번 만듭니다.
  get jwk() {
    if (!this.data.vapid) {
      this.data.vapid = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
      this.save();
    }
    return this.data.vapid;
  }
  get publicKey() {
    return b64(Buffer.concat([Buffer.from([4]), raw(this.jwk.x), raw(this.jwk.y)]));
  }

  subscribe(peer, sub) {
    const u = new URL(String(sub?.endpoint));
    if (u.protocol !== "https:" || u.port || !PUSH_HOST.test(u.hostname)) throw new Error("알 수 없는 알림 주소입니다.");
    const keys = { p256dh: String(sub.keys?.p256dh), auth: String(sub.keys?.auth) };
    if (raw(keys.p256dh).length !== 65 || raw(keys.auth).length !== 16) throw new Error("알림 열쇠가 이상합니다.");
    this.data.subs = [...this.data.subs.filter((s) => s.endpoint !== u.href), { peer: peer.id, name: peer.name, endpoint: u.href, keys }].slice(-20);
    this.save();
  }

  unsubscribe(peer, endpoint) {
    this.data.subs = this.data.subs.filter((s) => !(s.peer === peer.id && s.endpoint === endpoint));
    this.save();
  }

  // 한 기기에 보냅니다. 보냈으면 true
  async pushTo(s, msg) {
    const u = new URL(s.endpoint);
    const part = (o) => b64(JSON.stringify(o));
    const head = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: u.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://example.com" })}`;
    const sig = sign("sha256", Buffer.from(head), { key: createPrivateKey({ key: this.jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" });
    const res = await fetch(s.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { authorization: `vapid t=${head}.${b64(sig)}, k=${this.publicKey}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high" },
      body: encryptPush(s.keys, JSON.stringify(msg)),
    });
    if (res.status === 404 || res.status === 410) {
      // 휴대폰에서 앱을 지웠거나 알림을 끈 경우
      this.data.subs = this.data.subs.filter((x) => x !== s);
      this.save();
    }
    if (!res.ok) throw new Error(`알림 서버가 거절했습니다 (${res.status} ${(await res.text().catch(() => "")).slice(0, 100)})`);
    return true;
  }

  async pushAll(msg, only = null) {
    const ok = new Set(this.allowed());
    const list = this.data.subs.filter((s) => ok.has(s.peer) && (!only || s.peer === only));
    const r = await Promise.allSettled(list.map((s) => this.pushTo(s, msg)));
    for (const x of r) if (x.status === "rejected") console.log(`휴대폰 알림을 보내지 못했습니다: ${x.reason.message}`);
    return { sent: r.filter((x) => x.status === "fulfilled").length, error: r.find((x) => x.status === "rejected")?.reason.message ?? null };
  }

  // 휴대폰에는 늘, PC에는 MakerHub 화면을 보고 있지 않을 때만
  notify(msg) {
    this.pushAll(msg);
    if (Date.now() - this.pcSeen <= 6000) return;
    // 열려 있는 MakerHub 화면이 있으면 그 화면이 브라우저 알림을 띄웁니다. 누르면 새 창이 아니라 그 창으로 갑니다.
    if (!this.desktop && Date.now() - this.pcOpen <= 6000) {
      this.pcNotes.push({ id: ++this.noteId, title: msg.title, body: msg.body, dir: msg.dir ?? null, at: Date.now() });
      this.pcNotes = this.pcNotes.slice(-20);
      // 화면이 3초 안에 가져가지 않으면(멈춤·닫힘) 예전처럼 Windows 알림으로 띄웁니다.
      const id = this.noteId;
      setTimeout(() => {
        const left = this.pcNotes.find((n) => n.id === id);
        if (!left) return;
        this.pcNotes = this.pcNotes.filter((n) => n.id !== id);
        this.toast(msg);
      }, 3000);
      return;
    }
    this.toast(msg);
  }

  // PC 화면이 2초마다 가져갑니다. 한 화면에만 주어 창이 여러 개여도 한 번만 뜹니다.
  takeNotes() {
    this.pcOpen = Date.now();
    const out = this.pcNotes;
    this.pcNotes = [];
    return out;
  }

  // 글은 환경 변수로 넘겨서 명령으로 실행되지 않게 합니다. 자는 동안 깨우지 않게 소리는 내지 않습니다.
  toast({ title, body }) {
    if (process.platform !== "win32" || process.env.MAKERHUB_NO_TOAST) return;
    const script = `$e=[Security.SecurityElement];
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];
[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom,ContentType=WindowsRuntime];
$x=New-Object Windows.Data.Xml.Dom.XmlDocument;
$go=if($env:MH_URL){'activationType="protocol" launch="'+$e::Escape($env:MH_URL)+'"'}else{'activationType="background"'};
$x.LoadXml('<toast '+$go+'><visual><binding template="ToastGeneric"><text>'+$e::Escape($env:MH_TITLE)+'</text><text>'+$e::Escape($env:MH_BODY)+'</text></binding></visual><audio silent="true"/></toast>');
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show((New-Object Windows.UI.Notifications.ToastNotification $x))`;
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, MH_TITLE: `MakerHub · ${title}`, MH_BODY: body, MH_URL: this.desktop ? "" : this.url() },
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => console.log(`Windows 알림을 띄우지 못했습니다: ${e.message}`));
    p.on("exit", (c) => c && console.log(`Windows 알림을 띄우지 못했습니다: ${err.slice(0, 300)}`));
  }

  // 에이전트에서 일이 생길 때마다 불립니다. 잠깐 기다렸다가 아직도 그런지 보고 한 번만 알립니다.
  // (바로 승인했거나, 대기 중인 다음 메시지로 이어서 일하면 알리지 않습니다)
  onAgent(session, name, ev) {
    if (ev.kind !== "approval" && !(ev.kind === "done" && ev.result !== "stopped")) return;
    const id = `${session.key}:${session.conv?.id}:${ev.kind}`; // 대화마다 따로
    if (ev.kind === "approval" && this.timers.has(id)) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        const body = ev.kind === "approval" ? approvalText(session) : doneText(session);
        if (body) this.notify({ title: session.project?.chats.size > 1 ? `${name} · ${short(session.title?.() ?? "", 30)}` : name, body, dir: session.dir });
      }, ev.kind === "approval" ? 5000 : 2500),
    );
  }
}

const short = (s, n = 120) => {
  const t = String(s ?? "").replace(/[`*#>|]+/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function approvalText(s) {
  const list = [...s.approvals.values()];
  if (!list.length) return null;
  const a = list[0];
  const what = a.plugin ? `${a.plugin.pluginName} · ${a.plugin.toolTitle}` : (a.input?.command ?? String(a.input?.file_path ?? a.input?.notebook_path ?? a.tool).split(/[\\/]/).pop());
  return `승인을 기다립니다${list.length > 1 ? ` (${list.length}개)` : ""}: ${short(what, 80)}`;
}

function doneText(s) {
  if (s.child || s.starting || s.queue?.length || s.approvals.size) return null; // 아직 일하는 중이거나 승인 알림이 따로 감
  const from = s.events.findLastIndex((e) => e.kind === "user");
  const turn = s.events.slice(from + 1);
  const last = turn.findLastIndex((e) => e.kind === "text");
  const error = turn.findLastIndex((e) => e.kind === "error");
  if (error > last) return `멈췄습니다: ${short(turn[error].text)}`;
  // 답은 조각조각 들어오므로 마지막 덩어리를 이어 붙입니다.
  let text = "";
  for (let i = last; i >= 0 && turn[i].kind === "text"; i--) text = turn[i].text + text;
  return text.trim() ? `끝났습니다: ${short(text)}` : "끝났습니다.";
}
