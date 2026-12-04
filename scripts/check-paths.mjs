/**
 * 绝对路径检查：文档、配置与脚本里只允许相对路径或变量名。
 *
 * 绝对路径写进文档后换机器就失效，运行期路径由 scripts/pob-mcp.mjs 解析后注入。
 * 锁文件与二进制跳过；URL 里的 scheme 不算盘符（前面是字母）。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const SKIP = new Set(["bun.lock"]);
const TEXT = /\.(md|ts|mjs|js|json|ps1|ya?ml|toml)$/i;
const DRIVE = /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:[\\/]/;
const HOME = /\/(?:Users|home)\/[^\s)`'"]+/;

const files = execFileSync("git", ["ls-files", "-z"]).toString().split("\0").filter(Boolean);
const hits = [];

for (const file of files) {
  if (SKIP.has(file) || !TEXT.test(file)) continue;
  const text = readFileSync(file, "utf8");
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, index) => {
    if (DRIVE.test(line) || HOME.test(line)) hits.push(`${file}:${index + 1}: ${line.trim()}`);
  });
}

if (hits.length > 0) {
  console.error(`绝对路径（改用相对路径或环境变量）：\n${hits.join("\n")}`);
  process.exit(1);
}

console.log(`绝对路径检查通过：${files.length} 个文件`);
