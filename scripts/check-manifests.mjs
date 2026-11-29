// 등록된 도구 폴더(또는 인자로 준 폴더)의 플러그인 설명 파일(makerhub-plugin.json)을 읽어 봅니다.
// 사용: npm run check   /   node scripts/check-manifests.mjs D:/Cursor/SpriteGen
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest } from "../server/manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let dirs = process.argv.slice(2);
if (!dirs.length) {
  const f = path.join(ROOT, "config", existsSync(path.join(ROOT, "config", "tools.local.json")) ? "tools.local.json" : "tools.example.json");
  dirs = JSON.parse(readFileSync(f, "utf8")).tools ?? [];
}

let bad = 0;
const ports = new Map();
for (const dir of dirs) {
  try {
    const m = loadManifest(path.resolve(ROOT, dir));
    for (const p of m.ports) {
      if (ports.has(p)) {
        console.log(`주의  ${m.id}: ${p}번 포트를 ${ports.get(p)}도 씁니다. 둘을 같이 켤 수 없습니다.`);
      } else ports.set(p, m.id);
    }
    const paid = m.kind === "mcp" ? Object.values(m.actions).filter((a) => a.paid).length : m.paid.length;
    const how = m.kind === "mcp" ? "MCP 플러그인" : `웹 도구, 포트 ${m.ports.join(",")}`;
    console.log(`통과  ${m.id} (${dir}) ${how}, 유료 단계 ${paid}개`);
  } catch (e) {
    bad++;
    console.log(`실패  ${dir}: ${e.message}`);
  }
}
process.exit(bad ? 1 : 0);
