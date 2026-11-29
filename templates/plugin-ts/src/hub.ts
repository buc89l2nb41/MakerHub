// MakerHub 플러그인 약속(contract 1)을 지키는 공통 코드. 새 플러그인은 이 파일을 그대로 가져다 씁니다.
// 약속 문서: MakerHub/docs/plugin-contract.md
//
// 주의: 표준 출력(stdout)은 MCP 메시지 전용입니다. console.log를 쓰지 말고 log()를 씁니다.
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

export const HUB_MODE = process.env.HUB_MODE === "1";
// 허브 밖에서는 makerhub-plugin.json의 files.outputDir(없으면 outputs/)에 씁니다.
function defaultOutputDir(): string {
  try {
    const f = existsSync(path.resolve("makerhub-plugin.json")) ? "makerhub-plugin.json" : "tool.json";
    const t = JSON.parse(readFileSync(path.resolve(f), "utf8")) as { files?: { outputDir?: string } };
    if (t.files?.outputDir) return t.files.outputDir;
  } catch {}
  return "outputs";
}
export const OUTPUT_DIR = path.resolve(process.env.HUB_OUTPUT_DIR || defaultOutputDir());
const SECRET = process.env.HUB_SECRET ?? "";
const seenNonces = new Set<string>();

export function log(...parts: unknown[]): void {
  console.error(...parts);
}

export class PluginError extends Error {
  code: string;
  beforeSpend: boolean;
  constructor(code: string, message: string, beforeSpend = true) {
    super(message);
    this.code = code;
    this.beforeSpend = beforeSpend;
  }
}

// SDK가 넘겨주는 extra 중 여기서 쓰는 것만 적습니다.
export interface Extra {
  _meta?: Record<string, unknown>;
  signal: AbortSignal;
  sendNotification: (n: { method: string; params: Record<string, unknown> }) => Promise<void>;
}

export interface Job {
  id: string;
  dir: string;
  signal: AbortSignal;
  /** 만들 때마다 넣어 두면, 실패·취소돼도 이미 만든 파일이 result.json에 남습니다. */
  files: string[];
  progress: (progress: number, total?: number, message?: string) => Promise<void>;
}

export interface WorkResult {
  files: string[];
  model?: string | null;
  requestId?: string | null;
  cost?: { actual: number | null; currency: string | null; note: string | null };
}

// zod 같은 스키마: parse(x)로 기본값을 채운 값을 돌려주는 것이면 됩니다.
interface Schema {
  parse: (x: unknown) => unknown;
}

export interface JobOptions {
  tool: string;
  args: Record<string, unknown>;
  extra: Extra;
  paid: boolean;
  schema: Schema; // 유료 도구 승인 확인 때 승인한 입력도 같은 방식으로 읽어 비교합니다
}

const JOB_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function newJobId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(2).toString("hex")}`;
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new PluginError("cancelled", "취소했습니다."));
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new PluginError("cancelled", "취소했습니다."));
      },
      { once: true },
    );
  });
}

// 유료 도구 확인 (약속 5장)
export function checkPaid(tool: string, args: Record<string, unknown>, meta: Record<string, unknown>, schema: Schema): void {
  if (!HUB_MODE) {
    if (process.env.PAID_ALLOWED !== "1")
      throw new PluginError("paid_not_allowed", "돈이 드는 도구입니다. 허브 밖에서는 PAID_ALLOWED=1일 때만 실행합니다.");
    return;
  }
  const token = meta["makerhub/approval"];
  const argsText = meta["makerhub/args"];
  if (typeof token !== "string" || typeof argsText !== "string")
    throw new PluginError("approval_required", "돈이 드는 도구입니다. 허브에서 승인한 뒤에 실행합니다.");
  const bad = (why: string) => new PluginError("approval_invalid", `승인 번호가 맞지 않습니다: ${why}`);
  const [payload, sig] = token.split(".");
  if (!SECRET || !payload || !sig) throw bad("형식");
  const want = createHmac("sha256", SECRET).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw bad("서명");
  let p: { tool?: string; args?: string; exp?: number; nonce?: string };
  try {
    p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw bad("내용");
  }
  if (typeof p.exp !== "number" || p.exp < Date.now() / 1000) throw bad("만료");
  if (p.tool !== tool) throw bad("다른 도구");
  if (p.args !== createHash("sha256").update(argsText, "utf8").digest("hex")) throw bad("입력 문자열");
  let approved: unknown;
  try {
    approved = schema.parse(JSON.parse(argsText));
  } catch {
    throw bad("승인한 입력을 읽지 못함");
  }
  if (!isDeepStrictEqual(approved, args)) throw bad("승인한 입력과 다름");
  if (!p.nonce || seenNonces.has(p.nonce)) throw bad("이미 쓴 번호");
  seenNonces.add(p.nonce);
}

// 도구 호출 하나를 작업 하나로 돌립니다 (약속 3·4장). work 안에서 결과 파일을 job.dir에 씁니다.
export async function runJob(opts: JobOptions, work: (job: Job) => Promise<WorkResult>) {
  const meta = opts.extra._meta ?? {};
  const wanted = meta["makerhub/job"];
  const id = typeof wanted === "string" && JOB_RE.test(wanted) ? wanted : newJobId();
  const dir = path.join(OUTPUT_DIR, id);
  mkdirSync(dir, { recursive: true });
  const token = meta.progressToken;
  const job: Job = {
    id,
    dir,
    signal: opts.extra.signal,
    files: [],
    progress: async (progress, total, message) => {
      if (token === undefined) return;
      await opts.extra.sendNotification({
        method: "notifications/progress",
        params: { progressToken: token, progress, ...(total !== undefined ? { total } : {}), ...(message ? { message } : {}) },
      });
    },
  };
  const result = {
    contract: 1,
    job: id,
    tool: opts.tool,
    status: "done",
    arguments: opts.args,
    files: [] as string[],
    startedAt: new Date().toISOString(),
    finishedAt: "",
    model: null as string | null,
    requestId: null as string | null,
    cost: { actual: null as number | null, currency: null as string | null, note: null as string | null },
    error: null as null | { message: string; code: string; beforeSpend: boolean },
  };
  try {
    if (opts.paid) checkPaid(opts.tool, opts.args, meta, opts.schema);
    const r = await work(job);
    result.files = r.files;
    result.model = r.model ?? null;
    result.requestId = r.requestId ?? null;
    if (r.cost) result.cost = r.cost;
  } catch (e) {
    const err = e instanceof PluginError ? e : new PluginError("internal", e instanceof Error ? e.message : String(e), false);
    const cancelled = err.code === "cancelled" || opts.extra.signal.aborted;
    result.files = job.files.filter((f) => existsSync(path.join(dir, f)));
    result.status = cancelled ? "cancelled" : "failed";
    result.error = { message: err.message, code: cancelled ? "cancelled" : err.code, beforeSpend: err.beforeSpend };
    if (!cancelled) log(`[${opts.tool}] ${err.code}: ${err.message}`);
  }
  result.finishedAt = new Date().toISOString();
  writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2) + "\n");
  const text =
    result.status === "done"
      ? `끝났습니다. 결과 ${result.files.length}개: ${dir}`
      : `${result.status === "cancelled" ? "취소했습니다" : "실패했습니다"}: ${result.error?.message}`;
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: result as unknown as Record<string, unknown>,
    isError: result.status !== "done",
  };
}
