import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  renderMultiWornReport,
  renderRankSummary,
  renderRankTable,
  renderTable,
} from "../src/format.ts";
import { compareAll, type BuildContext } from "../src/evaluate.ts";
import { parseItem } from "../src/item.ts";
import { SLOT_DEFS } from "../src/slots.ts";
import { stashItemToText, toStashItem } from "../src/stash.ts";
import { extractSessionFromHar, normalizeSessid } from "../src/session.ts";

const root = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

const build = JSON.parse(read("fixtures/build.json")) as BuildContext;
const worn = parseItem(read("fixtures/belts/00-worn.txt"));
const candidates = [
  parseItem(read("fixtures/belts/01-rift-lash.txt")),
  parseItem(read("fixtures/belts/02-gloom-bind.txt")),
];

const results = compareAll(worn, candidates, build);

describe("表格渲染", () => {
  test("批量表自带摘要，调用方不要再拼一次", () => {
    const table = renderRankTable(results, 5);
    expect(table.startsWith(renderRankSummary(results))).toBe(true);
    expect(table.split(renderRankSummary(results)).length).toBe(2);
  });

  test("每行单独成行，不会被逗号拼起来", () => {
    const lines = renderTable(results);
    expect(lines.length).toBe(results.length + 2);
    for (const line of lines) {
      expect(line.startsWith("|")).toBe(true);
      expect(line.endsWith("|")).toBe(true);
    }
  });

  test("表头与分隔行齐全", () => {
    const [head, sep] = renderTable(results);
    expect(head).toContain("候选");
    expect(sep).toBe("| --- | --- | --- | --- | --- | --- |");
  });
});

describe("多基线报告", () => {
  const report = renderMultiWornReport("腰带", ["Doom Cinch"], results);
  const lines = report.split("\n");

  test("表头只出现一次，且表格行不粘连", () => {
    expect(lines.filter((line) => line.startsWith("| 候选"))).toHaveLength(1);
    expect(report).not.toContain(",|");
    const tableRows = lines.filter((line) => line.startsWith("|"));
    expect(tableRows.length).toBe(results.length + 2);
  });

  test("摘要只出现一次", () => {
    expect(report.match(/共 \d+ 条：可换/g) ?? []).toHaveLength(1);
  });

  test("基准行写明多基线取法", () => {
    expect(report).toContain("基准：Doom Cinch（逐条取更合适的槽位）");
  });
});

describe("孔位信息", () => {
  test("游戏内孔色写法解出孔数与四连", () => {
    const item = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Test Chest",
        "Chainmail Tunic",
        "--------",
        "Sockets: B-B-B-R B",
        "--------",
        "+30 to maximum Life",
      ].join("\n"),
    );
    expect(item.sockets).toBe(5);
    expect(item.links).toBe(4);
  });

  test("仓库还原写法解出孔数与连数", () => {
    const item = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Ghost Chest",
        "Silken Vest",
        "--------",
        "Sockets: 5 (5-link)",
        "--------",
        "+60 to maximum Life",
      ].join("\n"),
    );
    expect(item.sockets).toBe(5);
    expect(item.links).toBe(5);
  });

  test("四连以上在候选表里直接标出", () => {
    const linked = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Linked Chest",
        "Chainmail Tunic",
        "--------",
        "Sockets: 4 (4-link)",
        "--------",
        "+40 to maximum Life",
        "+20% to Fire Resistance",
      ].join("\n"),
    );
    const plain = parseItem(read("fixtures/belts/00-worn.txt"));
    const rows = compareAll(
      worn,
      [linked, plain].map((item) => item),
      build,
    );
    const lines = renderTable(rows.slice(0, 1));
    expect(lines.join("\n")).toContain("4 连");
  });
});

const chestWithLevel = (level: number) =>
  parseItem(
    [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Empyrean Skin",
      "Padded Jacket",
      "--------",
      "Item Level: 66",
      "--------",
      "Requirements:",
      `Level: ${level}`,
      "--------",
      "+121 to maximum Life",
      "+12% to Lightning Resistance",
    ].join("\n"),
  );

describe("需求等级门槛", () => {
  test("等级不够直接拦，不因为词缀好看就放过", () => {
    const [result] = compareAll(worn, [chestWithLevel(49)], { ...build, level: 26 });
    expect(result.verdict).toBe("不换");
    expect(result.gates.join()).toContain("需求等级 49");
  });

  test("等级够就不加门槛", () => {
    const [result] = compareAll(worn, [chestWithLevel(26)], { ...build, level: 26 });
    expect(result.gates.join()).not.toContain("需求等级");
  });
});

describe("原始物品还原", () => {
  test("孔位与需求等级都进文本，背包与仓库走同一条路", () => {
    const text = stashItemToText(
      toStashItem(
        {
          name: "Gale Keep",
          typeLine: "Chainmail Doublet",
          baseType: "Chainmail Doublet",
          frameType: 2,
          ilvl: 26,
          explicitMods: [{ text: "+20% to Cold Resistance" }],
          sockets: [{ group: 0 }, { group: 0 }, { group: 0 }, { group: 1 }],
          requirements: [{ name: "Level", values: [["21", 0]] }],
        },
        "背包",
      ),
      "Body Armours",
    );
    const item = parseItem(text);
    expect(item.sockets).toBe(4);
    expect(item.links).toBe(3);
    expect(item.requirements.level).toBe(21);
  });
});

describe("游戏内单行需求", () => {
  test("Requires Level 一行能解出等级与属性", () => {
    const item = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Gale Keep",
        "Chainmail Doublet",
        "--------",
        "Armour: 171",
        "Energy Shield: 44",
        "--------",
        "Requires Level 21, 34 Str, 34 Int",
        "--------",
        "+20% to Cold Resistance",
      ].join("\n"),
    );
    expect(item.requirements.level).toBe(21);
    expect(item.requirements.str).toBe(34);
    expect(item.requirements.int).toBe(34);
  });
});

describe("防御属性行", () => {
  test("护甲件的防御值取属性行，本地词缀不重复累加", () => {
    const item = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Test Vest",
        "Silken Vest",
        "--------",
        "Armour: 171",
        "Energy Shield: 44",
        "--------",
        "Requirements:",
        "Level: 21",
        "--------",
        "+9 to maximum Energy Shield",
      ].join("\n"),
    );
    expect(item.stats.armour).toBe(171);
    expect(item.stats.energyShield).toBe(44);
    expect(item.unrecognised).toHaveLength(0);
  });

  test("首饰没有属性行时，护盾词缀照常累加", () => {
    const item = parseItem(
      [
        "Item Class: Rings",
        "Rarity: Rare",
        "Test Ring",
        "Iron Ring",
        "--------",
        "+10 to maximum Energy Shield",
      ].join("\n"),
    );
    expect(item.stats.energyShield).toBe(10);
  });
});

const harWithCookie = (cookieHeader?: string) =>
  JSON.stringify({
    log: {
      entries: [
        {
          request: {
            url: "https://www.pathofexile.com/character-window/get-items",
            headers: cookieHeader ? [{ name: "Cookie", value: cookieHeader }] : [],
            cookies: [],
            postData: { text: "accountName=SugarOldDuck%231390&realm=pc&character=xQxiNec" },
          },
        },
      ],
    },
  });

describe("HAR 取会话", () => {
  test("有 Cookie 头时取出 POESESSID 与账号", () => {
    const found = extractSessionFromHar(
      harWithCookie("POESESSID=0123456789abcdef0123456789abcdef; cf_clearance=abc"),
    );
    expect(found.sessid).toBe("0123456789abcdef0123456789abcdef");
    expect(found.account).toBe("SugarOldDuck#1390");
    expect(found.sanitized).toBe(false);
  });

  test("脱敏导出的 HAR 明确标成 sanitized", () => {
    const found = extractSessionFromHar(harWithCookie());
    expect(found.sessid).toBeUndefined();
    expect(found.sanitized).toBe(true);
  });
});

describe("孔位与宝石", () => {
  test("socketedItems 按孔序还原成 Socket 行，并能读回", () => {
    const item = toStashItem(
      {
        name: "Wanderlust",
        typeLine: "Wool Shoes",
        baseType: "Wool Shoes",
        frameType: 3,
        sockets: [{ group: 0 }, { group: 0 }, { group: 0 }],
        socketedItems: [
          { typeLine: "Absolution" },
          { typeLine: "Minion Damage Support" },
          { typeLine: "Physical to Lightning Support" },
        ],
      },
      "装备",
    );
    expect(item.gems).toEqual([
      "Absolution",
      "Minion Damage Support",
      "Physical to Lightning Support",
    ]);
    const parsed = parseItem(stashItemToText(item, "Boots"));
    expect(parsed.socketed).toEqual([
      "Absolution",
      "Minion Damage Support",
      "Physical to Lightning Support",
    ]);
  });

  test("没有需求的物品不会输出空 Requirements 段", () => {
    const text = stashItemToText(
      toStashItem({ name: "Wanderlust", typeLine: "Wool Shoes", frameType: 3, ilvl: 14 }, "装备"),
      "Boots",
    );
    expect(text).not.toContain("Requirements:");
  });
});

describe("在戴装备识别", () => {
  test("头盔的 inventoryId 是 Helm，不是 Helmet", () => {
    const def = SLOT_DEFS.find((entry) => entry.key === "helmet");
    expect(def?.wornIds).toContain("Helm");
  });
});

describe("会话输入归一", () => {
  const hex = "0123456789abcdef0123456789abcdef";
  test("裸值、Cookie 头、cURL 三种写法都能归一", () => {
    expect(normalizeSessid(hex)).toBe(hex);
    expect(normalizeSessid(`POESESSID=${hex}`)).toBe(hex);
    expect(normalizeSessid(`POESESSID=${hex.toUpperCase()}; cf_clearance=abc`)).toBe(hex);
    expect(normalizeSessid(`curl 'https://x' -H 'Cookie: POESESSID=${hex}; a=1'`)).toBe(hex);
    expect(normalizeSessid(`-b 'POESESSID=${hex}'`)).toBe(hex);
  });

  test("不是 32 位十六进制就拒绝", () => {
    expect(normalizeSessid("abc")).toBeNull();
    expect(normalizeSessid("")).toBeNull();
    expect(normalizeSessid("POESESSID=short")).toBeNull();
  });
});

const chestWith = (extra: string[]) =>
  parseItem(
    [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Test Chest",
      "Padded Jacket",
      "--------",
      "Item Level: 66",
      "--------",
      "+121 to maximum Life",
      "+20% to Cold Resistance",
      ...extra,
    ].join("\n"),
  );

describe("等级未知与职业限制", () => {
  test("没有 Requirements 时给出等级未知告警，而不是默认能穿", () => {
    const [result] = compareAll(worn, [chestWith([])], { ...build, level: 26 });
    expect(result.warnings.join()).toContain("需求等级未提供");
  });

  test("物品等级低于角色等级时不刷这条告警", () => {
    const [result] = compareAll(worn, [chestWith([])], { ...build, level: 90 });
    expect(result.warnings.join()).not.toContain("需求等级未提供");
  });

  test("职业限制不匹配直接拦", () => {
    const [result] = compareAll(worn, [chestWith(["Requires Class Marauder"])], {
      ...build,
      level: 90,
      class: "Witch",
    });
    expect(result.verdict).toBe("不换");
    expect(result.gates.join()).toContain("职业限制");
  });

  test("LevelReq 行也能读，PoB 导出格式兼容", () => {
    const item = parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Test Chest",
        "Padded Jacket",
        "--------",
        "LevelReq: 49",
        "--------",
        "+121 to maximum Life",
      ].join("\n"),
    );
    expect(item.requirements.level).toBe(49);
  });
});

describe("装备属性门槛与截断粘贴", () => {
  const chest = (requirement: string[]) =>
    parseItem(
      [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "Gale Keep",
        "Chainmail Doublet",
        "--------",
        "Item Level: 26",
        "Sockets: 4 (4-link)",
        "--------",
        "Requirements:",
        "Level: 21",
        ...requirement,
        "--------",
        "+20% to Cold Resistance",
      ].join("\n"),
    );

  test("装备属性需求超过角色属性就拦", () => {
    const [result] = compareAll(worn, [chest(["Str: 200", "Int: 30"])], {
      ...build,
      level: 90,
    });
    expect(result.verdict).toBe("不换");
    expect(result.gates.join()).toContain("力量");
  });

  test("装备属性需求满足就放行", () => {
    const [result] = compareAll(worn, [chest(["Str: 34", "Int: 34"])], {
      ...build,
      level: 90,
    });
    expect(result.gates.join()).not.toContain("力量");
    expect(result.gates.join()).not.toContain("智力");
  });

  test("属性未知时只告警，不假装能判", () => {
    const [result] = compareAll(worn, [chest(["Str: 34"])], {
      ...build,
      level: 90,
      attributes: undefined,
    });
    expect(result.warnings.join()).toContain("角色属性未知");
  });

  test("截断的粘贴会明确说是白板", () => {
    const truncated = parseItem(
      ["Item Class: Body Armours", "Rarity: Rare", "Gale Keep", "Chainmail Doublet"].join("\n"),
    );
    const [result] = compareAll(worn, [truncated], { ...build, level: 90 });
    expect(result.warnings.join()).toContain("截断的粘贴");
  });
});
