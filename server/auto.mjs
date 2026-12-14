// 실행 방식(매번 묻기 · 안전한 것만 자동 · 위험하면 건너뛰기 · 전부 실행)에서 쓰는 위험 판단과 백업입니다.
// 위험한 일(되돌릴 수 없거나 프로젝트 밖을 바꾸는 일)을 묻을지, 건너뛸지, 실행할지는 agent.mjs의 autoVerdict가 정합니다.
// 명령 글을 보고 판단하므로 스크립트 파일 안에서 하는 일까지는 알지 못합니다.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";

const AT = String.raw`(?:^|[;|&({]\s*)(?:&\s*)?["']?`; // 명령이 시작하는 자리
const RISKY = [
  [/\bgit(\.exe)?\b[^;|&]*?\s(push|reset|clean|checkout|restore|rebase|stash|filter-branch|update-ref|gc|prune|rm)\b|\bgit(\.exe)?\b[^;|&]*\sbranch\s+(-D|--delete|-d)\b/i, "git에 올리기와 기록·변경 되돌리기"],
  [/\b(npm|pnpm|yarn|bun)(\.cmd)?\b[^;|&]*\s(publish|unpublish)\b|\bgh(\.exe)?\s+(release|repo|pr|issue|api)\b|\b(vercel|netlify|wrangler|firebase)\b[^;|&]*\b(deploy|--prod)\b/i, "배포·게시"],
  [/\b(npm|pnpm|yarn|bun)(\.cmd)?\b[^;|&]*\s(-g|--global|global)\b|\b(winget|choco|scoop|msiexec)\b/i, "PC 전체에 설치"],
  [new RegExp(`${AT}(format(\\.com)?\\s+[a-z]:|diskpart|format-volume|clear-disk|stop-computer|restart-computer|shutdown|set-executionpolicy|runas|sudo|reg(\\.exe)?\\s|bcdedit|netsh|icacls|takeown|setx|schtasks|sc(\\.exe)?\\s+(create|delete|config|stop|start))`, "i"), "PC 시스템 설정 바꾸기와 끄기"],
  [/-Verb\s+["']?RunAs|\b(HKLM|HKCU):|\bSet-(Net|Mp|Service)\w*|\bNew-(NetFirewallRule|Service|LocalUser)\b|\bDisable-\w+|\bStop-Service\b/i, "관리자 권한·시스템 설정"],
  [new RegExp(`\\b(Invoke-Expression|iex)\\b|-Enc(odedCommand)?\\s`, "i"), "글을 그대로 명령으로 실행하기"],
  [/\b(taskkill)\b[^;&]*\/IM\b|\b(Stop-Process|spps|kill)\b[^;&]*\s-(Name|n)\b|\bGet-Process\b[^;&]*\|[^;&]*\b(Stop-Process|spps|kill)\b|\b(Stop-Process|spps)\s+["']?[a-z]/i, "이름으로 프로그램 끄기 (MakerHub나 다른 프로젝트까지 꺼질 수 있음. 번호 -Id로는 됨)"],
];
const FILE_OP = /\b(Remove-Item|ri|rm|rmdir|rd|del|erase|Move-Item|mv|move|mi|Rename-Item|ren|rni|Copy-Item|cp|copy|cpi|xcopy|robocopy|Set-Content|Add-Content|Clear-Content|Out-File|Clear-Item|Expand-Archive|New-Item|ni|mkdir|md|attrib|Tee-Object|rimraf)\b|\[(System\.)?IO\.(File|Directory)\]|(^|[^2=\-])>/i;
const DESTROY = /\b(Remove-Item|ri|rm|rmdir|rd|del|erase|Move-Item|mv|move|mi|Clear-Content|Clear-Item|robocopy|rimraf)\b|\[(System\.)?IO\.(File|Directory)\]::(Delete|Move)/i;

// "전부 실행"에서도 하지 않는 일: 자는 동안 일 자체가 멈추거나 PC 전체를 잃는 것
const HALT = new RegExp(`${AT}(format(\\.com)?\\s+[a-z]:|diskpart|format-volume|clear-disk|stop-computer|restart-computer|shutdown)`, "i");
// 드라이브·사용자 폴더·Windows 폴더를 통째로
const ROOTS = /(^|[\s"'(,])([a-z]:|[a-z]:[\\/]+(windows|program files[^\\/"';|]*|users([\\/]+[^\\/"'\s;|]+)?)|~|\$home|\$env:(userprofile|systemroot|windir|systemdrive)|[\\/])[\\/]*(\*(\.\*)?)?(?=["'\s;|),]|$)/i;
const KILL = /\b(Stop-Process|taskkill|kill|spps)\b/i;

// { skip: 위험한 이유, never: 전부 실행에서도 안 함 }. 안전하면 {}. needBackup: 지우거나 옮기는 명령이라 백업이 있어야 함
export function autoCommand(command, dir, { pid, port } = {}) {
  const c = String(command);
  if (HALT.test(c)) return { skip: "디스크 지우기·PC 끄기", never: true };
  if (DESTROY.test(c) && ROOTS.test(c)) return { skip: "드라이브·사용자 폴더 통째로 지우기", never: true };
  if (KILL.test(c) && ((pid && new RegExp(`\\b${pid}\\b`).test(c)) || (port && new RegExp(`\\b${port}\\b`).test(c)) || /\b(node|makerhub)(\.exe)?\b/i.test(c))) return { skip: "MakerHub 끄기 (node를 이름으로 끄면 함께 꺼짐)", never: true };
  for (const [re, why] of RISKY) if (re.test(c)) return { skip: why };
  if (!FILE_OP.test(c)) return {};
  const root = path.resolve(dir).toLowerCase();
  const text = c.replace(/\$null|2>&1|\/dev\/null|https?:\/\/\S+/gi, " ");
  const outside = { skip: "프로젝트 폴더 밖의 파일 바꾸기" };
  for (const m of text.matchAll(/(?<![a-z])[a-z]:(?:[\\/][^"'|;<>]*)?/gi)) {
    const p = path.resolve(m[0].trim()).toLowerCase();
    if (p !== root && !p.startsWith(root + path.sep)) {
      // 따옴표 없는 경로 뒤에 다른 글이 붙어도 앞부분이 프로젝트 안이면 됩니다
      const first = path.resolve(m[0].trim().split(/\s/)[0]).toLowerCase();
      if (first !== root && !first.startsWith(root + path.sep)) return outside;
    }
  }
  if (/(^|[\s"'=(\\/,])\.\.([\\/\s"',;)]|$)/.test(text)) return outside;
  if (/(^|[\s"'=(,])(~|\\|\/(?=[\w.*]+[\\/]))/.test(text) || /\$(env:|home\b|pshome\b)|%\w+%|\[Environment\]/i.test(text)) return outside;
  if (/(^|[\s"'\\/=,])\.(git|makerhub)([\\/\s"',;*]|$)/i.test(text)) return { skip: "git·MakerHub 기록 폴더 바꾸기" };
  if (!DESTROY.test(text)) return {};
  if (/\$\{?\w+\}?["']?\s*[\\/]/.test(text)) return { skip: "변수로 만든 경로 지우기 (변수가 비면 엉뚱한 폴더가 지워질 수 있음)" };
  if (/(^|\s)["']?(\.|\*|\.[\\/]\*?|\*\.\*|\$PWD|\$\(Get-Location\))["']?(\s|$|;)/i.test(text)) return { skip: "프로젝트 폴더를 통째로 지우거나 옮기기", never: true };
  for (const m of text.matchAll(/(?<![a-z])[a-z]:[\\/][^"'|;<>]*/gi)) if (path.resolve(m[0].trim().replace(/[\\/]+\*?$/, "")).toLowerCase() === root) return { skip: "프로젝트 폴더를 통째로 지우거나 옮기기", never: true };
  return { needBackup: true };
}

const git = (dir, args, env = {}) =>
  new Promise((resolve) =>
    execFile("git", args, { cwd: dir, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...env } }, (err, out) => resolve(err ? null : String(out).trim())),
  );

// 지금 파일 상태(커밋 안 한 것 포함, .gitignore 제외)를 git 안에 따로 남깁니다. 사용자의 브랜치·스테이지는 건드리지 않습니다.
export async function autoBackup(dir) {
  const gitDir = await git(dir, ["rev-parse", "--absolute-git-dir"]);
  if (!gitDir) return null;
  const index = path.join(os.tmpdir(), `makerhub-index-${randomBytes(6).toString("hex")}`);
  const who = { GIT_AUTHOR_NAME: "MakerHub", GIT_AUTHOR_EMAIL: "makerhub@localhost", GIT_COMMITTER_NAME: "MakerHub", GIT_COMMITTER_EMAIL: "makerhub@localhost" };
  try {
    if (existsSync(path.join(gitDir, "index"))) copyFileSync(path.join(gitDir, "index"), index);
    const env = { GIT_INDEX_FILE: index, ...who };
    if ((await git(dir, ["add", "-A", "--", "."], env)) === null) return null;
    const tree = await git(dir, ["write-tree"], env);
    if (!tree) return null;
    const head = await git(dir, ["rev-parse", "--verify", "-q", "HEAD"]);
    const commit = await git(dir, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "MakerHub 자동 승인 백업"], env);
    if (!commit) return null;
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const ref = `refs/makerhub/auto/${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    if ((await git(dir, ["update-ref", ref, commit])) === null) return null;
    const all = ((await git(dir, ["for-each-ref", "--sort=refname", "--format=%(refname)", "refs/makerhub/auto"])) ?? "").split("\n").filter(Boolean);
    for (const old of all.slice(0, -30)) await git(dir, ["update-ref", "-d", old]); // 최근 30개만
    return commit.slice(0, 10);
  } catch {
    return null;
  } finally {
    rmSync(index, { force: true });
  }
}

export const MODES = ["ask", "safe", "skip", "all"];

export function autoPrompt(mode) {
  if (mode !== "skip" && mode !== "all") return "";
  return [
    "\n\n[MakerHub 실행 방식]",
    "사용자는 자리에 없을 수 있습니다(자는 중 등). 맡긴 일은 중간에 묻지 말고 가장 알맞은 쪽으로 정해서 끝까지 진행합니다. 질문만 받았으면 답만 합니다.",
    mode === "skip"
      ? "보통 일은 승인 없이 바로 실행됩니다. 유료 도구, 프로젝트 밖 파일, git push·reset 같은 일은 자동으로 건너뜁니다. 건너뛴 일은 다른 방법으로 우회하지 말고 다음 일로 넘어갑니다."
      : "유료 도구를 포함해 모든 일이 승인 없이 바로 실행됩니다. 막아 줄 사람이 없으니 사용자가 시킨 일에 필요한 것만 하고, 유료 도구는 시킨 일에 꼭 필요할 때만 쓰며(다시 뽑기도 꼭 필요한 만큼만), 프로젝트 밖 파일, git push·reset, 배포, PC 설정은 시킨 경우에만 건드립니다.",
    "일을 했으면 마지막에 한 일, 스스로 정한 것, 건너뛴 일을 짧게 정리합니다.",
  ].join("\n");
}
