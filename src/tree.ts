/**
 * 天赋树数据：官方 skilltree-export 的本地缓存与查询。
 * 任何天赋结论都走这里，不凭记忆。数据源是 GGG 的 Data Exports 列表。
 */

import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const SOURCE = "https://raw.githubusercontent.com/grindinggear/skilltree-export/master/data.json";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface MasteryEffect {
  effect: number;
  stats: string[];
}

interface TreeNode {
  id?: number;
  name: string;
  stats?: string[];
  ascendancyStats?: string[];
  isNotable?: boolean;
  isKeystone?: boolean;
  isMastery?: boolean;
  masteryEffects?: MasteryEffect[];
  ascendancyName?: string;
  /** 树边，字符串节点 ID。 */
  out?: string[];
  in?: string[];
  [key: string]: unknown;
}

interface TreeData {
  tree: string;
  nodes: Record<string, TreeNode>;
}

interface NodeHit {
  id: number;
  name: string;
  kind: string;
  stats: string[];
}

// === 缓存 ===

export function treeDataPath(cwd = process.cwd()): string {
  return resolve(cwd, ".pi/poe/tree-data.json");
}

export async function loadTree(cwd = process.cwd()): Promise<TreeData | null> {
  try {
    return JSON.parse(await readFile(treeDataPath(cwd), "utf8")) as TreeData;
  } catch {
    return null;
  }
}

/** 本地缓存超过 7 天或缺失时，从官方导出重新拉取。 */
export async function ensureTree(cwd = process.cwd(), force = false): Promise<TreeData> {
  const file = treeDataPath(cwd);
  try {
    const info = await stat(file);
    if (!force && Date.now() - info.mtimeMs < MAX_AGE_MS) {
      const cached = await loadTree(cwd);
      if (cached) return cached;
    }
  } catch {
    /* 缺缓存，继续下载 */
  }

  const response = await fetch(SOURCE, {
    headers: { "User-Agent": "pi-poe/0.1 (talent lookup)" },
  });
  if (!response.ok) throw new Error(`天赋树下载失败：HTTP ${response.status}`);
  const data = (await response.json()) as TreeData;
  await writeFile(file, JSON.stringify(data), "utf8");
  return data;
}

// === 查询 ===

function kindOf(node: TreeNode): string {
  if (node.isMastery) return "mastery";
  if (node.isKeystone) return "keystone";
  if (node.isNotable) return "notable";
  if (node.ascendancyName) return "ascendancy";
  return "small";
}

export function searchNodes(
  tree: TreeData,
  query: string,
  options: { type?: "notable" | "keystone" | "mastery" | "ascendancy"; limit?: number } = {},
): NodeHit[] {
  const needle = query.toLowerCase();
  const limit = options.limit ?? 20;
  const hits: NodeHit[] = [];
  for (const [id, node] of Object.entries(tree.nodes)) {
    if (options.type && kindOf(node) !== options.type) continue;
    const stats = [...(node.stats ?? []), ...(node.ascendancyStats ?? [])];
    const masteryStats = (node.masteryEffects ?? []).flatMap((effect) => effect.stats);
    const haystack = [node.name, ...stats, ...masteryStats].join(" ").toLowerCase();
    if (!haystack.includes(needle)) continue;
    hits.push({ id: Number(id), name: node.name, kind: kindOf(node), stats });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function nodeById(tree: TreeData, id: number | string): NodeHit | null {
  const node = tree.nodes[String(id)];
  if (!node) return null;
  return {
    id: Number(id),
    name: node.name,
    kind: kindOf(node),
    stats: [...(node.stats ?? []), ...(node.ascendancyStats ?? [])],
  };
}

interface MasteryHit {
  nodeId: number;
  category: string;
  effectId: number;
  stats: string[];
}

export function searchMasteries(tree: TreeData, query: string, limit = 20): MasteryHit[] {
  const needle = query.toLowerCase();
  const hits: MasteryHit[] = [];
  for (const [id, node] of Object.entries(tree.nodes)) {
    if (!node.isMastery) continue;
    for (const effect of node.masteryEffects ?? []) {
      const haystack = `${node.name} ${effect.stats.join(" ")}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
      hits.push({
        nodeId: Number(id),
        category: node.name,
        effectId: effect.effect,
        stats: effect.stats,
      });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

// === 寻路 ===

/** 最短路径：树边是无向的，out 与 in 都要走。 */
export function shortestPath(
  tree: TreeData,
  from: number | string,
  to: number | string,
): number[] | null {
  const start = String(from);
  const goal = String(to);
  if (!tree.nodes[start] || !tree.nodes[goal]) return null;
  const prev = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === goal) break;
    const node = tree.nodes[current];
    const next = [...(node.out ?? []), ...(node.in ?? [])].map(String);
    for (const id of next) {
      const nextNode = tree.nodes[id];
      if (prev.has(id) || !nextNode) continue;
      // 升华与专精不在普通路径上
      if (nextNode.ascendancyName || nextNode.isMastery) continue;
      prev.set(id, current);
      queue.push(id);
    }
  }
  if (!prev.has(goal)) return null;
  const path: number[] = [];
  let cursor: string | null = goal;
  while (cursor) {
    path.push(Number(cursor));
    cursor = prev.get(cursor) ?? null;
  }
  return path.toReversed();
}

// === 角色树 ===

/** 把角色已分配节点与专精翻译成名字。 */
export function describeAllocated(
  tree: TreeData,
  hashes: number[],
  masteryEffects: Record<string, number> = {},
): { nodes: NodeHit[]; masteries: { category: string; effectId: number; stats: string[] }[] } {
  const nodes = hashes
    .map((id) => nodeById(tree, id))
    .filter((node): node is NodeHit => Boolean(node));
  const masteries = Object.entries(masteryEffects).map(([nodeId, effectId]) => {
    const node = tree.nodes[nodeId];
    const effect = (node?.masteryEffects ?? []).find((entry) => entry.effect === Number(effectId));
    return {
      category: node?.name ?? `节点 ${nodeId}`,
      effectId: Number(effectId),
      stats: effect?.stats ?? [],
    };
  });
  return { nodes, masteries };
}

interface CharacterTree {
  character?: string;
  hashes: number[];
  mastery_effects?: Record<string, number>;
  [key: string]: unknown;
}

export async function loadCharacterTree(cwd = process.cwd()): Promise<CharacterTree | null> {
  try {
    return JSON.parse(await readFile(resolve(cwd, ".pi/poe/tree.json"), "utf8")) as CharacterTree;
  } catch {
    return null;
  }
}
