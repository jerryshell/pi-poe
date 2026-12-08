#!/usr/bin/env bun
/**
 * pi-poe CLI — 不依赖任何灰产接口的本地工具。
 *
 *   bun cli.ts auth <POESESSID>
 *   bun cli.ts sync
 *   bun cli.ts import [--character 名字]
 *   bun cli.ts compare fixtures/belts/*.txt --build fixtures/build.json
 *   bun cli.ts stash --league Covens --slot belt --tab 腰带
 *   bun cli.ts tree --character <名字>
  bun cli.ts tree-data [--force]
  bun cli.ts tree-search <关键词> [--type notable]
  bun cli.ts tree-node <ID|名字>
  bun cli.ts tree-mastery <关键词>
  bun cli.ts tree-path <起点> <终点>
  bun cli.ts pob
 */

import { readFile } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";

import { parseItem, summarize, looksLikeItem, type ParsedItem } from "./src/item.ts";
import { compareAll, describeBuild, disposalFor, type BuildContext } from "./src/evaluate.ts";
import { renderReport, renderBuild, renderRankTable } from "./src/format.ts";
import { rankResults } from "./src/rank.ts";
import { pobStatus } from "./src/pob.ts";
import {
  clearSession,
  getPassiveSkills,
  listCharacters,
  loadSession,
  saveSession,
} from "./src/session.ts";
import { countBySlot, syncAll } from "./src/sync.ts";
import { buildPath, loadBuildFile, loadSync, saveSync } from "./src/store.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { importCharacterBuild, normalizeBandit, normalizePenalty } from "./src/build-import.ts";
import { connectPob } from "./src/pob-client.ts";
import {
  describeAllocated,
  ensureTree,
  loadTree,
  nodeById,
  searchMasteries,
  searchNodes,
  shortestPath,
  treeDataPath,
} from "./src/tree.ts";
import { priceByName, listLeagues } from "./src/market.ts";
import { findItems, resolveCreds, stashItemToText, stashStatus } from "./src/stash.ts";

const showPath = (p: string) => relative(process.cwd(), p).split("\\").join("/") || ".";
import { slotDef, type Slot } from "./src/slots.ts";
import { compareWith } from "./src/slot-compare.ts";

// === 参数 ===

interface Args {
  command: string;
  positional: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags.set(key, next);
        i += 1;
      } else {
        flags.set(key, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional.shift() ?? "help", positional, flags };
}

// === 数据加载 ===

async function loadBuild(path: string | undefined): Promise<BuildContext> {
  if (!path) {
    throw new Error(
      "缺 --build：需要角色快照（生命/抗性/属性）才能判断换装。参考 fixtures/build.json。",
    );
  }
  const raw = JSON.parse(await readFile(resolve(path), "utf8")) as BuildContext;
  if (!raw.resist) throw new Error(`${path} 缺少 resist 字段`);
  if (typeof raw.life !== "number") throw new Error(`${path} 缺少 life 字段`);
  return raw;
}

async function loadItems(paths: string[]): Promise<{ path: string; item: ParsedItem }[]> {
  if (paths.length === 0) throw new Error("没有输入文件。把物品文本存成文件后传入路径。");
  const out: { path: string; item: ParsedItem }[] = [];
  for (const p of paths) {
    const text = await readFile(resolve(p), "utf8");
    if (!looksLikeItem(text)) {
      throw new Error(`${basename(p)} 不像 PoE 物品文本（缺 "Item Class:" / "Rarity:"）。`);
    }
    out.push({ path: p, item: parseItem(text) });
  }
  return out;
}

function print(json: unknown) {
  console.log(JSON.stringify(json, null, 2));
}

// === 命令 ===

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const asJson = args.flags.get("json") === true;

  switch (args.command) {
    case "parse": {
      const items = await loadItems(args.positional);
      if (asJson) {
        print(items.map(({ item }) => ({ ...item, raw: undefined })));
        return;
      }
      for (const { item } of items) {
        console.log(`\n# ${summarize(item)}`);
        console.log(
          `职业位：${item.itemClass || "?"}｜稀有度：${item.rarity}｜iLvl ${item.itemLevel ?? "?"}`,
        );
        console.log("词缀：");
        for (const mod of item.mods) console.log(`  [${mod.kind}] ${mod.text}`);
        if (item.unrecognised.length > 0) {
          console.log(`未量化（交给 PoB）：${item.unrecognised.join("；")}`);
        }
      }
      return;
    }

    case "compare": {
      const build = await loadBuild(args.flags.get("build") as string | undefined);
      const items = await loadItems(args.positional);
      if (items.length < 2)
        throw new Error("compare 至少需要 2 个文件：第 1 个是当前装备，后面是候选。");
      const [worn, ...rest] = items;
      const league = (args.flags.get("league") as string | undefined) ?? build.league;

      if (args.flags.get("price") === true && !league) {
        throw new Error("--price 需要联盟：加 --league，或在 build.json 里写 league。");
      }

      // 价格只对 unique 自动查；稀有装备必须走 trade 搜索，别让模型瞎猜
      const results = compareAll(
        worn.item,
        rest.map((r) => r.item),
        build,
      );

      if (args.flags.get("price") === true && league) {
        for (const result of results) {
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

      if (asJson) {
        print({
          build,
          worn: { ...worn.item, raw: undefined },
          results: results.map((r) => ({ ...r, item: { ...r.item, raw: undefined } })),
        });
        return;
      }
      console.log(renderReport(worn.item, results, build));
      return;
    }

    case "rank": {
      const build = await loadBuild(args.flags.get("build") as string | undefined);
      const items = await loadItems(args.positional);
      if (items.length < 2)
        throw new Error("rank 至少需要 2 个文件：第 1 个是当前装备，后面是候选。");
      const [worn, ...rest] = items;
      const sorted = rankResults(
        compareAll(
          worn.item,
          rest.map((r) => r.item),
          build,
        ),
      );
      if (asJson) {
        print({
          build,
          worn: { ...worn.item, raw: undefined },
          results: sorted.map((r) => ({ ...r, item: { ...r.item, raw: undefined } })),
        });
        return;
      }
      console.log(`基准：${summarize(worn.item)}\n`);
      console.log(renderRankTable(sorted, Number(args.flags.get("limit") ?? 12)));
      return;
    }

    case "price": {
      const names = args.positional;
      if (names.length === 0) throw new Error("用法：bun cli.ts price Mageblood --league Covens");
      const leagues = await listLeagues();
      const league = (args.flags.get("league") as string | undefined) ?? leagues[0]?.id;
      if (!league) throw new Error("拿不到联盟列表，用 --league 指定。");
      const rows = [];
      for (const name of names) {
        const price = await priceByName(name, league);
        rows.push(price ?? { name, missing: true });
      }
      if (asJson) {
        print({ league, rows });
        return;
      }
      console.log(`联盟：${league}（来自 poe.ninja 文档化 economy 接口）\n`);
      for (const row of rows) {
        if ("missing" in row) {
          console.log(`- ${row.name}：未找到（poe.ninja 只覆盖有交易量的物品）`);
        } else {
          console.log(
            `- ${row.name}（${row.baseType}）：${Math.round(row.chaosValue)}c ≈ ${Math.round(row.divineValue)}d，样本 ${row.count}`,
          );
        }
      }
      return;
    }

    case "auth": {
      const first = args.positional[0];
      if (first === "clear") {
        await clearSession();
        console.log("已删除 .pi/poe/session.json");
        return;
      }
      const sessid = first ?? process.env.POE_SESSID;
      if (!sessid) throw new Error("用法：bun cli.ts auth <POESESSID> [--account 名字]");
      const accountFlag = args.flags.get("account");
      const account = typeof accountFlag === "string" ? accountFlag : undefined;
      await saveSession(process.cwd(), sessid.trim(), account);
      try {
        const characters = await listCharacters(sessid.trim(), account);
        console.log(`会话已保存，读到 ${characters.length} 个角色：`);
        for (const c of characters.slice(0, 10))
          console.log(`- ${c.name}（${c.class} ${c.level}）`);
      } catch (error) {
        console.log(`会话已保存，但校验失败：${(error as Error).message}`);
      }
      return;
    }

    case "sync": {
      const characterFlag = args.flags.get("character");
      const leagueFlag = args.flags.get("league");
      const state = await syncAll({
        character: typeof characterFlag === "string" ? characterFlag : undefined,
        league: typeof leagueFlag === "string" ? leagueFlag : undefined,
        force: args.flags.get("force") === true,
        skipStash: args.flags.get("skip-stash") === true,
      });
      await saveSync(process.cwd(), state);
      console.log(
        `已同步：${state.character}（${state.klass} ${state.level} 级，${state.league}）`,
      );
      console.log(
        `扫描 ${state.stashTabs ?? 0} 个 tab · 背包 ${state.bagItemCount ?? 0} 件成品、${state.bagBases ?? 0} 件底子、${state.bagUnidentified ?? 0} 件未鉴定`,
      );
      for (const row of countBySlot(state)) {
        console.log(
          `- ${row.label}：仓库 ${row.candidates} 条${row.worn > 0 ? `，在戴 ${row.worn}` : ""}`,
        );
      }
      return;
    }

    case "import": {
      const cwd = process.cwd();
      const session = await loadSession(cwd);
      const accountFlag = args.flags.get("account");
      const account =
        (typeof accountFlag === "string" ? accountFlag : undefined) ??
        session?.account ??
        process.env.POE_ACCOUNT;
      if (!account) {
        throw new Error(
          "缺账号名：加 --account，或先 bun cli.ts auth <POESESSID> --account <账号名>。",
        );
      }
      const sync = await loadSync(cwd);
      const previous = await loadBuildFile(cwd);
      const characterFlag = args.flags.get("character");
      const character =
        (typeof characterFlag === "string" ? characterFlag : undefined) ??
        sync?.character ??
        previous?.name;
      if (!character) throw new Error("缺角色名：加 --character，或先 bun cli.ts sync。");
      const realmFlag = args.flags.get("realm");
      const realm = realmFlag === "xbox" || realmFlag === "sony" ? realmFlag : "pc";
      const banditFlag = args.flags.get("bandit");
      const bandit =
        typeof banditFlag === "string" ? (normalizeBandit(banditFlag) ?? undefined) : undefined;
      if (banditFlag != null && bandit == null) {
        throw new Error("--bandit 只接受 None / Alira / Kraityn / Oak。");
      }
      const penaltyFlag = args.flags.get("penalty");
      const penalty =
        typeof penaltyFlag === "string" ? (normalizePenalty(penaltyFlag) ?? undefined) : undefined;
      if (penaltyFlag != null && penalty == null) {
        throw new Error("--penalty 只接受 0 / -30 / -60。");
      }

      const client = await connectPob({ cwd });
      try {
        const { build, mainGroup, warnings } = await importCharacterBuild(client.call, {
          cwd,
          account,
          character,
          realm,
          bandit,
          resistancePenalty: penalty,
        });
        if (asJson) {
          print(build);
          return;
        }
        console.log(
          `已导入：${build.name}（${build.class ?? "?"} ${build.level ?? "?"}${build.mainSkill ? ` · ${build.mainSkill}` : ""}${mainGroup != null ? `，主组 ${mainGroup}` : ""}）`,
        );
        console.log(
          `生命 ${build.life} · 护盾 ${build.energyShield ?? 0} · 火 ${build.resist.fire}（超 ${build.resistOverCap?.fire ?? 0}）/ 冰 ${build.resist.cold}（超 ${build.resistOverCap?.cold ?? 0}）/ 电 ${build.resist.lightning}（超 ${build.resistOverCap?.lightning ?? 0}）/ 混 ${build.resist.chaos}`,
        );
        console.log(
          `属性：力量 ${build.attributes?.str ?? "?"} / 敏捷 ${build.attributes?.dex ?? "?"} / 智力 ${build.attributes?.int ?? "?"}`,
        );
        console.log(`口径：bandit ${build.bandit} · 抗性惩罚 ${build.resistancePenalty}`);
        for (const warning of warnings) console.log(`⚠️ ${warning}`);
        console.log(`已保存到 ${showPath(buildPath(cwd))}`);
      } catch (error) {
        const message = (error as Error).message;
        const hint = /unknown tool|not found|MODULE_NOT_FOUND|Cannot find/i.test(message)
          ? "（先 bun cli.ts pob 确认 PoB、LuaJIT 与 pob-mcp 就绪）"
          : "";
        throw new Error(`导入失败：${message}${hint}`, { cause: error });
      } finally {
        await client.close();
      }
      return;
    }

    case "stash": {
      const status = await stashStatus();
      if (!status.hasSession) {
        console.log("缺少会话。先保存一次 POESESSID：");
        console.log("  bun cli.ts auth <32 位 POESESSID>");
        console.log("或设置 POE_SESSID 环境变量。之后所有命令都不再需要它。");
        return;
      }
      const league = (args.flags.get("league") as string | undefined) ?? process.env.POE_LEAGUE;
      if (!league) throw new Error("缺 --league 或 POE_LEAGUE。");
      const slot = ((args.flags.get("slot") as string | undefined) ?? "belt") as Slot;
      const def = slotDef(slot);
      const tabFlag = args.flags.get("tab");
      const tabPattern = typeof tabFlag === "string" ? new RegExp(tabFlag, "i") : undefined;
      const creds = await resolveCreds();
      const { tabs, items } = await findItems(league, {
        creds,
        slot,
        tabPattern,
        onProgress: (done, total, tab) => {
          if (!asJson)
            process.stderr.write(`
扫描 ${done}/${total} ${tab}   `);
        },
      });
      if (!asJson) process.stderr.write("\n");

      if (args.flags.get("rank") === true) {
        const build = await loadBuild(args.flags.get("build") as string | undefined);
        const wornFlag = args.flags.get("worn");
        if (typeof wornFlag !== "string")
          throw new Error("--rank 需要 --worn <当前装备的文本文件>。");
        const wornText = await readFile(resolve(wornFlag), "utf8");
        const { results } = compareWith(
          [wornText],
          items.map((item) => stashItemToText(item, def.itemClass)),
          build,
        );
        if (asJson) {
          print({
            league,
            slot,
            results: results.map((r) => ({ ...r, item: { ...r.item, raw: undefined } })),
          });
          return;
        }
        console.log(renderRankTable(results, 15));
        return;
      }

      const byTab = new Map<string, number>();
      for (const item of items) byTab.set(item.tab, (byTab.get(item.tab) ?? 0) + 1);
      if (asJson) {
        print({ league, slot, tabs, total: items.length, byTab: Object.fromEntries(byTab), items });
        return;
      }
      console.log(`## 仓库${def.label}：${items.length} 条（扫了 ${tabs} 个 tab，联盟 ${league}）
`);
      for (const [tab, count] of [...byTab.entries()].toSorted((a, b) => b[1] - a[1])) {
        console.log(`- ${tab}：${count} 条`);
      }
      console.log(`
前 10 条：`);
      for (const item of items.slice(0, 10)) {
        console.log(
          `- [${item.tab}] ${item.name && item.name !== item.baseType ? `${item.name} · ` : ""}${item.typeLine || item.baseType} · iLvl ${item.ilvl ?? "?"}`,
        );
      }
      return;
    }

    case "tree": {
      const session = await loadSession(process.cwd());
      if (!session) throw new Error("缺少会话：先 bun cli.ts auth <POESESSID>");
      const character =
        (args.flags.get("character") as string | undefined) ?? process.env.POE_CHARACTER;
      if (!character) throw new Error("缺 --character，或设置 POE_CHARACTER。");
      const tree = await getPassiveSkills(session.sessid, character, session.account);
      await mkdir(resolve(process.cwd(), ".pi/poe"), { recursive: true });
      await writeFile(
        resolve(process.cwd(), ".pi/poe/tree.json"),
        JSON.stringify({ ...tree, character, savedAt: new Date().toISOString() }, null, 2),
        "utf8",
      );
      if (asJson) return print(tree);
      console.log(`角色：${character}`);
      console.log(`已分配节点：${tree.hashes.length}`);
      console.log(`专精：${Object.keys(tree.mastery_effects ?? {}).length}`);
      console.log(`珠宝数据：${Object.keys(tree.jewel_data ?? {}).length}`);
      const data = await loadTree();
      if (data) {
        const described = describeAllocated(data, tree.hashes, tree.mastery_effects ?? {});
        const key = described.nodes.filter(
          (node) => node.kind === "keystone" || node.kind === "notable",
        );
        console.log(`
关键节点（${key.length}）：`);
        for (const node of key) console.log(`- ${node.name}：${node.stats.join("；")}`);
        console.log(`
专精：`);
        for (const mastery of described.masteries)
          console.log(`- ${mastery.category}：${mastery.stats.join("；")}`);
      } else {
        console.log("本地没有树数据，先运行 bun cli.ts tree-data。");
      }
      console.log(`
已保存到 .pi/poe/tree.json`);
      return;
    }

    case "tree-data": {
      const data = await ensureTree(process.cwd(), args.flags.get("force") === true);
      console.log(`天赋树版本：${data.tree}`);
      console.log(`节点数：${Object.keys(data.nodes).length}`);
      console.log(`已保存到 ${treeDataPath()}`);
      return;
    }

    case "tree-search": {
      const query = args.positional.join(" ");
      if (!query)
        throw new Error(
          "用法：bun cli.ts tree-search <关键词> [--type notable|keystone|mastery|ascendancy]",
        );
      const data = await ensureTree();
      const type = args.flags.get("type") as
        | "notable"
        | "keystone"
        | "mastery"
        | "ascendancy"
        | undefined;
      const hits = searchNodes(data, query, { type });
      for (const hit of hits)
        console.log(`#${hit.id} [${hit.kind}] ${hit.name}：${hit.stats.join("；")}`);
      if (hits.length === 0) console.log("没有匹配节点。");
      return;
    }

    case "tree-node": {
      const key = args.positional.join(" ");
      if (!key) throw new Error("用法：bun cli.ts tree-node <节点 ID 或名字>");
      const data = await ensureTree();
      const hit = /^\d+$/.test(key)
        ? nodeById(data, key)
        : (searchNodes(data, key, { limit: 1 })[0] ?? null);
      console.log(
        hit ? `#${hit.id} [${hit.kind}] ${hit.name}：${hit.stats.join("；")}` : "没有找到。",
      );
      return;
    }

    case "tree-path": {
      const [fromKey, toKey] = args.positional;
      if (!fromKey || !toKey)
        throw new Error("用法：bun cli.ts tree-path <起点> <终点>（ID 或名字）");
      const data = await ensureTree();
      const resolveNode = (key: string) =>
        /^\d+$/.test(key) ? nodeById(data, key) : (searchNodes(data, key, { limit: 1 })[0] ?? null);
      const from = resolveNode(fromKey);
      const to = resolveNode(toKey);
      if (!from || !to) throw new Error("找不到起点或终点。");
      const path = shortestPath(data, from.id, to.id);
      if (!path) throw new Error("两点之间没有路径。");
      console.log(`${from.name} → ${to.name}：${path.length - 1} 步`);
      for (const id of path) {
        const hit = nodeById(data, id);
        if (hit) console.log(`- #${hit.id} [${hit.kind}] ${hit.name}`);
      }
      return;
    }

    case "tree-mastery": {
      const query = args.positional.join(" ");
      if (!query) throw new Error("用法：bun cli.ts tree-mastery <关键词>");
      const data = await ensureTree();
      const hits = searchMasteries(data, query, 30);
      for (const hit of hits)
        console.log(
          `[${hit.category}] ${hit.stats.join("；")}（节点 ${hit.nodeId}，效果 ${hit.effectId}）`,
        );
      if (hits.length === 0) console.log("没有匹配专精。");
      return;
    }

    case "pob": {
      const status = pobStatus();
      if (asJson) return print(status);
      console.log(`PoB 集成：${status.ready ? "就绪" : "未就绪"}\n`);
      console.log(`- PathOfBuilding：${status.headless ? "✓" : "✗"} ${showPath(status.forkPath)}`);
      console.log(
        `- LuaJIT：${status.version ? `✓ ${status.version.split("\n")[0]}` : "✗ 未找到"}（${showPath(status.cmd)}）`,
      );
      console.log(`- pob-mcp：${status.mcp ? "✓" : "✗"} ${showPath(status.mcpEntry)}`);
      if (status.next.length > 0) {
        console.log("\n下一步：");
        for (const line of status.next) console.log(`  ${line}`);
      }
      return;
    }

    case "build": {
      const build = await loadBuild(args.flags.get("build") as string | undefined);
      if (asJson) return print(build);
      console.log(renderBuild(build));
      console.log(`\n摘要：${describeBuild(build)}`);
      return;
    }

    default:
      console.log(`pi-poe

用法：
  bun cli.ts parse <file...>
  bun cli.ts compare <worn> <cand...> --build <build.json> [--price] [--league <league>]
  bun cli.ts rank <worn> <cand...> --build <build.json> [--limit 12]
  bun cli.ts price <unique...> [--league <league>]
  bun cli.ts auth <POESESSID> [--account 名字]
  bun cli.ts sync [--character 名字] [--league 联盟] [--force]
  bun cli.ts import [--character 名字] [--account 名字] [--realm pc|xbox|sony] [--bandit Alira] [--penalty -30]
  bun cli.ts stash --league <league> [--slot belt] [--tab <regex>]
  bun cli.ts stash --league <league> --slot ring --rank --build <build.json> --worn <worn.txt>
  bun cli.ts tree --character <名字>
  bun cli.ts tree-data [--force]
  bun cli.ts tree-search <关键词> [--type notable]
  bun cli.ts tree-node <ID|名字>
  bun cli.ts tree-mastery <关键词>
  bun cli.ts tree-path <起点> <终点>
  bun cli.ts pob
  bun cli.ts build --build <build.json>

凭据来自环境变量或 .pi/poe/session.json（由 auth 保存）。
`);
  }
}

main().catch((error) => {
  console.error(`\n错误：${(error as Error).message}`);
  process.exit(1);
});
