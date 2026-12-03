/**
 * 项目内状态：角色快照与同步缓存。
 * 故意用明文 JSON + .pi/poe/ 目录，方便用户自己看、自己删。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { BuildContext } from "./evaluate.ts";
import type { SyncState } from "./sync.ts";

// === 路径 ===

export function buildPath(cwd: string): string {
  return resolve(cwd, ".pi/poe/build.json");
}

// === 角色快照 ===

export async function loadBuildFile(cwd: string): Promise<BuildContext | null> {
  try {
    return JSON.parse(await readFile(buildPath(cwd), "utf8")) as BuildContext;
  } catch {
    return null;
  }
}

export async function saveBuildFile(cwd: string, build: BuildContext): Promise<void> {
  const file = buildPath(cwd);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(build, null, 2), "utf8");
}

function syncPath(cwd: string): string {
  return resolve(cwd, ".pi/poe/sync.json");
}

// === 同步缓存 ===

export async function loadSync(cwd: string): Promise<SyncState | null> {
  try {
    return JSON.parse(await readFile(syncPath(cwd), "utf8")) as SyncState;
  } catch {
    return null;
  }
}

export async function saveSync(cwd: string, state: SyncState): Promise<void> {
  const file = syncPath(cwd);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(state, null, 2), "utf8");
}
