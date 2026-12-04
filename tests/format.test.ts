import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderMultiWornReport, renderTable } from "../src/format.ts";
import { compareAll, type BuildContext } from "../src/evaluate.ts";
import { parseItem } from "../src/item.ts";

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
