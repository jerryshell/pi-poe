import { ParsedItem, StatBlock, subStats } from "./item.ts";
import type { PriceInfo } from "./market.ts";
import type { BenchCraft } from "./craft.ts";

// === 类型 ===

export type ResKey = "fire" | "cold" | "lightning" | "chaos";
const RES_KEYS: ResKey[] = ["fire", "cold", "lightning", "chaos"];
const RES_CN: Record<ResKey, string> = { fire: "火", cold: "冰", lightning: "电", chaos: "混" };

export interface BuildContext {
  name?: string;
  class?: string;
  level?: number;
  league?: string;
  life: number;
  energyShield?: number;
  /** 当前面板抗性（已包含在戴装备）。 */
  resist: Record<ResKey, number>;
  /**
   * 超过上限、面板上被截掉的抗性。
   * 门槛判定要按「面板 + 溢出」算：换掉一件冰抗装不该因为面板已经 75 就被判成破抗。
   */
  resistOverCap?: Partial<Record<ResKey, number>>;
  /** 目标抗性下限，默认 75/75/75/-60。 */
  resistCap?: Partial<Record<ResKey, number>>;
  /** 当前总属性（装备 + 天赋）。 */
  attributes?: Partial<Record<"str" | "dex" | "int", number>>;
  /** 换装后必须满足的属性门槛（技能石需求）。 */
  requirements?: Partial<Record<"str" | "dex" | "int", number>>;
  defenseType?: "life" | "es" | "hybrid" | "evasion" | "armour";
  /** 主技能，导入时从 PoB 读取。 */
  mainSkill?: string;
  /** 每秒生命回复，RF 判断用。 */
  lifeRegen?: number;
  /** 强盗任务选择。角色 API 不返回，导入时必须显式补。 */
  bandit?: string;
  /** 抗性惩罚（0 / -30 / -60）。角色 API 不返回进度，导入时按等级估或手工指定。 */
  resistancePenalty?: number;
  notes?: string;
}

type Dominance = "better" | "worse" | "mixed";
export type Verdict = "换" | "不换" | "看取舍";

export interface CandidateResult {
  item: ParsedItem;
  delta: StatBlock;
  dLife: number;
  dEs: number;
  gates: string[];
  warnings: string[];
  gains: string[];
  dominance: Dominance;
  verdict: Verdict;
  summary: string;
  price?: PriceInfo | null;
  disposal: string;
  /** 只在混沌工艺里才成立的补法，不参与判定。 */
  chaosOptions?: string[];
}

const DEFAULT_CAP: Record<ResKey, number> = { fire: 75, cold: 75, lightning: 75, chaos: -60 };
const ATTACK_ATTRS = ["str", "dex", "int"] as const;
const ATTR_CN = { str: "力量", dex: "敏捷", int: "智力" } as const;

function round(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function signed(n: number, suffix = ""): string {
  if (Math.abs(n) < 0.05) return `±0${suffix}`;
  return `${n > 0 ? "+" : ""}${round(n)}${suffix}`;
}

// === 有效差值 ===

/** 把装备词缀变化折算到「角色实际收益」上。 */
export function effectiveDelta(delta: StatBlock, build: BuildContext) {
  const dLife = delta.life + (delta.lifePct / 100) * build.life;
  const dEs = delta.energyShield + (delta.energyShieldPct / 100) * (build.energyShield ?? 0);
  const res: Record<ResKey, number> = {
    fire: delta.res.fire + delta.allRes,
    cold: delta.res.cold + delta.allRes,
    lightning: delta.res.lightning + delta.allRes,
    chaos: delta.res.chaos,
  };
  return { dLife, dEs, res };
}

// === 换装比较 ===

export function compareCandidate(
  worn: ParsedItem,
  candidate: ParsedItem,
  build: BuildContext,
  craft?: BenchCraft,
): CandidateResult {
  const craftedStats = craft
    ? {
        ...candidate.stats,
        life: candidate.stats.life + craft.stats.life,
        energyShield: candidate.stats.energyShield + craft.stats.energyShield,
        res: {
          fire: candidate.stats.res.fire + craft.stats.res.fire,
          cold: candidate.stats.res.cold + craft.stats.res.cold,
          lightning: candidate.stats.res.lightning + craft.stats.res.lightning,
          chaos: candidate.stats.res.chaos + craft.stats.res.chaos,
        },
        attrs: {
          str: candidate.stats.attrs.str + craft.stats.attrs.str,
          dex: candidate.stats.attrs.dex + craft.stats.attrs.dex,
          int: candidate.stats.attrs.int + craft.stats.attrs.int,
        },
      }
    : candidate.stats;
  const delta = subStats(craftedStats, worn.stats);
  const { dLife, dEs, res } = effectiveDelta(delta, build);
  const caps = { ...DEFAULT_CAP, ...build.resistCap };
  const gates: string[] = [];
  const warnings: string[] = [];
  const gains: string[] = [];

  // 0) 空文本/截断粘贴：没有任何词缀时不能让数值看起来像结论
  if (candidate.mods.length === 0 && candidate.requirements.level == null) {
    warnings.push("候选没有任何词缀，可能是截断的粘贴；以下数值只按白板算");
  }

  // 1) 抗性门槛：换装后是否仍然达标
  for (const key of RES_KEYS) {
    const before = (build.resist?.[key] ?? 0) + (build.resistOverCap?.[key] ?? 0);
    const after = before + res[key];
    if (after >= caps[key]) continue;
    // 角色本来就没满抗（升级期），不要把任何换装都判成破抗
    if (before >= caps[key]) {
      gates.push(
        `${RES_CN[key]}抗 ${round(after)}% < 目标 ${caps[key]}%（缺 ${round(caps[key] - after)}%）`,
      );
    } else {
      warnings.push(
        `${RES_CN[key]}抗 ${round(after)}% / ${caps[key]}%（当前 ${round(before)}%，未满）`,
      );
    }
  }

  // 2) 属性门槛：装备自身需求与技能石需求取较大者
  for (const attr of ATTACK_ATTRS) {
    const need = Math.max(build.requirements?.[attr] ?? 0, candidate.requirements?.[attr] ?? 0);
    if (need <= 0) continue;
    const base = build.attributes?.[attr];
    if (base == null) {
      warnings.push(
        `${ATTR_CN[attr]}需求 ${need}：角色属性未知，无法判断（poe_build import 会带上）`,
      );
      continue;
    }
    const after = base + delta.attrs[attr] + delta.allAttrs;
    if (after < need) {
      gates.push(`${ATTR_CN[attr]} ${round(after)} < 需求 ${need}（缺 ${round(need - after)}）`);
    }
  }

  // 3) 等级门槛：稀有件的需求等级由词缀抬高，只按基底算会错判成能穿
  const needLevel = candidate.requirements?.level;
  if (build.level != null && needLevel != null && needLevel > build.level) {
    gates.push(`需求等级 ${needLevel} > 当前 ${build.level}`);
  } else if (build.level != null && needLevel == null && (candidate.itemLevel ?? 0) > build.level) {
    // 贴过来的交易文本常常没有 Requirements 行，这时只能给上限，不能默认能穿
    warnings.push(`需求等级未提供（物品等级 ${candidate.itemLevel}），装备前按 ALT 确认`);
  }

  // 4) 职业限制
  const restricted = candidate.classRestriction;
  if (restricted && build.class && !restricted.toLowerCase().includes(build.class.toLowerCase())) {
    gates.push(`职业限制 ${restricted}（当前 ${build.class}）`);
  }

  // 5) 生命池：软告警，不直接拦
  const poolDelta = dLife + dEs;
  if (poolDelta <= -250) {
    warnings.push(`有效生命池 ${signed(poolDelta)}，换上去会明显变脆`);
  } else if (poolDelta > 0) {
    gains.push(`生命池 ${signed(poolDelta)}`);
  }

  if (dEs !== 0) gains.push(`护盾 ${signed(dEs)}`);
  if (delta.mana !== 0) gains.push(`魔力 ${signed(delta.mana)}`);
  if (delta.moveSpeed !== 0) gains.push(`移速 ${signed(delta.moveSpeed, "%")}`);
  if (delta.attackSpeed !== 0) gains.push(`攻速 ${signed(delta.attackSpeed, "%")}`);
  if (delta.castSpeed !== 0) gains.push(`施法速度 ${signed(delta.castSpeed, "%")}`);
  if (delta.damagePct !== 0) gains.push(`增伤 ${signed(delta.damagePct, "%")}`);
  if (delta.critMulti !== 0) gains.push(`暴伤 ${signed(delta.critMulti, "%")}`);

  let resSum = 0;
  for (const key of RES_KEYS) resSum += res[key];

  // 6) 特殊词缀：数值轴之外的东西，必须交给 PoB / 人工
  const special = candidate.unrecognised.filter(
    (line) => !/^(Corrupted|Mirrored|Synthesised Item)$/i.test(line),
  );
  if (craft) {
    warnings.push(`工艺：${craft.mod}（${craft.cost}）`);
    if (!candidate.affixes.known) {
      warnings.push("空位类型未知，工艺前需在工作台确认前后缀");
    }
  }
  if (special.length > 0) {
    warnings.push(
      `${special.length} 条未量化词缀：${special.slice(0, 3).join("；")}${special.length > 3 ? " …" : ""}`,
    );
  }
  if (candidate.flags.abyssSocket) {
    warnings.push("带深渊插槽：珠宝收益需要 PoB 才能计入");
  }
  if (candidate.flags.corrupted && candidate.rarity === "Rare") {
    warnings.push("已污染：不能再改词缀，只能换");
  }

  // 5) Pareto：只看「有意义的轴」，属性交给门槛判断
  const axes = {
    life: round(dLife),
    es: round(dEs),
    defence: round((delta.armour + delta.evasion) * 0.5),
    res: round(resSum),
    move: round(delta.moveSpeed),
    speed: round(delta.attackSpeed * 2 + delta.damagePct + delta.critMulti * 2),
  };
  const values = Object.values(axes);
  const better = values.every((v) => v >= -0.01) && values.some((v) => v > 0.01);
  const worse = values.every((v) => v <= 0.01) && values.some((v) => v < -0.01);
  const dominance: Dominance = better ? "better" : worse ? "worse" : "mixed";

  let verdict: Verdict;
  if (gates.length > 0) verdict = "不换";
  else if (dominance === "better") verdict = "换";
  else if (dominance === "worse") verdict = "不换";
  else verdict = "看取舍";

  // 纯数值占优但带未量化特效（unique 特效、触发类）时，不能直接判为「换」
  if (verdict === "换" && special.length > 0) verdict = "看取舍";

  const summary = [
    `生命 ${signed(dLife)}`,
    `护盾 ${signed(dEs)}`,
    ...RES_KEYS.filter((k) => Math.abs(res[k]) > 0.01).map(
      (k) => `${RES_CN[k]}抗 ${signed(res[k])}`,
    ),
  ].join(" · ");

  return {
    item: candidate,
    delta,
    dLife,
    dEs,
    gates,
    warnings,
    gains,
    dominance,
    verdict,
    summary,
    disposal: disposalFor(verdict, null),
  };
}

// === 处置建议 ===

export function disposalFor(
  verdict: Verdict,
  price: PriceInfo | null | undefined,
  canList = true,
): string {
  if (!canList) {
    if (price) {
      const ref = `参考 ${round(price.chaosValue)}c（可买入，不可上架）`;
      return verdict === "换" ? `装备它；旧件入库，${ref}` : `留用或 dump tab，${ref}`;
    }
    return verdict === "换"
      ? "装备它；旧件入库（无付费仓库页，无法上架）"
      : "入库或 dump tab；免费账号不能上架，卖 NPC 只值碎片";
  }
  const sample =
    price && price.count > 0 && price.count < 5 ? `；样本 ${price.count}，价格可能失真` : "";
  if (verdict === "换") {
    if (price && price.chaosValue >= 20) {
      return `装备它（参考 ${round(price.chaosValue)}c，别卖）${sample}；旧件再单独定价`;
    }
    return "装备它；旧件先定价，再决定挂店还是入库";
  }
  if (price == null) {
    return "先查价：稀有装备卖 NPC 只值蜕变石碎片，通常不划算";
  }
  const chaos = price.chaosValue;
  if (chaos >= 20) return `挂店（参考 ${round(chaos)}c）${sample}`;
  if (chaos >= 5) return `挂店或留用（参考 ${round(chaos)}c）${sample}`;
  return `入库备选（${round(chaos)}c，别为这点钱占背包）${sample}`;
}

// === 批量比较 ===

export function compareAll(
  worn: ParsedItem,
  candidates: ParsedItem[],
  build: BuildContext,
  prices?: (item: ParsedItem) => PriceInfo | null | undefined,
): CandidateResult[] {
  return candidates.map((c) => {
    const result = compareCandidate(worn, c, build);
    if (prices) {
      const price = prices(c);
      result.price = price ?? null;
      result.disposal = disposalFor(result.verdict, price ?? null);
    }
    return result;
  });
}

// === 参考分 ===

/** 参考分：只用于排序，不用于拍板。 */
export function score(result: CandidateResult): number {
  const d = result.delta;
  return (
    result.dLife * 1 +
    result.dEs * 0.5 +
    d.armour * 0.1 +
    d.evasion * 0.1 +
    (d.res.fire + d.res.cold + d.res.lightning + d.res.chaos + d.allRes * 3) * 8 +
    d.moveSpeed * 20 +
    d.attackSpeed * 10 +
    d.damagePct * 4
  );
}

// === 摘要 ===

export function describeBuild(build: BuildContext): string {
  const caps = { ...DEFAULT_CAP, ...build.resistCap };
  const bits: string[] = [];
  if (build.name) bits.push(build.name);
  if (build.class) bits.push(`${build.class}${build.level ? ` ${build.level}` : ""}`);
  if (build.mainSkill) bits.push(build.mainSkill);
  if (build.lifeRegen) bits.push(`秒回 ${Math.round(build.lifeRegen)}`);
  if (build.league) bits.push(build.league);
  const res = RES_KEYS.map((k) => {
    const over = build.resistOverCap?.[k] ?? 0;
    const shown = `${RES_CN[k]} ${round(build.resist?.[k] ?? 0)}/${caps[k]}`;
    return over > 0 ? `${shown}（超 ${round(over)}）` : shown;
  }).join(" · ");
  return `${bits.join(" · ")}｜生命 ${build.life}｜${res}`;
}
