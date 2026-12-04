/**
 * PoE 物品文本解析器（游戏内复制格式）。
 *
 * 只做「结构化」这一件事：把整段物品文本拆成 header / requirements / mods，
 * 并抽取可以直接相加减的数值轴（生命、抗性、属性、移速…）。
 * 不做数值推断——那属于 evaluate.ts 或 Path of Building 的职责。
 */

// === 类型 ===

type ModKind = "implicit" | "explicit" | "crafted" | "fractured" | "enchant" | "unknown";

// === 数值轴 ===

export interface StatBlock {
  life: number;
  lifePct: number;
  mana: number;
  energyShield: number;
  energyShieldPct: number;
  armour: number;
  armourPct: number;
  evasion: number;
  evasionPct: number;
  res: { fire: number; cold: number; lightning: number; chaos: number };
  allRes: number;
  attrs: { str: number; dex: number; int: number };
  allAttrs: number;
  moveSpeed: number;
  attackSpeed: number;
  castSpeed: number;
  damagePct: number;
  addedDamage: number;
  critChance: number;
  critMulti: number;
  flaskEffect: number;
  flaskDuration: number;
  flaskCharges: number;
  stunRecovery: number;
  lifeRegen: number;
}

export function emptyStats(): StatBlock {
  return {
    life: 0,
    lifePct: 0,
    mana: 0,
    energyShield: 0,
    energyShieldPct: 0,
    armour: 0,
    armourPct: 0,
    evasion: 0,
    evasionPct: 0,
    res: { fire: 0, cold: 0, lightning: 0, chaos: 0 },
    allRes: 0,
    attrs: { str: 0, dex: 0, int: 0 },
    allAttrs: 0,
    moveSpeed: 0,
    attackSpeed: 0,
    castSpeed: 0,
    damagePct: 0,
    addedDamage: 0,
    critChance: 0,
    critMulti: 0,
    flaskEffect: 0,
    flaskDuration: 0,
    flaskCharges: 0,
    stunRecovery: 0,
    lifeRegen: 0,
  };
}

export function subStats(a: StatBlock, b: StatBlock): StatBlock {
  const out = emptyStats();
  out.life = a.life - b.life;
  out.lifePct = a.lifePct - b.lifePct;
  out.mana = a.mana - b.mana;
  out.energyShield = a.energyShield - b.energyShield;
  out.energyShieldPct = a.energyShieldPct - b.energyShieldPct;
  out.armour = a.armour - b.armour;
  out.armourPct = a.armourPct - b.armourPct;
  out.evasion = a.evasion - b.evasion;
  out.evasionPct = a.evasionPct - b.evasionPct;
  out.res.fire = a.res.fire - b.res.fire;
  out.res.cold = a.res.cold - b.res.cold;
  out.res.lightning = a.res.lightning - b.res.lightning;
  out.res.chaos = a.res.chaos - b.res.chaos;
  out.allRes = a.allRes - b.allRes;
  out.attrs.str = a.attrs.str - b.attrs.str;
  out.attrs.dex = a.attrs.dex - b.attrs.dex;
  out.attrs.int = a.attrs.int - b.attrs.int;
  out.allAttrs = a.allAttrs - b.allAttrs;
  out.moveSpeed = a.moveSpeed - b.moveSpeed;
  out.attackSpeed = a.attackSpeed - b.attackSpeed;
  out.castSpeed = a.castSpeed - b.castSpeed;
  out.damagePct = a.damagePct - b.damagePct;
  out.addedDamage = a.addedDamage - b.addedDamage;
  out.critChance = a.critChance - b.critChance;
  out.critMulti = a.critMulti - b.critMulti;
  out.flaskEffect = a.flaskEffect - b.flaskEffect;
  out.flaskDuration = a.flaskDuration - b.flaskDuration;
  out.flaskCharges = a.flaskCharges - b.flaskCharges;
  out.stunRecovery = a.stunRecovery - b.stunRecovery;
  out.lifeRegen = a.lifeRegen - b.lifeRegen;
  return out;
}

export interface ParsedItem {
  raw: string;
  itemClass: string;
  rarity: string;
  name: string;
  baseType: string;
  itemLevel?: number;
  quality?: number;
  /** 孔数：换装时四连/五连比词缀更关键。 */
  sockets?: number;
  /** 最长连线条数（同一 group 内相邻的孔）。 */
  links?: number;
  /** 每孔里的宝石，按孔序；空孔是空字符串。 */
  socketed?: string[];
  /** 职业限制（例如 `Requires Class Witch`）：换装时的硬门槛。 */
  classRestriction?: string;
  requirements: { level?: number; str?: number; dex?: number; int?: number };
  mods: { text: string; kind: ModKind }[];
  stats: StatBlock;
  flags: {
    corrupted: boolean;
    mirrored: boolean;
    unidentified: boolean;
    synthesised: boolean;
    abyssSocket: boolean;
    unique: boolean;
  };
  note?: string;
  /** 词缀位占用：工艺工作台要看还有没有空位。 */
  affixes: {
    prefix: number;
    suffix: number;
    crafted: number;
    open: number;
    /** 中文高级注解能精确到前缀/后缀；否则只知道总数。 */
    known: boolean;
  };
  /** 未能归入任何数值轴的行（unique 特效、触发类词缀等）。这些必须交给 PoB / 人工判断。 */
  unrecognised: string[];
}

// === 词缀清洗 ===

const SEP = /^-{5,}$/;
// explicit 不是游戏内标签，但仓库还原文本用 `(explicit)` 标注来源，必须同样剥掉
const TAG_RE = /\((implicit|explicit|crafted|fractured|enchant|augmented|unmet|scourge)\)\s*$/i;

function clean(line: string): string {
  return line.replace(TAG_RE, "").trim();
}

function tagOf(line: string): ModKind | null {
  const m = line.match(TAG_RE);
  if (!m) return null;
  const t = m[1].toLowerCase();
  if (t === "implicit") return "implicit";
  if (t === "explicit" || t === "augmented") return "explicit";
  if (t === "crafted") return "crafted";
  if (t === "fractured") return "fractured";
  if (t === "enchant") return "enchant";
  return null;
}

/** 取第一个数字；`(15-30)` 取中值。 */
export function firstNumber(text: string): number | null {
  const range = text.match(/\((\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\)/);
  if (range) return (parseFloat(range[1]) + parseFloat(range[2])) / 2;
  const m = text.match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

function addRes(stats: StatBlock, kind: "fire" | "cold" | "lightning" | "chaos", value: number) {
  stats.res[kind] += value;
}

/**
 * 把一行词缀写入数值轴。命中返回 true。
 * 顺序敏感：先匹配更具体的模式。
 */
/** 中文客户端与汉化补丁的常见词缀。数值在前，范围 (85-99) 先剥掉。 */
// === 通用词缀 ===

function applyStatLine(stats: StatBlock, rawLine: string): boolean {
  // `+5% increased ...` 这种写法在物品文本里偶尔出现，先去掉多余的加号
  const cleaned = clean(rawLine);
  const line = /^\+\d+(?:\.\d+)?% (?:increased|reduced)/i.test(cleaned)
    ? cleaned.slice(1)
    : cleaned;
  let m: RegExpMatchArray | null;

  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to maximum Life$/i))) {
    stats.life += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to maximum Mana$/i))) {
    stats.mana += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased maximum Life$/i))) {
    stats.lifePct += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to maximum Energy Shield$/i))) {
    stats.energyShield += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Energy Shield$/i))) {
    stats.energyShieldPct += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to Armour and Evasion Rating$/i))) {
    stats.armour += +m[1];
    stats.evasion += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to Armour$/i))) {
    stats.armour += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Armour$/i))) {
    stats.armourPct += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to Evasion Rating$/i))) {
    stats.evasion += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Evasion Rating$/i))) {
    stats.evasionPct += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to all Attributes$/i))) {
    stats.allAttrs += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?) to (Strength|Dexterity|Intelligence)$/i))) {
    const v = +m[1];
    const key = m[2].toLowerCase();
    if (key === "strength") stats.attrs.str += v;
    if (key === "dexterity") stats.attrs.dex += v;
    if (key === "intelligence") stats.attrs.int += v;
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?)% to all Elemental Resistances$/i))) {
    stats.allRes += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?)% to all Resistances$/i))) {
    stats.allRes += +m[1];
    addRes(stats, "chaos", +m[1]);
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?)% to (Fire|Cold|Lightning|Chaos) Resistance$/i))) {
    addRes(stats, m[2].toLowerCase() as "fire" | "cold" | "lightning" | "chaos", +m[1]);
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Movement Speed$/i))) {
    stats.moveSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Cast Speed$/i))) {
    stats.castSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Attack Speed$/i))) {
    stats.attackSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?)% to (Global )?Critical Strike Multiplier$/i))) {
    stats.critMulti += +m[1];
    return true;
  }
  if ((m = line.match(/^\+(\d+(?:\.\d+)?)% to (Global )?Critical Strike Chance$/i))) {
    stats.critChance += +m[1];
    return true;
  }
  if (
    (m = line.match(
      /^Adds (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?) (Physical|Fire|Cold|Lightning|Chaos) Damage$/i,
    ))
  ) {
    stats.addedDamage += (+m[1] + +m[2]) / 2;
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased (Physical )?Damage$/i))) {
    stats.damagePct += +m[1];
    return true;
  }
  if ((m = line.match(/^Regenerate ([\d.]+)% of Life per second$/i))) {
    stats.lifeRegen += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Stun and Block Recovery$/i))) {
    stats.stunRecovery += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Flask Effect$/i))) {
    stats.flaskEffect += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Flask Effect Duration$/i))) {
    stats.flaskDuration += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)% increased Flask Charges gained$/i))) {
    stats.flaskCharges += +m[1];
    return true;
  }
  if (
    (m = line.match(
      /^\+(\d+(?:\.\d+)?) to (Strength|Dexterity|Intelligence) and (Strength|Dexterity|Intelligence)$/i,
    ))
  ) {
    const v = +m[1];
    for (const key of [m[2].toLowerCase(), m[3].toLowerCase()]) {
      if (key === "strength") stats.attrs.str += v;
      if (key === "dexterity") stats.attrs.dex += v;
      if (key === "intelligence") stats.attrs.int += v;
    }
    return true;
  }
  return applyChineseStatLine(stats, line);
}

// === 中文词缀 ===

function applyChineseStatLine(stats: StatBlock, rawLine: string): boolean {
  const line = rawLine.replace(/\s*[（(]\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?[)）]/g, "").trim();
  let m: RegExpMatchArray | null;

  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*最大生命$/))) {
    stats.life += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*最大魔力$/))) {
    stats.mana += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*最大能量护盾$/))) {
    stats.energyShield += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*点?(?:闪避值|闪避等级)$/))) {
    stats.evasion += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*点?护甲$/))) {
    stats.armour += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)%\s*(?:全部元素抗性|全部抗性)$/))) {
    stats.allRes += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)%\s*(火焰|冰霜|闪电|混沌)抗性$/))) {
    const key = { 火焰: "fire", 冰霜: "cold", 闪电: "lightning", 混沌: "chaos" }[m[2] as "火焰"];
    stats.res[key as "fire"] += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*(力量|敏捷|智慧)$/))) {
    const key = { 力量: "str", 敏捷: "dex", 智慧: "int" }[m[2] as "力量"];
    stats.attrs[key as "str"] += +m[1];
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*(力量|敏捷|智慧)和(力量|敏捷|智慧)$/))) {
    const v = +m[1];
    for (const key of [m[2], m[3]]) {
      if (key === "力量") stats.attrs.str += v;
      if (key === "敏捷") stats.attrs.dex += v;
      if (key === "智慧") stats.attrs.int += v;
    }
    return true;
  }
  if ((m = line.match(/^施法速度加快\s*(\d+(?:\.\d+)?)%$/))) {
    stats.castSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^攻击附加\s*\d+\s*-\s*\d+\s*基础物理伤害$/))) {
    const [low, high] = line.match(/\d+/g) ?? [];
    if (low && high) stats.addedDamage += (+low + +high) / 2;
    return true;
  }
  if ((m = line.match(/^\+?(\d+(?:\.\d+)?)\s*(?:全部|全)属性$/))) {
    stats.allAttrs += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)%\s*增加移动速度$/))) {
    stats.moveSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)%\s*增加攻击速度$/))) {
    stats.attackSpeed += +m[1];
    return true;
  }
  if ((m = line.match(/^(\d+(?:\.\d+)?)%\s*增加(?:法术|攻击)?伤害$/))) {
    stats.damagePct += +m[1];
    return true;
  }
  return false;
}

// === 物品解析 ===

/**
 * 护甲件上的本地防御词缀：属性行已经是最终值，词缀不再重复累加。
 * 只对已有对应属性行的类型生效，首饰上的同名词缀仍然是全局加成。
 */
function isLocalDefence(text: string, local: Set<"armour" | "evasion" | "energyShield">): boolean {
  if (local.size === 0) return false;
  const line = text
    .replace(/\(\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*\)/g, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  if (local.has("armour") && /^\+?\d+\s*(to Armour|点?护甲)$/i.test(line)) return true;
  if (local.has("evasion") && /^\+?\d+\s*(to Evasion Rating|点?(闪避值|闪避等级))$/i.test(line))
    return true;
  if (local.has("energyShield") && /^\+?\d+\s*(to maximum Energy Shield|最大能量护盾)$/i.test(line))
    return true;
  return false;
}

/** 解析游戏内的单行需求：`Requires Level 21, 34 Str, 34 Int`。 */
function applyRequiresLine(item: ParsedItem, line: string): void {
  const level = line.match(/Level\s*(\d+)/i);
  if (level) item.requirements.level = +level[1];
  for (const [label, key] of [
    ["Str", "str"],
    ["Dex", "dex"],
    ["Int", "int"],
  ] as const) {
    const hit = line.match(new RegExp(`(\\d+)\\s*${label}`, "i"));
    if (hit) item.requirements[key] = +hit[1];
  }
}

/**
 * 孔位行两种写法都认：游戏内 `B-B-B-R B`（空格分组）与仓库生成的 `5 (5-link)`。
 * 空格把不同连线分开，所以最长那段就是最大连数。
 */
function applySockets(item: ParsedItem, line: string): void {
  const value = line.replace(/^[^:：]*[:：]\s*/, "");
  const linkMatch = value.match(/\((\d+)-link\)/i);
  if (linkMatch) {
    item.links = +linkMatch[1];
    item.sockets = firstNumber(value) ?? item.links;
    return;
  }
  const colors = value.replace(/\(.*?\)/g, "").trim();
  const groups = colors.split(/\s+/).filter(Boolean);
  item.sockets = groups.reduce((sum, group) => sum + group.replace(/-/g, "").length, 0);
  item.links = Math.max(0, ...groups.map((group) => group.replace(/-/g, "").length));
}

export function parseItem(raw: string): ParsedItem {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (SEP.test(line.trim())) {
      blocks.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  blocks.push(current);

  const item: ParsedItem = {
    raw,
    itemClass: "",
    rarity: "Unknown",
    name: "",
    baseType: "",
    requirements: {},
    mods: [],
    stats: emptyStats(),
    flags: {
      corrupted: false,
      mirrored: false,
      unidentified: false,
      synthesised: false,
      abyssSocket: false,
      unique: false,
    },
    unrecognised: [],
    affixes: { prefix: 0, suffix: 0, crafted: 0, open: 0, known: false },
  };

  const header = (blocks[0] ?? []).map((l) => l.trim()).filter(Boolean);
  let i = 0;
  const classLine = header[i]?.match(/^(?:Item Class|物\s*品\s*类\s*别)\s*[:：]\s*(.+)$/i);
  if (classLine) {
    item.itemClass = classLine[1].trim();
    i += 1;
  }
  const rarityLine = header[i]?.match(/^(?:Rarity|稀\s*有\s*度)\s*[:：]\s*(.+)$/i);
  if (rarityLine) {
    item.rarity = rarityLine[1].trim();
    i += 1;
  }
  item.name = header[i] ?? "";
  item.baseType = header[i + 1] ?? item.name;
  item.flags.unique = /unique|传奇|唯一/i.test(item.rarity);

  let seenModBlock = 0;

  // 孔位行可能在独立分区，也可能跟 Item Level 同段，先整体扫一遍
  const localDefence = new Set<"armour" | "evasion" | "energyShield">();
  for (const line of blocks.flat()) {
    const text = line.trim();
    if (/^(Sockets|插槽)\s*[:：]/i.test(text)) applySockets(item, text);
    const restricted =
      text.match(/^Requires Class\s+(.+)$/i) ?? text.match(/^需要职业\s*[:：]?\s*(.+)$/);
    if (restricted) item.classRestriction = restricted[1].trim();
    // PoB 自带导出格式用 `LevelReq:` 记需求等级
    if (/^LevelReq\s*[:：]/i.test(text)) {
      const value = firstNumber(text);
      if (value != null) item.requirements.level = value;
    }
    const gem = text.match(/^Socket\s*(\d+)\s*[:：]\s*(.+)$/i);
    if (gem) {
      const index = Number(gem[1]) - 1;
      const list = (item.socketed ??= []);
      while (list.length <= index) list.push("");
      list[index] = gem[2].trim();
    }
    // 游戏内是单行：`Requires Level 21, 34 Str, 34 Int`
    if (/^Requires Level/i.test(text)) applyRequiresLine(item, text);
    // 装备自带的护甲/闪避/护盾来自属性行，不是词缀；漏掉会把胸甲的护盾算成 0
    const defence = text.match(
      /^(Armour|Evasion Rating|Energy Shield|护甲|闪避值|能量护盾)\s*[:：]\s*([\d,]+)/i,
    );
    if (!defence) continue;
    const value = Number(defence[2].replace(/,/g, ""));
    const key = defence[1].toLowerCase();
    if (key === "armour" || key === "护甲") {
      item.stats.armour += value;
      localDefence.add("armour");
    } else if (key === "energy shield" || key === "能量护盾") {
      item.stats.energyShield += value;
      localDefence.add("energyShield");
    } else {
      item.stats.evasion += value;
      localDefence.add("evasion");
    }
  }

  for (const block of blocks.slice(1)) {
    const body = block.map((l) => l.trim()).filter(Boolean);
    if (body.length === 0) continue;
    const head = body[0];

    if (/^(Requirements|需求)\s*[:：]?$/i.test(head)) {
      for (const line of body.slice(1)) {
        const m = line.match(/^(Level|Str|Dex|Int|等级|力量|敏捷|智慧)\s*[:：]\s*(\d+)$/i);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const value = +m[2];
        if (key === "level" || key === "等级") item.requirements.level = value;
        if (key === "str" || key === "力量") item.requirements.str = value;
        if (key === "dex" || key === "敏捷") item.requirements.dex = value;
        if (key === "int" || key === "智慧") item.requirements.int = value;
      }
      continue;
    }

    if (/^(Item Level|物品等级)\s*[:：]/i.test(head)) {
      const v = firstNumber(head);
      if (v != null) item.itemLevel = v;
      continue;
    }

    if (/^(Quality|品质)\s*[:：]/i.test(head)) {
      const v = firstNumber(head);
      if (v != null) item.quality = v;
      continue;
    }

    if (/^(Sockets|插槽)\s*[:：]/i.test(head)) continue;

    if (/^(Armour|Evasion Rating|Energy Shield|护甲|闪避值|能量护盾)\s*[:：]/i.test(head)) continue;

    if (/^(Level|Map Tier|Stack Size|League|Radius|闪避等级)\s*[:：]/i.test(head)) {
      continue;
    }

    if (body.length === 1 && /^Corrupted$/i.test(head)) {
      item.flags.corrupted = true;
      continue;
    }
    if (body.length === 1 && /^Mirrored$/i.test(head)) {
      item.flags.mirrored = true;
      continue;
    }
    if (body.length === 1 && /^Unidentified$/i.test(head)) {
      item.flags.unidentified = true;
      continue;
    }
    if (/^Note:/i.test(head)) {
      item.note = head.replace(/^Note:\s*/i, "");
      continue;
    }
    if (/^Has \d+ Abyssal Socket/i.test(head)) {
      item.flags.abyssSocket = true;
      continue;
    }
    if (/^Synthesised Item$/i.test(head)) {
      item.flags.synthesised = true;
      continue;
    }

    // 词缀块：逐行判断 tag
    seenModBlock += 1;
    const tagged = body.some((l) => tagOf(l) !== null);
    const kind: ModKind = tagged
      ? (tagOf(body[0]) ?? "explicit")
      : seenModBlock === 1 && body.length === 1
        ? "implicit"
        : "explicit";

    for (const line of body) {
      // 汉化补丁的高级词缀说明：{ 前缀属性 "丰腴的" (等阶：7) — 生命 }
      if (line.trim().startsWith("{")) {
        if (line.includes("前缀")) item.affixes.prefix += 1;
        if (line.includes("后缀")) item.affixes.suffix += 1;
        if (line.includes("前缀") || line.includes("后缀")) item.affixes.known = true;
        continue;
      }
      const k = tagOf(line) ?? kind;
      const text = clean(line);
      item.mods.push({ text, kind: k });
      // 护甲件的 `+X to Armour / Evasion Rating / maximum Energy Shield` 是本地词缀，
      // 属性行已经把它算进最终数值了，再加一遍就是双重计数
      const handled = isLocalDefence(text, localDefence) || applyStatLine(item.stats, line);
      if (!handled) item.unrecognised.push(text);
    }
  }

  item.affixes.crafted = item.mods.filter((mod) => mod.kind === "crafted").length;
  if (!item.affixes.known) {
    const explicit = item.mods.filter(
      (mod) => mod.kind === "explicit" || mod.kind === "fractured",
    ).length;
    const max = /magic|魔法/i.test(item.rarity) ? 2 : 6;
    const used = explicit + item.affixes.crafted;
    item.affixes.prefix = 0;
    item.affixes.suffix = 0;
    item.affixes.open = Math.max(0, max - used);
  } else {
    const max = /magic|魔法/i.test(item.rarity) ? 2 : 6;
    const used = item.affixes.prefix + item.affixes.suffix + item.affixes.crafted;
    item.affixes.open = Math.max(0, max - used);
  }

  return item;
}

/** 一行摘要，给表格首列用。 */
// === 辅助 ===

export function summarize(item: ParsedItem): string {
  const bits = [item.name];
  if (item.baseType && item.baseType !== item.name) bits.push(`(${item.baseType})`);
  if (item.itemLevel != null) bits.push(`iLvl ${item.itemLevel}`);
  return bits.join(" ");
}

/** 解析失败时给模型/用户看的信号。 */
export function looksLikeItem(text: string): boolean {
  return (
    /^Item Class:/m.test(text) ||
    /^Rarity:/m.test(text) ||
    /^物\s*品\s*类\s*别/m.test(text) ||
    /^稀\s*有\s*度/m.test(text)
  );
}
