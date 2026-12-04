#!/usr/bin/env node
/**
 * MCP 启动器：在运行期把 vendor/ 下的绝对路径补进环境变量，再加载 pob-mcp。
 * 这样 .pi/mcp.json 不需要写任何绝对路径，换机器或换目录都不用改配置。
 *
 * 布局只在一个地方定义：src/layout.json。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const layout = JSON.parse(readFileSync(resolve(root, "src/layout.json"), "utf8"));

const entry = resolve(root, layout.pobMcpEntry);
if (!existsSync(entry)) {
  console.error(`缺少 pob-mcp：${layout.pobMcpEntry}。先运行 pwsh scripts/setup-pob.ps1。`);
  process.exit(1);
}

const command = resolve(root, layout.pobCommand);
process.env.POB_LUA_ENABLED ??= "true";
process.env.POB_FORK_PATH ??= resolve(root, layout.pobFork, "src");
// pob-mcp 自己的天赋数据加载器按「<suite>/PathOfBuilding」找 TreeData，
// vendor/ 布局对不上，不显式指定就只有偏路 fallback，最后报两份数据源都失败。
process.env.POE_MCP_SUITE_POB_DIR ??= resolve(root, layout.pobFork);
process.env.POB_CMD ??= existsSync(command) ? command : "luajit";

// 仓库与角色导入共用同一个会话 cookie，避免维护两套变量名
if (!process.env.POE_SESSION_ID && process.env.POE_SESSID) {
  process.env.POE_SESSION_ID = process.env.POE_SESSID;
}
// 有缓存会话时，把账号名一并交给 pob-mcp，导入角色就不用再传参数
try {
  const session = JSON.parse(readFileSync(resolve(root, ".pi/poe/session.json"), "utf8"));
  if (!process.env.POE_SESSION_ID && session.sessid) process.env.POE_SESSION_ID = session.sessid;
  if (!process.env.POE_ACCOUNT_NAME && session.account)
    process.env.POE_ACCOUNT_NAME = session.account;
} catch {
  /* 没有缓存会话 */
}

await import(pathToFileURL(entry).href);
