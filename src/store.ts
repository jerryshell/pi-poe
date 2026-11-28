/**
 * 项目内状态：抓到的物品、角色快照、同步缓存。
 * 故意用明文 JSON + .pi/poe/ 目录，方便用户自己看、自己删。
 */

import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ParsedItem } from "./item.ts";
import type { BuildContext } from "./evaluate.ts";
import type { SyncState } from "./sync.ts";

// === 物品 ===

interface StoredItem {
  label: string;
  savedAt: string;
  raw: string;
}

function itemsPath(cwd: string): string {
  return resolve(cwd, ".pi/poe/items.json");
}

export function buildPath(cwd: string): string {
  return resolve(cwd, ".pi/poe/build.json");
}

export async function loadStoredItems(cwd: string): Promise<StoredItem[]> {
  try {
    return JSON.parse(await readFile(itemsPath(cwd), "utf8")) as StoredItem[];
  } catch {
    return [];
  }
}

async function saveStoredItems(cwd: string, items: StoredItem[]): Promise<void> {
  const file = itemsPath(cwd);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(items, null, 2), "utf8");
}

export async function addStoredItem(
  cwd: string,
  item: ParsedItem,
  label?: string,
): Promise<StoredItem> {
  const items = await loadStoredItems(cwd);
  const stored: StoredItem = {
    label: label?.trim() || item.name || item.baseType || `item-${items.length + 1}`,
    savedAt: new Date().toISOString(),
    raw: item.raw,
  };
  const existing = items.findIndex((i) => i.label === stored.label);
  if (existing >= 0) items[existing] = stored;
  else items.push(stored);
  await saveStoredItems(cwd, items);
  return stored;
}

export async function clearStoredItems(cwd: string): Promise<void> {
  await rm(itemsPath(cwd), { force: true });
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
