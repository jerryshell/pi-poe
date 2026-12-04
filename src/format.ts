/**
 * 报告渲染：Markdown 表格、逐条结论与排序摘要。
 * 只负责排版，不做判定。
 */

import { describeBuild, type BuildContext, type CandidateResult, type ResKey } from "./evaluate.ts";
import { summarize, type ParsedItem } from "./item.ts";

function signed(n: number, digits = 1): string {
  const v = Math.round(n * 10 ** digits) / 10 ** digits;
  if (Math.abs(v) < 0.05) return "0";
  return `${v > 0 ? "+" : ""}${v}`;
}

function resCell(r: CandidateResult): string {
  const d = r.delta;
  const vals: Record<ResKey, number> = {
    fire: d.res.fire + d.allRes,
    cold: d.res.cold + d.allRes,
    lightning: d.res.lightning + d.allRes,
    chaos: d.res.chaos,
  };
  const shown = (["fire", "cold", "lightning", "chaos"] as ResKey[])
    .map((k) => signed(vals[k], 0))
    .join(" / ");
  return shown;
}

function priceCell(r: CandidateResult): string {
  if (!r.price) return "—";
  const divine = r.price.divineValue >= 1 ? ` / ${Math.round(r.price.divineValue)}d` : "";
  return `${Math.round(r.price.chaosValue)}c${divine}`;
}

// === 报告 ===

export function renderReport(
  worn: ParsedItem,
  results: CandidateResult[],
  build: BuildContext,
): string {
  const out: string[] = [];
  out.push(`## 装备比较`);
  out.push("");
  out.push(`Build：${describeBuild(build)}`);
  out.push(`基准：${summarize(worn)} → ${wornAbility(worn)}`);
  if (build.notes) out.push(`备注：${build.notes}`);
  out.push("");
  out.push(...renderTable(results));
  results.forEach((r, index) => {
    out.push(`### ${index + 1}. ${r.item.name || r.item.baseType}`);
    out.push("");
    const facts: string[] = [];
    if (r.gains.length > 0) facts.push(`收益：${r.gains.join("、")}`);
    if (r.gates.length > 0) facts.push(`硬伤：${r.gates.join("；")}`);
    if (r.warnings.length > 0) facts.push(`注意：${r.warnings.join("；")}`);
    if (r.chaosOptions && r.chaosOptions.length > 0) {
      facts.push(`仅混沌工艺可选：${r.chaosOptions.join("、")}`);
    }
    if (facts.length === 0) facts.push("没有可量化的变化——基本等于同一件装备换皮。");
    for (const fact of facts) out.push(`- ${fact}`);
    out.push(`- 判定：**${r.verdict}**（${reason(r)}）`);
    out.push(`- 处置：${r.disposal}`);
    out.push("");
  });

  if (results.some((r) => r.warnings.some((w) => w.includes("未量化")))) {
    out.push(
      "> 含未量化词缀的候选，最终结论要交给 PoB（pob-mcp / luajit HeadlessWrapper）。本表只覆盖可加减的数值轴。",
    );
    out.push("");
  }
  return out.join("\n");
}

function wornAbility(item: ParsedItem): string {
  const s = item.stats;
  const bits: string[] = [];
  if (s.life) bits.push(`生命 ${signed(s.life, 0)}`);
  if (s.energyShield) bits.push(`护盾 ${signed(s.energyShield, 0)}`);
  const res = (["fire", "cold", "lightning", "chaos"] as ResKey[])
    .filter((k) => s.res[k] !== 0)
    .map((k) => `${k[0].toUpperCase()} ${signed(s.res[k], 0)}`);
  if (res.length > 0) bits.push(`抗性 ${res.join(" ")}`);
  if (s.moveSpeed) bits.push(`移速 ${signed(s.moveSpeed, 0)}%`);
  return bits.join(" · ") || "无词缀";
}

/** 候选名：孔位够四连时直接标出来，换装判断先看连数再看词缀。 */
function candidateLabel(item: ParsedItem): string {
  const links = item.links ?? 0;
  const name = summarize(item);
  return links >= 4 ? `${name}（${links} 连）` : name;
}

function badge(r: CandidateResult): string {
  if (r.verdict === "换") return "✅ 换";
  if (r.verdict === "不换") return "❌ 不换";
  return "⚖️ 看取舍";
}

function reason(r: CandidateResult): string {
  if (r.gates.length > 0) return "触发硬门槛";
  if (r.dominance === "better") {
    return r.warnings.some((w) => w.includes("未量化"))
      ? "数值全面占优，但有未量化特效，需要 PoB 定夺"
      : "所有数值轴都不亏";
  }
  if (r.dominance === "worse") return "没有一条轴变好";
  return "有得有失，需要 PoB 定量";
}

// === 快照 ===

export function renderBuild(build: BuildContext): string {
  return [`## 当前 Build 快照`, "", "```json", JSON.stringify(build, null, 2), "```"].join("\n");
}

// === 表格 ===

export function renderTable(results: CandidateResult[]): string[] {
  const out: string[] = [];
  out.push(`| 候选 | 判定 | Δ生命 | Δ护盾 | Δ火/冰/电/混 | 价格 |`);
  out.push(`| --- | --- | --- | --- | --- | --- |`);
  for (const r of results) {
    out.push(
      `| ${candidateLabel(r.item)} | ${badge(r)} | ${signed(r.dLife)} | ${signed(r.dEs)} | ${resCell(r)} | ${priceCell(r)} |`,
    );
  }
  return out;
}

/**
 * 多基线报告（戒指两只、双持等）。
 * 表格行必须展开进同一次 join，否则数组会被按逗号拼成一行。
 */
export function renderMultiWornReport(
  label: string,
  wornNames: string[],
  results: CandidateResult[],
): string {
  const out: string[] = [
    `## ${label}比较`,
    "",
    `基准：${wornNames.join(" / ")}（逐条取更合适的槽位）`,
    "",
    renderRankSummary(results),
    "",
  ];
  out.push(...renderTable(results));
  if (results.some((r) => r.warnings.some((w) => w.includes("未量化")))) {
    out.push("");
    out.push(
      "> 含未量化词缀的候选，最终结论要交给 PoB（pob-mcp / luajit HeadlessWrapper）。本表只覆盖可加减的数值轴。",
    );
  }
  return out.join("\n");
}

// === 排序摘要 ===

/** 批量筛选的摘要：多少条能换、多少条要看、多少条直接出局。 */
export function renderRankSummary(results: CandidateResult[]): string {
  let equip = 0;
  let mixed = 0;
  let reject = 0;
  for (const r of results) {
    if (r.verdict === "换") equip += 1;
    else if (r.verdict === "看取舍") mixed += 1;
    else reject += 1;
  }
  return `共 ${results.length} 条：可换 ${equip} · 看取舍 ${mixed} · 不换 ${reject}`;
}

/** 仓库/批量场景的紧凑输出：只列前 N 条，不逐条展开。 */
export function renderRankTable(results: CandidateResult[], limit = 12): string {
  const out: string[] = [];
  out.push(renderRankSummary(results));
  out.push("");
  out.push(...renderTable(results.slice(0, limit)));
  if (results.length > limit) out.push(``, `（只显示前 ${limit} 条，共 ${results.length} 条）`);
  out.push("");
  out.push(
    "「不换」不等于垃圾：稀有装备没有公开价格源，批量卖 NPC 前先看 iLvl 和词缀，或先丢 dump tab。",
  );
  return out.join("\n");
}
