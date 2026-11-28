/**
 * 换行检查：除 PowerShell 脚本外，工作树必须是 LF。
 * CI 与本地都跑，避免编辑器或脚本把 CRLF 带回来。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "-z"]).toString().split("\0").filter(Boolean);
const bad = [];

for (const file of files) {
  if (file.endsWith(".ps1")) continue;
  const buffer = readFileSync(file);
  if (buffer.includes(0)) continue;
  if (buffer.includes(Buffer.from("\r\n"))) bad.push(file);
}

if (bad.length > 0) {
  console.error(`CRLF 文件（应为 LF）：\n${bad.map((file) => `- ${file}`).join("\n")}`);
  process.exit(1);
}

console.log(`换行检查通过：${files.length} 个文件`);
