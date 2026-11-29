// 플러그인 설명 파일(makerhub-plugin.json, 예전 이름 tool.json) 읽기와 검사. 형식 설명은 docs/manifest.md에 있습니다.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

export const MANIFEST_FILE = "makerhub-plugin.json";
export const LEGACY_MANIFEST_FILE = "tool.json"; // 예전 이름. 계속 읽습니다.

// 폴더의 플러그인 설명 파일 경로. 없으면 null.
export function findManifest(dir) {
  for (const name of [MANIFEST_FILE, LEGACY_MANIFEST_FILE]) {
    const f = path.join(path.resolve(dir), name);
    if (existsSync(f)) return f;
  }
  return null;
}
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ENV_RE = /^[A-Z_][A-Z0-9_]*$/;

function asList(v) {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

export function loadManifest(dir) {
  const root = path.resolve(dir);
  const file = findManifest(root);
  if (!file) throw new Error(`MakerHub 플러그인 폴더가 아닙니다 (${MANIFEST_FILE} 없음): ${root}`);
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} JSON을 읽지 못했습니다: ${e.message}`);
  }
  const errors = [];
  if (raw.manifestVersion !== 1) errors.push("manifestVersion은 1이어야 합니다.");
  if (!ID_RE.test(raw.id ?? "")) errors.push("id는 영문 소문자, 숫자, -만 씁니다 (40자 안).");
  if (!raw.name) errors.push("name이 없습니다.");
  // kind "mcp": stdio MCP 플러그인 (docs/plugin-contract.md). kind "web": 자기 포트로 웹 화면을 여는 도구.
  // kind "app": 켜고 끄기만 하는 PC 프로그램(.exe 등). 주로 [외부 프로그램 붙이기]로 만듭니다.
  const kind = raw.app?.path ? "app" : raw.mcp?.command ? "mcp" : "web";
  const ports = asList(raw.ports).map(Number);
  const health = asList(raw.health);
  if (kind === "web") {
    if (!raw.run?.command) errors.push("run.command(웹 도구) 또는 mcp.command(MCP 플러그인)가 없습니다.");
    if (!ports.length || ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535))
      errors.push("ports에 포트 번호를 하나 이상 넣습니다.");
    if (!health.length) errors.push("health 주소가 없습니다.");
  }
  const actions = raw.actions ?? {};
  if (typeof actions !== "object" || Array.isArray(actions)) errors.push("actions는 { 도구 이름: {...} } 모양이어야 합니다.");
  for (const [name, a] of Object.entries(actions)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) errors.push(`actions 이름이 이상합니다: ${name}`);
    if (a?.paid && a?.test) errors.push(`유료 도구(${name})에는 test를 넣지 않습니다.`);
  }
  for (const u of [typeof raw.ui === "string" ? raw.ui : null, ...health]) {
    if (u && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+\//.test(u))
      errors.push(`주소는 로컬 http만 씁니다: ${u}`);
  }
  const env = asList(raw.env).map((e) => (typeof e === "string" ? { name: e } : e));
  for (const e of env) if (!ENV_RE.test(e.name ?? "")) errors.push(`env 이름이 이상합니다: ${e.name}`);
  if (errors.length) throw new Error(`${file}: ${errors.join(" ")}`);

  return {
    dir: root,
    kind,
    id: raw.id,
    name: raw.name,
    summary: raw.summary ?? "",
    requires: raw.requires ?? {},
    install: raw.install
      ? { check: asList(raw.install.check), command: raw.install.command ?? null }
      : { check: [], command: null },
    external: Boolean(raw.external), // 허브가 대신 적어 둔 설명 파일 (프로그램 폴더 밖)
    file,
    run:
      kind === "app"
        ? {
            command: path.resolve(root, raw.app.path),
            args: asList(raw.app.args).map(String),
            cwd: path.resolve(root, raw.app.cwd ?? path.dirname(path.resolve(root, raw.app.path))),
            env: {},
          }
        : kind === "web"
          ? { command: raw.run.command, cwd: path.resolve(root, raw.run.cwd ?? "."), env: raw.run.env ?? {} }
          : { command: raw.mcp.command, cwd: path.resolve(root, raw.mcp.cwd ?? "."), env: raw.mcp.env ?? {} },
    ports,
    ui: typeof raw.ui === "string" ? raw.ui : null,
    uiDir: raw.ui?.dir ? path.resolve(root, raw.ui.dir) : null,
    health,
    startTimeoutSec: Number(raw.startTimeoutSec ?? 90),
    env: env.map((e) => ({
      name: e.name,
      label: e.label ?? e.name,
      required: Boolean(e.required),
      secret: e.secret !== false,
      note: e.note ?? "",
    })),
    paid: asList(raw.paid).map((p) => ({
      method: (p.method ?? "POST").toUpperCase(),
      path: p.path,
      note: p.note ?? "",
    })),
    files: {
      inputs: asList(raw.files?.inputs),
      outputs: asList(raw.files?.outputs),
      outputDir: raw.files?.outputDir ? path.resolve(root, raw.files.outputDir) : null,
      import: asList(raw.files?.import),
    },
    mcp: raw.mcp ?? null,
    actions: Object.fromEntries(
      Object.entries(actions).map(([name, a]) => [
        name,
        {
          paid: Boolean(a?.paid),
          produces: asList(a?.produces),
          costHint: a?.costHint ?? null,
          test: a?.test ?? null,
          cancelTest: a?.cancelTest ?? null,
          paidTest: a?.paidTest ?? null,
        },
      ]),
    ),
    docs: asList(raw.docs),
  };
}
