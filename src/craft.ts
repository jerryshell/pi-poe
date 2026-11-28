/**
 * 工艺工作台：空词缀位意味着还能补一条词缀。
 * 费用来自游戏内工作台：低阶用蜕变/增幅/点金石，高阶才用混沌石。
 * 默认只把非混沌工艺计入比较，混沌工艺单列。
 */

import { emptyStats, type ParsedItem, type StatBlock } from "./item.ts";

// === 类型 ===

type CraftKind = "prefix" | "suffix";
type CraftCurrency = "nonchaos" | "chaos";

type CraftPatch = Omit<Partial<StatBlock>, "res" | "attrs"> & {
  res?: Partial<StatBlock["res"]>;
  attrs?: Partial<StatBlock["attrs"]>;
};

export interface BenchCraft {
  id: string;
  label: string;
  kind: CraftKind;
  mod: string;
  cost: string;
  currency: CraftCurrency;
  /** 物品已有同组词缀时工作台会拒绝，用正则判断。 */
  conflicts: RegExp;
  stats: StatBlock;
}

function craft(
  id: string,
  label: string,
  kind: CraftKind,
  mod: string,
  cost: string,
  currency: CraftCurrency,
  conflicts: RegExp,
  patch: CraftPatch,
): BenchCraft {
  const base = emptyStats();
  const stats: StatBlock = {
    ...base,
    ...patch,
    res: { ...base.res, ...patch.res },
    attrs: { ...base.attrs, ...patch.attrs },
  };
  return { id, label, kind, mod, cost, currency, conflicts, stats };
}

// === 工艺表 ===

export const BENCH_CRAFTS: BenchCraft[] = [
  // 生命：低阶 1 改造，高阶仍是点金石
  craft(
    "life25",
    "最大生命",
    "prefix",
    "+25 最大生命",
    "1×改造石",
    "nonchaos",
    /最大生命|maximum Life/i,
    { life: 25 },
  ),
  craft(
    "life55",
    "最大生命",
    "prefix",
    "+55 最大生命",
    "2×点金石",
    "nonchaos",
    /最大生命|maximum Life/i,
    { life: 55 },
  ),
  craft(
    "life70",
    "最大生命",
    "prefix",
    "+70 最大生命",
    "4×点金石",
    "nonchaos",
    /最大生命|maximum Life/i,
    { life: 70 },
  ),
  // 魔力：最高档是混沌
  craft(
    "mana34",
    "最大魔力",
    "prefix",
    "+34 最大魔力",
    "3×增幅石",
    "nonchaos",
    /最大魔力|maximum Mana/i,
    { mana: 34 },
  ),
  craft(
    "mana54",
    "最大魔力",
    "prefix",
    "+54 最大魔力",
    "2×混沌石",
    "chaos",
    /最大魔力|maximum Mana/i,
    { mana: 54 },
  ),
  craft(
    "mana74",
    "最大魔力",
    "prefix",
    "+74 最大魔力",
    "4×混沌石",
    "chaos",
    /最大魔力|maximum Mana/i,
    { mana: 74 },
  ),
  // 能量护盾
  craft(
    "es25",
    "最大能量护盾",
    "prefix",
    "+25 最大能量护盾",
    "1×点金石",
    "nonchaos",
    /最大能量护盾|maximum Energy Shield/i,
    { energyShield: 25 },
  ),
  craft(
    "es30",
    "最大能量护盾",
    "prefix",
    "+30 最大能量护盾",
    "2×混沌石",
    "chaos",
    /最大能量护盾|maximum Energy Shield/i,
    { energyShield: 30 },
  ),
  // 单抗三档
  craft(
    "fire20",
    "火焰抗性",
    "suffix",
    "+20% 火焰抗性",
    "1×蜕变石",
    "nonchaos",
    /火焰抗性|Fire Resistance/i,
    { res: { fire: 20 } },
  ),
  craft(
    "fire28",
    "火焰抗性",
    "suffix",
    "+28% 火焰抗性",
    "1×点金石",
    "nonchaos",
    /火焰抗性|Fire Resistance/i,
    { res: { fire: 28 } },
  ),
  craft(
    "fire35",
    "火焰抗性",
    "suffix",
    "+35% 火焰抗性",
    "3×混沌石",
    "chaos",
    /火焰抗性|Fire Resistance/i,
    { res: { fire: 35 } },
  ),
  craft(
    "cold20",
    "冰霜抗性",
    "suffix",
    "+20% 冰霜抗性",
    "1×蜕变石",
    "nonchaos",
    /冰霜抗性|Cold Resistance/i,
    { res: { cold: 20 } },
  ),
  craft(
    "cold28",
    "冰霜抗性",
    "suffix",
    "+28% 冰霜抗性",
    "1×点金石",
    "nonchaos",
    /冰霜抗性|Cold Resistance/i,
    { res: { cold: 28 } },
  ),
  craft(
    "cold35",
    "冰霜抗性",
    "suffix",
    "+35% 冰霜抗性",
    "3×混沌石",
    "chaos",
    /冰霜抗性|Cold Resistance/i,
    { res: { cold: 35 } },
  ),
  craft(
    "lightning20",
    "闪电抗性",
    "suffix",
    "+20% 闪电抗性",
    "1×蜕变石",
    "nonchaos",
    /闪电抗性|Lightning Resistance/i,
    { res: { lightning: 20 } },
  ),
  craft(
    "lightning28",
    "闪电抗性",
    "suffix",
    "+28% 闪电抗性",
    "1×点金石",
    "nonchaos",
    /闪电抗性|Lightning Resistance/i,
    { res: { lightning: 28 } },
  ),
  craft(
    "lightning35",
    "闪电抗性",
    "suffix",
    "+35% 闪电抗性",
    "3×混沌石",
    "chaos",
    /闪电抗性|Lightning Resistance/i,
    { res: { lightning: 35 } },
  ),
  // 属性
  craft("str20", "力量", "suffix", "+20 力量", "1×增幅石", "nonchaos", /力量|Strength/i, {
    attrs: { str: 20 },
  }),
  craft("str25", "力量", "suffix", "+25 力量", "2×点金石", "nonchaos", /力量|Strength/i, {
    attrs: { str: 25 },
  }),
  craft("str30", "力量", "suffix", "+30 力量", "2×混沌石", "chaos", /力量|Strength/i, {
    attrs: { str: 30 },
  }),
  craft("dex20", "敏捷", "suffix", "+20 敏捷", "1×增幅石", "nonchaos", /敏捷|Dexterity/i, {
    attrs: { dex: 20 },
  }),
  craft("dex25", "敏捷", "suffix", "+25 敏捷", "2×点金石", "nonchaos", /敏捷|Dexterity/i, {
    attrs: { dex: 25 },
  }),
  craft("dex30", "敏捷", "suffix", "+30 敏捷", "2×混沌石", "chaos", /敏捷|Dexterity/i, {
    attrs: { dex: 30 },
  }),
  craft("int20", "智慧", "suffix", "+20 智慧", "1×增幅石", "nonchaos", /智慧|Intelligence/i, {
    attrs: { int: 20 },
  }),
  craft("int25", "智慧", "suffix", "+25 智慧", "2×点金石", "nonchaos", /智慧|Intelligence/i, {
    attrs: { int: 25 },
  }),
  craft("int30", "智慧", "suffix", "+30 智慧", "2×混沌石", "chaos", /智慧|Intelligence/i, {
    attrs: { int: 30 },
  }),
  // 格挡与全抗只有混沌档
  craft("block7", "格挡攻击", "suffix", "+7% 格挡攻击伤害", "4×混沌石", "chaos", /格挡|Block/i, {}),
  craft(
    "allres12",
    "全元素抗性",
    "suffix",
    "+12% 全元素抗性",
    "1×混沌石",
    "chaos",
    /元素抗性|Elemental Resistances/i,
    { allRes: 12 },
  ),
];

const CRAFTABLE_CLASSES =
  /^(Belts|Rings|Amulets|Helmets|Body Armours|Gloves|Boots|Shields|Quivers|胸甲|头盔|手套|鞋子|腰带|戒指|项链|盾)$/i;

// === 可用性 ===

export function craftableFor(item: ParsedItem): BenchCraft[] {
  if (/Jewels|珠宝/i.test(item.itemClass)) return [];
  if (item.flags.corrupted) return [];
  if (!/rare|magic|稀有|魔法/i.test(item.rarity)) return [];
  if (!CRAFTABLE_CLASSES.test(item.itemClass)) return [];
  if (item.affixes.open <= 0) return [];
  // 已有同组词缀的工艺会被工作台拒绝，直接从候选里去掉
  const existing = item.mods.filter((mod) => mod.kind !== "implicit").map((mod) => mod.text);
  const allowed = BENCH_CRAFTS.filter(
    (entry) => !existing.some((text) => entry.conflicts.test(text)),
  );

  if (!item.affixes.known) return allowed;
  return allowed.filter((entry) =>
    entry.kind === "prefix" ? item.affixes.prefix < 3 : item.affixes.suffix < 3,
  );
}
