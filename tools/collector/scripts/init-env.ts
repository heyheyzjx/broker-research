// Create fresh local-only credentials once. No secret is printed or taken from command-line arguments.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv.length !== 2) {
  console.error("请直接运行 node scripts/init-env.ts，凭据仅在本机 .env 中填写。");
  process.exit(1);
}
if (existsSync(".env")) {
  console.error("已有 .env，未修改。");
  process.exit(1);
}
const template = readFileSync(".env.example", "utf8");
const keys = ["ADMIN_PASSWORD", "SESSION_SECRET", "IMG_PROXY_SIGN_SECRET", "POSTGRES_PASSWORD"];
let content = template;
for (const key of keys) {
  const pattern = new RegExp(`^${key}=$`, "gm");
  if (content.match(pattern)?.length !== 1) throw new Error(`请检查模板中的 ${key}`);
  content = content.replace(pattern, () => `${key}=${randomBytes(32).toString("hex")}`);
}
writeFileSync(".env", content, { mode: 0o600, flag: "wx" });
console.log("已生成本地 .env。管理员密码保存在 ADMIN_PASSWORD。请勿分享此文件。");
