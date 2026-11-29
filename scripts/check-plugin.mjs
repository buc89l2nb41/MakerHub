// 플러그인 약속(docs/plugin-contract.md) 검사기.
// 사용: npm run check:plugin -- <플러그인 폴더> [--run-paid] [--skip-paid-refusal]
//   --skip-paid-refusal: 유료 도구를 승인 없이 불러 보는 거부 검사를 건너뜁니다 (아직 믿을 수 없는 플러그인용).
//   --run-paid: 유료 도구를 올바른 승인 번호로 실제 실행합니다. 돈이 나가는 도구에는 붙이지 않습니다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadManifest } from "../server/manifest.mjs";
import { McpClient } from "../server/mcpclient.mjs";
import { approvalMeta, newSecret } from "../server/approval.mjs";
import { checkRequires } from "../server/sys.mjs";

const argv = process.argv.slice(2);
const dir = argv.find((a) => !a.startsWith("--"));
const runPaid = argv.includes("--run-paid");
const skipPaidRefusal = argv.includes("--skip-paid-refusal");
if (!dir) {
  console.log("사용: npm run check:plugin -- <플러그인 폴더> [--run-paid]");
  process.exit(2);
}

const rows = [];
const mark = { pass: "통과", fail: "실패", warn: "주의", info: "정보" };
function report(kind, what, detail = "") {
  rows.push({ kind, what, detail });
  console.log(`${mark[kind]}  ${what}${detail ? ` — ${detail}` : ""}`);
}

const m = loadManifest(dir);
if (m.kind !== "mcp") {
  report("fail", "설명 파일", "mcp.command가 없습니다. 이 검사기는 stdio MCP 플러그인용입니다.");
  process.exit(1);
}
report("pass", "설명 파일 읽기", `${path.basename(m.file)} · ${m.id} (${m.name})`);
if (path.basename(m.file) !== "makerhub-plugin.json") report("warn", "설명 파일 이름", "tool.json은 예전 이름입니다. makerhub-plugin.json으로 바꿔 주세요");

// 1. 필요한 프로그램과 설치
for (const r of await checkRequires(m.requires)) {
  if (!r.ok) {
    report("fail", `필요 조건 ${r.name} ${r.want}`, `지금 ${r.have ?? "없음"}`);
    process.exit(1);
  }
}
const installed = () => m.install.check.every((p) => existsSync(path.resolve(m.dir, p)));
if (!installed()) {
  if (!m.install.command) {
    report("fail", "설치", `확인 파일이 없고 설치 명령도 없습니다: ${m.install.check.join(", ")}`);
    process.exit(1);
  }
  console.log(`설치 명령 실행: ${m.install.command}`);
  const code = await new Promise((r) => {
    const p = spawn(m.install.command, { cwd: m.dir, shell: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    p.on("exit", (c) => r(c ?? -1));
  });
  if (code !== 0 || !installed()) {
    report("fail", "설치", `종료 코드 ${code}`);
    process.exit(1);
  }
  report("pass", "설치");
}

// 2. 허브와 같은 환경 변수로 켜기
const secret = newSecret();
const outDir = m.files.outputDir ?? path.join(m.dir, "outputs");
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^(HUB_.*|PORT|HOST|PAID_ALLOWED)$/i.test(k)) delete env[k];
Object.assign(env, m.run.env, { HUB_MODE: "1", HUB_OUTPUT_DIR: outDir, HUB_SECRET: secret, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" });

const stderr = [];
let exited = null;
const client = new McpClient({
  command: m.run.command,
  cwd: m.run.cwd,
  env,
  onLog: (t, src) => {
    for (const l of String(t).split(/\r?\n/)) if (l.trim()) stderr.push(`${src}: ${l}`);
  },
  onExit: (code) => (exited = code),
});

const t0 = Date.now();
try {
  const init = await client.connect(60000);
  report("pass", "MCP 연결", `${init.serverInfo?.name ?? "?"} ${init.serverInfo?.version ?? ""}, ${Date.now() - t0}ms`);
} catch (e) {
  report("fail", "MCP 연결", e.message);
  for (const l of stderr.slice(-20)) console.log(`    ${l}`);
  await client.close(1000);
  process.exit(1);
}

// 3. 도구 목록과 설명 파일 맞추기
const tools = await client.listTools();
const names = new Set(tools.map((t) => t.name));
for (const t of tools) {
  const a = m.actions[t.name];
  const problems = [];
  if (!t.description) problems.push("description 없음");
  if (t.inputSchema?.type !== "object") problems.push("inputSchema가 object가 아님");
  if (!a) report("warn", `도구 ${t.name}`, "설명 파일 actions에 없습니다 (허브는 무료로 봅니다)");
  else if (problems.length) report("warn", `도구 ${t.name}`, problems.join(", "));
  else report("pass", `도구 ${t.name}`, a.paid ? "유료" : "무료");
}
for (const name of Object.keys(m.actions)) if (!names.has(name)) report("fail", `도구 ${name}`, "설명 파일에는 있는데 tools/list에 없습니다");

const stamp = Date.now().toString(36);
const readResult = (job) => {
  const f = path.join(outDir, job, "result.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
};

function checkResultShape(r, where) {
  const need = ["contract", "job", "tool", "status", "arguments", "files", "startedAt", "finishedAt", "cost", "error"];
  const missing = need.filter((k) => !(k in r));
  if (missing.length) report("fail", where, `result.json에 칸이 없습니다: ${missing.join(", ")}`);
  return !missing.length;
}

// 4. 무료 도구 실제 실행
for (const [name, a] of Object.entries(m.actions)) {
  if (a.paid || !a.test || !names.has(name)) continue;
  // 시험 입력이 레포에 없는 파일(라이선스 등으로 커밋하지 않은 예제)을 쓰면 없을 때 건너뜁니다.
  const need = (a.test.requiresFiles ?? []).filter((f) => !existsSync(path.resolve(m.dir, f)));
  if (need.length) {
    report("warn", `실행 ${name}`, `시험 입력 파일이 없어 건너뜁니다: ${need.join(", ")}`);
    continue;
  }
  const job = `check-${name}-${stamp}`;
  let progressCount = 0;
  try {
    const res = await client.callTool(name, a.test.arguments ?? {}, {
      meta: { "makerhub/job": job },
      onProgress: () => progressCount++,
      timeoutMs: 120000,
    });
    const sc = res.structuredContent;
    const disk = readResult(job);
    if (res.isError || sc?.status !== "done") report("fail", `실행 ${name}`, sc?.error?.message ?? JSON.stringify(res.content));
    else if (!disk) report("fail", `실행 ${name}`, `result.json이 없습니다: ${path.join(outDir, job)}`);
    else if (checkResultShape(disk, `실행 ${name}`)) {
      const missing = disk.files.filter((f) => !existsSync(path.join(outDir, job, f)));
      if (disk.job !== job) report("fail", `실행 ${name}`, `작업 번호가 다릅니다 (${disk.job})`);
      else if (missing.length) report("fail", `실행 ${name}`, `files에 적힌 파일이 없습니다: ${missing.join(", ")}`);
      else report("pass", `실행 ${name}`, `파일 ${disk.files.length}개 (${disk.files.join(", ")}), 진행 알림 ${progressCount}번`);
      if (!progressCount) report("warn", `진행 알림 ${name}`, "progress를 한 번도 보내지 않았습니다");
    }
  } catch (e) {
    report("fail", `실행 ${name}`, e.message);
  }
}

// 5. 취소
for (const [name, a] of Object.entries(m.actions)) {
  if (!a.cancelTest || !names.has(name)) continue;
  const job = `check-cancel-${name}-${stamp}`;
  const ac = new AbortController();
  const p = client.callTool(name, a.cancelTest.arguments ?? {}, { meta: { "makerhub/job": job }, onProgress: () => {}, signal: ac.signal });
  setTimeout(() => ac.abort(), 600);
  await p.catch(() => {});
  let r = null;
  for (let i = 0; i < 50 && !(r = readResult(job)); i++) await new Promise((res) => setTimeout(res, 100));
  if (!r) report("fail", `취소 ${name}`, "5초 안에 result.json이 생기지 않았습니다");
  else if (r.status !== "cancelled") report("fail", `취소 ${name}`, `status가 ${r.status}입니다`);
  else report("pass", `취소 ${name}`, "result.json이 cancelled");
}

// 6. 유료 도구: 거부만 확인
async function expectRejected(name, args, meta, label, wantCode) {
  const job = `check-deny-${name}-${label.replace(/\s+/g, "-")}-${stamp}`;
  try {
    const res = await client.callTool(name, args, { meta: { ...(meta ?? {}), "makerhub/job": job }, timeoutMs: 30000 });
    const sc = res.structuredContent;
    const disk = readResult(job);
    const extraFiles = disk ? disk.files.length : 0;
    if (!res.isError || sc?.status === "done") report("fail", `유료 거부 ${name}: ${label}`, "거부하지 않고 실행했습니다");
    else if (sc?.error?.code !== wantCode) report("fail", `유료 거부 ${name}: ${label}`, `code가 ${sc?.error?.code}입니다 (기대: ${wantCode})`);
    else if (sc?.error?.beforeSpend !== true) report("fail", `유료 거부 ${name}: ${label}`, "beforeSpend가 true가 아닙니다");
    else if (extraFiles) report("fail", `유료 거부 ${name}: ${label}`, "거부했는데 결과 파일이 있습니다");
    else report("pass", `유료 거부 ${name}: ${label}`, wantCode);
  } catch (e) {
    report("fail", `유료 거부 ${name}: ${label}`, e.message);
  }
}

for (const [name, a] of Object.entries(m.actions)) {
  if (!a.paid || !names.has(name)) continue;
  if (skipPaidRefusal) {
    report("info", `유료 거부 ${name}`, "건너뛰었습니다 (--skip-paid-refusal)");
    continue;
  }
  if (!a.paidTest) {
    report("warn", `유료 거부 ${name}`, "paidTest 입력이 없어 거부 검사를 건너뜁니다");
    continue;
  }
  const args = a.paidTest.arguments ?? {};
  // 승인한 입력에서 값 하나만 바꾼 것 (스키마가 모르는 칸을 더하면 지워져서 같아지므로 값 자체를 바꿈)
  const other = { ...args };
  const k = Object.keys(other).find((x) => ["string", "number", "boolean"].includes(typeof other[x]));
  if (typeof other[k] === "string") other[k] = `${other[k]}-다름`;
  else if (typeof other[k] === "number") other[k] = other[k] + 1;
  else if (typeof other[k] === "boolean") other[k] = !other[k];
  else report("warn", `유료 거부 ${name}`, "paidTest 입력에 바꿔 볼 값이 없어 '다른 입력' 검사가 약합니다");
  await expectRejected(name, args, null, "승인 번호 없음", "approval_required");
  await expectRejected(name, args, approvalMeta(newSecret(), { tool: name, args }), "다른 비밀 값으로 서명", "approval_invalid");
  await expectRejected(name, args, approvalMeta(secret, { tool: `${name}_other`, args }), "다른 도구용 번호", "approval_invalid");
  await expectRejected(name, args, approvalMeta(secret, { tool: name, args, ttlSec: -60 }), "만료된 번호", "approval_invalid");
  {
    // 다른 입력으로 승인받은 번호를 이 입력에 붙임
    const metaOther = approvalMeta(secret, { tool: name, args: other });
    await expectRejected(name, args, metaOther, "다른 입력용 번호", "approval_invalid");
  }

  if (runPaid) {
    const meta = approvalMeta(secret, { tool: name, args });
    const job = `check-paid-${name}-${stamp}`;
    const res = await client.callTool(name, args, { meta: { ...meta, "makerhub/job": job }, timeoutMs: 600000 });
    if (res.isError) report("fail", `유료 실행 ${name}`, res.structuredContent?.error?.message ?? "실패");
    else report("pass", `유료 실행 ${name}`, `파일 ${res.structuredContent?.files?.length ?? 0}개`);
    await expectRejected(name, args, meta, "같은 번호 다시 쓰기", "approval_invalid");
  } else report("info", `유료 실행 ${name}`, "실행하지 않았습니다 (--run-paid 없음)");
}

// 7. 끝내기: 표준 입력을 닫으면 스스로 끝나야 합니다.
if (client.stdoutNoise) report("fail", "표준 출력", `MCP가 아닌 글이 ${client.stdoutNoise}줄 섞였습니다 (기록은 stderr로)`);
const { graceful } = await client.close(5000);
report(graceful ? "pass" : "warn", "종료", graceful ? "표준 입력을 닫자 스스로 끝났습니다" : "5초 안에 안 끝나서 트리째 껐습니다");

const fails = rows.filter((r) => r.kind === "fail").length;
const warns = rows.filter((r) => r.kind === "warn").length;
console.log(`\n${fails ? "실패" : "통과"}: 실패 ${fails}, 주의 ${warns}, 전체 ${rows.length}`);
if (fails) {
  console.log("플러그인 기록(stderr) 마지막 부분:");
  for (const l of stderr.slice(-15)) console.log(`    ${l}`);
}
process.exit(fails ? 1 : 0);
