// 휴대폰 연결: 허브를 Tailscale 주소에만 하나 더 엽니다 (PC용 127.0.0.1 입구는 그대로).
// - 1차 잠금: Tailscale (내 계정 기기만 이 주소에 닿음)
// - 2차 잠금: PC에서 체크한 Tailscale 기기만 들어옵니다. 요청이 온 Tailscale 주소로 기기를 알아봅니다.
//   QR(5분, 한 번만)로 열면 그 QR을 연 기기가 자동으로 체크됩니다. 체크만 대신해 줄 뿐 쿠키는 쓰지 않습니다.
//   Tailscale 주소는 기기마다 암호 열쇠로 묶여 있어 다른 기기가 흉내 낼 수 없으므로 쿠키나 QR이 필요 없습니다.
// - 휴대폰 입구에서는 정해 둔 기능만 됩니다. 터미널, 폴더 고르기 창, 로그인 창, 도구 붙이기, 이 설정 자체는 막습니다.
import http from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tailscaleStatus, tailscalePeers } from "./setup.mjs";

const PEER_TTL_MS = 30 * 1000; // 기기 목록을 다시 읽는 간격
const PEER_MISS_MS = 3 * 1000; // 모르는 주소가 오면 이 간격보다 자주는 다시 읽지 않음
const PAIR_TTL_MS = 5 * 60 * 1000;
const sha = (s) => createHash("sha256").update(String(s)).digest();

// 휴대폰에서 허락하는 API
const ALLOW = [
  ["GET", /^\/api\/remote\/me$/],
  ["GET", /^\/api\/projects$/],
  ["POST", /^\/api\/projects\/open$/],
  ["GET", /^\/api\/presets$/],
  ["GET", /^\/api\/project\/(dir|file|git)$/],
  ["GET", /^\/api\/tools$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/(start|stop)$/],
  ["GET", /^\/api\/tools\/[a-z0-9-]+\/logs$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/run$/],
  ["GET", /^\/api\/tools\/[a-z0-9-]+\/jobs(\/hub-[0-9]{14}-[0-9a-f]{4}(\/file)?)?$/],
  ["POST", /^\/api\/tools\/[a-z0-9-]+\/jobs\/hub-[0-9]{14}-[0-9a-f]{4}\/cancel$/],
  ["GET", /^\/api\/agent\/state$/],
  ["GET", /^\/api\/agent\/models$/],
  ["POST", /^\/api\/agent\/model$/],
  ["GET", /^\/api\/agent\/sessions$/],
  ["POST", /^\/api\/agent\/switch$/],
  ["POST", /^\/api\/agent\/(send|stop|new|decide)$/],
  ["POST", /^\/api\/agent\/attach$/], // 휴대폰 사진 붙이기 (경로로 붙이기·참고 폴더는 PC에서만)
  ["GET", /^\/api\/agent\/attach-file$/],
  ["POST", /^\/api\/agent\/refs$/], // 참고 폴더 (시스템 폴더 등은 허브가 막음)
  ["GET", /^\/api\/fs\/dirs$/], // PC 폴더 이름 둘러보기 (파일 내용은 안 줌)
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
      url: this.bind ? `http://${this.bind.ip}:${this.bind.port}/m/` : null,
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
  }

  async stop() {
    const s = this.server;
    this.server = null;
    this.bind = null;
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
    return { expires: this.pair.expires, url: `http://${this.bind.ip}:${this.bind.port}/m/?pair=${code}` };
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
    const hosts = [`${this.bind.ip}:${this.bind.port}`];
    if (this.bind.name) hosts.push(`${this.bind.name}:${this.bind.port}`);
    // 다른 이름으로 들어온 요청(DNS 리바인딩 등)과 다른 사이트의 요청을 막습니다.
    if (!hosts.includes(String(req.headers.host ?? ""))) return send(res, 403, { error: "허용되지 않은 주소입니다." }), "done";
    const origin = req.headers.origin;
    if (origin && !hosts.some((h) => origin === `http://${h}`)) return send(res, 403, { error: "허용되지 않은 출처입니다." }), "done";

    const p = url.pathname;
    if (p === "/" || p === "/m") {
      res.writeHead(302, { location: "/m/" });
      res.end();
      return "done";
    }
    // 화면 파일은 누구에게나 줍니다 (허락 전에도 "PC에서 체크해 주세요"를 보여 주기 위해). 데이터는 없습니다.
    if (p === "/m/") return serveStatic(req, res, "/m/index.html"), "done";
    if (/^\/m\/[a-z0-9._-]+\.(js|css|svg|png|webmanifest)$/i.test(p)) return serveStatic(req, res, p), "done";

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
