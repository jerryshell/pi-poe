import { score, type CandidateResult, type Verdict } from "./evaluate.ts";

const ORDER: Record<Verdict, number> = { 换: 0, 看取舍: 1, 不换: 2 };
// === 排序 ===

/**
 * 排序规则（不引入新的综合评分）：
 *   1. 结论桶：换 > 看取舍 > 不换
 *   2. 硬伤数量少的优先
 *   3. 参考分（score）高的优先
 *   4. iLvl 高的优先
 * 这样「能换的」永远浮在最上面，不会被一堆高词缀的不可用装备淹没。
 */

export function rankResults(results: CandidateResult[]): CandidateResult[] {
  return results.toSorted((a, b) => {
    const bucket = ORDER[a.verdict] - ORDER[b.verdict];
    if (bucket !== 0) return bucket;
    const gates = a.gates.length - b.gates.length;
    if (gates !== 0) return gates;
    const delta = score(b) - score(a);
    if (Math.abs(delta) > 1e-6) return delta;
    return (b.item.itemLevel ?? 0) - (a.item.itemLevel ?? 0);
  });
}

interface RankSummary {
  total: number;
  equip: number;
  mixed: number;
  reject: number;
  /** 值得进一步处理（换或看取舍）的条目。 */
  worth: CandidateResult[];
}

// === 汇总 ===

export function summarizeResults(results: CandidateResult[]): RankSummary {
  const summary: RankSummary = { total: results.length, equip: 0, mixed: 0, reject: 0, worth: [] };
  for (const result of results) {
    if (result.verdict === "换") {
      summary.equip += 1;
      summary.worth.push(result);
    } else if (result.verdict === "看取舍") {
      summary.mixed += 1;
      summary.worth.push(result);
    } else {
      summary.reject += 1;
    }
  }
  return summary;
}
