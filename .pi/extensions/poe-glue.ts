/**
 * poe-glue：Pi 与 Path of Exile 之间的薄胶水层。
 *
 * 规则与合规边界见 AGENTS.md，这里只记实现取舍：
 *  1. 物品只来自用户粘贴的文本，不读剪贴板、不做轮询；
 *  2. 数值判断只做可加减的轴，其余标成未量化交给 PoB；
 *  3. 仓库读取依赖一次保存的会话，之后全自动。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { readFile } from "node:fs/promises";

import { parseItem, summarize, looksLikeItem, type ParsedItem } from "../../src/item.ts";
import { describeBuild, disposalFor, type BuildContext } from "../../src/evaluate.ts";
import {
  renderMultiWornReport,
  renderRankSummary,
  renderRankTable,
  renderReport,
} from "../../src/format.ts";
import { priceByName } from "../../src/market.ts";
import { findItems, resolveCreds, stashItemToText, stashStatus } from "../../src/stash.ts";
import {
  clearSession,
  detectAccount,
  extractSessionFromHar,
  getCharacterState,
  listCharacters,
  loadSession,
  normalizeSessid,
  saveSession,
} from "../../src/session.ts";
import { countBySlot, syncAll, type SyncState } from "../../src/sync.ts";
import { compareSlot, compareWith } from "../../src/slot-compare.ts";
import { SLOT_DEFS, slotDef, type Slot } from "../../src/slots.ts";
import {
  describeAllocated,
  ensureTree,
  loadCharacterTree,
  nodeById,
  searchMasteries,
  searchNodes,
  shortestPath,
} from "../../src/tree.ts";
import { readToolOutcome } from "../../src/tool-result.ts";
import { buildPath, loadBuildFile, loadSync, saveBuildFile, saveSync } from "../../src/store.ts";

const BUILD_TEMPLATE: BuildContext = {
  name: "角色名",
  class: "Deadeye",
  level: 94,
  league: "Covens",
  life: 4200,
  energyShield: 0,
  resist: { fire: 90, cold: 90, lightning: 76, chaos: -20 },
  resistCap: { fire: 75, cold: 75, lightning: 75, chaos: -60 },
  attributes: { str: 160, dex: 300, int: 110 },
  requirements: { str: 120, dex: 280, int: 100 },
  defenseType: "evasion",
  notes: "从游戏面板抄：生命、三抗+混抗、力量/敏捷/智力。抗性要填「已经戴着当前装备」的面板值。",
};

function oneLine(item: ParsedItem): string {
  const s = item.stats;
  const parts: string[] = [];
  if (s.life) parts.push(`生命 ${s.life > 0 ? "+" : ""}${s.life}`);
  if (s.energyShield) parts.push(`护盾 ${s.energyShield > 0 ? "+" : ""}${s.energyShield}`);
  const res = (["fire", "cold", "lightning", "chaos"] as const)
    .filter((k) => s.res[k] !== 0)
    .map((k) => `${k[0].toUpperCase()}${s.res[k] > 0 ? "+" : ""}${s.res[k]}`);
  if (res.length) parts.push(res.join(" "));
  if (s.moveSpeed) parts.push(`移速 ${s.moveSpeed}%`);
  return parts.join(" · ") || "无可量化词缀";
}

/** 状态栏只显示当前 build。写过 build.json 之后刷新。 */
async function refreshStatus(ctx: {
  cwd: string;
  ui: { setStatus(id: string, text: string): void };
}) {
  const build = await loadBuildFile(ctx.cwd);
  ctx.ui.setStatus("poe", `PoE: ${build?.name ?? "未配置 build"}`);
}

/** 在戴装备的孔位与宝石：数据来自角色接口，不必再跑 PoB 导入。 */
function wornLayout(state: SyncState): string[] {
  const lines: string[] = [];
  const worn = (state.worn ?? {}) as Record<string, string[]>;
  for (const [slot, texts] of Object.entries(worn)) {
    for (const text of texts ?? []) {
      const item = parseItem(text);
      if (!item.sockets) continue;
      const gems = item.socketed ?? [];
      const filled = gems.filter(Boolean);
      if (filled.length === 0) {
        lines.push(
          `- ${slotDef(slot as Slot).label} ${item.name}：${item.sockets} 孔 ${item.links} 连，全空`,
        );
        continue;
      }
      lines.push(
        `- ${slotDef(slot as Slot).label} ${item.name}（${item.sockets} 孔 ${item.links} 连）：${gems
          .map((gem, index) => `${index + 1}. ${gem || "空"}`)
          .join(" · ")}`,
      );
    }
  }
  return lines.length > 0 ? ["", "装配：", ...lines] : [];
}

export default function (pi: ExtensionAPI) {
  // === 生命周期 ===

  pi.on("session_start", async (_event, ctx) => {
    await refreshStatus(ctx);
  });

  // === 工具：物品 ===

  pi.registerTool({
    name: "poe_item",
    label: "PoE: 解析物品",
    description:
      "解析用户粘贴的一件 Path of Exile 物品文本，只返回摘要与数值，不落盘。text 必填，从 Item Class 行开始整段传入。",
    promptSnippet: "解析用户粘贴的物品文本（text 必填）",
    promptGuidelines: [
      "Use poe_item when the user pastes item text; never ask them to copy it into the clipboard.",
      "Pass the pasted text verbatim, including the Item Class and Rarity lines.",
      "poe_item stores nothing; to compare, pass the same text to poe_compare via items or wornText.",
    ],
    parameters: Type.Object({
      text: Type.String({ description: "物品文本，从 Item Class 行开始整段传入" }),
    }),
    async execute(_toolCallId, params) {
      const text = params.text.trim();
      if (!looksLikeItem(text)) {
        return {
          content: [
            {
              type: "text",
              text: "不是可识别的物品文本。需要从 Item Class 行开始的完整内容，含 Rarity 与词缀行。",
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }
      const item = parseItem(text);
      return {
        content: [
          {
            type: "text",
            text: [
              `已抓取：${summarize(item)}（${item.rarity}）`,
              `数值：${oneLine(item)}`,
              item.affixes.open > 0 ? `空词缀位：${item.affixes.open}（可上工艺）` : "空词缀位：无",
              item.unrecognised.length > 0
                ? `未量化：${item.unrecognised.join("；")}`
                : "未量化：无",
            ].join("\n"),
          },
        ],
        details: { ok: true, item: { ...item, raw: undefined } },
      };
    },
  });

  // === 工具：比较 ===

  pi.registerTool({
    name: "poe_compare",
    label: "PoE: 换装比较",
    description:
      "按槽位比较仓库与背包候选：抗性门槛、属性门槛、生命/护盾/抗性/魔力差值，输出换/不换/看取舍与处置。默认读 poe_sync 的结果，工艺默认只计非混沌。",
    promptSnippet: "按槽位比较仓库装备，给结论与处置",
    promptGuidelines: [
      "Use poe_compare for any equip question; pass slot when the user asks about rings, amulets, jewels or armor.",
      "Use poe_compare before advising to vendor anything — it returns a disposal suggestion per candidate.",
      "Jewels have no equipped baseline; poe_compare lists their mods instead of a verdict.",
    ],
    parameters: Type.Object({
      slot: Type.Optional(StringEnum(SLOT_DEFS.map((def) => def.key))),
      wornText: Type.Optional(
        Type.String({ description: "当前装备的物品文本；省略则用同步缓存里的基线" }),
      ),
      items: Type.Optional(
        Type.Array(Type.String(), { description: "候选物品文本；与同步缓存里的候选合并" }),
      ),
      build: Type.Optional(
        Type.String({ description: "build.json 路径；默认 .pi/poe/build.json" }),
      ),
      price: Type.Optional(
        Type.Boolean({
          description: "对 unique 查 poe.ninja 价格；默认不查，买入前需要参考价时传 true",
        }),
      ),
      craft: Type.Optional(StringEnum(["none", "free", "all"] as const)),
      league: Type.Optional(Type.String({ description: "联盟名；默认取 build.json 里的 league" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const buildFile = params.build ? params.build : buildPath(ctx.cwd);
      let build: BuildContext;
      try {
        build = JSON.parse(await readFile(buildFile, "utf8")) as BuildContext;
      } catch {
        return {
          content: [
            {
              type: "text",
              text: [
                `读不到角色快照：${buildFile}`,
                '先 poe_build(action="import") 或 poe_build(action="set")。',
                "没有快照就无法判断是否破抗 / 掉属性。",
              ].join("\n"),
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }

      const synced = await loadSync(ctx.cwd);
      const slot = (params.slot ?? "belt") as Slot;
      const def = slotDef(slot);
      const wornTexts: string[] = params.wornText
        ? [params.wornText]
        : (synced?.worn?.[slot] ?? []);
      const candidateTexts: string[] = [
        ...(synced?.candidates?.[slot] ?? []),
        ...(params.items ?? []),
      ];

      if (candidateTexts.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `没有${def.label}候选。先 poe_sync()，或把候选物品文本贴过来。`,
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }

      const candidates = candidateTexts.map(parseItem);

      // 珠宝等没有装备基线的槽位：列出词缀，不给换装结论
      if (wornTexts.length === 0) {
        const lines = [`## ${def.label}候选（无装备基线）`, ""];
        for (const item of candidates.slice(0, 30)) {
          const mods = item.mods.map((mod) => mod.text).join("；");
          lines.push(
            `- **${item.name || item.baseType}** · ${item.baseType} · iLvl ${item.itemLevel ?? "?"}：${mods}`,
          );
        }
        if (candidates.length > 30) lines.push("", `（只列前 30 条，共 ${candidates.length} 条）`);
        lines.push(
          "",
          "没有在戴的同槽位装备，无法做差值；传 wornText 可建立基线，否则按词缀与主技能匹配度判断。",
        );
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ok: true, slot, total: candidates.length, mode: "list" },
        };
      }

      const { worn: wornItems, results: sorted } = compareWith(wornTexts, candidateTexts, build, {
        craft: (params.craft ?? "free") as "none" | "free" | "all",
      });

      const league = params.league ?? build.league;
      // 只有付费仓库页账号才可能上架，免费账号查价没有意义
      // 免费账号也能买入（含 Instant Buyout），付费页只影响能否上架
      const canList = synced?.premiumTabs === true;
      const wantPrice = params.price === true;
      if (wantPrice && league) {
        for (const result of sorted) {
          if (result.item.rarity.toLowerCase() !== "unique") continue;
          try {
            const price = await priceByName(result.item.name, league);
            if (!price) continue;
            result.price = price;
            result.disposal = disposalFor(result.verdict, price);
          } catch (error) {
            result.warnings.push(`查价失败：${(error as Error).message}`);
          }
        }
      }

      if (!canList) {
        for (const result of sorted) {
          result.disposal = disposalFor(result.verdict, result.price ?? null, false);
        }
      }

      const headline = sorted
        .slice(0, 6)
        .map((result) => `${result.item.name || result.item.baseType}：${result.verdict}`)
        .join("；");

      const body =
        wornItems.length === 1
          ? renderReport(wornItems[0], sorted, build)
          : renderMultiWornReport(
              def.label,
              wornItems.map((item) => item.name || item.baseType),
              sorted,
            );
      // 单基线报告的表格不带摘要，摘要由外层补；多基线报告自己已含，不重复
      const summaryLine =
        wornItems.length === 1 && candidates.length > 2 ? `${renderRankSummary(sorted)}\n\n` : "";

      return {
        content: [
          {
            type: "text",
            text: `结论：${headline}\n\n${summaryLine}${body}`,
          },
        ],
        details: {
          ok: true,
          slot,
          build,
          worn: wornItems.map((item) => item.name),
          results: sorted.map((result) => ({
            name: result.item.name,
            baseType: result.item.baseType,
            verdict: result.verdict,
            gates: result.gates,
            warnings: result.warnings,
            disposal: result.disposal,
            dLife: result.dLife,
            dEs: result.dEs,
          })),
        },
      };
    },
  });

  // === 工具：角色快照 ===

  pi.registerTool({
    name: "poe_build",
    label: "PoE: 角色快照",
    description:
      "读取、导入或写入角色快照（生命、护盾、抗性、属性需求）。import 通过 headless PoB 直接拉取账号下的角色，不需要手抄面板数字。",
    promptSnippet: "导入或读取角色快照（生命/抗性）",
    promptGuidelines: [
      'Use poe_build(action="import") first when the user gives an account and character name; it fills Life, ES and resistances from PoB.',
      'Use poe_build(action="template") only when import is unavailable and the user must type panel values.',
    ],
    parameters: Type.Object({
      action: StringEnum(["get", "set", "template", "import"] as const),
      json: Type.Optional(Type.String({ description: "action=set 时的 BuildContext JSON 字符串" })),
      account: Type.Optional(
        Type.String({ description: "PoE 账号名，可含 #1234；默认取 POE_ACCOUNT" }),
      ),
      character: Type.Optional(
        Type.String({ description: "角色名（区分大小写）；省略则先列出该账号下的角色" }),
      ),
      realm: Type.Optional(StringEnum(["pc", "xbox", "sony"] as const)),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.action === "template") {
        return {
          content: [
            {
              type: "text",
              text: `填好数值后调用 poe_build(action="set", json=...)：\n\n${JSON.stringify(BUILD_TEMPLATE, null, 2)}`,
            },
          ],
          details: { template: BUILD_TEMPLATE },
        };
      }
      if (params.action === "get") {
        const build = await loadBuildFile(ctx.cwd);
        if (!build) {
          return {
            content: [
              {
                type: "text",
                text: '还没有角色快照。优先用 poe_build(action="import", character="角色名")。',
              },
            ],
            details: { ok: false },
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `${describeBuild(build)}

${JSON.stringify(build, null, 2)}`,
            },
          ],
          details: { build },
        };
      }

      if (params.action === "import") {
        const session = await loadSession(ctx.cwd);
        const account = params.account ?? session?.account ?? process.env.POE_ACCOUNT;
        if (!account) {
          return {
            content: [{ type: "text", text: "需要账号名：传 account，或设置 POE_ACCOUNT。" }],
            details: { ok: false },
            isError: true,
          };
        }
        const realm = params.realm ?? "pc";
        const callPob = async (tool: string, args: Record<string, unknown>) => {
          const { text, failed } = readToolOutcome(
            await ctx.executeTool(`mcp__poe_pob__${tool}`, args),
          );
          if (failed) throw new Error(`${tool}: ${(text || "无输出").replace(/^Error:\s*/, "")}`);
          return text;
        };

        try {
          if (!params.character) {
            const list = await callPob("lua_list_characters", { account_name: account, realm });
            const empty = list.trim().length === 0;
            return {
              content: [
                {
                  type: "text",
                  text: empty
                    ? `账号 ${account} 没有返回角色。可能是角色设为私密：在官网隐私设置中公开角色，或设置 POE_SESSID（启动器会转成 POE_SESSION_ID）。`
                    : `账号 ${account} 下的角色：

${list}

选定后：poe_build(action="import", character="角色名")`,
                },
              ],
              details: { ok: true, characters: list },
            };
          }

          const report = await callPob("lua_import_character", {
            account_name: account,
            character_name: params.character,
            realm,
          });
          const info = await callPob("lua_get_build_info", {});
          let statsText = await callPob("lua_get_stats", { category: "all" });
          for (let attempt = 0; attempt < 3 && !/^Life:/m.test(statsText); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 1200));
            statsText = await callPob("lua_get_stats", { category: "all" });
          }
          // PoB 的角色导入不保证把主连设成「主组」：实测出现过主组落在盾牌的
          // Flame Dash + Holy Flame Totem 上，于是导入报的主技能和后续 DPS 全跟着错。
          // 逐个组设为组长各算一次，取伤害最高的一组固定为主组。
          let mainSkill: string | undefined;
          let mainGroup: number | undefined;
          try {
            const setup = await callPob("get_skill_setup", { main_only: false });
            const chunks = setup.split(/\*\*Group (\d+)[^\n]*\*\*/).slice(1);
            const groups: { index: number; skill?: string }[] = [];
            for (let i = 0; i < chunks.length; i += 2) {
              groups.push({
                index: Number(chunks[i]),
                skill: chunks[i + 1]
                  ?.match(/Active Skills:\s*(.+)/)?.[1]
                  ?.split(",")[0]
                  ?.trim(),
              });
            }
            let best = -1;
            for (const group of groups) {
              if (!group.skill) continue;
              try {
                await callPob("set_main_skill", { group_index: group.index });
                const text = await callPob("lua_get_stats", { category: "offense" });
                const num = (key: string) => {
                  const n = Number(text.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1]);
                  return Number.isFinite(n) ? n : 0;
                };
                const score = Math.max(num("TotalDPS"), num("MinionCombinedDPS"));
                if (score > best) {
                  best = score;
                  mainSkill = group.skill;
                  mainGroup = group.index;
                }
              } catch {
                /* 单组算不出来就跳过 */
              }
            }
            if (mainGroup != null) await callPob("set_main_skill", { group_index: mainGroup });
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
          for (const source of [statsText, report]) {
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
              const text = await callPob("get_stat_breakdown", { stat });
              const value = Number(text.match(/Current output value:\s*(-?[\d.]+)/)?.[1]);
              if (Number.isFinite(value)) attributes[key] = value;
            } catch {
              /* 单属性拿不到就留空，判定时会提示属性未知 */
            }
          }

          const field = (key: string) =>
            info.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim();
          const previous = await loadBuildFile(ctx.cwd);
          const build: BuildContext = {
            ...previous,
            name: params.character,
            attributes: Object.keys(attributes).length > 0 ? attributes : previous?.attributes,
            requirements: previous?.requirements,
            class: field("Class") ?? previous?.class,
            level: Number(field("Level")) || previous?.level,
            mainSkill,
            lifeRegen: stats.get("LifeRegen"),
            life,
            energyShield: stats.get("EnergyShield") ?? 0,
            resist: {
              fire: stats.get("FireResist") ?? 0,
              cold: stats.get("ColdResist") ?? 0,
              lightning: stats.get("LightningResist") ?? 0,
              chaos: stats.get("ChaosResist") ?? 0,
            },
            notes:
              "由 PoB 角色导入生成。技能石属性需求仍需手工写进 requirements，未量化词缀交给 compare_items。",
          };
          await saveBuildFile(ctx.cwd, build);
          await refreshStatus(ctx);

          return {
            content: [
              {
                type: "text",
                text: [
                  `已导入：${build.name}（${build.class ?? "?"} ${build.level ?? "?"}${build.mainSkill ? ` · ${build.mainSkill}` : ""}${mainGroup != null ? `（主组 ${mainGroup}）` : ""}）`,
                  `生命 ${build.life} · 护盾 ${build.energyShield ?? 0} · 火 ${build.resist.fire} / 冰 ${build.resist.cold} / 电 ${build.resist.lightning} / 混 ${build.resist.chaos}`,
                  `属性：力量 ${build.attributes?.str ?? "?"} / 敏捷 ${build.attributes?.dex ?? "?"} / 智力 ${build.attributes?.int ?? "?"}（装备需求按这个判）`,
                  "技能石属性需求仍需手工写进 requirements；未量化词缀交给 compare_items。",
                  `已保存到 ${buildPath(ctx.cwd)}`,
                ].join("\n"),
              },
            ],
            details: { ok: true, build },
          };
        } catch (error) {
          const message = (error as Error).message;
          const hint = /unknown tool|not found/i.test(message)
            ? "（PoB MCP 未连接：先 bun cli.ts pob，再在项目内重启 pi）"
            : "";
          return {
            content: [{ type: "text", text: `导入失败：${message}${hint}` }],
            details: { ok: false },
            isError: true,
          };
        }
      }

      if (!params.json) {
        return {
          content: [{ type: "text", text: "action=set 需要 json 参数（BuildContext JSON）。" }],
          details: { ok: false },
          isError: true,
        };
      }
      let build: BuildContext;
      try {
        build = JSON.parse(params.json) as BuildContext;
      } catch (error) {
        return {
          content: [{ type: "text", text: `JSON 解析失败：${(error as Error).message}` }],
          details: { ok: false },
          isError: true,
        };
      }
      if (typeof build.life !== "number" || !build.resist) {
        return {
          content: [
            {
              type: "text",
              text: "BuildContext 至少需要 life（数字）和 resist（fire/cold/lightning/chaos）。",
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }
      await saveBuildFile(ctx.cwd, build);
      await refreshStatus(ctx);
      return {
        content: [
          {
            type: "text",
            text: `已保存到 ${buildPath(ctx.cwd)}
${describeBuild(build)}`,
          },
        ],
        details: { ok: true, build },
      };
    },
  });

  // === 工具：仓库 ===

  pi.registerTool({
    name: "poe_stash",
    label: "PoE: 仓库统计",
    description:
      "按槽位统计仓库：数量、按 tab 分布、iLvl 排行、与当前装备排序，或不按槽位搜任意物品（含宝石）。需要已保存的会话；slot 默认 belt。",
    promptSnippet: "按槽位统计或排序仓库物品",
    promptGuidelines: [
      'Use poe_stash(action="list", slot=...) when the user asks what is in the stash for a slot.',
      'Use poe_stash(action="rank", slot=...) to rank stash items against the equipped one.',
      'Use poe_stash(action="search", query=...) to answer "do I own X" across every tab, including gems.',
    ],
    parameters: Type.Object({
      action: StringEnum(["status", "count", "list", "rank", "search"] as const),
      slot: Type.Optional(StringEnum(SLOT_DEFS.map((def) => def.key))),
      query: Type.Optional(
        Type.String({
          description: "action=search 的关键词，匹配名称/基底/孔内宝石（不区分大小写）",
        }),
      ),
      league: Type.Optional(Type.String({ description: "联盟名；默认 POE_LEAGUE" })),
      tab: Type.Optional(Type.String({ description: "tab 名正则，例如 腰带|dump" })),
      all: Type.Optional(Type.Boolean({ description: "已废弃，保留兼容" })),
    }),
    async execute(_toolCallId, params, _signal, onUpdate, ctx) {
      const status = await stashStatus(ctx.cwd);
      if (params.action === "status" || !status.hasSession) {
        const synced = await loadSync(ctx.cwd);
        return {
          content: [
            {
              type: "text",
              text: [
                `会话：${status.hasSession ? "已保存" : "未保存"}（来源：${status.source ?? "无"}）`,
                `账号：${status.account ?? "未知"}`,
                `仓库：${status.hasSession ? "可用" : "不可用"}`,
                synced
                  ? `上次同步：${synced.character} ${synced.level} 级 · ${synced.syncedAt}`
                  : "上次同步：无",
                status.hasSession
                  ? "get-stash-items 不在官方文档内，接口可能随时失效。"
                  : '缺少会话：先 poe_auth(action="set", sessid=...)，只需一次。',
              ].join("\n"),
            },
          ],
          details: { status },
        };
      }

      const league = params.league ?? status.league ?? (await loadSync(ctx.cwd))?.league;
      if (!league) {
        return {
          content: [{ type: "text", text: "缺联盟名：传 league，或先 poe_sync()。" }],
          details: { ok: false },
          isError: true,
        };
      }

      const slot = (params.slot ?? "belt") as Slot;
      const def = slotDef(slot);
      const tabPattern = params.tab ? new RegExp(params.tab, "i") : undefined;

      if (params.action === "search") {
        if (!params.query) {
          return {
            content: [{ type: "text", text: "action=search 需要 query。" }],
            details: { ok: false },
            isError: true,
          };
        }
        const needle = params.query.toLowerCase();
        let found: Awaited<ReturnType<typeof findItems>>;
        try {
          const creds = await resolveCreds(ctx.cwd);
          found = await findItems(league, {
            creds,
            anySlot: true,
            tabPattern: params.tab ? new RegExp(params.tab, "i") : undefined,
            onProgress: (done, total, tab) =>
              onUpdate?.({
                content: [{ type: "text", text: `扫描 ${done}/${total} ${tab}` }],
                details: {},
              }),
          });
        } catch (error) {
          return {
            content: [{ type: "text", text: `仓库读取失败：${(error as Error).message}` }],
            details: { ok: false },
            isError: true,
          };
        }
        const hit = found.items.filter((item) =>
          [item.name, item.typeLine, item.baseType, ...(item.gems ?? [])]
            .filter(Boolean)
            .some((field) => String(field).toLowerCase().includes(needle)),
        );
        const lines = [
          `## 仓库搜索「${params.query}」：${hit.length} 条（扫了 ${found.tabs} 个 tab，${league}）`,
        ];
        if (hit.length === 0) {
          lines.push("", "没有命中。宝石要插在装备上才进仓库，单独放 tab 的也会算。");
        }
        for (const item of hit.slice(0, 25)) {
          const label = item.name && item.name !== item.baseType ? `${item.name} · ` : "";
          const gems = item.gems?.filter(Boolean).join(" + ");
          const sockets = item.sockets
            ? ` · ${item.sockets} 孔${item.links && item.links > 1 ? ` ${item.links} 连` : ""}`
            : "";
          const level = item.frameType === 4 ? ` · ${item.gemLevel ?? "?"} 级` : "";
          const meta = level || ` · iLvl ${item.ilvl ?? "?"}`;
          lines.push(
            `- [${item.tab}] ${label}${item.typeLine || item.baseType}${meta}${sockets}${gems ? ` · ${gems}` : ""}`,
          );
        }
        if (hit.length > 25) lines.push("", `（只列前 25 条，共 ${hit.length} 条）`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ok: true, league, total: hit.length },
        };
      }

      let found: Awaited<ReturnType<typeof findItems>>;
      try {
        const creds = await resolveCreds(ctx.cwd);
        found = await findItems(league, {
          creds,
          slot,
          tabPattern,
          onProgress: (done, total, tab) =>
            onUpdate?.({
              content: [{ type: "text", text: `扫描 ${done}/${total} ${tab}` }],
              details: {},
            }),
        });
      } catch (error) {
        return {
          content: [{ type: "text", text: `仓库读取失败：${(error as Error).message}` }],
          details: { ok: false },
          isError: true,
        };
      }

      const items = found.items;
      const byTab = new Map<string, number>();
      for (const item of items) byTab.set(item.tab, (byTab.get(item.tab) ?? 0) + 1);

      if (params.action === "rank") {
        const build = await loadBuildFile(ctx.cwd);
        if (!build) {
          return {
            content: [{ type: "text", text: '排序需要角色快照：先 poe_build(action="import")。' }],
            details: { ok: false },
            isError: true,
          };
        }
        const synced = await loadSync(ctx.cwd);
        const wornTexts = synced?.worn?.[slot] ?? [];
        if (wornTexts.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: `没有可用的${def.label}基线：先 poe_sync()。`,
              },
            ],
            details: { ok: false },
            isError: true,
          };
        }
        const { results } = compareWith(
          wornTexts,
          items.map((item) => stashItemToText(item, def.itemClass)),
          build,
        );
        return {
          content: [
            {
              type: "text",
              text: `仓库 ${def.label} ${items.length} 条（${league}），基准：${wornTexts.length} 件在戴装备\n\n${renderRankTable(results, 12)}`,
            },
          ],
          details: { ok: true, league, slot, total: items.length },
        };
      }

      const lines = [
        `## 仓库${def.label}：${items.length} 条（扫了 ${found.tabs} 个 tab，${league}）`,
        "",
        ...[...byTab.entries()]
          .toSorted((a, b) => b[1] - a[1])
          .map(([tab, count]) => `- ${tab}：${count} 条`),
      ];
      if (params.action === "list") {
        lines.push("", "按 iLvl 降序：");
        for (const item of [...items]
          .toSorted((a, b) => (b.ilvl ?? 0) - (a.ilvl ?? 0))
          .slice(0, 30)) {
          lines.push(
            `- [${item.tab}] ${item.name && item.name !== item.baseType ? `${item.name} · ` : ""}${item.typeLine || item.baseType} · iLvl ${item.ilvl ?? "?"}`,
          );
        }
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: {
          ok: true,
          league,
          slot,
          tabs: found.tabs,
          total: items.length,
          byTab: Object.fromEntries(byTab),
        },
      };
    },
  });

  // === 工具：会话 ===

  pi.registerTool({
    name: "poe_auth",
    label: "PoE: 会话",
    description:
      "保存或检查 POESESSID。保存一次后，仓库读取与角色同步都不再需要手动操作。会话写入 .pi/poe/session.json。",
    promptSnippet: "保存或检查 PoE 会话（POESESSID）",
    promptGuidelines: [
      'Use poe_auth(action="set") when the user provides a POESESSID, then never ask for it again.',
      'Use poe_auth(action="status") to check whether stash access is available.',
    ],
    parameters: Type.Object({
      action: StringEnum(["status", "set", "clear"] as const),
      sessid: Type.Optional(Type.String({ description: "POESESSID，32 位十六进制" })),
      har: Type.Optional(
        Type.String({ description: "浏览器导出的 HAR 文件路径；当 sessid 缺失时从里面捞 Cookie" }),
      ),
      character: Type.Optional(
        Type.String({ description: "验证会话时用来探的角色；默认 build.json / 上次同步 / 最高级" }),
      ),
      account: Type.Optional(Type.String({ description: "账号名，可省略" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.action === "status") {
        const status = await stashStatus(ctx.cwd);
        const synced = await loadSync(ctx.cwd);
        // 过期的会话在商店/背包接口上只表现为「未登录数据」，必须主动探一次
        let valid: boolean | null = null;
        const probeCharacter = synced?.character ?? (await loadBuildFile(ctx.cwd))?.name;
        if (status.hasSession && probeCharacter) {
          const session = await loadSession(ctx.cwd);
          if (session?.sessid) {
            try {
              const state = await getCharacterState(
                session.sessid,
                probeCharacter,
                session.account,
              );
              valid = state.authenticated;
            } catch {
              valid = false;
            }
          }
        }
        return {
          content: [
            {
              type: "text",
              text: [
                `会话：${status.hasSession ? "已保存" : "未保存"}（来源：${status.source ?? "无"}）`,
                `账号：${status.account ?? "未知"}`,
                `有效性：${valid == null ? "未探测" : valid ? "有效" : "已失效，重新保存 POESESSID"}`,
                `仓库：${status.hasSession ? "可用" : "不可用"}`,
                synced
                  ? `上次同步：${synced.character} ${synced.level} 级 · ${Object.values(synced.candidates).reduce((n, list) => n + (list?.length ?? 0), 0)} 条候选 · ${synced.syncedAt}`
                  : "上次同步：无",
              ].join("\n"),
            },
          ],
          details: { ok: true, status, synced: Boolean(synced) },
        };
      }

      if (params.action === "clear") {
        await clearSession(ctx.cwd);
        return {
          content: [{ type: "text", text: "已删除 .pi/poe/session.json" }],
          details: { ok: true },
        };
      }

      let sessid = params.sessid?.trim();
      let accountFromHar: string | undefined;
      if (!sessid && params.har) {
        const harText = await readFile(params.har, "utf8");
        const found = extractSessionFromHar(harText);
        if (!found.sessid) {
          return {
            content: [
              {
                type: "text",
                text: [
                  `HAR 里没有 POESESSID：${params.har}`,
                  "多半是导出时选了「Export HAR (sanitized)」，Cookie 被删掉了。",
                  "两个办法：DevTools 的 Application → Cookies → pathofexile.com 直接复制 POESESSID；",
                  "或用包含敏感数据的导出方式重新抓一次。",
                ].join("\n"),
              },
            ],
            details: { ok: false },
            isError: true,
          };
        }
        sessid = found.sessid;
        accountFromHar = found.account;
      }
      if (!sessid) {
        return {
          content: [
            { type: "text", text: "action=set 需要 sessid 参数，或传 har 路径从抓包里取。" },
          ],
          details: { ok: false },
          isError: true,
        };
      }
      const normalized = normalizeSessid(sessid);
      if (!normalized) {
        return {
          content: [
            {
              type: "text",
              text: [
                "这段里没有 32 位十六进制的 POESESSID。",
                "可以整条粘贴 Cookie（`POESESSID=…; cf_clearance=…`）、cURL 的 `-H 'Cookie: …'`，或只给那 32 位。",
              ].join("\n"),
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }
      sessid = normalized;
      const account =
        params.account ?? accountFromHar ?? (await detectAccount(sessid)) ?? undefined;

      // 列表接口对过期会话也返回 200，只有角色物品接口能证明真的登录了
      const built = await loadBuildFile(ctx.cwd);
      const synced = await loadSync(ctx.cwd);
      let probeName = params.character ?? built?.name ?? synced?.character;
      let characters: { name: string; level: number }[] = [];
      try {
        characters = await listCharacters(sessid, account);
        probeName ??= characters.toSorted((a, b) => b.level - a.level)[0]?.name;
      } catch (error) {
        return {
          content: [{ type: "text", text: `会话无效：${(error as Error).message}` }],
          details: { ok: false },
          isError: true,
        };
      }

      let verified = false;
      if (probeName) {
        const state = await getCharacterState(sessid, probeName, account);
        verified = state.authenticated;
      }
      if (!verified) {
        return {
          content: [
            {
              type: "text",
              text: [
                "会话未生效：接口返回的是未登录版本（没有 inventory、读不到背包）。",
                "常见原因：复制时漏了字符、复制到了别的站点的 Cookie，或这条已经过期。",
                "重新复制一次 POESESSID 再试；这次没有写入 session.json。",
              ].join("\n"),
            },
          ],
          details: { ok: false },
          isError: true,
        };
      }

      await saveSession(ctx.cwd, sessid, account, { verified });
      const preview = characters
        .slice(0, 8)
        .map((c) => `${c.name}(${c.level})`)
        .join("、");
      return {
        content: [
          {
            type: "text",
            text: `会话已保存并验证通过（用 ${probeName} 探的）。角色：${preview || "无"}\n下一步：poe_sync()`,
          },
        ],
        details: { ok: true, characters: characters.length, verified },
      };
    },
  });

  // === 工具：同步 ===

  pi.registerTool({
    name: "poe_sync",
    label: "PoE: 一键同步",
    description:
      "用已保存的会话同步角色、当前装备、仓库与背包候选，并直接给出可换清单。之后 poe_compare 可省略参数。",
    promptSnippet: "同步角色与仓库/背包候选，并给出结论",
    promptGuidelines: [
      "Use poe_sync at the start of any stash or belt question; it removes manual pasting.",
      "Use poe_sync(force=true) only when the stash changed and the cache is stale.",
    ],
    parameters: Type.Object({
      character: Type.Optional(
        Type.String({
          description:
            "角色名；默认取 build.json 里的角色，其次上次同步的角色，都没有才取该联盟最高级",
        }),
      ),
      league: Type.Optional(Type.String({ description: "联盟名；默认取角色所在联盟" })),
      force: Type.Optional(Type.Boolean({ description: "忽略 15 分钟缓存重新扫描" })),
      skipStash: Type.Optional(Type.Boolean({ description: "只同步角色装备" })),
    }),
    async execute(_toolCallId, params, _signal, onUpdate, ctx) {
      try {
        const state = await syncAll({
          cwd: ctx.cwd,
          character: params.character,
          league: params.league,
          force: params.force,
          skipStash: params.skipStash,
          onProgress: (done, total, tab) =>
            onUpdate?.({
              content: [{ type: "text", text: `扫描 ${done}/${total} ${tab}` }],
              details: {},
            }),
        });
        await saveSync(ctx.cwd, state);

        const rows = countBySlot(state);
        const bagNames = Object.values(state.bag ?? {})
          .flat()
          .map((text) => {
            const item = parseItem(text);
            return item.name || item.baseType;
          });
        const lines = [
          `已同步：${state.character}（${state.klass} ${state.level} 级，${state.league}）`,
          `扫描 ${state.stashTabs ?? 0} 个 tab · 付费仓库页：${state.premiumTabs ? "有" : "无"} · 背包：${state.bagItemCount ?? 0} 件成品、${state.bagBases ?? 0} 件底子、${state.bagUnidentified ?? 0} 件未鉴定`,
          ...(bagNames.length > 0
            ? [`背包成品：${bagNames.join("、")}（已并入候选，这些不在仓库里）`]
            : []),
          ...rows.map(
            (row) =>
              `- ${row.label}：仓库 ${row.candidates} 条${row.worn > 0 ? `，在戴 ${row.worn}` : ""}`,
          ),
          ...(state.gold != null ? [`金币：${state.gold}`] : []),
          ...wornLayout(state),
        ];

        const build = await loadBuildFile(ctx.cwd);
        // 快照比角色旧是常见状态：用旧快照做比较会算错抗性与生命
        if (build?.level != null && build.level !== state.level) {
          lines.push(
            "",
            `⚠️ 角色快照停在 ${build.level} 级，角色已 ${state.level} 级 —— 先 poe_build(action="import") 再比较。`,
          );
        }
        const slot = rows.find((row) => row.candidates > 0 && row.worn > 0)?.slot;
        if (build && slot) {
          const { results } = compareSlot(state, slot, build);
          lines.push("", renderRankTable(results, 5));
        } else if (!build) {
          lines.push("", '还没有角色快照：先 poe_build(action="import")，再 poe_compare()。');
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ok: true, state },
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: `同步失败：${(error as Error).message}` }],
          details: { ok: false },
          isError: true,
        };
      }
    },
  });

  // === 工具：天赋 ===

  pi.registerTool({
    name: "poe_tree",
    label: "PoE: 天赋查询",
    description:
      "查询官方天赋树数据：按关键词搜索节点或专精，查看节点 ID/名字，或列出当前角色已分配的关键节点与专精。",
    promptSnippet: "查询天赋节点、专精或当前角色天赋",
    promptGuidelines: [
      "Use poe_tree before making any talent or mastery claim; never rely on memory for node stats.",
      'Use poe_tree(action="mine") to see the character\'s allocated notables and masteries by name.',
    ],
    parameters: Type.Object({
      action: StringEnum(["search", "node", "mastery", "mine", "path", "power", "plan"] as const),
      query: Type.Optional(Type.String({ description: "关键词、节点名或节点 ID" })),
      type: Type.Optional(StringEnum(["notable", "keystone", "mastery", "ascendancy"] as const)),
      from: Type.Optional(Type.String({ description: "path 的起点（ID 或名字）" })),
      to: Type.Optional(Type.String({ description: "path 的终点（ID 或名字）" })),
      targets: Type.Optional(Type.Array(Type.String(), { description: "plan 的目标节点 ID 列表" })),
      mode: Type.Optional(StringEnum(["combined", "offence", "defence"] as const)),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const data = await ensureTree(ctx.cwd);

      if (params.action === "mine") {
        const character = await loadCharacterTree(ctx.cwd);
        if (!character) {
          return {
            content: [
              { type: "text", text: "没有角色天赋数据：先 bun cli.ts tree --character <名字>。" },
            ],
            details: { ok: false },
            isError: true,
          };
        }
        const described = describeAllocated(
          data,
          character.hashes,
          character.mastery_effects ?? {},
        );
        const key = described.nodes.filter(
          (node) => node.kind === "keystone" || node.kind === "notable",
        );
        const lines = [
          `角色：${character.character ?? "?"}（${character.hashes.length} 点）`,
          "",
          "关键节点：",
          ...key.map((node) => `- ${node.name}：${node.stats.join("；")}`),
          "",
          "专精：",
          ...described.masteries.map((entry) => `- ${entry.category}：${entry.stats.join("；")}`),
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ok: true, nodes: key.length },
        };
      }

      const callPob = async (tool: string, args: Record<string, unknown>) => {
        const { text, failed } = readToolOutcome(
          await ctx.executeTool(`mcp__poe_pob__${tool}`, args),
        );
        if (failed) throw new Error(text || `${tool} 失败`);
        return text;
      };

      if (params.action === "path") {
        if (!params.from || !params.to) {
          return {
            content: [{ type: "text", text: "path 需要 from 与 to。" }],
            details: { ok: false },
            isError: true,
          };
        }
        const resolve = (key: string) =>
          /^\d+$/.test(key)
            ? nodeById(data, key)
            : (searchNodes(data, key, { limit: 1 })[0] ?? null);
        const from = resolve(params.from);
        const to = resolve(params.to);
        if (!from || !to) {
          return {
            content: [{ type: "text", text: "找不到起点或终点。" }],
            details: { ok: false },
            isError: true,
          };
        }
        // 有已载入 build 时用 PoB 的路径（会绕开已分配节点），否则本地 BFS
        try {
          const text = await callPob("find_path_to_node", {
            target_node_id: String(to.id),
            from_node_id: String(from.id),
          });
          if (text.trim()) {
            // PoB 的 find_path_to_node 从单点起算，已分配的节点不算捷径；
            // 同一条路线用 plan 常常少好几点，这里必须说清楚，否则数字会互相打架
            const note = `\n（成本只从起点算。已分配节点能抄近路时用 poe_tree(action="plan") 核对真实点数。）`;
            return {
              content: [{ type: "text", text: text + note }],
              details: { ok: true, source: "pob" },
            };
          }
          throw new Error("PoB 返回空路径");
        } catch {
          const path = shortestPath(data, from.id, to.id);
          if (!path) {
            return {
              content: [{ type: "text", text: "两点之间没有路径。" }],
              details: { ok: false },
              isError: true,
            };
          }
          const lines = [`${from.name} → ${to.name}：${path.length - 1} 步`];
          for (const id of path) {
            const hit = nodeById(data, id);
            if (hit) lines.push(`- #${hit.id} [${hit.kind}] ${hit.name}`);
          }
          return {
            content: [{ type: "text", text: lines.join("\n") }],
            details: { ok: true, source: "local" },
          };
        }
      }

      if (params.action === "power") {
        try {
          const text = await callPob("get_node_power", {
            mode: params.mode ?? "combined",
            filter: "unallocated",
          });
          return { content: [{ type: "text", text: text.slice(0, 3000) }], details: { ok: true } };
        } catch (error) {
          return {
            content: [
              {
                type: "text",
                text: `需要先载入 build：poe_build(action="import")。${(error as Error).message}`,
              },
            ],
            details: { ok: false },
            isError: true,
          };
        }
      }

      if (params.action === "plan") {
        if (!params.targets || params.targets.length === 0) {
          return {
            content: [{ type: "text", text: "plan 需要 targets（节点 ID 列表）。" }],
            details: { ok: false },
            isError: true,
          };
        }
        try {
          const text = await callPob("plan_tree_paths", { target_node_ids: params.targets });
          return { content: [{ type: "text", text: text.slice(0, 3000) }], details: { ok: true } };
        } catch (error) {
          return {
            content: [
              {
                type: "text",
                text: `需要先载入 build：poe_build(action="import")。${(error as Error).message}`,
              },
            ],
            details: { ok: false },
            isError: true,
          };
        }
      }

      if (!params.query) {
        return {
          content: [{ type: "text", text: "需要 query：关键词、节点名或节点 ID。" }],
          details: { ok: false },
          isError: true,
        };
      }

      if (params.action === "node") {
        const hit = /^\d+$/.test(params.query)
          ? nodeById(data, params.query)
          : (searchNodes(data, params.query, { limit: 1 })[0] ?? null);
        return {
          content: [
            {
              type: "text",
              text: hit
                ? `#${hit.id} [${hit.kind}] ${hit.name}：${hit.stats.join("；")}`
                : "没有找到该节点。",
            },
          ],
          details: { ok: Boolean(hit), hit },
        };
      }

      if (params.action === "mastery") {
        const hits = searchMasteries(data, params.query, 20);
        return {
          content: [
            {
              type: "text",
              text: hits.length
                ? hits.map((hit) => `[${hit.category}] ${hit.stats.join("；")}`).join("\n")
                : "没有匹配的专精。",
            },
          ],
          details: { ok: hits.length > 0, hits: hits.length },
        };
      }

      const hits = searchNodes(data, params.query, { type: params.type, limit: 15 });
      return {
        content: [
          {
            type: "text",
            text: hits.length
              ? hits
                  .map((hit) => `#${hit.id} [${hit.kind}] ${hit.name}：${hit.stats.join("；")}`)
                  .join("\n")
              : "没有匹配节点。",
          },
        ],
        details: { ok: hits.length > 0, hits: hits.length },
      };
    },
  });

  // === 命令 ===

  pi.registerCommand("poe", {
    description: "查看 PoE 状态（会话、build、同步）",
    handler: async (_args, ctx) => {
      const build = await loadBuildFile(ctx.cwd);
      const status = await stashStatus(ctx.cwd);
      const synced = await loadSync(ctx.cwd);
      const lines = [
        `会话：${status.hasSession ? "已保存" : "未保存"}`,
        build ? `Build：${describeBuild(build)}` : "Build：未配置（poe_build action=import）",
        synced
          ? `同步：${synced.character} · ${Object.values(synced.candidates).reduce((n, list) => n + (list?.length ?? 0), 0)} 条候选`
          : "同步：无",
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
