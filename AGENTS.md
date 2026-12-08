# AGENTS.md

本文件是本项目的单一事实来源（SSOT），其余文档与注释按第 6 节分工。

## 0. 铁律

1. SSOT（单一事实来源）：一条事实只写一处。所有权按第 6 节分工表；其余位置只能指向它，不复制结论、不复制示例。
2. 跨文件冲突以本文件为准，本文件内部冲突以第 2.2 节为准。
3. 改事实时同一次提交里删掉旧位置，不留「两处都算数」的中间态。
4. 写入前先取来源：机制查补丁说明，数值查工具，查不到就标「需外部资料」或「需 PoB」。
5. 注释只写为什么与约束，不复述代码；分段统一用 `// === 主题 ===`。
6. 文档与注释用简体中文，遵循 docstyle：直角引号、中英文之间留白、不用第二人称、不用感叹号；不出现绝对路径。标识符、命令、路径、字段名保持原样。
7. 摩擦即缺陷：实际用起来别扭的地方就是项目的 bug，当次修掉，不留到下一轮。具体包括——
   - 同一件事用户要提醒两次，就是默认值或提示词写错了；
   - 输出里出现需要额外解释才能读懂的格式，就是渲染写错了；
   - 需要绕行（手抄、自己 diff、反复重调）才能拿到数据，就是工具契约缺字段。
   修法按第 6 节归属落到具体文件，能改代码就改代码，只能改文档就在文档里写清约束；两类都做不到时，在同一处写明为何不修。

## 1. 项目边界

- 面向 Path of Exile 国际服（PoE 1，pathofexile.com）。
- 回答「下一步怎么变强」的整套问题：升级路线、宝石与连法、天赋与专精、换装与抗性门槛、仓库整理、通货与买入时机、地图与 boss 推进。
- 换装只是其中一类，不是全部；只答换装属于失职。
- 不做：读取游戏内存、注入 DLL、模拟按键、读剪贴板、自动喝药、自动拾取、后台轮询。
- 不承诺账号安全；只说明做了什么、没做什么。

### 1.1 问题与依据

每类问题都有固定来源。先取数再回答，不凭印象补数字。

| 问题 | 依据 | 入口 |
| --- | --- | --- |
| 这件该不该换 | 角色快照 + 仓库与背包候选 | `poe_compare` |
| 升到下一级做什么 | 本地指南快照 + `.pi/poe/build-notes.md` | 读文件 |
| 天赋点哪、专精选什么 | 官方天赋树 | `poe_tree` |
| 宝石怎么连、还缺哪颗 | PoB 已载入的 build | `get_skill_setup`（经 codemode） |
| 伤害或 EHP 差多少 | PoB 计算 | `compare_items`、`poe_tree power` |
| 仓库里有什么、值多少 | 仓库缓存 + poe.ninja 经济接口 | `poe_stash` |
| 补丁机制、赛季玩法、他人经验 | 网页检索 | `web_search` |

没有来源可查的项（行情走势、他人 build 的内部逻辑、未公开的机制细节）标成「需外部资料」，不估算。

## 2. 数据来源与合规

### 2.1 来源表

| 来源 | 用途 | 状态 |
| --- | --- | --- |
| `poe.ninja/poe1/api/economy/*` | unique 价格（买入参考） | 文档化公开接口，仅经济 |
| `character-window/*` | 仓库读取 | 未文档化，有会话即开启 |
| `character-window/*`（经 PoB） | 角色导入 | 未文档化，需公开资料或 `POE_SESSID` |
| `character-window/*` | 角色与背包 | 站点用 POST 取得实时数据；GET 会返回旧快照 |
| Path of Building headless | DPS / EHP | 纯本地计算 |
| GGG skilltree-export | 天赋与专精数据 | 官方 Data Exports 允许 |
| `poe.ninja` builds / profiles | build 数据 | 禁止第三方使用 |
| 游戏内存、游戏文件 | 任意 | 违反 ToS，禁止 |

约束：

- 凭据只写入 `.pi/poe/session.json`，该目录已加入 `.gitignore`。
- 会话失效（403）时提示重新保存，不静默重试。
- 对外请求带可识别 User-Agent，并走本地缓存。
- 仓库接口返回 403 / 404 / 429 时直接报错，不重试放大。

### 2.2 机制事实

补丁级事实会推翻旧指南的写法。判定时以本节为准，不以记忆或指南原文为准。

| 事实 | 生效版本 | 对判定的影响 |
| --- | --- | --- |
| 任意宝石可插任意孔；插孔默认白色，同色只给 +10% 品质 | 3.29 | 孔色不参与换装筛选，只看连数。旧指南里的「BBR」「绿蓝孔」写法已过时 |
| 工艺台可把一件装备的全部插孔设为白色，1 重铸石，腐化件另加 1 瓦尔宝珠 | 3.30 | 想要同色品质用它，不花幻色石 |
| 插孔数只由物品等级与基底上限决定，与属性需求无关 | 长期 | 六连需求 iLvl 50；属性需求只决定能不能穿上 |

规则：

- 任何「这条机制现在还算不算」的问题，先查补丁说明（`web_search`），不拿记忆或旧指南当依据。
- 本地指南快照是原文，可能含过时机制；发现冲突时写进用户笔记并标注，不改原文。

## 3. 判定顺序

### 3.1 换装

换装判断固定四步，不可跳步：

1. 硬门槛：抗性下限、技能石属性需求。候选范围必须包含仓库与角色背包中的成品；白板底子单独列出。抗性按原始值判定（面板 + 溢出），面板已满不代表换掉抗性件仍达标，溢出部分可以抵扣。
2. 数值轴：生命、护盾、抗性、移速、攻速、增伤。有空词缀位时，默认把非混沌工艺计入比较；混沌工艺单列提示，不改变判定。`craft` 可取 `none`、`free`（默认）、`all`。
3. 未量化项：unique 特效、深渊珠宝、触发类词缀，必须标注「需 PoB」，不得估算。
4. 处置：免费账号不能上架，但可以买入（含 Instant Buyout）；付费页只决定能否挂店。免费账号不给挂店建议，查价只作买入参考。能挂店时低于 5c 的放 dump tab。不得默认建议卖 NPC。

涉及 PoB 时必须说明基线是哪个 build。空 build 上的百分比没有意义。

### 3.2 成长

「下一步怎么变强」固定四步：

1. 定阶段：等级、章节或地图进度、当前 build 的下一里程碑。阶段取实际值，不取「应该到哪了」。
2. 定短板：用工具取数定位唯一瓶颈。缺宝石等级、缺连数、缺抗性、缺天赋点、缺通货是五件事，结论各不相同。
3. 给动作：按成本排序给出一个下一步（免费 → 非混沌工艺 → 买入 → 重做装备），并写清触发条件。
4. 标未知：需要模拟的写「需 PoB」，需要外部知识的写「需查资料」，两种情况都不填数字。

通用经验可以讲，但必须与工具取到的数据分开陈述；冲突时以数据为准。

## 4. 工具契约

扩展工具（`poe-glue`）：

- `poe_auth`：保存或检查 `POESESSID`，写入 `.pi/poe/session.json`；只接受能归一的输入（裸 32 位、整条 Cookie、cURL 的 `-H 'Cookie: …'`），保存前必须用角色物品接口验证（列表接口对过期会话也返回 200），未通过不写入文件；`status` 会实际探一次登录态（过期会话只在接口上表现为未登录数据，不主动探就看不出来），`set` 可从浏览器 HAR 里取 Cookie，脱敏导出的 HAR 会明确说明取不到。
- `poe_sync`：同步角色、当前装备、仓库各槽位候选与背包成品，结果写入 `.pi/poe/sync.json`（缓存里 `worn`/`bag`/`candidates` 都按槽位存物品原文，戒指与双持是数组；`bagItemCount` 是计数不是列表）。默认角色取 `build.json` 里的名字，其次上次同步的角色，都没有才取该联盟最高级；背包成品并入候选，另在 `bag` 字段留来源并在输出里列名。白板底子只计数，不参与数值比较；未鉴定物品拿不到词缀，需提示重同步或手动贴文本。会话过期时 `get-items` 不报错，只退回未登录版本（响应缺 `inventory`、背包为空），同步据此直接报错，不把空背包当事实写进缓存；`build.json` 与同步到的角色等级不一致时，`poe_sync`、`poe_compare`、`poe_stash` 的 `rank` 会先用 PoB 补导一次再比较（旧快照算出的抗性、生命与等级门槛都是错的，只提示的话用户下次仍会照旧比较），补导失败才退回文字提示，并按旧快照继续。孔位与宝石来自接口的 `socketedItems`，装配问题不必再走 PoB 导入；金币（洗点用）一并记下。角色接口的 `inventoryId` 里头盔是 `Helm`。
- `poe_item`：解析用户粘贴的物品文本，只返回摘要，不写入文件。不读剪贴板。
- `poe_compare`：按 `slot` 比较（默认 `belt`），候选超过 2 件时自动排序；珠宝无基线，只列词缀。`craft` 取 `none`、`free`（默认）、`all`，工艺口径见 3.1。没有会话或要临时比较时，用 `wornText` 传基准、`items` 传候选文本，两者都可与同步缓存并存。该工具校验抗性、属性、等级与职业门槛：属性门槛取装备自身 `requirements` 与 `build.requirements`（技能石）的较大者，角色属性未知时只告警不判；稀有物品的需求等级由词缀抬高，以仓库接口返回的 `requirements` 为准；文本里没有 `Requirements` 时只给「需求等级未提供」告警，不默认能穿。PoB 源码里稀有件需求等级的算法是 `max(基底等级, floor(词缀 ilvl × 0.8))`，且它自己也标注导入文本里的 `Level` 不一定可信。
- `poe_build`：角色快照的导入、读取、写入与模板。导入由 headless PoB 完成，只填生命、护盾、四抗、溢出抗性、职业与等级；解析与补导在 `src/build-import.ts`。角色 API 不返回强盗选择与 Act 进度，导入必须显式补：`bandit` 与 `resistancePenalty`（0 / -30 / -60）写进快照，重导自动沿用；都没有时 bandit 按 Kill all、惩罚按等级估（<40 为 0，<68 为 -30，其余 -60），并输出告警。缺这两项 PoB 会把面板抗性算低 15-45 点，换装门槛全错。
- `poe_stash`：仓库统计与排序，有会话即可用；`action="search"` 不按槽位过滤，宝石、通货这类没有装备槽的东西也能按名字搜到（`gemLevel` 一并带出）。
- `poe_tree`：查询官方天赋树。`search`/`node`/`mastery` 查数据，`mine` 看角色，`path` 算路径，`power`/`plan` 走 PoB 计算。任何天赋结论都必须先查它。

MCP 只暴露 5 个 `direct` 工具：

- `compare_items`
- `lua_get_stats`
- `lua_import_pobb`
- `lua_new_build`
- `lua_load_build`

其余工具仅通过 codemode 可达，不声明给模型。新增工具前先确认现有工具组合无法满足，避免上下文膨胀。

成长类问题优先用现有组合：宝石连法走 `get_skill_setup`，天赋收益走 `poe_tree power`，库存与买价走 `poe_stash`。

`ctx.executeTool()` 返回 `{ result, isError }` 包装，正文在 `result.content`；读取一律经 `src/tool-result.ts` 的 `readToolOutcome()`。

## 5. 路径与环境

- 路径布局的唯一来源是 `src/layout.json`；绝对路径检查由 `bun run check:paths` 执行。
- MCP 由 `scripts/pob-mcp.mjs` 在运行期解析出绝对路径并注入环境变量；文档与配置只写相对路径或变量名。
- `vendor/` 不入库；重建使用 `scripts/setup-pob.ps1`，该脚本幂等并会重打上游补丁。
- PoB 环境变量在 `scripts/pob-mcp.mjs` 中定义：`POB_LUA_ENABLED`、`POB_FORK_PATH`（指向 `src`）、`POB_CMD`、`POE_MCP_SUITE_POB_DIR`（指向 `vendor/PathOfBuilding`，pob-mcp 的天赋数据加载器只认这个变量）。
- 凭据在 `src/session.ts` 中定义：`POE_SESSID`、`POE_ACCOUNT` 环境变量优先，其次 `.pi/poe/session.json`；`src/stash.ts` 另有 `POE_DISABLE_STASH=1`（关闭仓库读取）与 `POE_LEAGUE`（默认联盟）。
- `.pi/poe/build-notes.md` 是本地构筑笔记，记录当前 build 的词缀优先级、升级里程碑与个人偏好，不入库。

## 6. 文档分工

| 位置 | 负责 | 不写 |
| --- | --- | --- |
| `AGENTS.md` | 铁律、边界、合规、判定顺序、机制事实 | 命令用法、输出示例 |
| `README.md` | 安装、命令、排查 | 判定规则、机制细节 |
| `.agents/skills/poe-advisor/SKILL.md` | 对话流程、取数路径、输出格式 | 合规条款、判定规则、命令清单 |
| `src/*.ts` 注释 | 实现约束与取舍 | 使用说明、规则复述 |
| `.pi/extensions/*.ts` 注释 | 工具编排与渲染的取舍 | 判定规则、合规条款、使用说明 |
| `src/layout.json` | 路径布局 | 其他配置 |
| `.pi/poe/build-notes.md` | 当前 build 的词缀优先级、进度与里程碑 | 通用规则 |
| `.pi/poe/guides/*.md` | 外部指南快照，保留原文 | 项目规则 |

新增文件前先确认上表没有合适归属。

## 7. 代码与测试

- 运行时与工具链统一用 Bun：`bun install`、`bun test`、`bun check`、`bun build --compile`。
- 但 `src/` 同时被 Pi 扩展（Node 26）与 CLI（Bun）加载，只能用 Node 兼容 API，保留 `node:` 前缀；Bun 专有 API 只允许出现在 `cli.ts` 与测试里。
- 代码检查与格式化用 OXC：`bun run lint`（Oxlint）、`bun run fmt`（Oxfmt，宽度 100）。
- 提交前跑 `bun run verify`（lint + 类型检查 + fallow + 测试 + 换行与绝对路径检查），再跑 `bun run fmt:check`。改动判定逻辑必须补用例。
- 质量工具用 Fallow，规则见 `.fallowrc.json`：`analyze`（无用代码）、`analyze:dupes`（重复率 ≤5%）、`analyze:architecture`（循环/边界）参与 gate；`analyze:health`、`analyze:security` 只报告不 gate。
- 测试根目录由 `bunfig.toml` 限定为 `tests/`，不要改回全仓扫描。

## 8. 提交与推送

- 每次改动完成即提交并推送，不积压：`git add -A && git commit && git push`。
- 推送前确认 `.pi/poe/` 与 `vendor/` 不在暂存区。
- 提交信息写清改动范围，不写「update」「fix」这类空话。

## 9. 提交前检查

- [ ] `bun run verify`、`bun run fmt:check` 通过（verify 含 lint、类型检查、fallow、测试、换行与绝对路径检查）
- [ ] 新增事实写在 AGENTS.md，其它位置只留指向
- [ ] 涉及 PoB 的改动执行过 `bun cli.ts pob`
