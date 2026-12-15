// 프로젝트 폴더 만들기, 열기, 도구 결과를 에셋으로 가져오기.
// 파일이 원본이고, 이 모듈은 폴더를 읽고 쓰기만 합니다. 형식은 docs/design.md 5장.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, copyFileSync, renameSync } from "node:fs";
import path from "node:path";
import { findManifest } from "./manifest.mjs";
import { execFile } from "node:child_process";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function createPresets(presetDir) {
  const read = (rel) => JSON.parse(readFileSync(path.join(presetDir, rel), "utf8"));
  const list = (sub) =>
    readdirSync(path.join(presetDir, sub))
      .filter((f) => f.endsWith(".json"))
      .map((f) => read(path.join(sub, f)))
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99)); // "정하지 않음"(order 0)이 먼저
  const template = (name) => readFileSync(path.join(presetDir, "templates", name), "utf8");
  return {
    common: () => read("common.json"),
    profiles: () => list("profiles"),
    genres: () => list("genres"),
    engines: () => list("engines"),
    template,
  };
}

function fill(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
}

function mergeChecklist(parts) {
  // 같은 이름의 구역끼리 합치고, 구역 번호 순서대로 둡니다.
  const sections = new Map();
  for (const part of parts)
    for (const s of part ?? []) {
      if (!sections.has(s.section)) sections.set(s.section, []);
      sections.get(s.section).push(...s.items);
    }
  const names = [...sections.keys()].sort((a, b) => a.localeCompare(b, "ko", { numeric: true }));
  return names.map((n) => ({ section: n, items: sections.get(n) }));
}

function checklistMarkdown(name, sections) {
  const lines = [
    `# ${name} 체크리스트`,
    "",
    "체크할 때는 근거(에셋, 커밋, 기록)를 항목 끝에 적습니다. 괄호 안은 누가 확인하는지입니다.",
    "",
  ];
  for (const s of sections) {
    lines.push(`## ${s.section}`, "");
    for (const it of s.items) lines.push(`- [ ] ${it.text} (${it.by})`);
    lines.push("");
  }
  return lines.join("\n");
}

function writeNew(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text.endsWith("\n") ? text : text + "\n", { flag: "wx" }); // 있으면 실패
}

export function createProject(presets, opts) {
  const { name, slug, root, profile, genre = "none", engine = "none", oneLine = "", git = true } = opts;
  if (!name?.trim()) throw new Error("프로젝트 이름을 넣어 주세요.");
  if (!SLUG_RE.test(slug ?? "")) throw new Error("폴더 이름은 영문 소문자, 숫자, -만 씁니다.");
  if (!root) throw new Error("만들 위치가 없습니다.");
  const prof = presets.profiles().find((p) => p.id === profile);
  const gen = presets.genres().find((g) => g.id === genre);
  const eng = presets.engines().find((e) => e.id === engine);
  if (!prof) throw new Error("아트·기술 프로필을 골라 주세요.");
  if (!gen || !eng) throw new Error("장르나 엔진 값이 이상합니다.");

  const dir = path.resolve(root, slug);
  if (existsSync(dir)) throw new Error(`이미 있는 폴더입니다: ${dir}. 덮어쓰지 않습니다.`);
  const common = presets.common();
  const categories = [...new Set([...prof.categories, ...gen.categories])];
  const date = new Date().toISOString().slice(0, 10);
  const vars = {
    name: name.trim(),
    oneLine: oneLine.trim() || "(한 문장으로 이 게임을 소개합니다)",
    profile: prof.name,
    genre: gen.name,
    engine: eng.name,
    date,
    categories: categories.map((c) => `\`${c}\``).join(", "),
  };

  mkdirSync(dir, { recursive: true });
  for (const f of [...common.folders, ...eng.folders, ...categories.map((c) => `assets/${c}`)])
    mkdirSync(path.join(dir, f), { recursive: true });
  for (const d of [...common.docs, ...gen.docs]) writeNew(path.join(dir, d.path), fill(presets.template(d.template), vars));
  writeNew(path.join(dir, "checklist.md"), checklistMarkdown(vars.name, mergeChecklist([common.checklist, prof.checklist, gen.checklist, eng.checklist])));
  writeNew(path.join(dir, ".gitignore"), common.gitignore.join("\n"));
  // 빈 폴더도 git이 기억하도록 표시 파일을 둡니다.
  for (const f of ["bible/refs", "inbox", ...eng.folders, ...categories.map((c) => `assets/${c}`)])
    writeNew(path.join(dir, f, ".gitkeep"), "");
  const config = {
    makerhub: 1,
    name: vars.name,
    profile: prof.id,
    genre: gen.id,
    engine: eng.id,
    categories,
    created: date,
  };
  writeNew(path.join(dir, "makerhub.json"), JSON.stringify(config, null, 2));
  return { dir, config, git };
}

export function gitInit(dir) {
  return new Promise((resolve) =>
    execFile("git", ["init", "-q", "-b", "main"], { cwd: dir, windowsHide: true }, (err) => resolve(!err)),
  );
}

export function openProject(dir) {
  const file = path.join(dir, "makerhub.json");
  if (existsSync(file)) return { dir: path.resolve(dir), config: JSON.parse(readFileSync(file, "utf8")) };
  // 플러그인 폴더도 작업 폴더로 엽니다 (탐색기·편집기·터미널·에이전트로 플러그인을 만들기 위해).
  const man = findManifest(dir);
  if (man) {
    let raw = {};
    try {
      raw = JSON.parse(readFileSync(man, "utf8"));
    } catch {}
    return { dir: path.resolve(dir), config: { name: raw.name || path.basename(dir), kind: "plugin", pluginId: raw.id ?? null, categories: [] } };
  }
  // 그 밖의 폴더는 그대로 작업 폴더로 엽니다 (Cursor처럼). 폴더에 설정 파일을 만들지 않습니다.
  if (!path.isAbsolute(String(dir ?? ""))) throw new Error("폴더 전체 경로가 필요합니다.");
  const abs = path.resolve(String(dir));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`폴더가 없습니다: ${abs}`);
  if (path.dirname(abs) === abs) throw new Error("드라이브 맨 위(예: D:\\)는 열 수 없습니다. 작업할 폴더를 골라 주세요.");
  return { dir: abs, config: { name: path.basename(abs), kind: "folder", categories: [] } };
}

// 화면에 보여 줄 폴더 구조 (숨김 폴더와 .gitkeep 제외, 깊이 제한)
export function tree(dir, depth = 4) {
  const walk = (abs, rel, d) => {
    const entries = readdirSync(abs, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") || e.name === ".gitignore")
      .filter((e) => e.name !== ".gitkeep" && e.name !== ".gitignore")
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "ko"));
    return entries.map((e) => {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return { name: e.name, path: r, dir: true, children: d > 0 ? walk(path.join(abs, e.name), r, d - 1) : [] };
      return { name: e.name, path: r, size: statSync(path.join(abs, e.name)).size };
    });
  };
  return walk(dir, "", depth);
}

export function listAssets(dir) {
  const out = [];
  const base = path.join(dir, "assets");
  if (!existsSync(base)) return out;
  for (const cat of readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()))
    for (const a of readdirSync(path.join(base, cat.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const f = path.join(base, cat.name, a.name, "asset.json");
      if (!existsSync(f)) continue;
      try {
        out.push(JSON.parse(readFileSync(f, "utf8")));
      } catch {} // MakerHub 프로젝트가 아닌 폴더의 다른 asset.json은 건너뜁니다
    }
  return out;
}

// ---------- 도구 결과 가져오기 ----------

// 아주 작은 glob: "sprites/*", "*.glb", "generated.mp4" 정도만 씁니다.
function globToRe(g) {
  const esc = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${esc}$`, "i");
}

function filesIn(abs, rel = "", depth = 2) {
  const out = [];
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (depth > 0) out.push(...filesIn(path.join(abs, e.name), r, depth - 1));
    } else out.push({ path: r, size: statSync(path.join(abs, e.name)).size });
  }
  return out;
}

function readResultJson(jobDir) {
  const f = path.join(jobDir, "result.json");
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

// 도구의 결과 폴더 안 작업 폴더 목록 (최근 것 먼저). 각 작업의 파일과 기본 선택을 붙입니다.
export function listToolOutputs(manifest, limit = 15) {
  const out = manifest.files.outputDir;
  if (!out || !existsSync(out)) return [];
  const exts = manifest.files.outputs.map((x) => x.toLowerCase());
  const pick = (manifest.files.import ?? []).map(globToRe);
  return readdirSync(out, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, mtime: statSync(path.join(out, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((job) => {
      // 약속을 지키는 플러그인은 result.json의 files가 기본 선택입니다.
      const res = readResultJson(path.join(out, job.name));
      const fromResult = res && Array.isArray(res.files) ? new Set(res.files) : null;
      const files = filesIn(path.join(out, job.name))
        .filter((f) => f.path !== "result.json")
        .filter((f) => fromResult?.has(f.path) || !exts.length || exts.includes(path.extname(f.path).slice(1).toLowerCase()) || pick.some((re) => re.test(f.path)))
        .map((f) => ({ ...f, selected: fromResult ? fromResult.has(f.path) : pick.length ? pick.some((re) => re.test(f.path)) : true }));
      return { job: job.name, modified: new Date(job.mtime).toISOString(), status: res?.status ?? null, tool: res?.tool ?? null, files };
    })
    .filter((j) => j.files.length);
}

export function importOutput(projectDir, manifest, opts) {
  const { job, files, category, assetId, title, forDocs = [] } = opts;
  const proj = openProject(projectDir);
  if (!proj.config.categories.includes(category)) throw new Error(`이 프로젝트에 없는 분류입니다: ${category}`);
  if (!SLUG_RE.test(assetId ?? "")) throw new Error("에셋 이름은 영문 소문자, 숫자, -만 씁니다.");
  if (!Array.isArray(files) || !files.length) throw new Error("가져올 파일을 하나 이상 골라 주세요.");
  const srcRoot = path.resolve(manifest.files.outputDir, job);
  if (!srcRoot.startsWith(path.resolve(manifest.files.outputDir) + path.sep)) throw new Error("작업 폴더 경로가 이상합니다.");

  const assetDir = path.join(proj.dir, "assets", category, assetId);
  const metaFile = path.join(assetDir, "asset.json");
  const meta = existsSync(metaFile)
    ? JSON.parse(readFileSync(metaFile, "utf8"))
    : { id: assetId, title: title || assetId, category, status: "review", for: forDocs, versions: [] };
  // 모든 파일을 먼저 확인하고, 하나라도 이상하면 아무것도 만들지 않습니다.
  for (const rel of files) {
    const src = path.resolve(srcRoot, rel);
    if (!src.startsWith(srcRoot + path.sep) || !existsSync(src) || !statSync(src).isFile()) throw new Error(`파일이 없습니다: ${rel}`);
  }
  // 버전 번호는 기록과 실제 폴더 중 큰 쪽 다음으로 (기록 밖에 남은 폴더를 덮어쓰지 않게)
  const onDisk = existsSync(assetDir)
    ? readdirSync(assetDir).map((n) => Number(n.match(/^v(\d+)$/)?.[1] ?? 0))
    : [];
  const v = Math.max(meta.versions.at(-1)?.v ?? 0, ...onDisk, 0) + 1;
  const vDir = path.join(assetDir, `v${v}`);
  mkdirSync(vDir, { recursive: true });

  const copied = [];
  for (const rel of files) {
    const src = path.resolve(srcRoot, rel);
    const dst = path.join(vDir, rel);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(src, dst); // 원본은 옮기거나 지우지 않습니다.
    copied.push(`v${v}/${rel.replace(/\\/g, "/")}`);
  }
  const res = readResultJson(srcRoot);
  meta.versions.push({
    v,
    files: copied,
    tool: manifest.id,
    action: res?.tool ?? null,
    arguments: res?.arguments ?? null,
    model: res?.model ?? null,
    requestId: res?.requestId ?? null,
    source: path.join(manifest.files.outputDir, job),
    importedAt: new Date().toISOString(),
    cost: { estimated: null, actual: res?.cost?.actual ?? null, currency: res?.cost?.currency ?? null },
  });
  meta.status = "review";
  if (title) meta.title = title;
  for (const d of forDocs) if (!meta.for.includes(d)) meta.for.push(d);
  writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return { assetDir, version: v, files: copied };
}

// ---------- 파일 탐색기 (커서처럼 프로젝트 폴더 보기) ----------

const HIDDEN_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);

// 프로젝트 폴더 밖으로 나가는 경로를 막습니다. rel은 "/"로 나눈 상대 경로.
export function safePath(projectDir, rel = "") {
  const root = path.resolve(projectDir);
  const abs = path.resolve(root, String(rel).replaceAll("\\", "/").replace(/^\/+/, ""));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("프로젝트 폴더 밖은 볼 수 없습니다.");
  return abs;
}

// 한 단계만 읽습니다 (폴더를 펼칠 때마다 부름). 폴더 먼저, 이름순.
export function listDir(projectDir, rel = "") {
  const abs = safePath(projectDir, rel);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`폴더가 아닙니다: ${rel || "."}`);
  return readdirSync(abs, { withFileTypes: true })
    .filter((e) => !(e.isDirectory() && HIDDEN_DIRS.has(e.name)))
    .map((e) => {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return { name: e.name, path: r, dir: true, muted: e.name.startsWith(".") };
      const st = statSync(path.join(abs, e.name));
      return { name: e.name, path: r, size: st.size, mtime: st.mtimeMs, muted: e.name === ".gitkeep" || e.name.startsWith(".") };
    })
    .sort((a, b) => Number(Boolean(b.dir)) - Number(Boolean(a.dir)) || a.name.localeCompare(b.name, "ko", { numeric: true }));
}

// 답에 `v1/a.glb`처럼 경로 끝부분만 나왔을 때 프로젝트에서 그 끝으로 끝나는 파일을 찾습니다 (짧은 경로 먼저, 20개까지).
// node_modules·.git 같은 숨긴 폴더는 건너뛰고, 너무 큰 프로젝트에서 오래 걸리지 않게 2만 개까지만 봅니다.
export function findBySuffix(projectDir, tail) {
  const want = String(tail).replaceAll("\\", "/").replace(/^\.?\/+/, "").toLowerCase();
  if (!want || want.split("/").includes("..")) return [];
  const root = path.resolve(projectDir);
  const out = [];
  const stack = [""];
  let seen = 0;
  while (stack.length && seen < 20000 && out.length < 20) {
    const rel = stack.pop();
    let list;
    try {
      list = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of list) {
      seen++;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!HIDDEN_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push(r);
      } else if (r.toLowerCase() === want || r.toLowerCase().endsWith("/" + want)) out.push(r);
    }
  }
  return out.sort((a, b) => a.length - b.length);
}

const FILE_TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".fbx": "application/octet-stream", ".obj": "text/plain; charset=utf-8",
};
const TEXT_EXT = new Set([".md", ".txt", ".json", ".jsonl", ".yaml", ".yml", ".toml", ".csv", ".gitignore", ".js", ".mjs", ".ts", ".tsx", ".py", ".gd", ".cs", ".cpp", ".h", ".ini", ".cfg", ".xml", ".html", ".css", ".tscn", ".tres", ".uproject"]);

export function fileKind(name) {
  const ext = path.extname(name).toLowerCase() || (name.startsWith(".") ? name.toLowerCase() : "");
  const type = FILE_TYPES[ext];
  if (type?.startsWith("image/")) return "image";
  if (type?.startsWith("video/")) return "video";
  if (type?.startsWith("audio/")) return "audio";
  if ([".glb", ".gltf", ".fbx", ".obj"].includes(ext)) return "model";
  if (TEXT_EXT.has(ext) || !ext) return "text";
  return "binary";
}

export function fileInfo(projectDir, rel) {
  const abs = safePath(projectDir, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`파일이 없습니다: ${rel}`);
  const st = statSync(abs);
  const ext = path.extname(abs).toLowerCase();
  return { abs, size: st.size, mtime: st.mtimeMs, kind: fileKind(path.basename(abs)), type: FILE_TYPES[ext] ?? (fileKind(path.basename(abs)) === "text" ? "text/plain; charset=utf-8" : "application/octet-stream") };
}

// git status --porcelain → { "상대 경로": "M" | "A" | "U"(새 파일) | "D" }
export function gitStatus(projectDir) {
  return new Promise((resolve) =>
    execFile("git", ["status", "--porcelain", "-uall", "-z"], { cwd: projectDir, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve(null); // git 레포가 아님
      const map = {};
      for (const rec of String(out).split("\0")) {
        if (rec.length < 4) continue;
        const code = rec.slice(0, 2);
        const file = rec.slice(3);
        map[file] = code === "??" ? "U" : code.includes("D") ? "D" : code.includes("A") ? "A" : "M";
      }
      resolve(map);
    }),
  );
}

// 글 파일 저장 (이미 있는 파일만). 원래 줄바꿈(CRLF/LF)과 BOM을 지키고, 임시 파일에 쓴 뒤 바꿔 끼웁니다.
export function saveTextFile(projectDir, rel, text, { baseMtime, force = false } = {}) {
  const info = fileInfo(projectDir, rel);
  if (info.kind !== "text") throw new Error("글 파일만 고칠 수 있습니다.");
  if (!force && typeof baseMtime === "number" && Math.abs(info.mtime - baseMtime) > 1) return { conflict: true, mtime: info.mtime };
  const old = readFileSync(info.abs);
  const bom = old[0] === 0xef && old[1] === 0xbb && old[2] === 0xbf;
  const crlf = old.includes("\r\n");
  let out = text.replace(/\r\n/g, "\n");
  if (crlf) out = out.replace(/\n/g, "\r\n");
  const buf = Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(out, "utf8")]);
  if (buf.length > 2 * 1024 * 1024) throw new Error("2MB가 넘는 글 파일은 여기서 저장하지 않습니다.");
  const tmp = `${info.abs}.makerhub-tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, info.abs);
  const st = statSync(info.abs);
  return { mtime: st.mtimeMs, size: st.size };
}
