/**
 * 角色快照的导入与新鲜度。
 *
 * PoB 调用由调用方注入：扩展层传 `ctx.executeTool`，测试传假函数。
 * 这样「快照等级落后就补导」这条判断不依赖 MCP、账号与网络也能验，
 * 而解析「生命取哪一列」「主组怎么定」只写一份，两边不会分叉。
 */

import type { BuildContext } from "./evaluate.ts";
import { loadSession } from "./session.ts";
import { loadBuildFile, saveBuildFile } from "./store.ts";
import { readToolOutcome } from "./tool-result.ts";
import type { SyncState } from "./sync.ts";

/** 调用 PoB MCP 工具，参数里的工具名不带 `mcp__poe_pob__` 前缀。 */
export type PobCall = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

const BANDITS = ["None", "Alira", "Kraityn", "Oak"] as const;
type Bandit = (typeof BANDITS)[number];

/** 把命令行/工具参数里的强盗名收敛成 PoB 认得的值。 */
export function normalizeBandit(raw: string): Bandit | null {
  const found = BANDITS.find((bandit) => bandit.toLowerCase() === raw.trim().toLowerCase());
  return found ?? null;
}

/**
 * 抗性惩罚只能按进度估：角色 API 不返回 Act。
 *
 * Act 1-4 没有惩罚；Act 5 Kitava 后 -30；Act 10 Kitava 后 -60。
 * 边界按等级粗分，宁可高估惩罚（低估抗性）也不要把破抗的装备判成安全。
 */
function estimateResistancePenalty(level: number | undefined): number {
  if (level == null) return -60;
  if (level < 40) return 0;
  if (level < 68) return -30;
  return -60;
}

export function normalizePenalty(raw: string): number | null {
  const value = Number(raw);
  return value === 0 || value === -30 || value === -60 ? value : null;
}

interface ImportOptions {
  cwd: string;
  account: string;
  character: string;
  realm?: "pc" | "xbox" | "sony";
  bandit?: Bandit;
  resistancePenalty?: number;
  /** 写回 build.json 之后的通知；扩展层用它刷新状态栏。 */
  onSaved?: (build: BuildContext) => void | Promise<void>;
}

function importNotes(bandit: Bandit, penalty: number): string {
  return `由 PoB 角色导入生成（bandit ${bandit}，抗性惩罚 ${penalty}）。技能石属性需求仍需手工写进 requirements，未量化词缀交给 compare_items。`;
}

// === PoB 调用 ===

/** PoB 工具缺席时的补救提示；其他错误返回空串。 */
export function pobDownHint(message: string): string {
  return /unknown tool|not found/i.test(message)
    ? "（PoB MCP 未连接或未启用：先 bun cli.ts pob，再在项目内重启 pi）"
    : "";
}

export async function pobText(
  call: PobCall,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { text, failed } = readToolOutcome((await call(tool, args)) as never);
  if (failed) throw new Error(`${tool}: ${(text || "无输出").replace(/^Error:\s*/, "")}`);
  return text;
}

// === 导入 ===

export async function importCharacterBuild(
  call: PobCall,
  options: ImportOptions,
): Promise<{ build: BuildContext; mainGroup?: number; warnings: string[] }> {
  const realm = options.realm ?? "pc";
  const previous = await loadBuildFile(options.cwd);
  const warnings: string[] = [];

  // 角色 API 只给天赋与装备，不给强盗选择和 Act 进度。PoB 里这两项缺省的后果是
  // 抗性少 15（Alira）到 45（Alira + Act 10 惩罚），换装门槛会全错。
  const storedBandit = previous?.bandit != null ? normalizeBandit(previous.bandit) : undefined;
  let bandit = options.bandit ?? storedBandit;
  if (bandit == null) {
    bandit = "None";
    warnings.push(
      "强盗选择未记录，按 Kill all 计；若选的是 Alira，重跑 `bun cli.ts import --bandit Alira`。",
    );
  }
  const report = await pobText(call, "lua_import_character", {
    account_name: options.account,
    character_name: options.character,
    realm,
    bandit,
  });
  const info = await pobText(call, "lua_get_build_info", {});
  const field = (key: string) => info.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim();
  const level = Number(field("Level")) || previous?.level;
  const penalty =
    options.resistancePenalty ?? previous?.resistancePenalty ?? estimateResistancePenalty(level);
  if (options.resistancePenalty == null && previous?.resistancePenalty == null) {
    warnings.push(
      `抗性惩罚未指定，按等级 ${level ?? "?"} 估为 ${penalty}；与游戏进度不符时用 --penalty 指定。`,
    );
  }
  await pobText(call, "set_config", { config_name: "resistancePenalty", value: penalty });

  let statsText = await pobText(call, "lua_get_stats", { category: "all" });
  for (let attempt = 0; attempt < 3 && !/^Life:/m.test(statsText); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    statsText = await pobText(call, "lua_get_stats", { category: "all" });
  }
  // 溢出抗性只在 defense 类目里返回，all 里没有；缺了它，换掉一件抗性装会被误判成破抗
  const defenseText = await pobText(call, "lua_get_stats", { category: "defense" });

  // PoB 的角色导入不保证把主连设成「主组」：实测出现过主组落在盾牌的
  // Flame Dash + Holy Flame Totem 上，于是导入报的主技能和后续 DPS 全跟着错。
  // 同一组里还可能有多个主动技能，PoB 只算选中的那一个：Vaal Absolution 排第一时
  // 整组 DPS 为空，切到第二项 Absolution 才有数字。组与主动技能一起枚举，
  // 取伤害最高的一项固定为主组。
  let mainSkill: string | undefined;
  let mainGroup: number | undefined;
  let mainSkillIndex: number | undefined;
  try {
    const setup = await pobText(call, "get_skill_setup", { main_only: false });
    const chunks = setup.split(/\*\*Group (\d+)[^\n]*\*\*/).slice(1);
    const groups: { index: number; skills: string[] }[] = [];
    for (let i = 0; i < chunks.length; i += 2) {
      groups.push({
        index: Number(chunks[i]),
        skills: (chunks[i + 1]?.match(/Active Skills:\s*(.+)/)?.[1] ?? "")
          .split(",")
          .map((skill) => skill.trim())
          .filter(Boolean),
      });
    }
    let best = -1;
    for (const group of groups) {
      for (let index = 1; index <= group.skills.length; index += 1) {
        try {
          await pobText(call, "set_main_skill", {
            group_index: group.index,
            active_skill_index: index,
          });
          const text = await pobText(call, "lua_get_stats", { category: "offense" });
          const num = (key: string) => {
            const n = Number(text.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1]);
            return Number.isFinite(n) ? n : 0;
          };
          const score = Math.max(num("TotalDPS"), num("MinionCombinedDPS"));
          if (score > best) {
            best = score;
            mainSkill = group.skills[index - 1];
            mainGroup = group.index;
            mainSkillIndex = index;
          }
        } catch {
          /* 单项算不出来就跳过 */
        }
      }
    }
    if (mainGroup != null) {
      await pobText(call, "set_main_skill", {
        group_index: mainGroup,
        ...(mainSkillIndex != null ? { active_skill_index: mainSkillIndex } : {}),
      });
    }
  } catch {
    /* 主技能拿不到不影响导入 */
  }

  // 同一组数字有两种呈现：stats 的 `Life: 2853` 与导入报告的 `| Life | 2,853 |`。
  // stats 拿不到时才用报告补位，避免读到报告里「导入前」那一列。
  const stats = new Map<string, number>();
  const remember = (key: string, value: string) => {
    const n = Number(value.replace(/[,\s]/g, ""));
    if (Number.isFinite(n) && !stats.has(key)) stats.set(key, n);
  };
  for (const source of [statsText, defenseText, report]) {
    for (const line of source.split("\n")) {
      const plain = line.match(/^\s*([A-Za-z0-9_]+):\s*(-?[\d,.]+)\s*$/);
      if (plain) remember(plain[1], plain[2]);
      const row = line.match(/^\s*\|\s*([A-Za-z0-9_]+)\s*\|\s*(-?[\d,.]+)/);
      if (row) remember(row[1], row[2]);
    }
  }
  const life = stats.get("Life");
  if (life == null) {
    const snippet = statsText.slice(0, 160).replace(/\s+/g, " ");
    throw new Error(`PoB 没有返回 Life，导入未完成。stats 输出：${snippet || "（空）"}`);
  }

  // 属性门槛要有真实数值：PoB 的 stats 里没有，得走 breakdown 的 Current output value
  const attributes: Partial<Record<"str" | "dex" | "int", number>> = {};
  for (const [key, stat] of [
    ["str", "Str"],
    ["dex", "Dex"],
    ["int", "Int"],
  ] as const) {
    try {
      const text = await pobText(call, "get_stat_breakdown", { stat });
      const value = Number(text.match(/Current output value:\s*(-?[\d.]+)/)?.[1]);
      if (Number.isFinite(value)) attributes[key] = value;
    } catch {
      /* 单属性拿不到就留空，判定时会提示属性未知 */
    }
  }

  const build: BuildContext = {
    ...previous,
    name: options.character,
    attributes: Object.keys(attributes).length > 0 ? attributes : previous?.attributes,
    requirements: previous?.requirements,
    class: field("Class") ?? previous?.class,
    level: Number(field("Level")) || previous?.level,
    mainSkill,
    lifeRegen: stats.get("LifeRegen"),
    life,
    energyShield: stats.get("EnergyShield") ?? 0,
    bandit,
    resistancePenalty: penalty,
    resist: {
      fire: stats.get("FireResist") ?? 0,
      cold: stats.get("ColdResist") ?? 0,
      lightning: stats.get("LightningResist") ?? 0,
      chaos: stats.get("ChaosResist") ?? 0,
    },
    resistOverCap: {
      fire: stats.get("FireResistOverCap") ?? 0,
      cold: stats.get("ColdResistOverCap") ?? 0,
      lightning: stats.get("LightningResistOverCap") ?? 0,
      chaos: stats.get("ChaosResistOverCap") ?? 0,
    },
    notes: importNotes(bandit, penalty),
  };
  await saveBuildFile(options.cwd, build);
  await options.onSaved?.(build);
  return { build, mainGroup, warnings };
}

// === 新鲜度 ===

interface FreshBuild {
  build: BuildContext | null;
  /** 补导或失败说明；快照本来就新时为空。 */
  note?: string;
}

/**
 * 取角色快照；等级与同步到的角色不符时先补导一次。
 *
 * 快照里的生命与四抗是导入那一刻的实际值，落后一级整套就偏小，
 * 等级门槛也会放错人。只打一行「先 import」，用户不会每次都照做，
 * 最后还是拿旧数比较，所以这里直接补导；PoB 未连时退回文字提醒。
 */
export async function freshBuild(
  call: PobCall,
  options: {
    cwd: string;
    state: SyncState | null;
    account?: string;
    onSaved?: (build: BuildContext) => void | Promise<void>;
  },
): Promise<FreshBuild> {
  const build = await loadBuildFile(options.cwd);
  const state = options.state;
  if (!build || !state || build.level == null || build.level === state.level) return { build };

  const account =
    options.account ?? (await loadSession(options.cwd))?.account ?? process.env.POE_ACCOUNT;
  if (!account) {
    return {
      build,
      note: `⚠️ 角色快照停在 ${build.level} 级，角色已 ${state.level} 级 —— 没有账号名，先 poe_build(action="import")。`,
    };
  }
  try {
    const { build: next } = await importCharacterBuild(call, {
      cwd: options.cwd,
      account,
      character: state.character,
      onSaved: options.onSaved,
    });
    return {
      build: next,
      note: `⟳ 快照停在 ${build.level} 级，已自动重导：${next.name} ${next.level} 级 · 生命 ${next.life} · 火 ${next.resist.fire} / 冰 ${next.resist.cold} / 电 ${next.resist.lightning} / 混 ${next.resist.chaos}`,
    };
  } catch (error) {
    const message = (error as Error).message;
    return {
      build,
      note: `⚠️ 快照停在 ${build.level} 级，角色已 ${state.level} 级，自动重导失败（${message}）${pobDownHint(message)}—— 下面的比较仍按旧快照算。`,
    };
  }
}
