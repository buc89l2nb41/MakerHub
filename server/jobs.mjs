// 플러그인 도구를 사람이 직접 실행하는 "작업". 실행은 뒤에서 돌고, 화면(PC·휴대폰)은 짧은 간격으로 상태를 읽습니다.
// 유료 도구는 사람이 화면에서 [승인하고 실행]을 눌렀을 때만 승인 번호를 붙여 부릅니다.
import { existsSync, statSync, createReadStream, readdirSync } from "node:fs";
import path from "node:path";
import { approvalMeta } from "./approval.mjs";

const KEEP = 60; // 기억해 둘 최근 작업 수
const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
};

export const newJobId = () => `hub-${new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${Math.random().toString(16).slice(2, 6)}`;

export class JobRunner {
  constructor({ secret }) {
    this.secret = secret;
    this.jobs = new Map(); // id → job
  }

  // t = { m, p } (플러그인). 돌려주는 값은 작업 보기.
  run(t, { tool, args = {}, paidApproved = false, confirmed = false }) {
    const { m, p } = t;
    if (m.kind !== "mcp") throw new Error("MCP 플러그인만 실행할 수 있습니다.");
    if (p.state !== "running") throw new Error("먼저 플러그인을 켜 주세요.");
    const def = p.tools.find((x) => x.name === tool);
    if (!def) throw new Error(`그런 도구가 없습니다: ${tool}`);
    if (typeof args !== "object" || Array.isArray(args) || args === null) throw new Error("입력이 이상합니다.");
    const paid = Boolean(m.actions[tool]?.paid);
    if (paid && paidApproved !== true) throw new Error("돈이 드는 도구입니다. 화면에서 [승인하고 실행]을 눌러야 실행합니다.");
    if (m.external && !paid && confirmed !== true) throw new Error("외부 프로그램의 도구라 비용과 영향을 알 수 없습니다. 확인 후 실행합니다.");
    const id = newJobId();
    const ac = new AbortController();
    const job = { id, plugin: m.id, tool, args, paid, state: "running", progress: null, total: null, message: "시작했습니다.", started: Date.now(), finished: null, result: null, text: "", isError: false, ac };
    this.jobs.set(id, job);
    this.trim();
    const meta = { "makerhub/job": id, ...(paid ? approvalMeta(this.secret, { tool, args }) : {}) };
    p.call(tool, args, {
      meta,
      signal: ac.signal,
      onProgress: (pr) => {
        job.progress = pr.progress ?? null;
        job.total = pr.total ?? null;
        if (pr.message) job.message = pr.message;
      },
    })
      .then((r) => {
        job.result = r.structuredContent ?? null;
        job.text = (r.content ?? []).map((c) => c.text ?? "").join(" ").trim();
        job.isError = Boolean(r.isError);
        const st = job.result?.status;
        job.state = st === "cancelled" ? "cancelled" : r.isError || st === "failed" ? "failed" : "done";
        job.message = job.state === "done" ? "끝났습니다." : job.state === "cancelled" ? "취소했습니다." : job.result?.error?.message || job.text || "실패했습니다.";
      })
      .catch((e) => {
        job.state = ac.signal.aborted ? "cancelled" : "failed";
        job.message = ac.signal.aborted ? "취소했습니다." : e.message;
      })
      .finally(() => {
        job.finished = Date.now();
      });
    return this.view(job, m);
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("그런 작업이 없습니다.");
    if (job.state === "running") {
      job.message = "취소하는 중입니다…";
      job.ac.abort();
    }
  }

  trim() {
    while (this.jobs.size > KEEP) this.jobs.delete(this.jobs.keys().next().value);
  }

  get(id) {
    return this.jobs.get(id) ?? null;
  }

  list(pluginId) {
    return [...this.jobs.values()].filter((j) => j.plugin === pluginId).reverse();
  }

  // 결과 파일 목록: result.json의 files, 없으면 작업 폴더의 파일
  files(job, m) {
    const dir = this.jobDir(job, m);
    if (!dir || !existsSync(dir)) return [];
    let names = Array.isArray(job.result?.files) ? job.result.files.map(String) : null;
    if (!names) {
      names = [];
      const walk = (d, rel) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) walk(path.join(d, e.name), r);
          else if (r !== "result.json") names.push(r);
        }
      };
      walk(dir, "");
    }
    return names
      .map((n) => {
        const f = path.resolve(dir, n);
        if (!f.startsWith(dir + path.sep) || !existsSync(f)) return null;
        return { name: n.replace(/\\/g, "/"), size: statSync(f).size, type: (MIME[path.extname(n).toLowerCase()] ?? "application/octet-stream").split(";")[0] };
      })
      .filter(Boolean);
  }

  jobDir(job, m) {
    if (!m.files.outputDir) return null;
    const root = path.resolve(m.files.outputDir);
    const dir = path.resolve(root, job.id);
    return dir.startsWith(root + path.sep) ? dir : null;
  }

  view(job, m) {
    const { ac, ...rest } = job;
    return { ...rest, files: job.state === "running" ? [] : this.files(job, m) };
  }

  // 결과 파일 하나를 내보냅니다. 작업 폴더 밖은 막고, 브라우저에서 열어도 스크립트가 돌지 않게 합니다.
  serveFile(res, job, m, name) {
    const dir = this.jobDir(job, m);
    const f = dir && path.resolve(dir, String(name ?? ""));
    if (!f || !f.startsWith(dir + path.sep) || !existsSync(f) || !statSync(f).isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end("파일이 없습니다.");
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(f).toLowerCase()] ?? "application/octet-stream",
      "content-length": statSync(f).size,
      "cache-control": "no-store",
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'",
      "x-content-type-options": "nosniff",
    });
    createReadStream(f).pipe(res);
  }
}
