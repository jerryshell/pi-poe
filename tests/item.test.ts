import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { emptyStats, firstNumber, parseItem } from "../src/item.ts";
import { iconPath, slotOf } from "../src/slots.ts";
import { groupBySlot } from "../src/sync.ts";
import { BENCH_CRAFTS, craftableFor } from "../src/craft.ts";
import { searchMasteries, searchNodes, shortestPath } from "../src/tree.ts";
import { modLines, stashItemToText, type StashItem } from "../src/stash.ts";
import { readToolOutcome } from "../src/tool-result.ts";
import {
  compareCandidate,
  compareAll,
  effectiveDelta,
  type BuildContext,
} from "../src/evaluate.ts";
import { rankResults, summarizeResults } from "../src/rank.ts";

const root = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

const build = JSON.parse(read("fixtures/build.json")) as BuildContext;
const wornBuild = build;
const worn = parseItem(read("fixtures/belts/00-worn.txt"));
const rift = parseItem(read("fixtures/belts/01-rift-lash.txt"));
const gloom = parseItem(read("fixtures/belts/02-gloom-bind.txt"));
const trek = parseItem(read("fixtures/belts/03-trek-cord.txt"));

describe("item parser", () => {
  test("解析 header 与词缀", () => {
    expect(worn.itemClass).toBe("Belts");
    expect(worn.rarity).toBe("Rare");
    expect(worn.name).toBe("Doom Cinch");
    expect(worn.baseType).toBe("Leather Belt");
    expect(worn.itemLevel).toBe(84);
    expect(worn.stats.life).toBe(76);
    expect(worn.stats.attrs.str).toBe(38);
    expect(worn.stats.res.fire).toBe(42);
  });

  test("区分 implicit 与 explicit", () => {
    const kinds = worn.mods.map((m) => m.kind);
    expect(kinds[0]).toBe("implicit");
    expect(kinds.slice(1).every((k) => k === "explicit")).toBe(true);
  });

  test("深渊插槽不会污染数值轴，但会被标记", () => {
    expect(rift.flags.abyssSocket).toBe(true);
    expect(rift.unrecognised).toHaveLength(0);
    expect(rift.stats.life).toBe(96);
  });

  test("带 + 号的百分比词缀也能识别", () => {
    expect(trek.stats.moveSpeed).toBe(5);
    expect(trek.unrecognised).toHaveLength(0);
  });

  test("区间取中值", () => {
    expect(firstNumber("+(15-30) to maximum Energy Shield")).toBe(22.5);
    expect(firstNumber("+94 to maximum Life")).toBe(94);
  });

  test("非物品文本不会被误判", () => {
    expect(parseItem("hello").name).toBe("hello");
  });
});

describe("belt evaluation", () => {
  test("有效生命把 % 生命折算进池子", () => {
    const stats = emptyStats();
    stats.lifePct = 10;
    expect(effectiveDelta(stats, build).dLife).toBe(build.life * 0.1);
  });

  test("Rift Lash 三条轴都不亏 → 换", () => {
    const result = compareCandidate(worn, rift, build);
    expect(result.gates).toHaveLength(0);
    expect(result.dominance).toBe("better");
    expect(result.verdict).toBe("换");
  });

  test("Gloom Bind 破火抗 → 不换", () => {
    const result = compareCandidate(worn, gloom, build);
    expect(result.verdict).toBe("不换");
    expect(result.gates[0]).toContain("火抗");
  });

  test("Trek Cord 有得有失 → 看取舍", () => {
    const result = compareCandidate(worn, trek, build);
    expect(result.gates).toHaveLength(0);
    expect(result.dominance).toBe("mixed");
    expect(result.verdict).toBe("看取舍");
  });

  test("属性门槛会拦下力量不够的候选", () => {
    const strict: BuildContext = {
      ...build,
      attributes: { str: 150, dex: 312, int: 118 },
      requirements: { str: 145 },
    };
    // rift 比 worn 少 13 力量：150 - 13 = 137 < 145
    const result = compareCandidate(worn, rift, strict);
    expect(result.gates.some((g) => g.includes("力量"))).toBe(true);
    expect(result.verdict).toBe("不换");
  });

  test("批量比较保持输入顺序", () => {
    const results = compareAll(worn, [rift, gloom, trek], build);
    expect(results.map((r) => r.item.name)).toEqual(["Rift Lash", "Gloom Bind", "Trek Cord"]);
  });

  test("排序把能换的浮到最上面", () => {
    const sorted = rankResults(compareAll(worn, [gloom, trek, rift], build));
    expect(sorted.map((r) => r.verdict)).toEqual(["换", "看取舍", "不换"]);
    const summary = summarizeResults(sorted);
    expect(summary).toMatchObject({ total: 3, equip: 1, mixed: 1, reject: 1 });
    expect(summary.worth).toHaveLength(2);
  });
});

describe("仓库物品还原", () => {
  test("对象形态的词缀会被读成文本，而不是 [object Object]", () => {
    expect(modLines([{ description: "+40 to maximum Life" }, "+30% to Fire Resistance"])).toEqual([
      "+40 to maximum Life",
      "+30% to Fire Resistance",
    ]);
    expect(modLines([])).toBeUndefined();
  });

  test("还原出的文本可以直接喂给 parseItem", () => {
    const belt: StashItem = {
      name: "Test Belt",
      typeLine: "Leather Belt",
      baseType: "Leather Belt",
      frameType: 2,
      ilvl: 70,
      tab: "dump",
      explicitMods: ["+40 to maximum Life", "+30% to Fire Resistance"],
    };
    const text = stashItemToText(belt);
    expect(text).not.toContain("[object Object]");
    const parsed = parseItem(text);
    expect(parsed.stats.life).toBe(40);
    expect(parsed.stats.res.fire).toBe(30);
    expect(parsed.mods).toHaveLength(2);
  });
});

describe("stash helpers", () => {
  test("图标 base64 能解出真实类型路径", () => {
    const icon =
      "https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvUmluZ3MvQm9uZVJpbmciLCJ3IjoxLCJoIjoxLCJzY2FsZSI6MX1d/4ed569fff9/BoneRing.png";
    expect(iconPath(icon)).toBe("2DItems/Rings/BoneRing");
    expect(iconPath(undefined)).toBeNull();
  });
});

const icon = (f: string) =>
  `https://web.poecdn.com/gen/image/${Buffer.from(JSON.stringify([1, 1, { f }])).toString("base64")}/x/y.png`;

describe("slot detection", () => {
  test("按图标路径区分槽位", () => {
    expect(slotOf({ icon: icon("2DItems/Rings/BoneRing") })?.key).toBe("ring");
    expect(slotOf({ icon: icon("2DItems/Belts/Faminebind") })?.key).toBe("belt");
    expect(slotOf({ icon: icon("2DItems/Jewels/basicstr") })?.key).toBe("jewel");
    expect(slotOf({ icon: icon("2DItems/Currency/CurrencyRerollRare") })).toBeNull();
  });

  test("没有图标时退回基础名，不把 Suffering 认成戒指", () => {
    expect(slotOf({ baseType: "Leather Belt" })?.key).toBe("belt");
    expect(slotOf({ baseType: "Weeping Essence of Suffering" })).toBeNull();
  });

  test("按槽位分组", () => {
    const grouped = groupBySlot([
      { slot: "ring", baseType: "Bone Ring" } as any,
      { slot: "ring", baseType: "Iron Ring" } as any,
      { slot: "jewel", baseType: "Crimson Jewel" } as any,
      { slot: null, baseType: "Orb" } as any,
    ]);
    expect(grouped.ring).toHaveLength(2);
    expect(grouped.jewel).toHaveLength(1);
  });
});

describe("中文物品文本", () => {
  test("解析中文客户端与高级词缀注解", () => {
    const item = parseItem(read("fixtures/items/cn-chest.txt"));
    expect(item.itemClass).toBe("胸甲");
    expect(item.rarity).toBe("稀有");
    expect(item.name).toBe("苍空 钢肤");
    expect(item.baseType).toBe("长袖棉袄");
    expect(item.itemLevel).toBe(66);
    expect(item.requirements).toEqual({ level: 49, dex: 30, int: 30 });
    expect(item.stats.life).toBe(121);
    // 闪避取属性行的最终值 165；`+60 点闪避值` 是本地词缀，已经在属性里了
    expect(item.stats.evasion).toBe(165);
    expect(item.stats.res.lightning).toBe(12);
    expect(item.stats.attrs.int).toBe(23);
    expect(item.unrecognised).toHaveLength(0);
  });
});

describe("工艺工作台", () => {
  test("中文注解能数出空词缀位", () => {
    const item = parseItem(read("fixtures/items/cn-chest.txt"));
    expect(item.affixes).toMatchObject({ prefix: 2, suffix: 2, open: 2, known: true });
  });

  test("补冰抗后不再破线", () => {
    const wornItem = parseItem(`Item Class: Body Armours
Rarity: Rare
Worn
Conjurer's Vestment
--------
Item Level: 45
--------
+35 to maximum Life
+28% to Cold Resistance`);

    const candidate = parseItem(`Item Class: Body Armours
Rarity: Rare
Candidate
Full Plate
--------
Item Level: 66
--------
+121 to maximum Life
+12% to Lightning Resistance`);

    const levelingBuild = {
      ...wornBuild,
      resist: { fire: 75, cold: 75, lightning: 75, chaos: 41 },
    };
    const plain = compareCandidate(wornItem, candidate, levelingBuild);
    expect(plain.gates.some((gate) => gate.includes("冰抗"))).toBe(true);

    const coldCraft = BENCH_CRAFTS.find((craft: { id: string }) => craft.id === "cold28");
    const crafted = compareCandidate(wornItem, candidate, levelingBuild, coldCraft);
    expect(crafted.gates).toHaveLength(0);
    expect(crafted.warnings.join("")).toContain("工艺");
  });
});

describe("工艺冲突", () => {
  test("已有同组词缀的工艺被排除", () => {
    const item = parseItem(read("fixtures/items/cn-chest.txt"));
    const ids = craftableFor(item).map((craft) => craft.id);
    expect(ids).not.toContain("life70");
    expect(ids).not.toContain("lightning28");
    expect(ids).toContain("cold28");
  });
});

describe("升级期抗性", () => {
  test("未满抗时不算破抗，只提示", () => {
    const leveling = { ...build, resist: { fire: 34, cold: 34, lightning: 70, chaos: 0 } };
    const result = compareCandidate(worn, trek, leveling);
    expect(result.gates.some((gate) => gate.includes("火抗"))).toBe(false);
    expect(result.warnings.some((warn) => warn.includes("未满"))).toBe(true);
  });
});

describe("溢出抗性", () => {
  const wornCold = parseItem(`Item Class: Gloves
Rarity: Rare
Worn
Mesh Gloves
--------
Item Level: 40
--------
+21% to Cold Resistance`);

  const candidate = parseItem(`Item Class: Gloves
Rarity: Rare
Candidate
Mesh Gloves
--------
Item Level: 40
--------
+97 to maximum Life`);

  test("面板已满但溢出够时，换掉抗性件不算破抗", () => {
    const capped = { ...build, resist: { fire: 75, cold: 75, lightning: 75, chaos: 0 } };
    const plain = compareCandidate(wornCold, candidate, capped);
    expect(plain.gates.some((gate) => gate.includes("冰抗"))).toBe(true);

    const over = { ...capped, resistOverCap: { cold: 39 } };
    const withOver = compareCandidate(wornCold, candidate, over);
    expect(withOver.gates.some((gate) => gate.includes("冰抗"))).toBe(false);
  });
});

describe("天赋查询", () => {
  const tree = {
    tree: "test",
    nodes: {
      "1": {
        name: "Fire Mastery",
        isMastery: true,
        masteryEffects: [
          {
            effect: 7,
            stats: ["Regenerate 1 Life per second for each 1% Uncapped Fire Resistance"],
          },
        ],
      },
      "2": {
        name: "Holy Fire",
        isNotable: true,
        stats: ["+12% to Fire Damage over Time Multiplier", "+24% to Fire Resistance"],
      },
    },
  } as any;

  test("按关键词搜索节点", () => {
    expect(searchNodes(tree, "holy").map((hit) => hit.name)).toEqual(["Holy Fire"]);
    expect(searchNodes(tree, "fire", { type: "mastery" })).toHaveLength(1);
  });

  test("搜索专精效果", () => {
    const hits = searchMasteries(tree, "Uncapped");
    expect(hits[0].stats[0]).toContain("Regenerate 1 Life");
  });
});

describe("天赋寻路", () => {
  const tree = {
    tree: "test",
    nodes: {
      "1": { name: "A", out: ["2"] },
      "2": { name: "B", in: ["1"], out: ["3"] },
      "3": { name: "C", in: ["2"] },
    },
  } as any;

  test("沿 out 与 in 找到最短路径", () => {
    expect(shortestPath(tree, 1, 3)).toEqual([1, 2, 3]);
  });
});

describe("嵌套工具结果", () => {
  test("从 result 包装里取正文", () => {
    const outcome = {
      result: { content: [{ type: "text", text: "Life: 174" }] },
      isError: false,
    };
    expect(readToolOutcome(outcome)).toEqual({ text: "Life: 174", failed: false });
  });

  test("直接传工具结果也能读", () => {
    const outcome = { content: [{ type: "text", text: "FireResist: 6" }] };
    expect(readToolOutcome(outcome).text).toBe("FireResist: 6");
  });

  test("失败标记来自包装层", () => {
    const outcome = { result: { content: [{ type: "text", text: "boom" }] }, isError: true };
    expect(readToolOutcome(outcome)).toEqual({ text: "boom", failed: true });
  });

  test("只有非文本块时返回空串", () => {
    const outcome = { result: { content: [{ type: "image", data: "..." }] } };
    expect(readToolOutcome(outcome)).toEqual({ text: "", failed: false });
  });
});
