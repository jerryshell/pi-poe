/**
 * 仓库读取。
 *
 * 使用 `character-window/get-stash-items`，不在 GGG API Reference 内（ToS 7i）。
 * 凭据来自 src/session.ts：环境变量或 .pi/poe/session.json。
 * 关闭方式：POE_DISABLE_STASH=1。
 *
 * 自动化取舍：默认扫描全部 tab，节流 0.6 秒，按 tab 缓存 15 分钟。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { cacheRoot } from "./market.ts";
import { loadSession, type RawMod } from "./session.ts";
import { slotOf, type Slot } from "./slots.ts";

const BASE = "https://www.pathofexile.com";
const TAB_TTL_MS = 15 * 60 * 1000;
const THROTTLE_MS = 1000;
const MAX_TABS = 120;

// === 类型 ===

interface StashCreds {
  sessid: string;
  account?: string;
}

interface StashTab {
  index: number;
  id: string;
  name: string;
  type: string;
  parent?: string;
}

/** 词缀统一成文本行；不做这一步就会渲染成 "[object Object]"。 */
export function modLines(mods?: RawMod[] | null): string[] | undefined {
  if (!mods || mods.length === 0) return undefined;
  const lines = mods
    .map((mod) => (typeof mod === "string" ? mod : (mod?.description ?? mod?.text ?? "")))
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : undefined;
}

export interface StashItem {
  name: string;
  typeLine: string;
  baseType: string;
  frameType: number;
  ilvl?: number;
  icon?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  tab: string;
  implicitMods?: string[];
  explicitMods?: string[];
  craftedMods?: string[];
  fracturedMods?: string[];
  enchantMods?: string[];
  utilityMods?: string[];
  corrupted?: boolean;
  /** 孔数；仓库接口只在有孔时给。 */
  sockets?: number;
  /** 最长连线孔数：找四连/五连底子靠它。 */
  links?: number;
  /** 需求等级：稀有件的词缀会把它抬高，不能只按基底算。 */
  reqLevel?: number;
  /** 需求属性，换装时同样是硬门槛。 */
  reqAttrs?: { str?: number; dex?: number; int?: number };
  /** 装备自带的护甲/闪避/护盾：这些在 properties 里，不是词缀。 */
  defences?: { armour?: number; evasion?: number; energyShield?: number };
  /** 品质：影响护甲/闪避数值，比较时顺手带上。 */
  quality?: number;
  /** 每个孔里的宝石，按孔位顺序；空孔留空字符串。 */
  gems?: string[];
  /** 宝石自身的等级：查「仓库里有没有这颗、几级」时看它。 */
  gemLevel?: number;
}

interface RawTab {
  n: string;
  i: number;
  id: string;
  type: string;
  children?: RawTab[];
}

interface RawItem {
  name?: string;
  typeLine?: string;
  baseType?: string;
  frameType?: number;
  ilvl?: number;
  icon?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  implicitMods?: RawMod[];
  explicitMods?: RawMod[];
  craftedMods?: RawMod[];
  fracturedMods?: RawMod[];
  enchantMods?: RawMod[];
  utilityMods?: RawMod[];
  corrupted?: boolean;
  sockets?: { group?: number; sColour?: string; colour?: string }[];
  socketedItems?: { typeLine?: string; name?: string; baseType?: string }[];
  requirements?: { name?: string; values?: [string, number][] }[];
  properties?: { name?: string; values?: [string, number][] }[];
}

/** 仓库接口自带 requirements，取其中一项；没有就返回 undefined。 */
function requirementOf(item: RawItem, name: string): number | undefined {
  const entry = (item.requirements ?? []).find((req) => req.name === name);
  const raw = entry?.values?.[0]?.[0];
  const value = raw == null ? NaN : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 孔位 → 宝石。
 * 接口按孔的顺序给 socketedItems，长度与 sockets 对齐；
 * 装配问题（哪个孔放什么）不必再走 PoB 导入。
 */
function gemLayout(item: RawItem): string[] | undefined {
  const sockets = item.sockets ?? [];
  const gems = item.socketedItems ?? [];
  if (sockets.length === 0 || gems.length === 0) return undefined;
  return sockets.map((_, index) => gems[index]?.typeLine ?? gems[index]?.baseType ?? "");
}

/** 从 properties 里取一项数值（护甲、闪避、护盾、品质）。 */
function propertyOf(item: RawItem, name: string): number | undefined {
  const entry = (item.properties ?? []).find((prop) => prop.name === name);
  const raw = entry?.values?.[0]?.[0];
  if (raw == null) return undefined;
  const value = Number(String(raw).replace(/[^\d.-]/g, ""));
  return Number.isFinite(value) ? value : undefined;
}

/** 仓库原始物品的孔数与最长连线；没有孔位时返回 0。 */
function socketSummary(item: RawItem): { sockets: number; links: number } {
  const sockets = item.sockets ?? [];
  if (sockets.length === 0) return { sockets: 0, links: 0 };
  const groups = new Map<number, number>();
  for (const socket of sockets) {
    const key = socket.group ?? 0;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return { sockets: sockets.length, links: Math.max(...groups.values()) };
}

// === 状态 ===

export async function stashStatus(cwd = process.cwd()) {
  const session = await loadSession(cwd);
  return {
    enabled: process.env.POE_DISABLE_STASH !== "1",
    hasSession: Boolean(session),
    account: session?.account ?? process.env.POE_ACCOUNT ?? null,
    league: process.env.POE_LEAGUE ?? null,
    source: session?.source ?? null,
  };
}

export async function resolveCreds(
  cwd = process.cwd(),
  override?: StashCreds,
): Promise<StashCreds> {
  if (process.env.POE_DISABLE_STASH === "1")
    throw new Error("仓库读取已通过 POE_DISABLE_STASH=1 关闭");
  if (override?.sessid) return override;
  const session = await loadSession(cwd);
  if (!session?.sessid) {
    throw new Error("缺少会话：先运行 poe_auth，或设置 POE_SESSID");
  }
  return { sessid: session.sessid, account: session.account ?? process.env.POE_ACCOUNT };
}

function ua(): string {
  const contact = process.env.POE_CONTACT ?? "local";
  return `OAuth pi-poe/0.1 (contact: ${contact})`;
}

async function request(creds: StashCreds, league: string, tabIndex: number): Promise<any> {
  // 官网只在取 tab 列表时传 tabs=1，之后每页都传 tabs=0，避免每次都回传整份 tabs
  const params = new URLSearchParams({
    league,
    tabIndex: String(tabIndex),
    tabs: tabIndex === 0 ? "1" : "0",
  });
  if (creds.account) params.set("accountName", creds.account);
  const res = await fetch(`${BASE}/character-window/get-stash-items?${params.toString()}`, {
    headers: {
      "User-Agent": ua(),
      Cookie: `POESESSID=${creds.sessid}`,
      Accept: "application/json",
    },
  });
  if (res.status === 403) throw new Error("会话失效：POESESSID 已过期");
  if (res.status === 404) throw new Error(`404：账号在联盟 ${league} 没有角色或仓库`);
  if (res.status === 429)
    throw new Error(`429：被限流，${res.headers.get("retry-after") ?? "10"} 秒后重试`);
  if (!res.ok) throw new Error(`仓库请求失败：HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

function flattenTabs(tabs: RawTab[], parent?: string): StashTab[] {
  const out: StashTab[] = [];
  for (const tab of tabs) {
    out.push({ index: tab.i, id: tab.id, name: tab.n, type: tab.type, parent });
    if (Array.isArray(tab.children) && tab.children.length > 0) {
      out.push(...flattenTabs(tab.children, tab.n));
    }
  }
  return out;
}

// === 仓库页 ===

async function listTabs(league: string, creds: StashCreds): Promise<StashTab[]> {
  const data = await request(creds, league, 0);
  return flattenTabs(data.tabs ?? []);
}

function tabCacheFile(league: string, tabId: string): string {
  return resolve(cacheRoot(), `stash-${league}-${tabId}.json`);
}

async function readTabCache(league: string, tabId: string): Promise<RawItem[] | null> {
  try {
    const parsed = JSON.parse(await readFile(tabCacheFile(league, tabId), "utf8")) as {
      fetchedAt: number;
      data: RawItem[];
    };
    if (Date.now() - parsed.fetchedAt < TAB_TTL_MS) return parsed.data;
  } catch {
    /* miss */
  }
  return null;
}

async function writeTabCache(league: string, tabId: string, items: RawItem[]): Promise<void> {
  const file = tabCacheFile(league, tabId);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ fetchedAt: Date.now(), data: items }), "utf8");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface CollectOptions {
  creds: StashCreds;
  /** 只收某个槽位；省略则收全部可识别槽位。 */
  slot?: Slot;
  /** 不按槽位过滤：宝石、通货、地图这类没有装备槽的东西也能搜到。 */
  anySlot?: boolean;
  /** 只扫名字匹配的 tab。 */
  tabPattern?: RegExp;
  /** 跳过缓存强制刷新。 */
  force?: boolean;
  onProgress?: (done: number, total: number, tab: string) => void;
}

async function collectTab(
  league: string,
  tab: StashTab,
  options: CollectOptions,
): Promise<StashItem[]> {
  const cached = options.force ? null : await readTabCache(league, tab.id);
  const raw = cached ?? ((await request(options.creds, league, tab.index)).items as RawItem[]);
  if (!cached) await writeTabCache(league, tab.id, raw);
  return raw.map((item) => ({
    ...toStashItem(item, tab.name),
    x: item.x,
    y: item.y,
    w: item.w,
    h: item.h,
  }));
}

/**
 * 原始物品 → 统一文本来源对象。
 * 仓库、背包、在戴装备都走这一条：孔位与需求等级漏掉过一次，
 * 结果把 49 级的胸甲当成能穿。
 */
export function toStashItem(raw: RawItem, tab: string): StashItem {
  return {
    name: raw.name ?? "",
    typeLine: raw.typeLine ?? raw.baseType ?? "",
    baseType: raw.baseType ?? raw.typeLine ?? "",
    frameType: raw.frameType ?? 0,
    ilvl: raw.ilvl,
    icon: raw.icon,
    tab,
    implicitMods: modLines(raw.implicitMods),
    explicitMods: modLines(raw.explicitMods),
    craftedMods: modLines(raw.craftedMods),
    fracturedMods: modLines(raw.fracturedMods),
    enchantMods: modLines(raw.enchantMods),
    utilityMods: modLines(raw.utilityMods),
    corrupted: raw.corrupted,
    sockets: socketSummary(raw).sockets,
    links: socketSummary(raw).links,
    defences: {
      armour: propertyOf(raw, "Armour"),
      evasion: propertyOf(raw, "Evasion Rating"),
      energyShield: propertyOf(raw, "Energy Shield"),
    },
    quality: propertyOf(raw, "Quality"),
    gems: gemLayout(raw),
    gemLevel: raw.frameType === 4 ? propertyOf(raw, "Level") : undefined,
    reqLevel: requirementOf(raw, "Level"),
    reqAttrs: {
      str: requirementOf(raw, "Str"),
      dex: requirementOf(raw, "Dex"),
      int: requirementOf(raw, "Int"),
    },
  };
}

// === 抓取 ===

export async function findItems(
  league: string,
  options: CollectOptions,
): Promise<{ tabs: number; items: (StashItem & { slot: Slot | null })[]; premium: boolean }> {
  const tabs = await listTabs(league, options.creds);
  const candidates = options.tabPattern
    ? tabs.filter((t) => options.tabPattern!.test(t.name))
    : tabs;
  if (candidates.length > MAX_TABS) {
    throw new Error(
      `要扫 ${candidates.length} 个 tab，超过上限 ${MAX_TABS}。用 tabPattern 缩小范围。`,
    );
  }

  const items: (StashItem & { slot: Slot | null })[] = [];
  let done = 0;
  for (const tab of candidates) {
    try {
      const list = await collectTab(league, tab, options);
      for (const item of list) {
        const def = slotOf(item);
        if (options.anySlot) {
          items.push({ ...item, slot: def?.key ?? null });
          continue;
        }
        if (!def) continue;
        if (options.slot && def.key !== options.slot) continue;
        items.push({ ...item, slot: def.key });
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("429")) throw error;
      /* 单个 tab 失败不中断整轮 */
    }
    done += 1;
    options.onProgress?.(done, candidates.length, tab.name);
    if (done < candidates.length) await sleep(THROTTLE_MS);
  }
  // 免费账号只有 NormalStash；其余类型（premium/quad/currency/folder…）都需要付费
  return {
    tabs: candidates.length,
    items,
    premium: tabs.some((tab) => tab.type !== "NormalStash"),
  };
}

const FRAME_RARITY: Record<number, string> = {
  0: "Normal",
  1: "Magic",
  2: "Rare",
  3: "Unique",
  4: "Gem",
  5: "Currency",
  6: "Divination Card",
};

// === 文本还原 ===

/** 把 API 返回的物品还原成游戏内复制格式，直接喂给 parseItem。 */
export function stashItemToText(item: StashItem, itemClass = "Belts"): string {
  const rarity = FRAME_RARITY[item.frameType] ?? "Rare";
  const lines: string[] = [`Item Class: ${itemClass}`];
  lines.push(`Rarity: ${rarity}`);
  if (item.name && item.name !== item.baseType) {
    lines.push(item.name, item.baseType);
  } else {
    lines.push(item.typeLine || item.baseType);
  }
  if (item.ilvl != null) lines.push("--------", `Item Level: ${item.ilvl}`);
  if (item.sockets) lines.push(`Sockets: ${item.sockets} (${item.links ?? item.sockets}-link)`);
  (item.gems ?? []).forEach((gem, index) => {
    if (gem) lines.push(`Socket ${index + 1}: ${gem}`);
  });
  const defenceLines: string[] = [];
  if (item.quality) defenceLines.push(`Quality: +${item.quality}%`);
  if (item.defences?.armour) defenceLines.push(`Armour: ${item.defences.armour}`);
  if (item.defences?.evasion) defenceLines.push(`Evasion Rating: ${item.defences.evasion}`);
  if (item.defences?.energyShield)
    defenceLines.push(`Energy Shield: ${item.defences.energyShield}`);
  if (defenceLines.length > 0) lines.push(...defenceLines);
  const attrs = item.reqAttrs ?? {};
  if (item.reqLevel || attrs.str || attrs.dex || attrs.int) {
    lines.push("--------", "Requirements:");
    if (item.reqLevel) lines.push(`Level: ${item.reqLevel}`);
    if (item.reqAttrs?.str) lines.push(`Str: ${item.reqAttrs.str}`);
    if (item.reqAttrs?.dex) lines.push(`Dex: ${item.reqAttrs.dex}`);
    if (item.reqAttrs?.int) lines.push(`Int: ${item.reqAttrs.int}`);
  }
  const section = (label: string, mods?: RawMod[]) => {
    if (!mods || mods.length === 0) return;
    lines.push("--------");
    for (const mod of modLines(mods) ?? []) lines.push(`${mod} (${label})`);
  };
  section("implicit", item.implicitMods);
  section("explicit", item.explicitMods);
  section("crafted", item.craftedMods);
  section("fractured", item.fracturedMods);
  if (item.corrupted) lines.push("--------", "Corrupted");
  return lines.join("\n");
}
