// 유료 도구 승인 번호 만들기 (docs/plugin-contract.md 5장).
// 사람이 승인을 누른 순간, 그 입력 그대로에 묶인 일회용 번호를 만듭니다.
import { createHmac, createHash, randomBytes } from "node:crypto";

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function newSecret() {
  return randomBytes(32).toString("hex");
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// 도구 호출에 붙일 _meta를 만듭니다. args는 승인한 입력 객체입니다.
// 돌려준 meta와 arguments(=JSON.parse(argsText))를 그대로 함께 보내야 합니다.
export function approvalMeta(secret, { tool, args, ttlSec = 120, now = Date.now() }) {
  const argsText = JSON.stringify(args);
  const payload = b64url(
    JSON.stringify({ tool, args: sha256Hex(argsText), exp: Math.floor(now / 1000) + ttlSec, nonce: randomBytes(12).toString("hex") }),
  );
  const sig = b64url(createHmac("sha256", secret).update(payload).digest());
  return { "makerhub/approval": `${payload}.${sig}`, "makerhub/args": argsText };
}
