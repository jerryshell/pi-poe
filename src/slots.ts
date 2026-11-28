// === 类型 ===

/**
 * 装备槽位的唯一来源：图标路径、物品类别名、角色接口里的 inventoryId。
 * 新增槽位只改这里，stash、sync 与工具层都从这里取。
 */

export type Slot =
  | "belt"
  | "ring"
  | "amulet"
  | "jewel"
  | "helmet"
  | "body"
  | "gloves"
  | "boots"
  | "shield";

interface SlotDef {
  key: Slot;
  label: string;
  /** 物品类别名，用于还原 Ctrl+C 文本。 */
  itemClass: string;
  /** 图标类型路径的匹配规则。 */
  pattern: RegExp;
  /** 角色接口里的 inventoryId。 */
  wornIds: string[];
}

// === 槽位表 ===

export const SLOT_DEFS: SlotDef[] = [
  { key: "belt", label: "腰带", itemClass: "Belts", pattern: /\/Belts\//i, wornIds: ["Belt"] },
  {
    key: "ring",
    label: "戒指",
    itemClass: "Rings",
    pattern: /\/Rings\//i,
    wornIds: ["Ring", "Ring2"],
  },
  {
    key: "amulet",
    label: "项链",
    itemClass: "Amulets",
    pattern: /\/Amulets\//i,
    wornIds: ["Amulet"],
  },
  { key: "jewel", label: "珠宝", itemClass: "Jewels", pattern: /\/Jewels\//i, wornIds: [] },
  {
    key: "helmet",
    label: "头盔",
    itemClass: "Helmets",
    pattern: /\/Armours\/Helmets\//i,
    wornIds: ["Helmet"],
  },
  {
    key: "body",
    label: "胸甲",
    itemClass: "Body Armours",
    pattern: /\/Armours\/BodyArmours\//i,
    wornIds: ["BodyArmour"],
  },
  {
    key: "gloves",
    label: "手套",
    itemClass: "Gloves",
    pattern: /\/Armours\/Gloves\//i,
    wornIds: ["Gloves"],
  },
  {
    key: "boots",
    label: "鞋子",
    itemClass: "Boots",
    pattern: /\/Armours\/Boots\//i,
    wornIds: ["Boots"],
  },
  {
    key: "shield",
    label: "盾牌",
    itemClass: "Shields",
    pattern: /\/Armours\/Shields\//i,
    wornIds: ["Offhand"],
  },
];
// === 图标解析 ===

/**
 * 物品图标里的真实类型路径。
 * poecdn 的 URL 是 base64(JSON) 包着的，直接对 URL 做正则匹配不到 "/Rings/"。
 */

export function iconPath(icon?: string): string | null {
  const match = icon?.match(/\/gen\/image\/([^/]+)\//);
  if (!match) return null;
  try {
    // 载荷是 [宽, 高, { f: "2DItems/Rings/BoneRing", ... }]
    const meta = JSON.parse(Buffer.from(match[1], "base64").toString("utf8")) as
      | [number, number, { f?: string }]
      | { f?: string };
    if (Array.isArray(meta)) return meta[2]?.f ?? null;
    return meta.f ?? null;
  } catch {
    return null;
  }
}

/** 先看图标路径，退回基础名，避免把 "Suffering" 认成戒指。 */
// === 匹配 ===

export function slotOf(item: { baseType?: string; icon?: string }): SlotDef | null {
  const path = iconPath(item.icon);
  if (path) {
    const hit = SLOT_DEFS.find((def) => def.pattern.test(path));
    if (hit) return hit;
  }
  const base = item.baseType ?? "";
  if (/(belt|sash|vise)$/i.test(base)) return SLOT_DEFS[0];
  if (/amulet|talisman$/i.test(base)) return SLOT_DEFS[2];
  return null;
}

// === 查询 ===

export function slotDef(key: Slot): SlotDef {
  const found = SLOT_DEFS.find((def) => def.key === key);
  if (!found) throw new Error(`未知槽位：${key}`);
  return found;
}

const CLASS_TO_SLOT: Record<string, Slot> = {
  belts: "belt",
  腰带: "belt",
  rings: "ring",
  戒指: "ring",
  amulets: "amulet",
  项链: "amulet",
  jewels: "jewel",
  珠宝: "jewel",
  helmets: "helmet",
  头盔: "helmet",
  "body armours": "body",
  胸甲: "body",
  gloves: "gloves",
  手套: "gloves",
  boots: "boots",
  鞋子: "boots",
  shields: "shield",
  盾: "shield",
};

/** 用 Ctrl+C 文本里的物品类别判断槽位。 */
export function slotOfClass(itemClass: string): Slot | null {
  return CLASS_TO_SLOT[itemClass.trim().toLowerCase()] ?? null;
}
