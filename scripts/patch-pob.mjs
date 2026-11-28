#!/usr/bin/env node
/**
 * 给 api-stdio fork 打两个语法补丁（上游 v2.69.0 合并时留下的 JS 语法）。
 * 幂等：已经修过就跳过。
 *
 *   1. Classes/CompareBuySimilar.lua  `(x or y)?.:lower()`  → `(x or y):lower()`
 *      以及 `url ..= expr` → `url = url .. expr`
 *   2. Export/statdesc.lua            `a.b?.c` → `a.b and a.b.c`
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.argv[2] ?? "vendor/PathOfBuilding";
let total = 0;

function patch(relative, edits) {
  const file = resolve(root, relative);
  if (!existsSync(file)) {
    console.log(`skip ${relative}（不存在）`);
    return;
  }
  let text = readFileSync(file, "utf8");
  const before = text;
  for (const [pattern, replacement, label] of edits) {
    const next = text.replace(pattern, replacement);
    if (next !== text) {
      total += 1;
      console.log(`patch ${relative}: ${label}`);
    }
    text = next;
  }
  if (text !== before) writeFileSync(file, text);
}

patch("src/Classes/CompareBuySimilar.lua", [
  [/\)\?\.:lower\(\)/g, "):lower()", "optional-chaining in lower()"],
  [/^(\s*)([A-Za-z_][\w.]*)\s*\.\.=\s*(.+)$/gm, "$1$2 = $2 .. $3", "`..=` operator"],
]);

patch("src/Export/statdesc.lua", [
  [
    /grantedEffect\.ActiveSkill\?\.DisplayName/g,
    "grantedEffect.ActiveSkill and grantedEffect.ActiveSkill.DisplayName",
    "optional-chaining on ActiveSkill",
  ],
]);

console.log(total === 0 ? "PoB 补丁：无需修改" : `PoB 补丁：${total} 处已修复`);
