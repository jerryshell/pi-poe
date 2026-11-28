/**
 * PoB（Path of Building）接入状态检查。
 *
 * 本仓库不算 DPS：`+25% 伤害`、深渊珠宝、unique 特效需要真正的伤害引擎。
 * 这里只回答「PoB 集成是否就绪」，以及缺哪一步——不假装能算。
 *
 * 路径布局的唯一来源是 src/layout.json；环境变量 POB_FORK_PATH / POB_CMD 可覆盖。
 */

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

interface Layout {
  pobFork: string;
  pobCommand: string;
  pobMcpEntry: string;
}

const FALLBACK: Layout = {
  pobFork: "vendor/PathOfBuilding",
  pobCommand: "vendor/luajit/luajit.exe",
  pobMcpEntry: "vendor/pob-mcp/build/index.js",
};

function readLayout(cwd = process.cwd()): Layout {
  try {
    return {
      ...FALLBACK,
      ...(JSON.parse(readFileSync(resolve(cwd, "src/layout.json"), "utf8")) as Layout),
    };
  } catch {
    return FALLBACK;
  }
}

// === 类型 ===

interface PobStatus {
  forkPath: string;
  headless: boolean;
  cmd: string;
  version: string | null;
  mcpEntry: string;
  mcp: boolean;
  ready: boolean;
  missing: string[];
  next: string[];
}

// === 状态检查 ===

export function pobStatus(cwd = process.cwd()): PobStatus {
  const layout = readLayout(cwd);
  // POB_FORK_PATH 指 src 目录（HeadlessWrapper.lua 所在处），也允许传仓库根目录
  const configured = process.env.POB_FORK_PATH ?? resolve(cwd, layout.pobFork);
  const forkPath = /[\\/]src$/.test(configured) ? configured : resolve(configured, "src");
  const headless = existsSync(resolve(forkPath, "HeadlessWrapper.lua"));

  const localCmd = resolve(cwd, layout.pobCommand);
  const cmd = process.env.POB_CMD ?? (existsSync(localCmd) ? localCmd : "luajit");
  const probe = spawnSync(cmd, ["-v"], { encoding: "utf8", timeout: 5000 });
  const version = (probe.stdout || probe.stderr || "").trim() || null;

  const mcpEntry = resolve(cwd, layout.pobMcpEntry);
  const mcp = existsSync(mcpEntry);

  const missing: string[] = [];
  if (!headless) missing.push("PathOfBuilding（api-stdio 分支）");
  if (!version) missing.push("LuaJIT");
  if (!mcp) missing.push("pob-mcp");

  const next: string[] = [];
  if (missing.length === 0) {
    next.push("在项目内启动 pi，信任项目后 /mcp 查看 poe-pob 连接");
  } else {
    next.push("pwsh scripts/setup-pob.ps1  # 把缺的部分装到 vendor/");
    if (!headless)
      next.push(
        "或手动：git clone -b api-stdio https://github.com/charleslucas/PathOfBuilding vendor/PathOfBuilding",
      );
    if (!version) next.push("或缺 LuaJIT：setup-pob.ps1 会解出 vendor/luajit，也可自行装到 PATH");
    if (!mcp)
      next.push(
        "或手动：git clone https://github.com/charleslucas/pob-mcp vendor/pob-mcp && npm --prefix vendor/pob-mcp install && npm --prefix vendor/pob-mcp run build",
      );
  }

  return {
    forkPath,
    headless,
    cmd,
    version,
    mcpEntry,
    mcp,
    ready: missing.length === 0,
    missing,
    next,
  };
}
