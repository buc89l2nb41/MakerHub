// MakerHub 로컬 서버: 도구 목록, 켜기/끄기/설치, 기록, 설정. 화면은 web/.
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, createReadStream, rmSync, statSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest } from "./manifest.mjs";
import { ToolProcess } from "./procman.mjs";
import { McpPluginProcess } from "./mcpplugin.mjs";
import { AppProcess } from "./appplugin.mjs";
import { checkRequires } from "./sys.mjs";
import os from "node:os";
import { newSecret } from "./approval.mjs";
import { JobRunner } from "./jobs.mjs";
import { pickFolder } from "./pickfolder.mjs";
import { AgentSession, engineStatus, openLoginWindow, logoutEngine, CLAUDE_MODELS, cursorModels, validModel, setCursorKeySource, resetEngineCache } from "./agent.mjs";
import { TerminalSession } from "./terminal.mjs";
import { PtySession, ptyAvailable, ptyLoadError } from "./pty.mjs";
import { tailscaleStatus, tailscaleLogin, openPage, loadCatalog } from "./setup.mjs";
import { RemoteAccess } from "./remote.mjs";
import { randomBytes, createHash } from "node:crypto";
import { createPresets, createProject, gitInit, openProject, listAssets, listToolOutputs, importOutput, listDir, fileInfo, gitStatus, saveTextFile } from "./projects.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
// 설치형(Electron)에서는 프로그램 폴더에 쓸 수 없으므로 데이터·설정 폴더를 바깥(%APPDATA%\MakerHub)으로 받습니다.
const DATA = process.env.MAKERHUB_DATA_DIR || path.join(ROOT, "data");
const CONFIG = process.env.MAKERHUB_CONFIG_DIR || path.join(ROOT, "config");
const TOOLS_FILE = path.join(CONFIG, "tools.local.json");
const PLUGINS_DIR = path.join(DATA, "plugins"); // [일반 프로그램 붙이기]로 허브가 대신 적은 설명 파일
const TOOLS_EXAMPLE = path.join(ROOT, "config", "tools.example.json");
const SETTINGS_FILE = path.join(DATA, "settings.local.json");
const PIDS_FILE = path.join(DATA, "pids.json");
// Electron 안에서 켜질 때(MAKERHUB_EMBEDDED=1)는 신호 처리와 process.exit를 Electron 쪽에 맡깁니다.
const EMBEDDED = process.env.MAKERHUB_EMBEDDED === "1";
let PORT = Number(process.env.MAKERHUB_PORT ?? 8770); // 0이면 빈 포트를 고릅니다
// 승인 번호 서명용. 허브가 켜질 때마다 새로 만들고 파일에 남기지 않습니다.
const HUB_SECRET = newSecret();
const jobRunner = new JobRunner({ secret: HUB_SECRET });
const HOST = "127.0.0.1";

// 에이전트 창: 프로젝트마다 대화 하나. 승인 도구는 이 토큰으로 허브를 부릅니다 (켜질 때마다 새로 만듦).
const AGENT_TOKEN = randomBytes(24).toString("hex");
const agentSessions = new Map();
// 진짜 터미널: 프로젝트마다 PowerShell(ConPTY) 하나
const ptySessions = new Map();
function ptySession(dir) {
  const key = path.resolve(dir);
  if (!ptySessions.has(key)) ptySessions.set(key, new PtySession(key));
  return ptySessions.get(key);
}

// 터미널 창(간단한 줄 단위): 프로젝트마다 PowerShell 하나
const termSessions = new Map();
function termSession(dir) {
  const key = path.resolve(dir);
  if (!termSessions.has(key)) termSessions.set(key, new TerminalSession(key));
  return termSessions.get(key);
}

function agentSession(dir) {
  const key = path.resolve(dir);
  if (!agentSessions.has(key))
    agentSessions.set(
      key,
      new AgentSession(key, {
        url: () => `http://${HOST}:${PORT}/`,
        token: AGENT_TOKEN,
        mcpScript: path.join(ROOT, "server", "agent-mcp.mjs"),
        dataDir: DATA,
        model: (engine) => settings.agent?.models?.[engine] || null,
        pluginOutputDirs: () => [...tools.values()].filter((t) => t.m.kind === "mcp" && t.m.files.outputDir).map((t) => t.m.files.outputDir),
      }),
    );
  return agentSessions.get(key);
}

mkdirSync(DATA, { recursive: true });
mkdirSync(CONFIG, { recursive: true });
if (!existsSync(TOOLS_FILE)) {
  // 처음 켤 때는 빈 목록으로 시작하고, 처음 설정 마법사에서 연결할 도구를 고릅니다.
  writeFileSync(TOOLS_FILE, JSON.stringify({ tools: [] }, null, 2) + "\n");
}

const readJson = (f, fallback) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return fallback;
  }
};
const writeJson = (f, v) => writeFileSync(f, JSON.stringify(v, null, 2) + "\n");

let settings = readJson(SETTINGS_FILE, { tools: {} });
setCursorKeySource(() => settings.agent?.cursorApiKey || null);
const pids = readJson(PIDS_FILE, {});

// 프로젝트: 만들 위치, 최근 목록, 지금 연 프로젝트 (로컬 전용)
const PROJECTS_FILE = path.join(DATA, "projects.local.json");
const presets = createPresets(path.join(ROOT, "presets"));
const projects = readJson(PROJECTS_FILE, {
  root: path.join(os.homedir(), "Documents", "MakerHub"),
  recent: [],
  current: null,
});
function rememberProject(dir) {
  projects.recent = [dir, ...projects.recent.filter((d) => path.resolve(d) !== path.resolve(dir))].slice(0, 10);
  projects.current = dir;
  writeJson(PROJECTS_FILE, projects);
}
function projectView() {
  if (!projects.current) return null;
  try {
    const p = openProject(projects.current);
    return { ...p, assets: listAssets(p.dir) };
  } catch (e) {
    return { dir: projects.current, error: e.message };
  }
}

/** @type {Map<string, {m: any, p: ToolProcess}>} */
const tools = new Map();
const loadErrors = [];

function toolEnv(id) {
  const v = settings.tools?.[id]?.env ?? {};
  return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string" && x !== ""));
}

// 도구 연결 끊기: 허브가 켠 것이면 끄고, 목록과 설정 파일에서 뺍니다. 도구 폴더는 건드리지 않습니다.
async function removeTool(id) {
  const t = tools.get(id);
  if (!t) throw new Error("연결된 도구가 아닙니다.");
  if (t.p.state !== "external" && (t.p.child || t.p.pid)) await t.p.stop().catch(() => {});
  tools.delete(id);
  const cfg = readJson(TOOLS_FILE, { tools: [] });
  cfg.tools = (cfg.tools ?? []).filter((d) => path.resolve(ROOT, d).toLowerCase() !== t.m.dir.toLowerCase());
  writeJson(TOOLS_FILE, cfg);
  // 허브가 대신 적은 설명 파일이면 그 기록도 지웁니다. 프로그램 자체는 건드리지 않습니다.
  if (t.m.external && isInside(PLUGINS_DIR, t.m.dir)) rmSync(t.m.dir, { recursive: true, force: true });
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// 폴더를 붙이고 설정 파일에 적습니다.
function connectTool(dir) {
  const abs = path.resolve(String(dir));
  const same = [...tools.values()].find((t) => t.m.dir.toLowerCase() === abs.toLowerCase());
  if (same) return same.m;
  const m = addTool(abs);
  const cfg = readJson(TOOLS_FILE, { tools: [] });
  cfg.tools ??= [];
  if (!cfg.tools.some((d) => path.resolve(ROOT, d).toLowerCase() === m.dir.toLowerCase())) cfg.tools.push(abs);
  writeJson(TOOLS_FILE, cfg);
  return m;
}

// [일반 프로그램 붙이기]: MakerHub용이 아닌 프로그램을 위해 허브가 data/plugins/<id>/makerhub-plugin.json을 대신 적습니다.
function addExternal(b) {
  const kind = String(b.kind ?? "");
  const name = String(b.name ?? "").trim().slice(0, 60);
  if (!name) throw new Error("이름을 넣어 주세요.");
  if (!["app", "web", "mcp"].includes(kind)) throw new Error("종류를 골라 주세요.");
  const cwd = String(b.cwd ?? "").trim().replace(/^"|"$/g, "");
  if (cwd && !(path.isAbsolute(cwd) && existsSync(cwd) && statSync(cwd).isDirectory())) throw new Error(`실행 폴더가 없습니다: ${cwd}`);
  const envNames = String(b.env ?? "").split(/[\s,]+/).filter(Boolean);
  for (const e of envNames) if (!/^[A-Z_][A-Z0-9_]*$/.test(e)) throw new Error(`키 이름은 영문 대문자·숫자·_만 씁니다: ${e}`);
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "program";
  let id = base;
  for (let i = 2; tools.has(id) || existsSync(path.join(PLUGINS_DIR, id)); i++) id = `${base}-${i}`;
  const man = { manifestVersion: 1, id, name, summary: String(b.summary ?? "").trim().slice(0, 200), external: true, env: envNames.map((n) => ({ name: n, label: n })) };
  if (kind === "app") {
    const exe = String(b.path ?? "").trim().replace(/^"|"$/g, "");
    if (!exe || !path.isAbsolute(exe) || !existsSync(exe) || !statSync(exe).isFile()) throw new Error("실행 파일(.exe 등)의 전체 경로를 넣어 주세요.");
    man.app = { path: exe, args: splitArgs(String(b.args ?? "")), ...(cwd ? { cwd } : {}) };
  } else {
    const command = String(b.command ?? "").trim();
    if (!command) throw new Error("실행 명령을 넣어 주세요.");
    if (!cwd) throw new Error("실행 폴더를 넣어 주세요.");
    if (kind === "mcp") man.mcp = { command, cwd };
    else {
      const port = Number(b.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("포트 번호를 넣어 주세요.");
      const page = "/" + String(b.page ?? "").trim().replace(/^\/+/, "");
      man.run = { command, cwd };
      man.ports = [port];
      man.ui = `http://127.0.0.1:${port}${page}`;
      man.health = [`http://127.0.0.1:${port}/`];
    }
  }
  const dir = path.join(PLUGINS_DIR, id);
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, "makerhub-plugin.json"), man);
  try {
    return connectTool(dir);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

// [플러그인 만들기 → 틀로 시작하기]: 시작 틀을 복사하고 이름을 채운 뒤 붙입니다.
const TEMPLATES = { ts: "plugin-ts", python: "plugin-python" };
const TEMPLATE_SKIP = new Set(["node_modules", ".venv", "outputs", "__pycache__", ".makerhub"]);
function copyTemplate(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (TEMPLATE_SKIP.has(e.name)) continue;
    const a = path.join(src, e.name);
    const b = path.join(dst, e.name);
    if (e.isDirectory()) copyTemplate(a, b);
    else copyFileSync(a, b);
  }
}
function createPlugin(b) {
  const name = String(b.name ?? "").trim().slice(0, 60);
  if (!name) throw new Error("이름을 넣어 주세요.");
  const tpl = TEMPLATES[b.lang];
  if (!tpl) throw new Error("언어를 골라 주세요.");
  let id = String(b.id ?? "").trim() || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error("영문 id를 넣어 주세요 (영문 소문자·숫자·-, 예: my-plugin).");
  if (tools.has(id)) throw new Error(`같은 id(${id})의 플러그인이 이미 붙어 있습니다.`);
  const parent = String(b.parent ?? "").trim() || path.join(projects.root, "plugins");
  if (!path.isAbsolute(parent)) throw new Error("만들 위치는 전체 경로로 넣어 주세요.");
  const dir = path.join(parent, id);
  if (existsSync(dir)) throw new Error(`이미 있는 폴더입니다: ${dir}`);
  copyTemplate(path.join(ROOT, "templates", tpl), dir);
  // 안내서를 같이 넣어 둡니다 (사람도 에이전트도 폴더 안에서 바로 읽도록).
  mkdirSync(path.join(dir, "docs", "makerhub"), { recursive: true });
  for (const f of ["plugin-guide.md", "plugin-contract.md", "manifest.md"]) {
    const from = path.join(ROOT, "docs", f);
    if (existsSync(from)) copyFileSync(from, path.join(dir, "docs", "makerhub", f));
  }
  const mf = path.join(dir, "makerhub-plugin.json");
  const man = readJson(mf, {});
  man.id = id;
  man.name = name;
  man.summary = String(b.summary ?? "").trim().slice(0, 200) || "새 MakerHub 플러그인입니다.";
  writeJson(mf, man);
  const pj = path.join(dir, "package.json");
  if (existsSync(pj)) {
    const p = readJson(pj, {});
    p.name = `makerhub-plugin-${id}`;
    p.description = man.summary;
    writeJson(pj, p);
  }
  // 코드 안의 예제 이름(MCP 서버 이름, 기록)을 새 id로 바꿉니다.
  for (const f of ["src/server.ts", "plugin/server.py"]) {
    const fp = path.join(dir, f);
    if (existsSync(fp)) writeFileSync(fp, readFileSync(fp, "utf8").replace(/plugin-(ts|python)-example/g, id));
  }
  const gi = path.join(dir, ".gitignore");
  const g = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  if (!/^\.makerhub\/?$/m.test(g)) writeFileSync(gi, g.replace(/\n?$/, "\n") + ".makerhub/\n");
  try {
    connectTool(dir);
  } catch (e) {
    throw new Error(`만들었지만 붙이지 못했습니다: ${e.message} (${dir})`);
  }
  return { id, dir };
}

// [검사]: scripts/check-plugin.mjs를 돌려 결과 글을 돌려줍니다. 유료 거부 검사는 고른 경우에만 합니다.
const checking = new Set();
function runPluginCheck(t, withPaid) {
  if (t.m.kind !== "mcp") throw new Error("검사는 MCP 플러그인만 할 수 있습니다.");
  if (checking.has(t.m.id)) throw new Error("이미 검사하는 중입니다.");
  if (t.p.child) throw new Error("켜져 있는 동안에는 검사하지 않습니다. 끈 뒤 검사해 주세요.");
  checking.add(t.m.id);
  return new Promise((resolve) => {
    const args = [path.join(ROOT, "scripts", "check-plugin.mjs"), t.m.dir];
    if (!withPaid) args.push("--skip-paid-refusal");
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(PORT|HOST|MAKERHUB_.*|HUB_.*|PAID_ALLOWED)$/i.test(k)) delete env[k];
    const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...env, ...(settings.tools?.[t.m.id]?.env ?? {}) }, windowsHide: true });
    let out = "";
    const add = (d) => (out = (out + d).slice(-60000));
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => child.kill(), 5 * 60 * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      checking.delete(t.m.id);
      resolve({ ok: code === 0, code, output: out });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      checking.delete(t.m.id);
      resolve({ ok: false, code: -1, output: e.message });
    });
  });
}

// ---------- PC 폴더 둘러보기 (휴대폰용) ----------
const BLOCKED_NAMES = new Set(["windows", "program files", "program files (x86)", "programdata", "appdata", "$recycle.bin", "system volume information", "recovery", "perflogs", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".cursor", ".claude", ".config"]);
function pcFolderBlocked(p) {
  if (!p || !path.isAbsolute(p)) return true;
  const abs = path.resolve(p);
  const parts = abs.split(/[\\/]/).filter(Boolean).map((x) => x.toLowerCase());
  if (parts.some((x) => BLOCKED_NAMES.has(x))) return true;
  const low = abs.toLowerCase();
  for (const d of [DATA, CONFIG, ROOT]) {
    const r = path.resolve(d).toLowerCase();
    if (low === r || low.startsWith(r + path.sep)) return true; // 허브 자신의 폴더(설정·키가 있음)
  }
  return false;
}
function pcFolderList(p) {
  if (!p) {
    const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
    const places = [
      ...["Desktop", "Documents", "Downloads", "Pictures"].map((n) => ({ name: n === "Desktop" ? "바탕 화면" : n === "Documents" ? "문서" : n === "Downloads" ? "다운로드" : "사진", path: path.join(home, n) })),
      ...projects.recent.map((d) => ({ name: `최근: ${path.basename(d)}`, path: d })),
      ...(process.platform === "win32" ? "CDEFGHIJ".split("").map((l) => ({ name: `${l}: 드라이브`, path: `${l}:\\` })) : [{ name: "/", path: "/" }]),
    ];
    return { path: "", parent: null, dirs: places.filter((x) => existsSync(x.path) && !pcFolderBlocked(x.path)) };
  }
  if (pcFolderBlocked(p) || !existsSync(p) || !statSync(p).isDirectory()) throw new Error("열 수 없는 폴더입니다.");
  const abs = path.resolve(p);
  let dirs = [];
  try {
    dirs = readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$"))
      .map((e) => ({ name: e.name, path: path.join(abs, e.name) }))
      .filter((x) => !pcFolderBlocked(x.path))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 500);
  } catch {}
  const up = path.dirname(abs);
  return { path: abs, parent: up === abs ? "" : up, dirs };
}

// ---------- 에이전트가 쓰는 플러그인 도구 ----------
const argsHash = (args) => createHash("sha256").update(JSON.stringify(args ?? {})).digest("hex");

function agentPluginList() {
  return [...tools.values()]
    .filter((t) => t.m.kind === "mcp")
    .map(({ m, p }) => ({
      id: m.id,
      name: m.name,
      summary: m.summary,
      state: p.state === "running" ? "켜짐" : "꺼짐 (plugin_call을 부르면 허브가 켭니다)",
      tools:
        p.state === "running"
          ? p.tools.map((x) => ({ name: x.name, title: x.title ?? x.name, description: x.description ?? "", inputSchema: x.inputSchema ?? null, paid: Boolean(m.actions[x.name]?.paid), costHint: m.actions[x.name]?.costHint ?? null }))
          : Object.entries(m.actions).map(([name, a]) => ({ name, paid: a.paid, costHint: a.costHint ?? null, note: "입력 모양은 켜진 뒤 다시 보면 나옵니다." })),
    }));
}

function pluginCallInfo(input) {
  const t = tools.get(String(input.plugin ?? ""));
  if (!t || t.m.kind !== "mcp") return null;
  const name = String(input.tool ?? "");
  const def = t.p.tools.find((x) => x.name === name);
  const a = t.m.actions[name] ?? {};
  return {
    key: `${t.m.id}/${name}`,
    plugin: t.m.id,
    pluginName: t.m.name,
    tool: name,
    toolTitle: def?.title ?? name,
    paid: Boolean(a.paid),
    costHint: a.costHint ?? null,
    external: Boolean(t.m.external),
    argsHash: argsHash(input.arguments ?? {}),
  };
}

async function waitRunning(t, ms) {
  if (t.p.state === "running") return;
  if (!["starting", "installing"].includes(t.p.state)) t.p.start();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (t.p.state === "running") return;
    if (["error", "conflict"].includes(t.p.state)) throw new Error(`플러그인을 켜지 못했습니다: ${t.p.message}`);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("플러그인이 제시간에 켜지지 않았습니다.");
}

async function agentPluginCall(s, b) {
  const t = tools.get(String(b.plugin ?? ""));
  if (!t || t.m.kind !== "mcp") throw new Error(`그런 플러그인이 없습니다: ${b.plugin}. plugin_list로 id를 확인해 주세요.`);
  const tool = String(b.tool ?? "");
  const args = b.arguments ?? {};
  const paid = Boolean(t.m.actions[tool]?.paid);
  // 유료 도구는 사람이 승인 카드에서 바로 이 입력을 허락했을 때만 (한 번)
  if (paid && !s.consumePaidApproval(`${t.m.id}/${tool}`, argsHash(args))) throw new Error("유료 도구는 승인 카드에서 사람이 이 입력 그대로 허락해야 실행됩니다.");
  await waitRunning(t, (t.m.startTimeoutSec + 60) * 1000);
  const started = jobRunner.run(t, { tool, args, paidApproved: paid, confirmed: true });
  s.push({ kind: "info", text: `${t.m.name} · ${tool} 실행을 시작했습니다.` });
  const job = jobRunner.get(started.id);
  const end = Date.now() + 20 * 60 * 1000;
  while (job.state === "running" && Date.now() < end) await new Promise((r) => setTimeout(r, 300));
  if (job.state === "running") {
    jobRunner.cancel(job.id);
    await new Promise((r) => setTimeout(r, 2000));
  }
  const view = jobRunner.view(job, t.m);
  const dir = jobRunner.jobDir(job, t.m);
  const files = view.files.map((f) => ({ path: path.join(dir, f.name), type: f.type, size: f.size }));
  s.push({ kind: "plugin-result", plugin: t.m.id, pluginName: t.m.name, tool, job: job.id, state: view.state, message: view.message, files: view.files });
  // 에이전트가 볼 수 있게 작은 그림은 결과에 직접 넣습니다 (3장, 장당 1.5MB까지)
  const images = [];
  for (const f of files) {
    if (images.length >= 3 || !/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.size > 1.5 * 1024 * 1024) continue;
    images.push({ mimeType: f.type, data: readFileSync(f.path).toString("base64") });
  }
  const result = view.result ? { ...view.result, arguments: undefined } : null;
  return { summary: { plugin: t.m.id, tool, job: job.id, state: view.state, message: view.message, files, result }, images };
}

// "a b" c → ["a b", "c"]
function splitArgs(s) {
  const out = [];
  for (const m of s.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

// 플러그인 관리 창의 점검: 필요한 프로그램, 설치, 필수 키, 실행 파일.
const reqCache = new Map(); // JSON(requires) → { at, result }
async function checkTool({ m, p }) {
  const key = JSON.stringify(m.requires ?? {});
  let c = reqCache.get(key);
  if (!c || Date.now() - c.at > 60000) reqCache.set(key, (c = { at: Date.now(), result: await checkRequires(m.requires) }));
  const env = settings.tools?.[m.id]?.env ?? {};
  const problems = [];
  for (const r of c.result) if (!r.ok) problems.push(`${r.name} ${r.want} 필요 (지금 ${r.have ?? "없음"})`);
  if (!p.installed()) problems.push(m.install.command ? `설치가 필요합니다 (${m.install.command})` : `설치 확인 파일이 없습니다: ${m.install.check.join(", ")}`);
  const missing = m.env.filter((e) => e.required && !env[e.name]).map((e) => e.label);
  if (missing.length) problems.push(`필수 키가 비어 있습니다: ${missing.join(", ")}`);
  if (m.kind === "app" && !existsSync(m.run.command)) problems.push(`프로그램 파일이 없습니다: ${m.run.command}`);
  if (m.kind !== "app" && !existsSync(m.run.cwd)) problems.push(`실행 폴더가 없습니다: ${m.run.cwd}`);
  return { requires: c.result, problems };
}

function addTool(dir) {
  const m = loadManifest(path.resolve(ROOT, dir)); // 상대 경로는 허브 폴더 기준
  if (tools.has(m.id)) throw new Error(`같은 id(${m.id})의 도구가 이미 있습니다: ${tools.get(m.id).m.dir}`);
  const Proc = m.kind === "mcp" ? McpPluginProcess : m.kind === "app" ? AppProcess : ToolProcess;
  const p = new Proc(m, {
    hubSecret: HUB_SECRET,
    getEnv: () => toolEnv(m.id),
    onPid: (pid) => {
      if (pid) pids[m.id] = pid;
      else delete pids[m.id];
      writeJson(PIDS_FILE, pids);
    },
  });
  tools.set(m.id, { m, p });
  return m;
}

function loadTools() {
  const cfg = readJson(TOOLS_FILE, { tools: [] });
  for (const dir of cfg.tools ?? []) {
    try {
      addTool(dir);
    } catch (e) {
      loadErrors.push({ dir, error: e.message });
    }
  }
}

function toolView({ m, p }) {
  const env = settings.tools?.[m.id]?.env ?? {};
  return {
    id: m.id,
    name: m.name,
    summary: m.summary,
    dir: m.dir,
    kind: m.kind,
    external: m.external,
    actions: m.actions,
    ui: m.ui,
    ports: m.ports,
    health: m.health,
    install: m.install,
    run: { command: m.run.command },
    requires: m.requires,
    env: m.env.map((e) => ({ ...e, set: Boolean(env[e.name]) })),
    paid: m.paid,
    files: m.files,
    mcp: m.mcp,
    docs: m.docs,
    ...p.view(),
  };
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req, limit = 1e6) {
  let s = "";
  for await (const c of req) {
    s += c;
    if (s.length > limit) throw new Error("요청이 너무 큽니다.");
  }
  return s ? JSON.parse(s) : {};
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

// 화면이 쓰는 외부 파일(터미널 xterm.js)은 node_modules에서 정해진 것만 내줍니다.
const VENDOR = {
  "/vendor/xterm.js": "node_modules/@xterm/xterm/lib/xterm.js",
  "/vendor/xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
  "/vendor/qrcode.js": "node_modules/qrcode-generator/dist/qrcode.js",
  "/vendor/addon-fit.js": "node_modules/@xterm/addon-fit/lib/addon-fit.js",
};

function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = VENDOR[pathname] ? path.join(ROOT, VENDOR[pathname]) : path.resolve(WEB, rel);
  if (VENDOR[pathname]) {
    if (!existsSync(file)) return send(res, 404, { error: "없음" });
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    return res.end(readFileSync(file));
  }
  let f = file;
  if (f.startsWith(WEB) && existsSync(f) && statSync(f).isDirectory()) f = path.join(f, "index.html"); // /m/ → m/index.html
  if (!f.startsWith(WEB) || !existsSync(f) || !statSync(f).isFile()) return send(res, 404, { error: "없음" });
  const data = readFileSync(f);
  res.writeHead(200, { "content-type": MIME[path.extname(f)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(data);
}

// PC 입구(127.0.0.1)와 휴대폰 입구(Tailscale 주소)가 같은 처리를 씁니다. 휴대폰 입구는 remote가 문지기를 먼저 섭니다.
async function handler(req, res, remote = null) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (remote) {
    if ((await remote.gate(req, res, url, send, serveStatic, body)) === "done") return;
  } else {
    // 다른 사이트가 이 로컬 서버를 조작하지 못하게 Origin을 확인합니다.
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin && origin !== `http://${HOST}:${PORT}` && origin !== `http://localhost:${PORT}`)
      return send(res, 403, { error: "허브 화면에서만 바꿀 수 있습니다." });
  }
  try {
    if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);

    // ---------- 휴대폰 연결 관리 (PC 화면에서만) ----------
    if (url.pathname.startsWith("/api/remote/")) {
      if (req.method === "GET" && url.pathname === "/api/remote/status") {
        const ts = await tailscaleStatus();
        return send(res, 200, { ...(await remoteAccess.status()), tailscale: { installed: ts.installed, state: ts.state } });
      }
      if (req.method === "POST" && url.pathname === "/api/remote/enable") {
        const { on } = await body(req);
        await remoteAccess.setEnabled(on === true, handler);
        return send(res, 200, await remoteAccess.status());
      }
      if (req.method === "POST" && url.pathname === "/api/remote/pair-start") return send(res, 200, remoteAccess.startPairing());
      if (req.method === "POST" && url.pathname === "/api/remote/allow") {
        const { id, on } = await body(req);
        await remoteAccess.setAllowed(id, on === true);
        return send(res, 200, await remoteAccess.status());
      }
      return send(res, 404, { error: "없는 주소입니다." });
    }

    // ---------- 처음 설정 (AI 엔진 로그인) ----------
    if (req.method === "GET" && url.pathname === "/api/setup") {
      return send(res, 200, { onboarded: Boolean(settings.onboarded), engines: await engineStatus(url.searchParams.get("fresh") === "1") });
    }
    if (req.method === "POST" && url.pathname === "/api/setup/done") {
      settings.onboarded = true;
      writeJson(SETTINGS_FILE, settings);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/setup/login") {
      const { engine, dry } = await body(req);
      if (engine !== "claude" && engine !== "cursor") return send(res, 400, { error: "엔진 이름이 이상합니다." });
      return send(res, 200, { ok: true, ...openLoginWindow(engine, { dry: dry === true }) });
    }
    // Cursor API 키: 이 PC의 data/settings.local.json에만 저장하고, 화면에는 넣었는지만 알려 줍니다.
    if (req.method === "POST" && url.pathname === "/api/setup/cursor-key") {
      const { key } = await body(req);
      if (key === null || key === "") delete (settings.agent ??= {}).cursorApiKey;
      else {
        const k = String(key).trim();
        if (!/^[\x21-\x7e]{8,400}$/.test(k)) return send(res, 400, { error: "키 모양이 이상합니다. 복사한 키를 그대로 붙여 넣어 주세요." });
        (settings.agent ??= {}).cursorApiKey = k;
      }
      writeJson(SETTINGS_FILE, settings);
      resetEngineCache();
      return send(res, 200, { ok: true, engines: await engineStatus(true) });
    }
    if (req.method === "POST" && url.pathname === "/api/setup/reset") {
      // 처음 설정을 다시 띄웁니다. 로그인·연결한 도구는 그대로 둡니다.
      settings.onboarded = false;
      writeJson(SETTINGS_FILE, settings);
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/setup/tailscale") return send(res, 200, await tailscaleStatus());
    if (req.method === "POST" && url.pathname === "/api/setup/tailscale/login") {
      tailscaleLogin();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/setup/open") {
      const { page } = await body(req);
      return send(res, 200, { ok: true, url: openPage(String(page ?? "")) });
    }
    if (req.method === "GET" && url.pathname === "/api/setup/catalog") {
      return send(res, 200, { tools: loadCatalog(ROOT, [...tools.values()].map((t) => t.m.dir)) });
    }
    if (req.method === "POST" && url.pathname === "/api/setup/tools") {
      // { connect: [폴더...], disconnect: [도구 id...] }
      const { connect = [], disconnect = [] } = await body(req);
      const result = { connected: [], disconnected: [], errors: [] };
      for (const id of disconnect) {
        try {
          await removeTool(String(id));
          result.disconnected.push(id);
        } catch (e) {
          result.errors.push(`${id}: ${e.message}`);
        }
      }
      for (const dir of connect) {
        try {
          const abs = path.resolve(String(dir));
          if ([...tools.values()].some((t) => t.m.dir.toLowerCase() === abs.toLowerCase())) continue;
          const m = addTool(abs);
          const cfg = readJson(TOOLS_FILE, { tools: [] });
          if (!cfg.tools.some((d) => path.resolve(ROOT, d).toLowerCase() === m.dir.toLowerCase())) cfg.tools.push(abs);
          writeJson(TOOLS_FILE, cfg);
          result.connected.push(m.id);
        } catch (e) {
          result.errors.push(`${dir}: ${e.message}`);
        }
      }
      return send(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/setup/logout") {
      const { engine } = await body(req);
      if (engine !== "claude" && engine !== "cursor") return send(res, 400, { error: "엔진 이름이 이상합니다." });
      // 답하는 중인 에이전트가 그 엔진을 쓰고 있으면 먼저 멈춥니다.
      for (const s of agentSessions.values()) if (s.child && s.engine === engine) await s.stop();
      return send(res, 200, await logoutEngine(engine));
    }

    // ---------- 플러그인 관리 (PC 화면에서만; 휴대폰 입구는 막음) ----------
    if (req.method === "GET" && url.pathname === "/api/plugins") {
      const list = await Promise.all([...tools.values()].map(async (t) => ({ ...toolView(t), check: await checkTool(t) })));
      return send(res, 200, { tools: list, loadErrors, catalog: loadCatalog(ROOT, [...tools.values()].map((t) => t.m.dir)), pluginRoot: path.join(projects.root, "plugins"), checking: [...checking] });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/connect") {
      const { dir } = await body(req);
      if (!dir) return send(res, 400, { error: "폴더 경로를 넣어 주세요." });
      const m = connectTool(dir);
      return send(res, 200, { ok: true, id: m.id });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/external") {
      const m = addExternal(await body(req));
      return send(res, 200, { ok: true, id: m.id });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/create") {
      return send(res, 200, { ok: true, ...createPlugin(await body(req)) });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/check") {
      const { id, paid } = await body(req);
      const t = tools.get(String(id));
      if (!t) return send(res, 404, { error: "그런 플러그인이 없습니다." });
      return send(res, 200, await runPluginCheck(t, paid === true));
    }
    if (req.method === "GET" && url.pathname === "/api/plugins/guide") {
      const f = path.join(ROOT, "docs", "plugin-guide.md");
      return send(res, 200, { path: f, text: existsSync(f) ? readFileSync(f, "utf8") : "안내서 파일이 없습니다." });
    }
    // 다른 프로그램을 MakerHub 플러그인으로 바꾸는 AI 에이전트용 안내 (이 PC의 경로를 채워서 줍니다)
    if (req.method === "GET" && url.pathname === "/api/plugins/agent-guide") {
      const f = path.join(ROOT, "docs", "plugin-agent-guide.md");
      if (!existsSync(f)) return send(res, 404, { error: "안내 파일이 없습니다." });
      const text = readFileSync(f, "utf8")
        .replaceAll("{{MAKERHUB_DIR}}", ROOT)
        .replaceAll("{{TEMPLATE_TS}}", path.join(ROOT, "templates", "plugin-ts"))
        .replaceAll("{{TEMPLATE_PY}}", path.join(ROOT, "templates", "plugin-python"))
        .replaceAll("{{CHECK}}", `& "${process.execPath}" "${path.join(ROOT, "scripts", "check-plugin.mjs")}" . --skip-paid-refusal`);
      return send(res, 200, { text });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/remove") {
      const { id } = await body(req);
      await removeTool(String(id));
      return send(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/tools") {
      await Promise.all([...tools.values()].map((t) => t.p.probe()));
      return send(res, 200, { tools: [...tools.values()].map(toolView), loadErrors });
    }
    if (req.method === "POST" && url.pathname === "/api/tools/add") {
      const { dir } = await body(req);
      if (!dir) return send(res, 400, { error: "폴더 경로를 넣어 주세요." });
      const m = addTool(dir);
      const cfg = readJson(TOOLS_FILE, { tools: [] });
      if (!cfg.tools.some((d) => path.resolve(ROOT, d) === m.dir)) cfg.tools.push(dir);
      writeJson(TOOLS_FILE, cfg);
      return send(res, 200, { ok: true, id: m.id });
    }

    // ---------- 프로젝트 ----------
    // ---------- 진짜 터미널 (xterm.js ↔ ConPTY). 출력은 SSE, 키 입력은 POST ----------
    if (url.pathname.startsWith("/api/pty/")) {
      if (req.method === "GET" && url.pathname === "/api/pty/info") return send(res, 200, { available: ptyAvailable(), error: ptyLoadError() });
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const t = ptySession(projects.current);
      if (req.method === "GET" && url.pathname === "/api/pty/stream") {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        res.write(": ok\n\n");
        const off = t.subscribe((kind, data) => res.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`));
        const beat = setInterval(() => res.write(": beat\n\n"), 15000);
        req.on("close", () => {
          off();
          clearInterval(beat);
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/pty/input") {
        const { data } = await body(req, 1024 * 1024);
        t.input(String(data ?? ""));
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/pty/resize") {
        const { cols, rows } = await body(req);
        t.resize(cols, rows);
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/pty/restart") {
        t.restart();
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: "없는 주소입니다." });
    }

    // ---------- 터미널 창 (간단한 줄 단위, 진짜 터미널을 못 켤 때 씀) ----------
    if (url.pathname.startsWith("/api/term/")) {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const t = termSession(projects.current);
      if (req.method === "GET" && url.pathname === "/api/term/state") return send(res, 200, t.view(Number(url.searchParams.get("after") ?? 0)));
      if (req.method === "POST" && url.pathname === "/api/term/run") {
        const { cmd } = await body(req);
        t.run(cmd);
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/term/restart") {
        await t.restart();
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/term/clear") {
        t.clear();
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: "없는 주소입니다." });
    }

    // ---------- 에이전트 창 ----------
    if (url.pathname.startsWith("/api/agent/")) {
      // 승인 도구(agent-mcp.mjs)가 부르는 입구: 화면이 아니라 에이전트 프로세스에서 오므로 토큰으로 확인합니다.
      if (req.method === "POST" && url.pathname === "/api/agent/approval-request") {
        if (req.headers["x-makerhub-agent-token"] !== AGENT_TOKEN) return send(res, 403, { error: "토큰이 맞지 않습니다." });
        const s = [...agentSessions.values()].find((x) => x.child);
        if (!s) return send(res, 409, { error: "답하는 중인 에이전트가 없습니다." });
        const { tool, input } = await body(req, 3 * 1024 * 1024);
        // 플러그인 도구 실행은 무엇을 부르는지(무료/유료, 예상 비용)를 카드에 같이 보여 줍니다.
        if (tool === "mcp__makerhub__plugin_call") {
          const info = pluginCallInfo(input ?? {});
          if (!info) return send(res, 200, { allow: false });
          return send(res, 200, { allow: await s.approvePluginCall(input ?? {}, info) });
        }
        return send(res, 200, { allow: await s.requestApproval(String(tool ?? "?"), input ?? {}) });
      }
      // 에이전트(agent-mcp.mjs)가 부르는 플러그인 도구 목록과 실행
      if (url.pathname === "/api/agent/plugins" || url.pathname === "/api/agent/plugin-call") {
        if (req.headers["x-makerhub-agent-token"] !== AGENT_TOKEN) return send(res, 403, { error: "토큰이 맞지 않습니다." });
        if (req.method === "GET" && url.pathname === "/api/agent/plugins") return send(res, 200, { plugins: agentPluginList() });
        if (req.method === "POST" && url.pathname === "/api/agent/plugin-call") {
          const s = [...agentSessions.values()].find((x) => x.child);
          if (!s) return send(res, 409, { error: "답하는 중인 에이전트가 없습니다." });
          const b = await body(req, 3 * 1024 * 1024);
          return send(res, 200, await agentPluginCall(s, b));
        }
      }
      // 모델 고르기 (프로젝트와 상관없이 엔진마다 하나)
      if (req.method === "GET" && url.pathname === "/api/agent/models") {
        const cur = settings.agent?.models ?? {};
        const c = await cursorModels(url.searchParams.get("fresh") === "1");
        return send(res, 200, { claude: { list: CLAUDE_MODELS, current: cur.claude ?? "" }, cursor: { list: c.list, error: c.error ?? null, current: cur.cursor ?? "" } });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/model") {
        const { engine, model = "" } = await body(req);
        if (engine !== "claude" && engine !== "cursor") return send(res, 400, { error: "엔진 이름이 이상합니다." });
        if (typeof model !== "string" || !validModel(model)) return send(res, 400, { error: "모델 이름이 이상합니다." });
        ((settings.agent ??= {}).models ??= {})[engine] = model;
        writeJson(SETTINGS_FILE, settings);
        return send(res, 200, { ok: true, engine, model });
      }
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const s = agentSession(projects.current);
      if (req.method === "GET" && url.pathname === "/api/agent/state") {
        const engines = await engineStatus(url.searchParams.get("fresh") === "1");
        return send(res, 200, { engines, ...s.view(Number(url.searchParams.get("after") ?? 0)) });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/send") {
        const { engine, text, attachments } = await body(req, 200000);
        await s.send(engine === "cursor" ? "cursor" : "claude", text, await engineStatus(), attachments);
        return send(res, 200, { ok: true });
      }
      // 그림·파일 붙이기: 내용을 그대로 보냄 (?name=파일이름). 휴대폰에서도 됩니다.
      if (req.method === "POST" && url.pathname === "/api/agent/attach") {
        const chunks = [];
        let n = 0;
        for await (const c of req) {
          n += c.length;
          if (n > 20 * 1024 * 1024) return send(res, 413, { error: "붙일 파일이 너무 큽니다 (20MB까지)." });
          chunks.push(c);
        }
        return send(res, 200, s.attach({ buffer: Buffer.concat(chunks), name: url.searchParams.get("name") || "image.png" }));
      }
      // PC의 파일·폴더 경로로 붙이기 (데스크톱 앱에 끌어다 놓은 것). 폴더는 참고 폴더가 됩니다. PC 화면에서만.
      if (req.method === "POST" && url.pathname === "/api/agent/attach-path") {
        const { path: p } = await body(req);
        if (typeof p !== "string" || !path.isAbsolute(p) || !existsSync(p)) return send(res, 400, { error: `없는 경로입니다: ${p}` });
        if (statSync(p).isDirectory()) return send(res, 200, { ref: true, refs: s.setRef(p, true) });
        return send(res, 200, s.attach({ from: p }));
      }
      if (req.method === "GET" && url.pathname === "/api/agent/attach-file") {
        const f = s.attachPath(url.searchParams.get("name"));
        if (!f) return send(res, 404, { error: "파일이 없습니다." });
        const ext = path.extname(f).toLowerCase();
        const type = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" }[ext] ?? "application/octet-stream";
        res.writeHead(200, { "content-type": type, "content-length": statSync(f).size, "content-security-policy": "sandbox; default-src 'none'", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" });
        return createReadStream(f).pipe(res);
      }
      if (req.method === "POST" && url.pathname === "/api/agent/refs") {
        const { dir, on } = await body(req);
        // 휴대폰에서는 시스템 폴더·허브 데이터 폴더 같은 곳은 붙일 수 없습니다.
        if (remote && on === true && pcFolderBlocked(String(dir ?? ""))) return send(res, 403, { error: "휴대폰에서는 이 폴더를 참고 폴더로 붙일 수 없습니다." });
        return send(res, 200, { refs: s.setRef(dir, on === true) });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/stop") {
        await s.stop();
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/new") {
        s.reset();
        return send(res, 200, { ok: true });
      }
      // 대화 목록: 보기, 바꾸기, 이름 바꾸기, 지우기
      if (req.method === "GET" && url.pathname === "/api/agent/sessions") return send(res, 200, { sessions: s.listView() });
      if (req.method === "POST" && url.pathname === "/api/agent/switch") {
        const { id } = await body(req);
        s.switchTo(String(id ?? ""));
        return send(res, 200, { ok: true, sessions: s.listView() });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/rename") {
        const { id, title } = await body(req);
        s.rename(String(id ?? ""), title);
        return send(res, 200, { ok: true, sessions: s.listView() });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/delete") {
        const { id } = await body(req);
        s.remove(String(id ?? ""));
        return send(res, 200, { ok: true, sessions: s.listView() });
      }
      if (req.method === "POST" && url.pathname === "/api/agent/decide") {
        const { id, allow, remember } = await body(req);
        s.decide(String(id), allow === true, remember === true);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: "없는 주소입니다." });
    }

    // Windows 폴더 고르기 창 (취소하면 path: null)
    if (req.method === "POST" && url.pathname === "/api/pick-folder") {
      const { title, start } = await body(req);
      return send(res, 200, { path: await pickFolder({ title, start }) });
    }
    // PC 폴더 둘러보기 (휴대폰에서 참고 폴더를 고를 때). 폴더 이름만 보여 주고 파일 내용은 주지 않습니다.
    if (req.method === "GET" && url.pathname === "/api/fs/dirs") return send(res, 200, pcFolderList(url.searchParams.get("path") || ""));
    if (req.method === "GET" && url.pathname === "/api/presets") {
      const pick = (x) => ({ id: x.id, name: x.name, categories: x.categories ?? [] });
      return send(res, 200, { profiles: presets.profiles().map(pick), genres: presets.genres().map(pick), engines: presets.engines().map(pick) });
    }
    if (req.method === "GET" && url.pathname === "/api/projects") {
      const recent = projects.recent.map((dir) => {
        try {
          return { dir, name: openProject(dir).config.name };
        } catch {
          return { dir, name: null, missing: true };
        }
      });
      return send(res, 200, { root: projects.root, recent, current: projectView() });
    }
    if (req.method === "POST" && url.pathname === "/api/projects/root") {
      const { root } = await body(req);
      if (!root || !path.isAbsolute(root)) return send(res, 400, { error: "전체 경로를 넣어 주세요 (예: D:/Games)." });
      projects.root = root;
      writeJson(PROJECTS_FILE, projects);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/projects/create") {
      const b = await body(req);
      const made = createProject(presets, { ...b, root: b.root || projects.root });
      const gitOk = made.git ? await gitInit(made.dir) : null;
      rememberProject(made.dir);
      return send(res, 200, { ok: true, dir: made.dir, git: gitOk });
    }
    if (req.method === "POST" && url.pathname === "/api/projects/open") {
      const { dir } = await body(req);
      const p = openProject(dir);
      rememberProject(p.dir);
      return send(res, 200, { ok: true, dir: p.dir });
    }
    if (req.method === "POST" && url.pathname === "/api/projects/close") {
      projects.current = null;
      writeJson(PROJECTS_FILE, projects);
      return send(res, 200, { ok: true });
    }
    // 파일 탐색기: 폴더 한 단계, 파일 내용, git 상태 (프로젝트 폴더 안만)
    if (req.method === "GET" && url.pathname === "/api/project/dir") {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      return send(res, 200, { path: url.searchParams.get("path") ?? "", entries: listDir(projects.current, url.searchParams.get("path") ?? "") });
    }
    if (req.method === "GET" && url.pathname === "/api/project/git") {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      return send(res, 200, { status: await gitStatus(projects.current) });
    }
    // 글 파일 저장. 연 뒤에 다른 곳에서 바뀌었으면(mtime 다름) 409로 알리고, force일 때만 덮어씁니다.
    if (req.method === "PUT" && url.pathname === "/api/project/file") {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const { text, baseMtime, force } = await body(req, 3 * 1024 * 1024);
      if (typeof text !== "string") return send(res, 400, { error: "저장할 내용이 없습니다." });
      const r = saveTextFile(projects.current, url.searchParams.get("path") ?? "", text, { baseMtime, force: force === true });
      if (r.conflict) return send(res, 409, { error: "연 뒤에 다른 곳에서 이 파일이 바뀌었습니다.", mtime: r.mtime });
      return send(res, 200, { ok: true, mtime: r.mtime, size: r.size });
    }
    if (req.method === "GET" && url.pathname === "/api/project/file") {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const info = fileInfo(projects.current, url.searchParams.get("path") ?? "");
      if (url.searchParams.get("meta") === "1") return send(res, 200, { size: info.size, mtime: info.mtime, kind: info.kind });
      if (info.kind === "text" && info.size > 2 * 1024 * 1024) return send(res, 413, { error: "2MB가 넘는 글 파일은 여기서 열지 않습니다." });
      res.writeHead(200, { "content-type": info.type, "content-length": info.size, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
      createReadStream(info.abs).pipe(res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/project/import") {
      if (!projects.current) return send(res, 400, { error: "먼저 프로젝트를 열어 주세요." });
      const b = await body(req);
      const t = tools.get(b.tool);
      if (!t) return send(res, 404, { error: "그런 도구가 없습니다." });
      return send(res, 200, { ok: true, ...importOutput(projects.current, t.m, b) });
    }

    // 도구 직접 실행 (작업): 시작, 목록, 상태, 취소, 결과 파일
    const mj = url.pathname.match(/^\/api\/tools\/([a-z0-9-]+)\/(run|jobs)(?:\/(hub-[0-9]{14}-[0-9a-f]{4})(?:\/(cancel|file))?)?$/);
    if (mj) {
      const t = tools.get(mj[1]);
      if (!t) return send(res, 404, { error: "그런 도구가 없습니다." });
      if (mj[2] === "run" && !mj[3] && req.method === "POST") {
        const { tool, arguments: args = {}, paidApproved = false, confirmed = false } = await body(req);
        return send(res, 200, jobRunner.run(t, { tool: String(tool ?? ""), args, paidApproved, confirmed }));
      }
      if (mj[2] === "jobs" && !mj[3] && req.method === "GET") return send(res, 200, { jobs: jobRunner.list(t.m.id).slice(0, 20).map((j) => jobRunner.view(j, t.m)) });
      if (mj[2] === "jobs" && mj[3]) {
        const job = jobRunner.get(mj[3]);
        // 허브를 다시 켜면 작업 목록(메모리)은 비지만 결과 폴더는 남아 있으니, 지난 대화의 그림은 폴더에서 바로 내보냅니다.
        if (!job && mj[4] === "file" && req.method === "GET") return jobRunner.serveFile(res, { id: mj[3] }, t.m, url.searchParams.get("name"));
        if (!job || job.plugin !== t.m.id) return send(res, 404, { error: "그런 작업이 없습니다." });
        if (!mj[4] && req.method === "GET") return send(res, 200, jobRunner.view(job, t.m));
        if (mj[4] === "cancel" && req.method === "POST") {
          jobRunner.cancel(job.id);
          return send(res, 200, jobRunner.view(job, t.m));
        }
        if (mj[4] === "file" && req.method === "GET") return jobRunner.serveFile(res, job, t.m, url.searchParams.get("name"));
      }
      return send(res, 404, { error: "없는 주소입니다." });
    }

    const mt = url.pathname.match(/^\/api\/tools\/([a-z0-9-]+)\/(start|stop|install|restart|logs|settings|outputs|call)$/);
    if (mt) {
      const t = tools.get(mt[1]);
      if (!t) return send(res, 404, { error: "그런 도구가 없습니다." });
      const action = mt[2];
      if (action === "logs" && req.method === "GET") {
        const after = Number(url.searchParams.get("after") ?? 0);
        return send(res, 200, { logs: t.p.logs.filter((l) => l.seq > after) });
      }
      if (action === "outputs" && req.method === "GET") return send(res, 200, { outputs: listToolOutputs(t.m) });
      if (req.method !== "POST") return send(res, 405, { error: "POST만 받습니다." });
      if (action === "call") {
        // MCP 플러그인 도구 실행. 유료 도구는 승인 카드(설계 M3)가 생기기 전까지 여기서 부르지 않습니다.
        if (t.m.kind !== "mcp") return send(res, 400, { error: "MCP 플러그인이 아닙니다." });
        const { tool, arguments: args = {}, confirmed = false } = await body(req);
        if (!t.p.tools.some((x) => x.name === tool)) return send(res, 404, { error: `그런 도구가 없습니다: ${tool}` });
        if (t.m.actions[tool]?.paid) return send(res, 403, { error: "유료 도구는 승인 카드에서만 부릅니다 (아직 없음)." });
        // 외부 MCP 서버는 돈이 드는지, 무엇을 바꾸는지 허브가 모릅니다. 화면에서 한 번 더 확인받습니다.
        if (t.m.external && confirmed !== true) return send(res, 409, { error: "외부 프로그램의 도구라 비용과 영향을 알 수 없습니다. 확인 후 실행합니다.", needConfirm: true });
        const job = `hub-${new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${Math.random().toString(16).slice(2, 6)}`;
        const r = await t.p.call(tool, args, { meta: { "makerhub/job": job }, onProgress: (p) => t.p.log(`[${tool}] ${p.message ?? ""} ${p.progress}/${p.total ?? "?"}`, "hub") });
        return send(res, 200, { job, isError: Boolean(r.isError), result: r.structuredContent ?? null, text: r.content?.map((c) => c.text).join(" ") });
      }
      if (action === "start") t.p.start(); // 끝까지 기다리지 않고 상태로 알립니다.
      if (action === "install") t.p.install();
      if (action === "stop") await t.p.stop();
      if (action === "restart") {
        await t.p.stop();
        t.p.start();
      }
      if (action === "settings") {
        const { env } = await body(req);
        const allowed = new Set(t.m.env.map((e) => e.name));
        const cur = (settings.tools ??= {})[t.m.id] ??= { env: {} };
        for (const [k, v] of Object.entries(env ?? {})) {
          if (!allowed.has(k)) continue;
          if (v === null || v === "") delete cur.env[k];
          else cur.env[k] = String(v);
        }
        writeJson(SETTINGS_FILE, settings);
        return send(res, 200, { ok: true, restartNeeded: Boolean(t.p.child || t.p.adopted) });
      }
      return send(res, 200, toolView(t));
    }
    return send(res, 404, { error: "없는 주소입니다." });
  } catch (e) {
    // 응답을 이미 보내기 시작한 뒤의 오류는 허브가 꺼지지 않게 기록만 하고 끝냅니다.
    if (res.headersSent) {
      console.error(`요청 처리 중 오류 (${req.method} ${req.url?.split("?")[0]}): ${e.message}`);
      return res.end();
    }
    return send(res, 400, { error: e.message });
  }
}

const server = http.createServer((req, res) => handler(req, res, null));

// 휴대폰 연결 (Tailscale 주소에만 여는 두 번째 입구)
const remoteAccess = new RemoteAccess({
  settings: () => settings,
  saveSettings: () => writeJson(SETTINGS_FILE, settings),
  devicesFile: path.join(DATA, "remote-devices.json"),
  port: Number(process.env.MAKERHUB_REMOTE_PORT ?? 8775),
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("허브를 끕니다. 허브가 켠 도구도 같이 끕니다.");
  for (const { m, p } of tools.values()) {
    p.stopSync();
    delete pids[m.id];
  }
  writeJson(PIDS_FILE, pids);
  process.exit(0);
}
if (!EMBEDDED) for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(sig, shutdown);

// 데스크톱 앱(Tauri)이 실행했을 때: 앱이 표준 입력을 닫으면(창을 닫거나 앱이 죽으면) 도구를 정리하고 끝납니다.
// 플러그인과 같은 방식이라, 앱이 갑자기 죽어도 허브와 도구가 남지 않습니다.
const PARENT_PIPE = process.env.MAKERHUB_PARENT_PIPE === "1";
if (PARENT_PIPE) {
  let leaving = false;
  const leave = async () => {
    if (leaving) return;
    leaving = true;
    console.log("앱이 닫혀서 허브를 끕니다.");
    await shutdownHub().catch(() => {});
    process.exit(0);
  };
  process.stdin.on("end", leave);
  process.stdin.on("close", leave);
  process.stdin.on("error", leave);
  process.stdin.resume();
}

// Electron이 창을 닫을 때 부릅니다. MCP 플러그인은 표준 입력을 닫아 스스로 끝나게 하고, 웹 도구는 트리째 끕니다.
export async function shutdownHub() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.all([...agentSessions.values()].map((s) => s.stop().catch(() => {})));
  await Promise.all([...termSessions.values()].map((s) => s.kill().catch(() => {})));
  for (const s of ptySessions.values()) s.kill();
  await Promise.all(
    [...tools.values()].map(async ({ m, p }) => {
      try {
        if (p.state !== "external" && (p.child || p.pid)) await Promise.race([p.stop(), new Promise((r) => setTimeout(r, 8000))]);
      } catch {}
      p.stopSync();
      delete pids[m.id];
    }),
  );
  writeJson(PIDS_FILE, pids);
  await remoteAccess.stop().catch(() => {});
  await new Promise((r) => server.close(() => r()));
}

loadTools();
// 허브가 갑자기 꺼졌다면 그때 켠 도구가 남아 있을 수 있습니다. 응답하면 다시 맡습니다.
for (const [id, pid] of Object.entries(pids)) {
  const t = tools.get(id);
  if (!t) continue;
  t.p.adopt(pid).then((ok) => {
    if (!ok) t.p.onPid(null);
  });
}

export const ready = new Promise((resolve, reject) => {
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") console.error(`${PORT}번 포트를 이미 쓰고 있습니다. 허브가 벌써 켜져 있는지 확인해 주세요.`);
    else console.error(e);
    if (EMBEDDED) reject(e);
    else process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    PORT = server.address().port;
    console.log(`MakerHub: http://${HOST}:${PORT}/  (도구 ${tools.size}개${loadErrors.length ? `, 읽기 실패 ${loadErrors.length}개` : ""})`);
    for (const e of loadErrors) console.log(`  - ${e.dir}: ${e.error}`);
    if (PARENT_PIPE) console.log(`MAKERHUB_READY http://${HOST}:${PORT}/`); // 앱이 이 줄을 기다립니다
    resolve({ port: PORT, url: `http://${HOST}:${PORT}/` });
    // 휴대폰 연결을 켜 둔 채 껐다면 다시 엽니다 (Tailscale이 꺼져 있으면 이유만 남김).
    if (remoteAccess.conf.enabled)
      remoteAccess
        .start(handler)
        .then(() => console.log(`휴대폰 연결: http://${remoteAccess.bind.ip}:${remoteAccess.bind.port}/m/`))
        .catch((e) => {
          remoteAccess.error = e.message;
          console.log(`휴대폰 연결을 열지 못했습니다: ${e.message}`);
        });
  });
});
