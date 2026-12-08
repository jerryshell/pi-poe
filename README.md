# pi-poe

Path of Exile 国际服的成长助手，运行在 Pi 终端里。

保存一次会话后，打开游戏和 Pi 就能直接提问：升级路线、宝石连法、天赋取舍、仓库统计、换装判断、按需查价、DPS 对比都由工具完成，不需要手抄面板。物品直接用文本粘贴。

规则与合规边界见 [AGENTS.md](AGENTS.md)，本文只讲安装与用法。

## 工作方式

```text
粘贴物品文本 ──┐
               ├─→ poe_item ────┐
官网会话 ──────┼─→ poe_sync ────┼─→ poe_compare ─→ 结论与处置
               │                │
本地 PoB ──────┴─→ compare_items┘
```

三个数据来源：用户粘贴的物品文本、官网接口（角色与仓库）、本地 Path of Building（DPS 与 EHP）。

## 快速开始

```powershell
git clone git@github.com:jerryshell/pi-poe.git
cd pi-poe
bun install
bun run verify                   # lint + 类型检查 + fallow + 测试
pwsh scripts/setup-pob.ps1      # 可选，但换装数值依赖它
pi
```

首次启动会询问是否信任项目。信任后 `.pi/extensions/poe-glue.ts`、`.agents/skills/poe-advisor` 与 `.pi/mcp.json` 才会加载。进入会话后用 `/mcp` 确认 `poe-pob` 已连接。

不需要 PoB 时跳过安装脚本，`poe_compare` 仍会给出抗性与生命判断，只是 DPS 无法量化。

## 能问什么

```text
> 仓库里有多少条能换的腰带，戴哪条
> 这个 Absolution 还差什么，下一颗宝石先换哪
> 天赋接下来三点加在哪
> 抗性还差多少，先补哪一件
```

不分「装备问题」与「成长问题」，能查到依据的都答；查不到依据的会标成「需外部资料」，不给估计值。

## 工具链

| 任务 | 命令 | 工具 |
| --- | --- | --- |
| 安装 | `bun install` | Bun |
| 测试 | `bun test` | Bun test |
| 类型检查 | `bun run typecheck` | `bun check` |
| 代码检查 | `bun run lint` | Oxlint |
| 格式化 | `bun run fmt` | Oxfmt，宽度 100 |
| 无用代码 | `bun run analyze` | Fallow dead-code |
| 重复代码 | `bun run analyze:dupes` | Fallow dupes |
| 依赖环 | `bun run analyze:architecture` | 循环与边界 |
| 复杂度 | `bun run analyze:health` | 只报告 |
| 安全候选 | `bun run analyze:security` | 只报告 |
| 全量检查 | `bun run verify` | lint + typecheck + fallow + test + 换行/路径检查 |
| 路径检查 | `bun run check:paths` | 文档与配置不得出现绝对路径 |
| 单文件 CLI | `bun run build:cli` | 产出 `dist/pi-poe.exe`，自带运行时 |

测试目录：`tests/`（见 `bunfig.toml`）；各 gate 的阈值与规则见 [AGENTS.md](AGENTS.md) 第 7 节。

## 首次配置

只需要一个凭据：`POESESSID`。它同时用于仓库读取与角色导入。

```powershell
bun cli.ts auth <32 位 POESESSID> [--account 账号名]
```

或在对话里执行 `poe_auth(action="set", sessid="...")`。凭据写入 `.pi/poe/session.json`，之后不再询问；账号名会自动从 `/api/profile` 推断。

登出官网会让会话失效，重新保存一次即可。

之后只提问：

```text
> 仓库里有几条腰带？该戴哪条，剩下的怎么处理
```

助手会自己跑 `poe_sync()` 与 `poe_compare()`；手动触发时同样只有两步：

```text
poe_sync()
poe_compare()
```

## 对话工具

| 工具 | 作用 | 何时用 |
| --- | --- | --- |
| `poe_auth` | 保存、检查或清除会话 | 首次配置，或会话失效后 |
| `poe_sync` | 同步角色、当前装备、仓库各槽位与背包成品，并给出可换清单 | 每次开始问仓库问题时 |
| `poe_item` | 解析粘贴的物品文本，不保存 | 没有会话，或只想看一件装备时 |
| `poe_build` | 导入、读取、写入角色快照 | 首次导入、换角色，或手动改快照 |
| `poe_compare` | 按槽位排序并给出结论、风险与处置；工艺分非混沌与混沌两档。可用 `wornText` 与 `items` 直接传文本 | 决定戴哪个、卖哪个 |
| `poe_stash` | 仓库统计、列表与排序 | 需要按 tab 过滤时 |
| `poe_tree` | 查询天赋、专精、路径、节点收益，或当前角色天赋 | 任何天赋判断前 |

槽位由 `src/slots.ts` 定义：腰带、戒指、项链、珠宝、头盔、胸甲、手套、鞋子、盾牌。`poe_compare` 用 `slot` 指定，默认 `belt`。

## 判定与输出

判定规则见 [AGENTS.md](AGENTS.md) 第 3 节，输出格式见 [SKILL.md](.agents/skills/poe-advisor/SKILL.md) 第 6 节。

## 角色快照

优先导入：

```text
poe_build(action="import", character="角色名")
```

PoB 会填入生命、护盾、四抗、职业与等级。属性与技能石需求不导入，换装后由 `compare_items` 的 warnings 校验。

导入过一次之后，角色升级导致的快照落后由工具在比较前自动补上；补导失败（PoB 未连）时退回提示，并注明数字按旧快照算。

没有会话时手填：

```text
poe_build(action="template")
poe_build(action="set", json=...)
```

文件保存在 `.pi/poe/build.json`，样例见 `fixtures/build.json`。手填时 `resist` 必须是戴着当前腰带的面板值，否则差值整体偏移。

## 仓库读取

有会话即开启。关闭方式：`POE_DISABLE_STASH=1`。

```powershell
bun cli.ts sync
bun cli.ts stash --league Covens --slot belt --tab "腰带|dump"
```

读取使用 `character-window/get-stash-items`。节流、缓存与 tab 上限写在 `src/stash.ts` 顶部注释里。

数据来源与边界见 [AGENTS.md](AGENTS.md) 第 2 节。

## PoB 集成

```powershell
bun cli.ts pob
# PoB 集成：就绪
# - PathOfBuilding：✓ vendor/PathOfBuilding/src
# - LuaJIT：✓ LuaJIT 2.1（vendor/luajit/luajit.exe）
# - pob-mcp：✓ vendor/pob-mcp/build/index.js
```

未安装时：

```powershell
pwsh scripts/setup-pob.ps1
$env:HTTPS_PROXY="http://127.0.0.1:7890"; pwsh scripts/setup-pob.ps1   # 需要代理时
```

脚本可重复执行，安装三样东西：

- LuaJIT 便携版，解到 `vendor/luajit/`，不需要管理员权限。
- `charleslucas/PathOfBuilding` 的 `api-stdio` 分支。
- `pob-mcp`，并在 `.pi/mcp.json` 中只声明少量直连工具，其余仅通过 codemode 可达。

两个容易配错的点：`POB_FORK_PATH` 必须指向 PoB 的 `src` 目录，`POB_LUA_ENABLED` 必须为真，否则 `compare_items` 不会启动 headless 进程。变量清单见 [AGENTS.md](AGENTS.md) 第 5 节。

上游 `api-stdio` 分支合并 v2.69.0 时留下两处 JavaScript 语法，LuaJIT 会报 `unexpected symbol near '?'`。`scripts/patch-pob.mjs` 负责幂等修复，安装脚本每次都会执行。

`compare_items` 只对已载入的 build 计算。用 `poe_build(import)`、`bun cli.ts import` 或 `lua_import_pobb` 载入后再比较。

## CLI

| 命令 | 用途 |
| --- | --- |
| `bun cli.ts auth <sessid>` | 保存会话并列出角色 |
| `bun cli.ts sync` | 同步角色、装备、仓库与背包 |
| `bun cli.ts import` | 用 headless PoB 导入当前角色，写回 `build.json` |
| `bun cli.ts parse <file>` | 查看物品解析结果 |
| `bun cli.ts compare <worn> <cand...>` | 单次比较 |
| `bun cli.ts rank <worn> <cand...>` | 批量排序 |
| `bun cli.ts stash --league <联盟> --slot <槽位>` | 按槽位统计仓库 |
| `bun cli.ts stash --league <联盟> --slot <槽位> --rank` | 按槽位排序（需 `--build`） |
| `bun cli.ts price <unique>` | 查询 unique 参考价（poe.ninja 经济接口） |
| `bun cli.ts pob` | 检查 PoB 集成 |
| `bun cli.ts build` | 查看角色快照 |
| `bun cli.ts tree --character <名字>` | 拉取角色天赋并翻译节点名 |
| `bun cli.ts tree-data` | 下载/刷新官方天赋树数据 |
| `bun cli.ts tree-search <关键词>` | 搜索天赋节点 |
| `bun cli.ts tree-mastery <关键词>` | 搜索专精 |
| `bun cli.ts tree-path <起点> <终点>` | 计算两点最短路径 |

`compare` 与 `rank` 需要 `--build <path>`。仓库命令需要会话，或 `POE_SESSID` 环境变量。

## 目录

```text
pi-poe/
├── AGENTS.md                   # 规则与 SSOT 地图
├── LICENSE
├── cli.ts                      # 本地 CLI，除 vendor 外无依赖
├── src/
│   ├── item.ts                 # 物品文本解析
│   ├── build-import.ts         # 角色导入解析与快照新鲜度
│   ├── evaluate.ts             # 硬门槛与数值比较（含 mainSkill）
│   ├── rank.ts                 # 批量排序
│   ├── format.ts               # Markdown 输出
│   ├── market.ts               # poe.ninja 经济接口
│   ├── stash.ts                # 仓库读取
│   ├── tree.ts                 # 天赋树数据与查询
│   ├── craft.ts                # 工艺工作台数据与费用
│   ├── slots.ts                # 槽位定义与图标解析
│   ├── slot-compare.ts         # 按槽位比较
│   ├── session.ts              # 会话、账号与角色
│   ├── sync.ts                 # 一键同步角色与仓库
│   ├── pob.ts                  # PoB 状态检查
│   ├── store.ts                # .pi/poe 下的状态文件
│   ├── tool-result.ts          # 嵌套工具结果的正文提取
│   └── layout.json             # 路径布局唯一来源
├── scripts/
│   ├── setup-pob.ps1           # 安装 PoB、LuaJIT、pob-mcp
│   ├── patch-pob.mjs           # 修复上游语法
│   └── pob-mcp.mjs             # MCP 启动器，运行期注入路径
├── .pi/
│   ├── extensions/poe-glue.ts  # 七个对话工具
│   └── mcp.json                # MCP 配置，不含绝对路径
├── .agents/skills/poe-advisor/ # 对话流程与输出格式
├── fixtures/                   # 样例物品与角色快照
└── tests/                      # bun test
```

## 已知限制

- 天赋数据首次使用需下载约 7MB，缓存在 `.pi/poe/tree-data.json`。
- 解析器覆盖腰带、戒指、珠宝与护甲常见词缀，支持英文与中文客户端文本（含高级词缀注解）；不认识的词缀进入 `unrecognised`，不做猜测。
- 珠宝没有在戴基线，只列词缀，见 [AGENTS.md](AGENTS.md) 第 4 节 `poe_compare`。
- 背包未鉴定物品拿不到词缀，换图后重同步，或把物品文本贴过来。
- 仓库文本没有前缀/后缀标注时，工艺位按「任意空位」估算，需在工作台确认。
- 仓库中的文件夹子 tab 在旧接口上未必能按索引读取，失败时跳过。
- 会话来自浏览器 cookie，登出网站后失效，需要重新保存一次。

## 文档与许可

- 规则、合规与判定顺序：[AGENTS.md](AGENTS.md)
- 对话流程与输出格式：[.agents/skills/poe-advisor/SKILL.md](.agents/skills/poe-advisor/SKILL.md)

MIT License，见 [LICENSE](LICENSE)。
