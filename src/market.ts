/**
 * poe.ninja 经济接口（官方文档化的唯一公开面）。
 * 文档：https://poe.ninja/docs/api —— 只允许 economy 端点，builds/profiles 明确禁止。
 *
 * 约束（照抄文档）：
 *  - 响应本身有 ~5 分钟 HTTP 缓存，别绕缓存；
 *  - 数据 ~15 分钟刷新一次，别高频轮询；
 *  - 带可识别 User-Agent。
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const NINJA = "https://poe.ninja";
const CACHE_TTL_MS = 10 * 60 * 1000;

// === 类型 ===

export interface PriceInfo {
  name: string;
  baseType: string;
  chaosValue: number;
  divineValue: number;
  count: number;
}

interface NinjaLine {
  name: string;
  baseType: string;
  chaosValue: number;
  divineValue: number;
  count: number;
  itemType?: string;
}

function userAgent(): string {
  const contact = process.env.POE_CONTACT ?? "local";
  return `pi-poe/0.1 (personal assistant; contact: ${contact})`;
}

export function cacheRoot(): string {
  return process.env.POE_CACHE_DIR ?? resolve(process.cwd(), ".pi/poe/cache");
}

async function readCache<T>(file: string, ttlMs: number): Promise<T | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { fetchedAt: number; data: T };
    if (Date.now() - parsed.fetchedAt < ttlMs) return parsed.data;
  } catch {
    /* 缓存不存在或损坏，直接回源 */
  }
  return null;
}

async function writeCache(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ fetchedAt: Date.now(), data }), "utf8");
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": userAgent(), Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`poe.ninja ${res.status} ${res.statusText} — ${url}`);
  }
  return (await res.json()) as T;
}

// === 联盟 ===

export async function listLeagues(
  game: "poe1" | "poe2" = "poe1",
): Promise<{ id: string; name: string }[]> {
  return getJson<{ id: string; name: string }[]>(`${NINJA}/${game}/api/economy/leagues`);
}

/** 拉某个 category 的全量价格表（带 10 分钟本地缓存）。 */
// === 价格表 ===

async function fetchOverview(
  league: string,
  type: string,
  game: "poe1" | "poe2" = "poe1",
): Promise<NinjaLine[]> {
  const file = resolve(cacheRoot(), `ninja-${game}-${league}-${type}.json`);
  const cached = await readCache<NinjaLine[]>(file, CACHE_TTL_MS);
  if (cached) return cached;
  const data = await getJson<{ lines?: NinjaLine[] }>(
    `${NINJA}/${game}/api/economy/stash/current/item/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`,
  );
  const lines = data.lines ?? [];
  await writeCache(file, lines);
  return lines;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
// === 查价 ===

/**
 * 按名字查价。先猜 category（戒指/项链/腰带…），命中不了再扫其它分类。
 * 找不到返回 null——不要编造价格。
 */

export async function priceByName(
  name: string,
  league: string,
  game: "poe1" | "poe2" = "poe1",
): Promise<PriceInfo | null> {
  const categories = [
    "UniqueAccessory",
    "UniqueArmour",
    "UniqueWeapon",
    "UniqueFlask",
    "UniqueJewel",
  ];
  const target = norm(name);
  for (const type of categories) {
    let lines: NinjaLine[];
    try {
      lines = await fetchOverview(league, type, game);
    } catch {
      continue;
    }
    const hit = lines.find((l) => norm(l.name) === target);
    if (hit) {
      return {
        name: hit.name,
        baseType: hit.baseType,
        chaosValue: hit.chaosValue,
        divineValue: hit.divineValue,
        count: hit.count,
      };
    }
  }
  return null;
}
