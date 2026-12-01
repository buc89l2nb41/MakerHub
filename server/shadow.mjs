// Cursor Agent용 "그림자 폴더": Cursor는 승인 훅이 없어서 프로젝트 복사본에서 일하게 하고,
// 끝나면 바뀐 파일을 하나씩 승인받아 승인한 것만 진짜 프로젝트에 옮깁니다. 거절한 것은 복사본에서 되돌립니다.
import { existsSync, mkdirSync, readdirSync, statSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SKIP_DIRS = new Set([".git", "node_modules", ".makerhub", ".venv", "__pycache__", ".godot", ".import"]);
const MAX_FILES = 20000; // 이보다 파일이 많은 폴더는 복사하지 않습니다 (Cursor 작업용 복사본이 너무 커지지 않게)
const MAX_TOTAL = 3 * 1024 * 1024 * 1024;
const MAX_FILE = 30 * 1024 * 1024; // 이보다 큰 파일은 복사하지 않습니다 (Cursor가 고칠 일이 없는 큰 그림·영상)
// 허브가 복사본에만 넣는 파일 (Cursor 규칙). 변경 목록에서 뺍니다.
export const MANAGED = new Set([".cursor/rules/makerhub.mdc", ".cursor/cli.json", ".cursor/hooks.json", ".cursor/makerhub-deny.mjs", ".cursor/mcp.json"]);

const rel = (root, abs) => path.relative(root, abs).split(path.sep).join("/");

// 글 안의 경로 바꾸기: [[복사본 폴더, 실제 폴더], ...].
// D:\a\b, D:\\a\\b(코드 안 문자열), D:/a/b 세 가지 모양을 모두 바꿉니다.
export function swapPaths(text, pairs) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const [from, to] of pairs ?? []) {
    if (!from || !to) continue;
    const f = path.resolve(from);
    const t = path.resolve(to);
    for (const [a, b] of [
      [f.replace(/\\/g, "\\\\"), t.replace(/\\/g, "\\\\")],
      [f, t],
      [f.replace(/\\/g, "/"), t.replace(/\\/g, "/")],
    ]) {
      const re = new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      out = out.replace(re, () => b);
    }
  }
  return out;
}

function walk(root, onFile) {
  const go = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) go(abs);
      } else if (e.isFile()) onFile(rel(root, abs), abs);
    }
  };
  go(root);
}

const sig = (st) => `${st.size}:${Math.round(st.mtimeMs)}`;

export class Shadow {
  constructor(projectDir, shadowDir, rules) {
    this.project = path.resolve(projectDir);
    this.dir = path.resolve(shadowDir);
    this.rules = rules; // { "경로": "내용" } 복사본에만 쓰는 파일
    this.base = new Map(); // rel → { shadow: 서명, project: 서명 } 동기화 직후 상태
  }

  // 프로젝트 → 복사본. 바뀐 파일만 복사하고, 프로젝트에 없는 파일은 지웁니다.
  sync() {
    mkdirSync(this.dir, { recursive: true });
    // Cursor는 git 저장소의 맨 위 폴더에서 .cursor/(mcp.json·cli.json·rules)를 찾습니다.
    // 복사본이 다른 저장소(예: MakerHub 폴더) 안에 있으면 그 저장소의 .cursor를 보게 되므로, 복사본을 따로 된 저장소로 만듭니다.
    if (!existsSync(path.join(this.dir, ".git"))) {
      try {
        execFileSync("git", ["init", "-q"], { cwd: this.dir, windowsHide: true, timeout: 15000, stdio: "ignore" });
      } catch {
        mkdirSync(path.join(this.dir, ".git"), { recursive: true }); // git이 없으면 빈 표시 폴더만
      }
    }
    const seen = new Set();
    const next = new Map();
    let total = 0;
    walk(this.project, (r, abs) => {
      const st = statSync(abs);
      if (st.size > MAX_FILE) return;
      total += st.size;
      if (seen.size >= MAX_FILES || total > MAX_TOTAL)
        throw new Error(`폴더가 너무 커서 Cursor 작업용 복사본을 만들지 않습니다 (파일 ${MAX_FILES.toLocaleString()}개 또는 3GB까지). 더 작은 폴더를 열거나 Claude Code를 써 주세요.`);
      seen.add(r);
      const dst = path.join(this.dir, r);
      const prev = this.base.get(r);
      let dstSt = existsSync(dst) ? statSync(dst) : null;
      if (!prev || prev.project !== sig(st) || !dstSt || prev.shadow !== sig(dstSt)) {
        mkdirSync(path.dirname(dst), { recursive: true });
        copyFileSync(abs, dst);
        dstSt = statSync(dst);
      }
      next.set(r, { shadow: sig(dstSt), project: sig(st) });
    });
    walk(this.dir, (r, abs) => {
      if (!seen.has(r) && !MANAGED.has(r)) rmSync(abs, { force: true });
    });
    for (const [r, text] of Object.entries(this.rules ?? {})) {
      const f = path.join(this.dir, r);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, text);
    }
    this.base = next;
  }

  // 복사본에서 바뀐 파일 목록: [{ rel, op: "add" | "edit" | "delete" }]
  // pairs를 주면, 바뀐 글 파일 안에 적힌 복사본 경로를 실제 폴더 경로로 먼저 바꿉니다.
  changes(pairs = []) {
    const out = [];
    const seen = new Set();
    walk(this.dir, (r, abs) => {
      if (MANAGED.has(r)) return;
      seen.add(r);
      const b = this.base.get(r);
      if (b && b.shadow === sig(statSync(abs))) return;
      if (pairs.length) this.fixPaths(abs, pairs);
      if (!b) return out.push({ rel: r, op: "add" });
      // 시각만 바뀌고 내용이 같으면 변경이 아닙니다.
      const p = path.join(this.project, r);
      if (existsSync(p) && readFileSync(p).equals(readFileSync(abs))) return;
      out.push({ rel: r, op: "edit" });
    });
    for (const r of this.base.keys()) if (!seen.has(r)) out.push({ rel: r, op: "delete" });
    return out.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  fixPaths(abs, pairs) {
    try {
      const buf = readFileSync(abs);
      if (buf.length > 4 * 1024 * 1024 || buf.includes(0)) return;
      const s = buf.toString("utf8");
      const t = swapPaths(s, pairs);
      if (t !== s) writeFileSync(abs, t);
    } catch {}
  }

  // 승인 카드에 보여 줄 내용
  preview(c) {
    const p = path.join(this.project, c.rel);
    const s = path.join(this.dir, c.rel);
    const text = (f) => {
      if (!existsSync(f)) return "";
      const buf = readFileSync(f);
      if (buf.length > 1024 * 1024 || buf.includes(0)) return null;
      return buf.toString("utf8");
    };
    const before = c.op === "add" ? "" : text(p);
    const after = c.op === "delete" ? "" : text(s);
    if (before === null || after === null) {
      const size = existsSync(s) ? statSync(s).size : 0;
      return { binary: true, note: c.op === "delete" ? "파일을 지웁니다." : `글이 아닌 파일입니다 (${Math.round(size / 1024)}KB).` };
    }
    if (c.op !== "edit") return { content: c.op === "add" ? after : before };
    // 같은 앞뒤 줄을 잘라 바뀐 부분만 보여 줍니다 (앞뒤로 2줄씩 남김).
    const a = before.split("\n");
    const b = after.split("\n");
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0;
    while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const from = Math.max(0, i - 2);
    return { old_string: a.slice(from, a.length - Math.max(0, j - 2)).join("\n"), new_string: b.slice(from, b.length - Math.max(0, j - 2)).join("\n") };
  }

  // 승인: 복사본의 결과를 프로젝트로 옮깁니다. 그 사이 프로젝트 쪽 파일이 바뀌었으면 옮기지 않습니다.
  apply(c) {
    const p = path.join(this.project, c.rel);
    const s = path.join(this.dir, c.rel);
    const b = this.base.get(c.rel);
    const now = existsSync(p) ? sig(statSync(p)) : null;
    if ((b?.project ?? null) !== now) throw new Error(`${c.rel}: Cursor가 일하는 동안 프로젝트 쪽 파일이 바뀌어서 적용하지 않았습니다.`);
    if (c.op === "delete") {
      rmSync(p, { force: true });
      this.base.delete(c.rel);
      return;
    }
    mkdirSync(path.dirname(p), { recursive: true });
    copyFileSync(s, p);
    this.base.set(c.rel, { shadow: sig(statSync(s)), project: sig(statSync(p)) });
  }

  // 거절: 복사본을 프로젝트 상태로 되돌립니다.
  revert(c) {
    const p = path.join(this.project, c.rel);
    const s = path.join(this.dir, c.rel);
    if (existsSync(p)) {
      mkdirSync(path.dirname(s), { recursive: true });
      copyFileSync(p, s);
      this.base.set(c.rel, { shadow: sig(statSync(s)), project: sig(statSync(p)) });
    } else {
      rmSync(s, { force: true });
      this.base.delete(c.rel);
    }
  }
}
