/**
 * 一键同步：会话 → 角色 → 当前装备 → 仓库与背包里的各槽位候选。
 * 只扫一次仓库，按槽位分组；工具层按需取用。
 */

import { getCharacterItems, listCharacters, loadSession, pickCharacter } from "./session.ts";
import { findItems, stashItemToText, type StashItem } from "./stash.ts";
import { slotOf } from "./slots.ts";
import { SLOT_DEFS, slotDef, type Slot } from "./slots.ts";
import { loadBuildFile, loadSync } from "./store.ts";

// === 类型 ===

export interface SyncState {
  account?: string;
  character: string;
  level: number;
  klass: string;
  league: string;
  /** 槽位 → 当前装备的文本（戒指有两只）。 */
  worn: Partial<Record<Slot, string[]>>;
  /** 槽位 → 仓库候选的文本。 */
  candidates: Partial<Record<Slot, string[]>>;
  /** 槽位 → 背包里的成品文本（已并入 candidates，这里保留来源以便区分）。 */
  bag?: Partial<Record<Slot, string[]>>;
  stashTabs?: number;
  /** 背包成品数量（已并入候选）。 */
  bagItems?: number;
  /** 背包白板底子数量（不参与数值比较）。 */
  bagBases?: number;
  /** 背包未鉴定：API 不给词缀，需重同步或手动贴文本。 */
  bagUnidentified?: number;
  /** 是否有付费仓库页。只影响能否上架；免费账号仍可买入。 */
  premiumTabs?: boolean;
  syncedAt: string;
}

interface SyncOptions {
  cwd?: string;
  character?: string;
  league?: string;
  /** 跳过仓库，只同步角色。 */
  skipStash?: boolean;
  force?: boolean;
  onProgress?: (done: number, total: number, tab: string) => void;
}

const MAX_CANDIDATES_PER_SLOT = 200;

function toStashItem(raw: any, tab: string): StashItem {
  return {
    name: raw.name ?? "",
    typeLine: raw.typeLine ?? raw.baseType ?? "",
    baseType: raw.baseType ?? raw.typeLine ?? "",
    frameType: raw.frameType ?? 0,
    ilvl: raw.ilvl,
    icon: raw.icon,
    tab,
    implicitMods: raw.implicitMods,
    explicitMods: raw.explicitMods,
    craftedMods: raw.craftedMods,
    fracturedMods: raw.fracturedMods,
    enchantMods: raw.enchantMods,
    corrupted: raw.corrupted,
  };
}

// === 分组 ===

export function groupBySlot(
  items: (StashItem & { slot: Slot | null })[],
): Partial<Record<Slot, StashItem[]>> {
  const grouped: Partial<Record<Slot, StashItem[]>> = {};
  for (const item of items) {
    if (!item.slot) continue;
    (grouped[item.slot] ??= []).push(item);
  }
  return grouped;
}

// === 同步 ===

export async function syncAll(options: SyncOptions = {}): Promise<SyncState> {
  const cwd = options.cwd ?? process.cwd();
  const session = await loadSession(cwd);
  if (!session) {
    throw new Error(
      '缺少会话：先 poe_auth(action="set", sessid=...) 保存一次 POESESSID，之后无需再操作。',
    );
  }

  const build = await loadBuildFile(cwd);
  const league = options.league ?? process.env.POE_LEAGUE ?? build?.league ?? "Standard";

  const characters = await listCharacters(session.sessid, session.account);
  // 默认角色优先取 build.json 里的那个：仓库候选都是对着它算的，
  // 按等级取会把比较对象换成一个没在玩的号。
  const previous = await loadSync(cwd);
  const preferred = options.character ?? build?.name ?? previous?.character;
  const chosen = pickCharacter(characters, { character: preferred, league });
  if (!chosen) throw new Error("账号下没有可用角色");

  const items = await getCharacterItems(session.sessid, chosen.name, session.account);
  const worn: Partial<Record<Slot, string[]>> = {};
  for (const raw of items) {
    const def = SLOT_DEFS.find((entry) => entry.wornIds.includes(raw.inventoryId ?? ""));
    if (!def) continue;
    (worn[def.key] ??= []).push(stashItemToText(toStashItem(raw, "装备"), def.itemClass));
  }

  const candidates: Partial<Record<Slot, string[]>> = {};
  const bag: Partial<Record<Slot, string[]>> = {};
  let stashTabs: number | undefined;
  let bagItems = 0;
  let bagBases = 0;
  let bagUnidentified = 0;

  // 背包里的成品也算候选；白板底子（无词缀）留给合成，不参与比较
  for (const raw of items.filter((item) => item.inventoryId === "MainInventory")) {
    const def = slotOf(raw);
    if (!def) continue;
    if (raw.identified === false) {
      bagUnidentified += 1;
      continue;
    }
    // 只有基底词缀的白板仍算底子，不当作成品参与比较
    const modCount =
      (raw.explicitMods?.length ?? 0) +
      (raw.craftedMods?.length ?? 0) +
      (raw.fracturedMods?.length ?? 0);
    if (modCount === 0) {
      bagBases += 1;
      continue;
    }
    bagItems += 1;
    const text = stashItemToText(toStashItem(raw, "背包"), def.itemClass);
    (bag[def.key] ??= []).push(text);
    (candidates[def.key] ??= []).push(text);
  }
  let premiumTabs: boolean | undefined;

  if (!options.skipStash && process.env.POE_DISABLE_STASH !== "1") {
    const found = await findItems(chosen.league ?? league, {
      creds: { sessid: session.sessid, account: session.account },
      force: options.force,
      onProgress: options.onProgress,
    });
    stashTabs = found.tabs;
    premiumTabs = found.premium;
    const grouped = groupBySlot(found.items);
    for (const [slot, list] of Object.entries(grouped) as [Slot, StashItem[]][]) {
      if (list.length === 0) continue;
      const texts = list
        .slice(0, MAX_CANDIDATES_PER_SLOT)
        .map((item) => stashItemToText(item, slotDef(slot).itemClass));
      // 与背包成品合并，不能覆盖
      candidates[slot] = [...(candidates[slot] ?? []), ...texts];
    }
  }

  return {
    account: session.account,
    character: chosen.name,
    level: chosen.level,
    klass: chosen.class,
    league: chosen.league ?? league,
    worn,
    candidates,
    bag,
    stashTabs,
    bagItems,
    bagBases,
    bagUnidentified,
    premiumTabs,
    syncedAt: new Date().toISOString(),
  };
}

// === 统计 ===

export function countBySlot(
  state: SyncState,
): { slot: Slot; label: string; candidates: number; worn: number }[] {
  return SLOT_DEFS.map((def) => ({
    slot: def.key,
    label: def.label,
    candidates: state.candidates[def.key]?.length ?? 0,
    worn: state.worn[def.key]?.length ?? 0,
  })).filter((row) => row.candidates > 0 || row.worn > 0);
}
