// 휴대폰 연결: 허브를 Tailscale 주소에만 하나 더 엽니다 (PC용 127.0.0.1 입구는 그대로).
// - 1차 잠금: Tailscale (내 계정 기기만 이 주소에 닿음)
// - 2차 잠금: PC에서 체크한 Tailscale 기기만 들어옵니다. 요청이 온 Tailscale 주소로 기기를 알아봅니다.
//   QR(5분, 한 번만)로 열면 그 QR을 연 기기가 자동으로 체크됩니다. 체크만 대신해 줄 뿐 쿠키는 쓰지 않습니다.
//   Tailscale 주소는 기기마다 암호 열쇠로 묶여 있어 다른 기기가 흉내 낼 수 없으므로 쿠키나 QR이 필요 없습니다.
// - 휴대폰 입구에서는 정해 둔 기능만 됩니다. 폴더 고르기 창, 로그인 창, 도구 붙이기, 이 설정 자체는 막습니다.
//   터미널(PowerShell)은 사용자가 고른 대로 휴대폰에서도 보고 칠 수 있습니다 (허락한 기기만).
import http from "node:http";
import https from "node:https";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tailscaleStatus, tailscalePeers, tailscaleCert } from "./setup.mjs";

const PEER_TTL_MS = 30 * 1000; // 기기 목록을 다시 읽는 간격
const PEER_MISS_MS = 3 * 1000; // 모르는 주소가 오면 이 간격보다 자주는 다시 읽지 않음
const PAIR_TTL_MS = 5 * 60 * 1000;
const sha = (s) => createHash("sha256").update(String(s)).digest();

// 휴대폰에서 허락하는 API
const ALLOW = [
  ["GET", /^\/api\/remote\/me$/],
  ["GET", /^\/api\/projects(\/tabs)?$/],
  ["POST", /^\/api\/projects\/open$/],
  ["GET", /^\/api\/presets$/],
  ["GET", /^\/api\/project\/(dir|file|git|find)$/],
  ["GET", /^\/api\/tools$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/(start|stop)$/],
  ["GET", /^\/api\/tools\/[a-z0-9-]+\/logs$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/run$/],
  ["GET", /^\/api\/tools\/[a-z0-9-]+\/jobs(\/hub-[0-9]{14}-[0-9a-f]{4}(\/file)?)?$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/jobs\/hub-[0-9]{14}-[0-9a-f]{4}\/cancel$/],
  ["GET", /^\/api\/agent\/state$/],
  ["GET", /^\/api\/agent\/older$/],
  ["GET", /^\/api\/agent\/models$/],
  ["POST", /^\/api\/agent\/model$/],
  ["GET", /^\/api\/agent\/sessions$/],
  ["POST", /^\/api\/agent\/switch$/],
  ["POST", /^\/api\/agent\/(send|stop|new|decide|mode|net|unqueue|rename|delete)$/],
  ["POST", /^\/api\/agent\/attach$/], // 휴대폰 사진 붙이기 (경로로 붙이기·참고 폴더는 PC에서만)
  ["GET", /^\/api\/agent\/attach-file$/],
  ["POST", /^\/api\/agent\/refs$/], // 참고 폴더 (시스템 폴더 등은 허브가 막음)
  ["GET", /^\/api\/fs\/dirs$/], // PC 폴더 이름 둘러보기 (파일 내용은 안 줌)
  ["GET", /^\/api\/preview\/urls$/], // 터미널에 나온 주소 (화면은 따로 연 미리보기 통로로)
  ["POST", /^\/api\/preview\/(html|open)$/], // HTML 파일을 화면으로 보기, 브라우저 탭에서 주소 열기
  ["GET", /^\/api\/notify\/info$/], // 알림 받기
  ["POST", /^\/api\/notify\/(subscribe|unsubscribe|test)$/],
  ["GET", /^\/api\/pty\/(info|tabs|stream)$/], // 터미널 보기
  ["POST", /^\/api\/pty\/(new|close|close-idle|input|resize|restart|run)$/], // 터미널 치기
];

const plainIp = (a) => String(a ?? "").replace(/^::ffff:/, "");

export class RemoteAccess {
  constructor({ settings, saveSettings, devicesFile, port }) {
    this.settings = settings; // () => settings 객체
    this.saveSettings = saveSettings;
    this.devicesFile = devicesFile;
    this.defaultPort = port;
    this.server = null;
    this.bind = null; // { ip, name, port }
    this.error = null;
    this.peers = []; // Tailscale 기기 목록 (잠깐 저장)
    this.peersAt = 0;
    this.allowed = this.loadAllowed(); // [{ id, name, os, added, lastSeen }]
    this.pair = null; // { hash, expires } QR 번호
    this.fails = []; // 틀린 QR 번호 시각
    // 미리보기 통로: PC의 주소(포트)마다 통로를 하나씩 엽니다. 통로마다 포트가 달라서 화면끼리 주소·저장값·캐시가 섞이지 않고,
    // 허브 화면과도 주소(origin)가 달라 게임 코드가 허브의 승인·설정 API를 부를 수 없습니다.
    // { http(port, req, res), upgrade(port, req, socket, head) }는 index.mjs가 넣습니다.
    this.preview = null;
    this.gates = new Map(); // PC 포트(https면 "포트s") → Promise<{ srv, port }>
    // https 입구: 홈 화면 앱과 알림은 https 주소에서만 됩니다. Tailscale에서 HTTPS를 켰을 때만 열립니다.
    this.secure = null; // { srv, dns, port, tls }
    this.secureWhy = null; // 못 연 이유
    this.secureAt = 0;
  }

  // 허락한 기기인지 (미리보기 통로용)
  async allowedPeer(req) {
    const peer = await this.peerFor(plainIp(req.socket.remoteAddress));
    return peer && this.allowed.some((a) => a.id === peer.id) ? peer : null;
  }

  // PC의 포트 하나를 휴대폰에 보여 주는 통로. 같은 PC 포트는 늘 같은 통로 포트를 씁니다(게임 저장값 유지).
  // https 화면 안에는 https 화면만 넣을 수 있어서, https로 들어온 휴대폰에는 https 통로를 따로 엽니다.
  async openGate(target, secure = false) {
    if (!this.bind || !this.preview) throw new Error("휴대폰 연결이 꺼져 있습니다.");
    const id = secure ? `${target}s` : target;
    if (!this.gates.has(id)) {
      const g = this.startGate(target, secure ? this.secure : null);
      this.gates.set(id, g);
      g.catch(() => this.gates.delete(id));
    }
    return (await this.gates.get(id)).port;
  }

  async startGate(target, secure) {
    const { ip, name } = this.bind;
    let port = 0;
    const okHost = (req) => (secure ? [secure.dns] : [ip, name]).some((x) => x && req.headers.host === `${x}:${port}`);
    const srv = (secure ? https : http).createServer(secure?.tls ?? {}, async (req, res) => {
      try {
        if (!okHost(req)) return res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("허용되지 않은 주소입니다.");
        if (!(await this.allowedPeer(req))) return res.writeHead(401, { "content-type": "text/plain; charset=utf-8" }).end("허락되지 않은 기기입니다. PC의 MakerHub [휴대폰] 창에서 이 기기를 체크해 주세요.");
        this.preview.http(target, req, res);
      } catch (e) {
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(String(e.message));
      }
    });
    srv.on("upgrade", async (req, socket, head) => {
      try {
        if (!okHost(req) || !(await this.allowedPeer(req))) return socket.destroy();
        this.preview.upgrade(target, req, socket, head);
      } catch {
        socket.destroy();
      }
    });
    const listen = (p) =>
      new Promise((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(p, ip, () => (srv.off("error", reject), resolve()));
      });
    await listen(secure ? 60000 + (target % 5000) : 20000 + (target % 40000)).catch(() => listen(0)); // 이미 쓰는 포트면 빈 포트로
    port = srv.address().port;
    return { srv, port };
  }

  get conf() {
    const s = this.settings();
    s.remote ??= { enabled: false, port: this.defaultPort };
    return s.remote;
  }

  loadAllowed() {
    try {
      return existsSync(this.devicesFile) ? JSON.parse(readFileSync(this.devicesFile, "utf8")).allowed ?? [] : [];
    } catch {
      return [];
    }
  }
  saveAllowed() {
    writeFileSync(this.devicesFile, JSON.stringify({ allowed: this.allowed }, null, 2) + "\n");
  }

  async refreshPeers(force = false) {
    const age = Date.now() - this.peersAt;
    if (!force && age < PEER_MISS_MS) return this.peers;
    this.peers = await tailscalePeers();
    this.peersAt = Date.now();
    return this.peers;
  }

  // 요청이 온 주소가 어느 Tailscale 기기인지 찾습니다.
  async peerFor(ip) {
    if (Date.now() - this.peersAt > PEER_TTL_MS) await this.refreshPeers(true);
    let p = this.peers.find((x) => x.ips.includes(ip));
    if (!p) p = (await this.refreshPeers()).find((x) => x.ips.includes(ip));
    return p ?? null;
  }

  async status() {
    const peers = this.server || process.env.MAKERHUB_FAKE_PEERS ? await this.refreshPeers(true) : [];
    const ids = new Set(peers.map((p) => p.id));
    return {
      enabled: Boolean(this.conf.enabled),
      running: Boolean(this.server),
      ip: this.bind?.ip ?? null,
      name: this.bind?.name ?? null,
      port: this.bind?.port ?? this.conf.port,
      url: this.bind ? `${this.base}/m/` : null,
      secure: Boolean(this.secure),
      secureWhy: this.secureWhy,
      error: this.error,
      devices: [
        ...peers.map((p) => {
          const a = this.allowed.find((x) => x.id === p.id);
          return { id: p.id, name: p.name, os: p.os, online: p.online, mine: p.mine, allowed: Boolean(a), lastSeen: a?.lastSeen ?? null };
        }),
        // 허락했지만 지금 Tailscale 목록에 없는 기기 (지웠거나 다시 로그인한 기기)
        ...this.allowed.filter((a) => !ids.has(a.id)).map((a) => ({ id: a.id, name: a.name, os: a.os, online: false, mine: true, allowed: true, gone: true, lastSeen: a.lastSeen ?? null })),
      ],
      pairing: this.pair && this.pair.expires > Date.now() ? { expires: this.pair.expires } : null,
      clientLog: (this.clientLog ?? []).slice(-10),
    };
  }

  // Tailscale 주소를 찾아 그 주소에만 엽니다. 시험할 때는 MAKERHUB_REMOTE_BIND로 다른 주소를 줄 수 있습니다.
  async start(handler) {
    await this.stop();
    this.error = null;
    let ip = process.env.MAKERHUB_REMOTE_BIND || null;
    let name = null;
    if (!ip) {
      const ts = await tailscaleStatus();
      if (!ts.installed) throw new Error("이 PC에 Tailscale이 설치되어 있지 않습니다.");
      if (ts.state !== "running") throw new Error("Tailscale이 켜져 있지 않거나 로그인되지 않았습니다.");
      ip = (ts.ips ?? []).find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
      name = ts.name ? ts.name.split(".")[0] : null;
      if (!ip) throw new Error("Tailscale 주소(100.x.x.x)를 찾지 못했습니다.");
    }
    const port = Number(this.conf.port) || this.defaultPort;
    const server = http.createServer((req, res) => handler(req, res, this));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, ip, resolve);
    });
    server.on("error", (e) => (this.error = e.message));
    this.server = server;
    this.bind = { ip, name, port };
    this.handler = handler;
    this.secureAt = 0;
    this.startSecure();
  }

  // 휴대폰에서 열 주소의 앞부분. https가 되면 https로
  get base() {
    return this.secure ? `https://${this.secure.dns}:${this.secure.port}` : `http://${this.bind.ip}:${this.bind.port}`;
  }

  // https 입구를 엽니다. 아직 안 되면(Tailscale HTTPS가 꺼짐 등) 이유만 남기고, [휴대폰] 창이나 휴대폰 알림 화면을 열 때 다시 해 봅니다.
  async startSecure() {
    const http1 = this.server;
    if (!http1 || this.secure || this.securing || Date.now() - this.secureAt < 10000) return;
    this.securing = true;
    this.secureAt = Date.now();
    let srv = null;
    try {
      const { dns, tls } = await this.certificate();
      if (!dns) return void (this.secureWhy = "off");
      srv = https.createServer(tls, (req, res) => this.handler(req, res, this));
      const port = this.bind.port + 1;
      await new Promise((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(port, this.bind.ip, resolve);
      });
      if (this.server !== http1) return void srv.close(); // 여는 동안 휴대폰 연결을 껐음
      srv.on("error", (e) => console.log(`https 입구 오류: ${e.message}`));
      this.secure = { srv, dns, port, tls };
      this.secureWhy = null;
      // 인증서는 90일짜리라 하루 두 번 새것을 확인합니다.
      this.renew = setInterval(() => this.renewCert().catch((e) => console.log(e.message)), 12 * 3600 * 1000);
      this.renew.unref();
      console.log(`휴대폰 알림용 https 입구: ${this.base}/m/`);
    } catch (e) {
      srv?.close();
      this.secureWhy = e.message;
    } finally {
      this.securing = false;
    }
  }

  async certificate() {
    const test = process.env.MAKERHUB_REMOTE_TLS; // 시험용 { dns, key, cert }
    if (test) {
      const { dns, ...tls } = JSON.parse(readFileSync(test, "utf8"));
      return { dns, tls };
    }
    if (process.env.MAKERHUB_REMOTE_BIND) return {};
    const dns = (await tailscaleStatus()).certDomain;
    return dns ? { dns, tls: await tailscaleCert(dns) } : {};
  }

  async renewCert() {
    const { dns, tls } = await this.certificate();
    if (!dns || !this.secure) return;
    this.secure.tls = tls;
    this.secure.srv.setSecureContext(tls);
    for (const [id, g] of this.gates) if (String(id).endsWith("s")) (await g).srv.setSecureContext(tls);
  }

  async stop() {
    const s = this.server;
    const tls = this.secure?.srv;
    this.secure = null;
    clearInterval(this.renew);
    tls?.close();
    tls?.closeAllConnections();
    this.server = null;
    this.bind = null;
    const gates = [...this.gates.values()];
    this.gates.clear();
    for (const g of gates) {
      const { srv } = await g.catch(() => ({}));
      srv?.close();
      srv?.closeAllConnections();
    }
    if (s) await new Promise((r) => s.close(() => r()));
  }

  async setEnabled(on, handler) {
    this.conf.enabled = Boolean(on);
    this.saveSettings();
    if (on) {
      try {
        await this.start(handler);
      } catch (e) {
        this.error = e.message;
        throw e;
      }
    } else await this.stop();
  }

  // PC 화면에서 기기를 체크하거나 끕니다.
  async setAllowed(id, on) {
    id = String(id ?? "");
    if (on) {
      if (this.allowed.some((a) => a.id === id)) return;
      const p = (await this.refreshPeers(true)).find((x) => x.id === id);
      if (!p) throw new Error("Tailscale 기기 목록에 없는 기기입니다.");
      this.allowed.push({ id: p.id, name: p.name, os: p.os, added: new Date().toISOString(), lastSeen: null });
    } else {
      const before = this.allowed.length;
      this.allowed = this.allowed.filter((a) => a.id !== id);
      if (this.allowed.length === before) return;
    }
    this.saveAllowed();
  }

  // ---------- QR ----------
  // QR에는 휴대폰 주소와 5분짜리 일회용 번호가 들어갑니다.
  startPairing() {
    if (!this.server) throw new Error("먼저 휴대폰 연결을 켜 주세요.");
    const code = randomBytes(18).toString("base64url");
    this.pair = { hash: sha(code), expires: Date.now() + PAIR_TTL_MS };
    return { expires: this.pair.expires, url: `${this.base}/m/?pair=${code}` };
  }

  // QR을 연 기기(Tailscale 기기)를 체크합니다.
  async completePairing(code, peer) {
    const now = Date.now();
    this.fails = this.fails.filter((t) => now - t < 10 * 60 * 1000);
    if (this.fails.length >= 20) throw new Error("잘못된 QR 시도가 많아 10분 동안 막았습니다.");
    const ok = this.pair && this.pair.expires > now && typeof code === "string" && timingSafeEqual(sha(code), this.pair.hash);
    if (!ok) {
      this.fails.push(now);
      throw new Error("QR이 맞지 않거나 시간이 지났습니다. PC에서 QR을 다시 띄워 주세요.");
    }
    if (!peer) throw new Error("Tailscale 기기 목록에서 이 기기를 찾지 못했습니다. 휴대폰의 Tailscale이 켜져 있는지 확인해 주세요.");
    this.pair = null; // 한 번만 씀
    await this.setAllowed(peer.id, true);
    return peer.name;
  }

  // 휴대폰 입구의 문지기. "pass"면 원래 처리로 넘기고, 아니면 여기서 답을 끝냅니다.
  async gate(req, res, url, send, serveStatic, readBody) {
    const tls = Boolean(req.socket.encrypted);
    if (!this.bind || (tls && !this.secure)) return send(res, 503, { error: "휴대폰 연결을 닫는 중입니다." }), "done";
    const hosts = tls ? [`${this.secure.dns}:${this.secure.port}`] : [`${this.bind.ip}:${this.bind.port}`];
    if (!tls && this.bind.name) hosts.push(`${this.bind.name}:${this.bind.port}`);
    // 다른 이름으로 들어온 요청(DNS 리바인딩 등)과 다른 사이트의 요청을 막습니다.
    if (!hosts.includes(String(req.headers.host ?? ""))) return send(res, 403, { error: "허용되지 않은 주소입니다." }), "done";
    const origin = req.headers.origin;
    if (origin && !hosts.some((h) => origin === `${tls ? "https" : "http"}://${h}`)) return send(res, 403, { error: "허용되지 않은 출처입니다." }), "done";

    const p = url.pathname;
    if (p === "/" || p === "/m") {
      res.writeHead(302, { location: "/m/" });
      res.end();
      return "done";
    }
    // 화면 파일은 누구에게나 줍니다 (허락 전에도 "PC에서 체크해 주세요"를 보여 주기 위해). 데이터는 없습니다.
    if (p === "/m/") return serveStatic(req, res, "/m/index.html"), "done";
    if (/^\/m\/[a-z0-9._-]+\.(js|css|svg|png|webmanifest)$/i.test(p) || p === "/m/model.html") return serveStatic(req, res, p), "done";
    if (/^\/vendor\/three\//.test(p)) return serveStatic(req, res, p), "done"; // 3D 모델 보기 (공개 라이브러리, 정해진 폴더만)
    if (/^\/vendor\/(xterm\.js|xterm\.css|addon-fit\.js)$/.test(p)) return serveStatic(req, res, p), "done"; // 터미널 화면 (공개 라이브러리)

    const ip = plainIp(req.socket.remoteAddress);
    const peer = await this.peerFor(ip);

    if (req.method === "POST" && p === "/api/remote/client-log") {
      const now = Date.now();
      this.logTimes = (this.logTimes ?? []).filter((t) => now - t < 60000);
      if (this.logTimes.length >= 30) return send(res, 429, { error: "너무 많습니다." }), "done";
      this.logTimes.push(now);
      try {
        const b = await readBody(req, 4096);
        const line = `${new Date().toISOString()} [${peer?.name ?? ip}] ${String(b.msg ?? "").slice(0, 500)} | ${String(b.href ?? "").slice(0, 200)} | ${String(b.ua ?? "").slice(0, 300)}`;
        this.clientLog = [...(this.clientLog ?? []), line].slice(-50);
        console.log(`[휴대폰 화면] ${line}`);
        send(res, 200, { ok: true });
      } catch {
        send(res, 400, { error: "읽지 못했습니다." });
      }
      return "done";
    }

    if (req.method === "POST" && p === "/api/remote/pair") {
      try {
        const { code } = await readBody(req);
        const name = await this.completePairing(code, peer);
        send(res, 200, { ok: true, name });
      } catch (e) {
        send(res, 400, { error: e.message });
      }
      return "done";
    }

    const allowed = peer && this.allowed.find((a) => a.id === peer.id);
    if (!allowed) {
      const name = peer?.name ?? null;
      return (
        send(res, 401, {
          error: name ? `이 기기(${name})는 아직 허락되지 않았습니다. PC의 MakerHub [휴대폰] 창에서 QR을 찍거나 '${name}'에 체크해 주세요.` : "Tailscale 기기 목록에서 이 기기를 찾지 못했습니다.",
          code: "not_allowed",
          device: name,
        }),
        "done"
      );
    }
    if (!allowed.lastSeen || Date.now() - Date.parse(allowed.lastSeen) > 60000) {
      allowed.lastSeen = new Date().toISOString();
      if (peer.name !== allowed.name) allowed.name = peer.name;
      this.saveAllowed();
    }
    if (p === "/api/remote/me" && req.method === "GET") return send(res, 200, { name: allowed.name }), "done";
    if (!ALLOW.some(([m, re]) => m === req.method && re.test(p))) return send(res, 403, { error: "휴대폰에서는 쓸 수 없는 기능입니다." }), "done";
    return "pass";
  }
}
