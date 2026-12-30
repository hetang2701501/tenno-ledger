# 架构与契约 v0.1

> 由 lead 定稿。**子代理不得擅自修改本文件的契约**；需要改动时在共享任务里提出，由 lead 统一改。
> 目的：让多个代理并行写代码时不打架。

## 0. 硬约束（谁都不许破）

1. **零依赖**：只用 Node.js 内置模块（`node:http` / `node:fs` / `node:path` / `node:crypto` / `node:test`）。前端用原生 ES modules + CSS，**不打包、不装框架、不用 CDN**。
2. **不碰游戏进程（默认）**：不注入 DLL、不 hook、不写游戏内存、不改游戏文件、不用账号密码登录游戏服务器、不代发任何写请求。
3. **DE profile 接口纪律**：禁止轮询；缓存 ≥ 1 小时；**只有手动刷新（`?force=1`）才请求，冷启动也不自动请求**；遇 403 立即退避（默认 6 小时）并降级为"使用缓存/无数据"；冷却与退避的**时间戳落盘**（`server/.cache/profile-guard.json`，只存时间戳、不含任何账号数据），跨重启依然生效；**绝不在调试时反复重试**（DE 按客户端指纹封禁，几十次请求就可能 403）。
4. **用户数据只留本地**：账号相关数据只存浏览器 localStorage；server 只做转发+缓存，不落盘用户数据。
5. **采集即脱敏**：任何采集器输出前必须丢弃账号 ID、昵称、邮箱、白金余额、购买记录中的身份字段。

## 1. 目录与写作用域

| 路径 | 负责人 | 说明 |
|---|---|---|
| `docs/` `README.md` `package.json` | lead | 契约、流程、脚本入口 |
| `shared/` | lead | 前后端共用的纯函数（公式等），**唯一实现处** |
| `server/` | proxy-dev | 本地 HTTP 服务 + 各上游适配 + 缓存 |
| `tools/` `data/` | data-eng | 数据快照拉取/构建/校验脚本及其产物 |
| `web/` | ui-dev | 前端页面 |
| `collector/` | collector | EE.log 监听（F1）+ 只读内存采集（M1，默认关闭） |
| `tests/` | qa | `node --test` 用例与 fixtures |

## 2. HTTP 接口契约（server → web）

所有响应 `application/json; charset=utf-8`。错误体统一 `{ "error": { "code": "...", "message": "..." } }`。

| 方法 | 路径 | 响应 | 缓存 |
|---|---|---|---|
| GET | `/api/health` | `{ ok, profile:{cachedAt,stale,accountIdSet,cooldownRemainingSec}, data:{items,relics,sources,mastery,missing,counts,nodes}, features:{eelog,memory}, worldstate, market, version }` | 无 |
| GET | `/api/profile[?force=1]` | `ProfileView`（见 §3）；未取过数据 ⇒ `PROFILE_NOT_FETCHED`；未配置账号 ⇒ 400 `ACCOUNT_ID_MISSING` | 1h；`force=1` 且距上次真实请求 ≥10min 才请求；**冷启动不请求** |
| GET | `/api/data/{items,relics,drops,sources,mastery,nodes,manifest}[?strict=1]` | 快照 JSON；缺失 ⇒ 200 + 同构空数据 + `x-tl-missing`，`?strict=1` 才 404 | 静态（按 mtime 热加载） |
| GET | `/api/fissures[?envelope=1&includeExpired=1]` | 默认**数组** `[{ era, node, nodeId, system, missionType, enemy, activation, expiry, activationIso, expiryIso, expired, steelPath, railjack, unresolved, localized }]`；`?envelope=1` ⇒ `{ fissures, stale, source, fetchedAt }`（**前端统一用这个**） | 60s |
| GET | `/api/market/price?item=<url_name>` | `{ item, minSell, median, count, minSellOnline, medianOnline, onlineCount, quantity, platform, updatedAt, stale, source }` | 10min |
| GET | `/api/eelog/summary` | `{ since, build?, session?, foundry:[{item,count,at,confidence}], trades:[...], purchases:[{item,count,at,elapsed?,session?,confidence?}], credits:[...], rewards:[...], stats:{unrecognized,continuation,malformed}, available, stale, warning? }` | 无 |
| GET | `/api/inventory` | **默认 501** `MEMORY_READER_DISABLED`；启用后 `{ capturedAt, items:[{uniqueName,count,xp,instance?,trainedOnly?}], foundry:[{uniqueName,remainingSec}], consumedSuits:[uniqueName], available, source, collectorStatus }`。数据来自 `collector/docscan.mjs`（M1 只读内存采集，默认关闭，需显式开启）。`instance`=装备实例；`trainedOnly`=练过但不在仓库（count=0，卖/吞噬）；`consumedSuits`=官方 Helminth 吞噬记录（`InfestedFoundry.ConsumedSuits`，硬证据） | 无 |
| POST | `/api/inventory/capture` | 手动触发一次只读内存采集（拉起 docscan，游戏需运行中，约 30-90 秒）。M1 关闭时 501；成功返回采集后的最新库存（同 GET 的形状 + `ok:true` + `capture:{items,foundry,clusters}`）；失败返回 `{ok:false,error:{code,message}}`（`GAME_NOT_RUNNING` / `CAPTURE_TIMEOUT` / `DOC_NOT_FOUND` 等）。**这是唯一由 server 拉起采集的入口，仅手动触发，禁止轮询** | 无 |
| GET/POST | `/api/settings` | `{ accountId（掩码）, platform, memoryReader }`；POST 只写内存，回显只给掩码 | 无 |
| GET | `/api/routes` | 排错用：已注册路由清单 | 无 |
| GET | `/shared/*` | 映射到仓库 `shared/`（前端 import 公式用；`../../shared/formulas.mjs` 在根托管与 `web/serve.mjs` 下都解析到这里） | 无 |

**响应头约定**：`x-tl-stale: 1`（数据陈旧/已降级）、`x-tl-source: upstream|cache|fixture|empty`、`x-tl-missing: <name>`。
**时间字段**：epoch 毫秒为主字段，另附 `*Iso`。
**降级原则**：上游失败一律 200 + 缓存/空数据 + `stale:true`；只有"没填账号 ID"是 400、未知路由 404、`/api/inventory` 默认 501。

## 3. 数据模型

```ts
Item        = { uniqueName, name, category, masterable, masteryReq,
                maxLevelCap /* 缺省 30 */, tradable, creditsCost?, platCost?,
                components?: [{ uniqueName, name, count }] }
Relic       = { name /* "Neo A8" | "Vanguard C1" */, era /* Lith|Meso|Neo|Axi|Requiem|Vanguard */,
                code /* "A8" */,
                rewards: [{ uniqueName, rarity, chance }],
                drops: [{ location /* 必填 */, missionType /* 可为 null：活动/突袭等无任务类型 */,
                          rotation /* 可为 null 或空 */, chance, rarity?, section?, qualifier? }],
                vaulted: boolean /* 当前掉落表无活跃来源 ⇒ true */ }
// Vanguard = 2026 年新增的 T4 纪元（uniqueName 前缀 T4VanguardVault*），
// 奖励混合现役与复刻 Prime（如 Caliban Prime / Ember Prime 部件）；无对应常规裂缝纪元。
Source      = { uniqueName, kind, note?, relics?: string[] }
// kind ∈ credits | plat | trade | relic | lich | sister | coda | baro | dojo | quest | boss | arbitration | syndicate | event
MasteryRow  = { rank, totalXp }
Node        = { id /* "SolNode45" / "TauNode155" / "CrewBattleNode530" */, name,
                systemName?, missionType?, enemy?, localized? }
// data/nodes.json 可为数组或对象；server 的 buildNodeIndex 接受 systemName | system | region，
// 并支持可选的本地化字典（loc）。缺该文件时裂缝的 node 回落为原始 ID 且 unresolved:true。
ProfileView = { displayName?, masteryRank, fetchedAt, stale,
                xpInfo: [{ uniqueName, xp }],
                items: [{ uniqueName, name, category, xp, rank, cap, maxed, xpToMax, xpToNextRank, formaHint }],
                mains: { warframe?, primary?, secondary?, melee? },   // equipTime 最高者
                totals: { totalXp, maxedCount, unmasteredOwnedCount } }
```

## 4. 公式（唯一实现在 `shared/formulas.mjs`，前后端都 import 它）

- `K = 1000`（Warframe / Archwing / Sentinel / Pet），`K = 500`（其余武器类）
- `rankOf(xp, K, cap) = min(isqrt(xp / K | 0), cap)`
- `xpForRank(n, K) = K * n * n`；`xpForMax(K, cap) = K * cap * cap`
- `maxed = xp >= xpForMax(K, cap)`
- **30 级 ≠ 满级**：约 52 件 `maxLevelCap = 40`（玄骸武器、Paracesis 等），必须读数据，缺省才按 30
- 守护武器（uniqueName 含 `/Lotus/Types/Sentinels/SentinelWeapons/`）**不属于玩家**，必须排除在"主力"之外
- 主力判定：`Stats.Weapons[]` 按 `equipTime` 降序，再按 category 分槽
- 段位进度：`sum(满级物品的段位经验)` 对比 `MasteryRow.totalXp`；单件满级贡献暂按 `6 * K`（**待 qa 用真实数据校验**）
- Forma 提示：`xp > xpForMax` ⇒ `ceil(xp / xpForMax) - 1`（profile 的 xp 是累计值，不因 Forma 清零）

## 5. 上游数据源（2026-12-22 lead 实测可达性，**以本表为准**）

| 用途 | 端点 | 状态 | 备注 |
|---|---|---|---|
| 账号 profile | `https://api.warframe.com/cdn/getProfileViewingData.php?playerId=<24hex>` | ✅ 主机可达 | 平台主机 `api-ps4`/`api-xb1`/`api-swi`/`api-mob`/`api-and`；账号 ID 取自登录后的 `https://www.warframe.com/api/user-data` 的 `user_id`；38.0.8 起用户名查询已失效；**限频按客户端指纹，调试期禁止真实请求** |
| **完整仓库（官方库存）** | `GET https://api.warframe.com/api/inventory.php?accountId=<24hex>&nonce=<n>` | ✅ 200 · 355KB / 180 键 | **唯一能拿到全量仓库的途径**。令牌（`Nonce` + `id`）从运行中的游戏进程内存**只读**取得（`collector/session-token.mjs`，`login.php` 响应整段留在内存整个会话）。不要密码、不碰登录、不踢号。**令牌用完即丢，不落盘不记日志**。详见 §6 |
| 世界状态（裂缝 / Baro / 钢铁之路 / Prime 重生） | `https://api.warframe.com/cdn/worldState.php` | ✅ 200 | **自行解析**，不要依赖 warframestat；节点 ID → 名称映射用 `data/` 里的区域数据；重生 = `PrimeVaultTraders[].Manifest`（42 天窗口） |
| 物品 / 遗物 / 区域 | npm 包 `warframe-items`、`@wfcd/items`、`warframe-public-export-plus`（走 `registry.npmjs.org` 或 `registry.npmmirror.com`，或用 `unpkg.com` 取单文件） | ✅ 200 | 快照构建期拉取，不进 node_modules |
| 交易价 | `https://api.warframe.market/v2/` | ✅ 200 | 3 rps 令牌桶；只读匿名；不登录 |
| 遗物掉落表 | 优先 npm 源；缺失时评估官方 `https://www.warframe.com/droptables`（可达性待 data-eng 验证） | ⚠️ 待定 | 入库判定 = 当前掉落表中该遗物无活跃来源 |
| ~~物品索引 / 世界状态~~ | ~~api.warframestat.us~~ | ❌ 403 | **不要使用** |
| ~~百科~~ | ~~wiki.warframe.com~~ | ❌ 403 | 不要使用 |
| ~~GitHub raw / jsdelivr~~ | ~~raw.githubusercontent.com / cdn.jsdelivr.net~~ | ❌ 超时 | 不要使用 |
| ~~WFCD~~ | ~~api.wfcd.gg~~ | ❌ DNS 失败 | 不要使用 |

失败降级原则：**任何上游挂掉 ⇒ 返回缓存或空数据 + `stale:true`，绝不 5xx 崩前端**。

## 6. 库存数据：官方接口的字段地图与扩展流程（2026-12-29 实测定稿）

### 6.1 为什么是这条路（走过的弯路，别再走）

| 路线 | 结论 |
|---|---|
| 扫内存找库存文档（`docscan.mjs`） | **只能拿到约 20%**：客户端对仓库**分区懒加载**，装备记录动态进出。翻军械库/仓库界面都无效（实测）。现仅作官方接口失败时的回落 |
| 账号密码登录 `login.php` | 不做：要密码、模拟官方客户端、可能踢号 |
| **读游戏会话令牌 → 官方 `inventory.php`** | **采用**：全量、权威、不碰密码、不踢号；风险等级 = 读游戏内存（用户已接受） |

令牌来源：游戏登录后 `login.php` 的响应 JSON 整段留在进程内存里整个会话（`"Nonce":<n>…,"id":"<24hex>"…`），`"Nonce":` 在全堆通常只有 1 处。多份副本时取 `TokenTTL` 最大的（最新会话）。

### 6.2 `inventory.php` 字段地图（180 键，只列用到的）

| 分区 | 形状 | 用途 |
|---|---|---|
| `Suits` / `LongGuns` / `Pistols` / `Melee` / `Sentinels` / `SentinelWeapons` / `SpaceSuits` / `SpaceGuns` / `SpaceMelee` / `OperatorAmps` / `KubrowPets` … | `[{ItemType, ItemId{$oid}, XP?, …}]` | **装备实例**（此刻在仓库里的）。`XP` 是该件累计亲和 |
| `RawUpgrades` / `Upgrades` / `MiscItems` / `Consumables` / `Recipes` / `FlavourItems` / `Boosters` / `FocusUpgrades` … | `[{ItemType, ItemCount, LastAdded{$oid}}]` | **堆叠物**（Mod / 资源 / 蓝图 / 消耗品） |
| `XPInfo` | `[{ItemType, XP}]` | **权威经验表**：练过的每件装备，**卖了/吞噬了也保留**。与 profile API 同源 |
| `PendingRecipes` | `[{ItemType, CompletionDate(ms)}]` | 铸造队列 |
| `InfestedFoundry.ConsumedSuits` | `[{s: 战甲路径, c: 吞噬时配色}]` | **Helminth 吞噬记录（硬证据）**。比"满经验但不在仓库"的推断可靠 |
| `InfestedFoundry.Resources` | `[{ItemType, Count}]` | Helminth 分泌物（Bile/Biotics/…） |
| `RegularCredits` / `PremiumCredits` / `GuildId` / `Mailbox` / `Settings` / `NRS` / `IRC` / `Token` … | — | **财务 / 身份 / 社交 / 设备**：归一化时**一律丢弃**（`FORBIDDEN_KEYS`） |

### 6.3 语义约定（收藏页依赖，改前先看）

| 概念 | 判定 | 来源 |
|---|---|---|
| **已掌握** | `XPInfo` 累计 XP ≥ 等级上限（`shared/formulas`，40 级装备按 40） | `XPInfo` + 实例 `XP` 取最大 |
| **吞噬** | `ConsumedSuits` 里有这台战甲 | 官方记录，**不是推断** |
| **未收集·已掌握** | 已掌握 + 成品数量 0 + 不在 `ConsumedSuits`（卖/消耗了） | 推导 |
| **成品数量** | 实例分区里同 `ItemType` 的条数（`finishedCount`） | 实例分区 |
| **在库** | 成品数量 ≥ 1，或部件齐套 | 实例 + 堆叠 |

### 6.4 新增一个库存字段的流程（固定动作，不要重新摸索）

1. **看形状**：`node tools/verify-inventory-api.mjs`（或直接读 `collector/state/inventory.json`）确认字段在哪个分区、什么类型。
2. **归一化**：`server/official-inventory.mjs` 的 `normalizeOfficialInventory()` 里取值；财务/身份字段进 `FORBIDDEN_KEYS`，**永远不透出**。
3. **GET 透传**：`server/inventory.mjs` 的 `normalizeInventory()` 只透传 `uniqueName/count/xp/instance/trainedOnly` + 顶层 `consumedSuits`——新字段要在这里显式加，否则页面拿不到（"字段丢了"的事故根因）。
4. **模型**：`web/lib/model.mjs` 的 `buildCollection()` 接收并挂到 `entry` 上；**判定逻辑写在模型层**，视图只读。
5. **喂法**：`web/app.mjs` 的 `derived()` 直接喂 `state.stock.items`（含全部字段）——**不要从 `baseCounts` 反向构造**（会丢 `xp`/`instance`，已踩过）。
6. **契约 + 测试**：更新 `docs/ARCHITECTURE.md` §2 的形状、`tests/server-contract.test.mjs` 的 `deepEqual` 键集；前端 `web/selftest.mjs` 若有文案断言一并改。
7. **体检**：`node tools/inventory-audit.mjs`（见下）确认链路每一环都透传了新字段。

### 6.5 一键体检：`node tools/inventory-audit.mjs`

对当前库存数据做端到端核对（文件 → GET → 模型 → 判定），输出各分区条数、吞噬/掌握/成套统计、脱敏审计结果。**采集后跑一次**，任何一环字段丢失都会在这里暴露。

## 6. 测试约定

- `node --test tests/`，零依赖，fixtures 放 `tests/fixtures/`（真实 payload 打码后的副本）
- 必测回归：等级公式、40 级上限、守护武器不抢主力槽、`xpToMax` 边界、快照 schema 校验、只读自检（采集器不得引用写内存 API）
