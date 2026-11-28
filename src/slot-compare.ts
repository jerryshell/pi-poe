/**
 * 按槽位比较：一个槽位可能有多个在戴物品（戒指），逐条取更合适的那个，
 * 但顺序与硬门槛规则仍由 evaluate.ts 决定。
 */

import { compareCandidate, type BuildContext, type CandidateResult } from "./evaluate.ts";
import { parseItem, type ParsedItem } from "./item.ts";
import { rankResults } from "./rank.ts";
import { craftableFor } from "./craft.ts";
import type { Slot } from "./slots.ts";
import type { SyncState } from "./sync.ts";

const ORDER = { 换: 0, 看取舍: 1, 不换: 2 } as const;

// === 类型 ===

interface SlotComparison {
  worn: ParsedItem[];
  results: CandidateResult[];
}

// === 比较 ===

export function compareWith(
  wornTexts: string[],
  candidateTexts: string[],
  build: BuildContext,
  options: { craft?: "none" | "free" | "all" } = {},
): SlotComparison {
  const worn = wornTexts.map(parseItem);
  const results = candidateTexts.map((raw) => {
    const item = parseItem(raw);
    const perWorn = worn.map((wornEntry) => {
      const plain = compareCandidate(wornEntry, item, build);
      const mode = options.craft ?? "free";
      if (mode === "none" || plain.verdict === "换") return plain;

      // 默认只把非混沌工艺计入；混沌工艺单独列出，不改变判定
      const all = craftableFor(item);
      const usable = all.filter((entry) => mode === "all" || entry.currency === "nonchaos");
      const chaos = all.filter((entry) => entry.currency === "chaos");

      let best = plain;
      for (const craft of usable) {
        const crafted = compareCandidate(wornEntry, item, build, craft);
        if (
          crafted.gates.length < best.gates.length ||
          (crafted.gates.length === best.gates.length &&
            ORDER[crafted.verdict] < ORDER[best.verdict])
        ) {
          best = crafted;
        }
      }
      if (mode !== "all" && best.gates.length > 0) {
        // 只列「真能救回来」的混沌工艺，避免把整张工作台倒出来
        const clearing = chaos.filter(
          (chaosCraft) => compareCandidate(wornEntry, item, build, chaosCraft).gates.length === 0,
        );
        const strongest = new Map<string, (typeof chaos)[number]>();
        for (const entry of clearing) {
          const value = Number(entry.mod.match(/\d+/)?.[0] ?? 0);
          const previous = strongest.get(entry.label);
          const previousValue = Number(previous?.mod.match(/\d+/)?.[0] ?? -1);
          if (!previous || value > previousValue) strongest.set(entry.label, entry);
        }
        if (strongest.size > 0) {
          best.chaosOptions = [...strongest.values()].map(
            (entry) => `${entry.mod}（${entry.cost}）`,
          );
        }
      }
      return best;
    });
    perWorn.sort(
      (a, b) =>
        a.gates.length - b.gates.length || ORDER[a.verdict] - ORDER[b.verdict] || b.dLife - a.dLife,
    );
    return perWorn[0];
  });
  return { worn, results: rankResults(results) };
}

export function compareSlot(
  state: SyncState,
  slot: Slot,
  build: BuildContext,
  options: { craft?: "none" | "free" | "all" } = {},
): SlotComparison {
  return compareWith(state.worn[slot] ?? [], state.candidates[slot] ?? [], build, options);
}
