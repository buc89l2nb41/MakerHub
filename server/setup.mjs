// 처음 설정 마법사가 쓰는 것들: Tailscale 상태·로그인, 연결할 수 있는 제작 도구 목록, 웹 페이지 열기.
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { findManifest } from "./manifest.mjs";
import path from "node:path";

const IS_WIN = process.platform === "win32";

// ---------- Tailscale ----------
export function findTailscale() {
  const cands = [];
  if (IS_WIN) {
    cands.push(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"));
    cands.push(path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Tailscale", "tailscale.exe"));
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) cands.push(path.join(dir, IS_WIN ? "tailscale.exe" : "tailscale"));
  return cands.find((p) => p && existsSync(p)) ?? null;
}

// 설치됨? 로그인됨? 이 기기 이름과 주소. 계정 이메일 같은 정보는 화면에 넘기지 않습니다.
export function tailscaleStatus() {
  const exe = findTailscale();
  if (!exe) return Promise.resolve({ installed: false, state: "none" });
  return new Promise((resolve) =>
    execFile(exe, ["status", "--json"], { windowsHide: true, timeout: 10000, encoding: "utf8" }, (err, out) => {
      try {
        const s = JSON.parse(out);
        const self = s.Self ?? {};
        resolve({
          installed: true,
          state: s.BackendState === "Running" ? "running" : s.BackendState === "NeedsLogin" ? "needs-login" : "stopped",
          backend: s.BackendState ?? null,
          name: (self.DNSName ?? "").replace(/\.$/, "") || self.HostName || null,
          ips: self.TailscaleIPs ?? [],
          certDomain: s.CertDomains?.[0] ?? null, // Tailscale 관리 페이지에서 HTTPS를 켰을 때만 있음
        });
      } catch {
        // 서비스가 꺼져 있으면 JSON 대신 오류 글이 나옵니다.
        resolve({ installed: true, state: "stopped", error: String(out || err?.message || "").trim().slice(0, 200) });
      }
    }),
  );
}

// 이 계정 Tailscale에 붙은 다른 기기 목록. 휴대폰 입구는 이 목록에서 허락한 기기만 들여보냅니다.
// 시험할 때는 MAKERHUB_FAKE_PEERS(JSON 배열)로 가짜 목록을 줄 수 있습니다.
// 이 PC의 Tailscale 이름(….ts.net)으로 된 인증서. 휴대폰 알림에는 https 주소가 있어야 합니다.
// 열쇠를 파일로 남기지 않고 바로 받습니다. 처음 받을 때는 1분쯤 걸릴 수 있고, 갱신은 Tailscale이 합니다.
export function tailscaleCert(domain) {
  return new Promise((resolve, reject) =>
    execFile(findTailscale(), ["cert", "--cert-file", "-", "--key-file", "-", domain], { windowsHide: true, timeout: 120000, encoding: "utf8" }, (err, out, stderr) => {
      const pem = String(out).match(/-----BEGIN [^-]+-----[\s\S]+?-----END [^-]+-----/g) ?? [];
      const key = pem.find((x) => x.includes("PRIVATE KEY"));
      const cert = pem.filter((x) => x.includes("BEGIN CERTIFICATE")).join("\n");
      if (err || !key || !cert) return reject(new Error(`Tailscale 인증서를 받지 못했습니다: ${String(stderr || err?.message || "").trim().slice(0, 200)}`));
      resolve({ key, cert });
    }),
  );
}

export function tailscalePeers() {
  if (process.env.MAKERHUB_FAKE_PEERS) {
    try {
      return Promise.resolve(JSON.parse(process.env.MAKERHUB_FAKE_PEERS));
    } catch {
      return Promise.resolve([]);
    }
  }
  const exe = findTailscale();
  if (!exe) return Promise.resolve([]);
  return new Promise((resolve) =>
    execFile(exe, ["status", "--json"], { windowsHide: true, timeout: 10000, encoding: "utf8" }, (err, out) => {
      try {
        const s = JSON.parse(out);
        const me = s.Self?.UserID;
        resolve(
          Object.values(s.Peer ?? {})
            .filter((p) => p.ID)
            .map((p) => ({
              id: String(p.ID),
              name: p.HostName || (p.DNSName ?? "").split(".")[0] || "이름 없음",
              os: p.OS || "",
              online: Boolean(p.Online),
              mine: p.UserID === me, // 다른 사람이 공유해 준 기기면 false
              ips: (p.TailscaleIPs ?? []).map(String),
            })),
        );
      } catch {
        resolve([]);
      }
    }),
  );
}

// 새 PowerShell 창에서 `tailscale up`을 실행합니다. 로그인 주소가 나오면 그 창에서 브라우저로 엽니다.
export function tailscaleLogin() {
  const exe = findTailscale();
  if (!exe) throw new Error("Tailscale이 설치되어 있지 않습니다.");
  const ps = `& '${exe.replace(/'/g, "''")}' up; Write-Host ''; Write-Host '연결이 끝나면 이 창을 닫고 MakerHub에서 [다시 확인]을 누릅니다.'`;
  const encoded = Buffer.from(ps, "utf16le").toString("base64");
  const cmdline = `start "MakerHub - Tailscale 연결" powershell.exe -NoExit -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
  spawn("cmd.exe", ["/d", "/s", "/c", cmdline], { windowsHide: true, windowsVerbatimArguments: true, detached: true, stdio: "ignore" }).unref();
}

// 기본 브라우저로 정해진 페이지만 엽니다 (아무 주소나 열지 않음).
const PAGES = {
  "tailscale-download": "https://tailscale.com/download/windows",
  "tailscale-about": "https://tailscale.com/kb/1017/install",
};
export function openPage(key) {
  const url = PAGES[key];
  if (!url) throw new Error("모르는 페이지입니다.");
  spawn("cmd.exe", ["/d", "/s", "/c", `start "" "${url}"`], { windowsHide: true, windowsVerbatimArguments: true, detached: true, stdio: "ignore" }).unref();
  return url;
}

// ---------- 제작 도구 목록 ----------
// config/catalog.json: 연결할 수 있는 도구와, 이 PC에서 찾아볼 기본 폴더.
export function loadCatalog(root, connectedDirs) {
  let cat = { tools: [] };
  try {
    cat = JSON.parse(readFileSync(path.join(root, "config", "catalog.json"), "utf8"));
  } catch {}
  const connected = new Set(connectedDirs.map((d) => path.resolve(d).toLowerCase()));
  return cat.tools.map((t) => {
    const found = (t.paths ?? []).map((p) => path.resolve(p)).find((p) => existsSync(p)) ?? null;
    const ready = Boolean(found && findManifest(found));
    return {
      id: t.id,
      name: t.name,
      summary: t.summary ?? "",
      paid: Boolean(t.paid),
      dir: found,
      ready,
      connected: Boolean(found && connected.has(found.toLowerCase())),
      note: !found ? "이 PC에서 찾지 못했습니다. 폴더를 직접 고를 수 있습니다." : ready ? "" : "아직 MakerHub 플러그인으로 옮기지 않아 연결할 수 없습니다.",
    };
  });
}
