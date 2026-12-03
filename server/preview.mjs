// 화면으로 보기 (Cursor처럼 MakerHub 안에서):
// - 터미널에 나온 http://localhost:포트 주소를 찾아 모읍니다 (findLocalUrls). 누르면 그 주소를 엽니다.
// - HTML 파일은 허브와 다른 포트에 켠 작은 파일 서버로 봅니다 (StaticPreview). 허브와 주소(origin)가 달라
//   페이지 코드가 허브의 승인·설정 API를 부를 수 없습니다.
// - 휴대폰은 미리보기 통로가 PC의 그 포트로 그대로 전달합니다 (proxyHttp, proxyUpgrade).
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".fbx": "application/octet-stream",
  ".obj": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};
const HIDDEN = new Set([".makerhub", ".git", ".cursor", ".claude", "node_modules"]);

// 폴더 하나를 보여 주는 작은 파일 서버 (127.0.0.1, 빈 포트)
export class StaticPreview {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.server = null;
    this.port = null;
  }

  // 파일 하나 보내기 (PC용 포트와 휴대폰 미리보기 통로가 같이 씀)
  handle(req, res) {
    const root = this.dir;
      try {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405).end();
          return;
        }
        let rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
        if (rel.split("/").some((p) => HIDDEN.has(p))) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("없는 파일입니다.");
          return;
        }
        let f = path.resolve(root, "." + rel);
        if (f !== root && !f.startsWith(root + path.sep)) {
          res.writeHead(403).end();
          return;
        }
        if (existsSync(f) && statSync(f).isDirectory()) {
          if (!rel.endsWith("/")) {
            res.writeHead(301, { location: rel + "/" }).end();
            return;
          }
          f = path.join(f, "index.html");
        }
        if (!existsSync(f) || !statSync(f).isFile()) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(`없는 파일입니다: ${rel}`);
          return;
        }
        const type = TYPES[path.extname(f).toLowerCase()] ?? "application/octet-stream";
        res.writeHead(200, { "content-type": type, "content-length": statSync(f).size, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        if (req.method === "HEAD") return res.end();
        createReadStream(f).pipe(res);
      } catch (e) {
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(String(e.message));
      }
  }

  async start() {
    if (this.server) return this.port;
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.port = this.server.address().port;
    return this.port;
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = null;
    this.port = null;
  }
}

// 이 PC를 가리키는 주소인지 (localhost 또는 이 PC의 랜·Tailscale IP)
export function isThisPc(hostname) {
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return true;
  return Object.values(os.networkInterfaces()).flat().some((n) => n.address === hostname);
}

// 출력에서 이 PC 주소 모두 찾기 (색 글자 지우고)
export function findLocalUrls(text) {
  const clean = String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
  return [...clean.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2}):\d{2,5}[^\s'"`<>)\]]*/gi)].map((m) => m[0].replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, "")).filter((u) => URL.canParse(u) && isThisPc(new URL(u).hostname));
}

// 휴대폰 미리보기 통로 → PC의 개발 서버(http://localhost:5173 등)로 그대로 전달합니다.
// Host는 개발 서버 주소로 바꿔 보냅니다 (Vite 등은 모르는 Host를 막음).
export function proxyHttp(target, req, res) {
  const t = new URL(target);
  const headers = { ...req.headers, host: t.host };
  delete headers.origin;
  delete headers.referer;
  const up = http.request({ host: t.hostname.replace(/^\[|\]$/g, ""), port: t.port || 80, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", (e) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`개발 서버에 닿지 못했습니다: ${e.message}`);
  });
  req.pipe(up);
}

// 자동 새로고침(HMR) 같은 WebSocket 연결도 그대로 잇습니다.
export function proxyUpgrade(target, req, socket, head) {
  const t = new URL(target);
  const up = net.connect(Number(t.port || 80), t.hostname.replace(/^\[|\]$/g, ""), () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const low = k.toLowerCase();
      if (low === "host") lines.push(`Host: ${t.host}`);
      else if (low === "origin") lines.push(`Origin: ${t.origin}`);
      else lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
    }
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const end = () => {
    up.destroy();
    socket.destroy();
  };
  up.on("error", end);
  socket.on("error", end);
}
