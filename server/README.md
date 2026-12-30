# server —— Tenno Ledger 本地代理（proxy-dev）

零依赖 Node HTTP 服务（只用内置模块），端口 8787。契约见 `docs/ARCHITECTURE.md` §2/§3；
**本文件不改契约**，只描述实现与实际行为。契约需要改动的地方见文末「待 lead 决策」。

```powershell
node server/index.mjs          # http://127.0.0.1:8787
node server/selftest.mjs       # 后端自检（纯函数 + 假 fetch，零网络、零写入）
```

## 1. 模块

| 文件 | 职责 | 导出的纯函数（qa 可直接测） |
|---|---|---|
| `index.mjs` | 路由 + 静态托管 + 优雅退出；导出 `createApp()` / `start()` | — |
| `cache.mjs` | TTL 内存缓存（带 stale 标记）+ 令牌桶 | `TtlCache`, `TokenBucket`, `isoOrNull` |
| `http.mjs` | fetch 包装，**永不 throw** | `fetchJson`, `maskAccountId` |
| `fsjson.mjs` | 读 JSON（容忍 ENOENT / BOM / 空文件 / 损坏） | `readJsonFile` |
| `datastore.mjs` | `data/` 快照读取（缺失/损坏/格式差异都容忍，按 mtime 热加载） | `asArray`, `buildItemIndex`, `buildNodeIndex`, `factionLabel`, `versionFromManifest` |
| `settings.mjs` | 内存设置（account id / 平台 / M1 开关），**不落盘** | `normalizeAccountId`, `normalizePlatform`, `createSettings` |
| `profile.mjs` | DE profile 适配 + 缓存/冷却/403 退避 + **守卫时间戳落盘** | `buildProfileView`, `parseXpInfo`, `parseWeapons`, `parseEquipped`, `pickMains`, `inferCategory`, `slotForCategory`, `buildProfileUrl`, `emptyProfileView`, `createFileGuardStore`, `createMemoryGuardStore`, `serializeGuardState`, `parseGuardState` |
| `worldstate.mjs` | 官方 worldState.php → 裂缝列表 | `parseFissures`, `toEpochMs`, `eraOf`, `missionTypeLabel`, `ERA_BY_TIER`, `MISSION_TYPE_LABELS` |
| `market.mjs` | warframe.market v2 查价（3 rps 令牌桶 + 10min 缓存 + 429 退避） | `summarizeOrders`, `normalizeItemName`, `buildOrdersUrl` |
| `eelog.mjs` | 读 collector 的 EE.log 摘要并归一化/脱敏 | `normalizeEeLogSummary`, `emptyEeLogSummary` |
| `inventory.mjs` | M1 采集结果转发（默认 501） | `normalizeInventory`, `emptyInventory` |
| `scrub.mjs` | 脱敏：丢账号 ID / 昵称 / 邮箱 / 白金余额 | `scrubIdentity`, `normalizeTimestamp`, `toCount` |
| `selftest.mjs` | 后端自检脚本 | — |
| `fixtures/*.json` | **合成**样例（profile / items / nodes / market orders），无任何真实玩家数据 | — |
| `.cache/profile-guard.json` | **运行时生成**：只有 `lastRequestAt` / `blockedUntil` 两个时间戳（外加 `version` / `updatedAt`），**不含任何账号数据**；删掉它只会让冷却重新计时 | — |

等级/经验/段位计算全部 `import '../shared/formulas.mjs'`，server 内没有任何重复实现。

## 2. 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `PORT` | 端口 | `8787` |
| `HOST` | 监听地址 | `127.0.0.1` |
| `WF_ACCOUNT_ID` | 24 位十六进制账号 ID（也可在设置页 POST `/api/settings`） | 空 |
| `WF_PLATFORM` | `pc` / `ps4` / `xbox` / `switch` / `mobile`（也认 `xb1`/`swi`/`mob`/`and`） | `pc` |
| `TL_MEMORY_READER` | `1` 才启用 `/api/inventory` 转发 | `0` |
| `WF_PROFILE_BACKOFF_MS` | 403 后的退避时长 | 6 小时 |
| `WF_PROFILE_GUARD_FILE` | 守卫时间戳文件位置（冷却/退避跨重启保持） | `server/.cache/profile-guard.json` |
| `WF_PROFILE_DISABLED` | `1` = 彻底不请求 DE profile（开发/测试用） | 关 |
| `WF_PROFILE_FIXTURE` | 指向一个**合成** profile payload 文件，用它代替 DE 请求（开发/自测用） | 关 |

⚠️ 开发调试请用 `WF_PROFILE_FIXTURE` 或 `WF_PROFILE_DISABLED=1`。**不要拿真实账号反复请求 DE profile 接口**
（DE 按客户端指纹封禁，换 IP 无效）。

## 3. 接口

所有响应 `application/json; charset=utf-8`（静态资源除外）。错误体统一 `{error:{code,message}}`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | `{ok, profile:{cachedAt,stale,…}, data:{items,relics,sources,mastery:版本号, missing, counts, nodes}, features:{eelog,memory}, worldstate, market, settings, uptimeSec, version}`；`data/` 缺失也 `ok:true` 并在 `data.missing` 里列出 |
| GET | `/api/profile[?force=1]` | `ProfileView`。**不带 `force` 永远不会请求上游**：未配置账号 ⇒ `400 ACCOUNT_ID_MISSING`；没取过数据 ⇒ `400 PROFILE_NOT_FETCHED`（去设置页点手动刷新）；有缓存就返回缓存 |
| GET | `/api/data/{items,relics,drops,sources,mastery,manifest,nodes}` | 快照 JSON 原样返回；`?strict=1` 时缺失返 404 |
| GET | `/api/fissures[?envelope=1&includeExpired=1]` | 默认直接返回数组（契约 §2）；`?envelope=1` 返回 `{fissures,count,stale,source,fetchedAt,warning}` |
| GET | `/api/market/price?item=<url_name>` | `{item,minSell,median,count,updatedAt}` + 附加字段 |
| GET | `/api/eelog/summary` | `{since,foundry,trades,purchases}` + `available/stale/source/warning` |
| GET | `/api/inventory` | 默认 `501 {error:{code:"MEMORY_READER_DISABLED"}}`；开启后 `{capturedAt,items,foundry}` |
| GET/POST | `/api/settings` | POST `{accountId?, platform?, memoryReader?}`，只写内存；回显只给 `accountIdMasked` |
| GET | `/api/routes` | 路由清单（排错用） |
| GET | `/shared/*` | 映射到仓库 `shared/`（前端要 `import '/shared/formulas.mjs'`） |
| GET | `/*` | 静态托管 `web/`，无扩展名的路径 SPA 兜底到 `web/index.html`；`web/` 不存在时回一个占位页（不 5xx） |

### 降级语义（前端可依赖）

* **永不因为上游失败而 5xx**。上游挂 ⇒ 缓存或空数据 + `stale:true` + `warning:{code,message}`。
* 数组形状的接口（`/api/fissures`、`/api/data/*`）没法带 `stale` 字段，所以降级信息走响应头：
  `x-tl-stale: 1`、`x-tl-source: upstream|cache|cache-stale|empty`、`x-tl-cached-at`、`x-tl-warning`、
  `x-tl-missing`（数据文件缺失时）。前端要显示「数据可能过期」时读 `x-tl-stale` 即可。
* `/api/data/*` 缺失时默认返回**同构空数据**（`[]`）而不是 404，避免前端崩；需要严格语义加 `?strict=1`。
* `warning.code` 一览：`PROFILE_CACHE_STALE` / `PROFILE_COOLDOWN` / `PROFILE_UPSTREAM_BLOCKED` /
  `PROFILE_UPSTREAM_FAILED` / `PROFILE_UPSTREAM_DISABLED` / `WORLDSTATE_UPSTREAM_FAILED` /
  `MARKET_RATE_LIMITED` / `MARKET_LOCAL_RATE_LIMIT` / `MARKET_UPSTREAM_FAILED` /
  `EELOG_MISSING` / `EELOG_BROKEN` / `INVENTORY_MISSING` / `INVENTORY_BROKEN`。
* **400 错误码**（都是「你没给够信息 / 还没取过数」，不会触发任何上游请求）：
  `ACCOUNT_ID_MISSING`（没填账号 ID）、`ACCOUNT_ID_INVALID` / `PLATFORM_INVALID`（设置页校验）、
  `PROFILE_NOT_FETCHED`（没取过 profile 数据，去设置页点手动刷新）、`ITEM_REQUIRED`（market 缺 `?item=`）、
  `BODY_INVALID_JSON` / `BODY_TOO_LARGE`（设置页 POST）。

### DE profile 纪律（实现细节）

1. **绝不自动请求**：不带 `force` 的请求**永远不会**请求上游——包括冷启动、缓存过期、前端轮询。
   * 有新鲜缓存 ⇒ 直接返回（`stale:false`）；
   * 缓存已过期 ⇒ 返回缓存 + `stale:true` + `PROFILE_CACHE_STALE`；
   * 完全没有数据 ⇒ `400 {error:{code:"PROFILE_NOT_FETCHED"}}`（提示去设置页点手动刷新），**0 次上游请求**。
   > 缓存只在内存，服务每重启一次就丢一次；如果冷启动自动请求，「重启次数」就等于「DE 请求次数」，
   > 而 DE 按客户端指纹封禁 ⇒ 这条风险不能留。
2. **首次取数必须 `?force=1`**（设置页的「手动刷新」）。`force=1` 且距上次**真实**请求 ≥ 10 分钟才发请求；
   冷却期内返回缓存 + `PROFILE_COOLDOWN`（带 `retry-after` 头）。冷却期内若缓存仍在 1 小时有效期内，
   `stale` 照实为 `false`（数据没过期，只是没给你刷新）。
3. 缓存 TTL 1 小时。缓存里存**原始 payload**，所以 `data/items.json` 更新后无需重新请求即可重新归一化。
4. 上游 403 或 200 空 body ⇒ **立即退避**（默认 6 小时，`WF_PROFILE_BACKOFF_MS` 可调）、不重试、
   返回缓存 + `stale:true`，日志明确写「客户端可能被 DE 限流」。退避判断**先于**冷却判断
   （退避是更强的约束，只报「冷却 10 分钟」会误导用户）。
5. **冷却 / 退避时间戳落盘**到 `server/.cache/profile-guard.json`（`WF_PROFILE_GUARD_FILE` 可改），
   只写 `lastRequestAt` / `blockedUntil` 两个时间戳，**没有任何账号数据**；原子替换写入。
   ⇒ 反复重启服务也绕不过 10 分钟冷却与 6 小时退避；换账号 ID 同样绕不过（守卫保护的是客户端，不是账号）。
   文件缺失 / 损坏 ⇒ 视为「没有守卫」，不会抛异常。
6. 账号 ID 只在内存；日志与 `/api/settings` 只出现 `0123…4567` 形式的掩码；守卫文件里也不含账号 ID。
7. `/api/health` 的 `profile.guard` 会显示 `{kind,path,persisted,lastRequestAt}`，`profile.hasData` 表示是否已取过数。

### worldState / market

* 裂缝来自官方 `https://api.warframe.com/cdn/worldState.php`（`ActiveMissions[].Modifier = VoidT1..T6`，
  加上 `VoidStorms[]` 的 Railjack 虚空风暴）。缓存 60s。
* 节点 ID → 名称用 `data/nodes.json`（可选 `data/loc.json` / `data/dict.en.json` 翻译 `/Lotus/Language/...` 键）。
  没有 `data/nodes.json` 时 `node` 回落到原始 ID 并标 `unresolved:true`。
* `activation` / `expiry` 是 **epoch 毫秒数字**（另外给 `activationIso` / `expiryIso`）。
* market 用 `https://api.warframe.market/v2/orders/item/<url_name>`（已实测 200；`/v2/items/<x>/orders` 是 404）。
  只统计 `type=sell` 且 `visible=true` 且平台匹配的订单；只读 price/quantity/status/platform，
  **不读取也不返回任何卖家身份字段**。

## 4. 排错

| 现象 | 原因 | 处理 |
|---|---|---|
| 启动报 `EADDRINUSE` | 8787 被占 | `$env:PORT=8790; node server/index.mjs` |
| `/api/profile` 400 `ACCOUNT_ID_MISSING` | 没填账号 ID | 设置页填，或 `WF_ACCOUNT_ID` |
| `/api/profile` 400 `PROFILE_NOT_FETCHED` | 还没取过数据（server 不会自动请求 DE） | 到设置页点「手动刷新」（`?force=1`） |
| profile `warning.code=PROFILE_UPSTREAM_BLOCKED` | DE 403/空 body，客户端可能被限流 | **别重试**；退避默认 6h 且跨重启保持，期间只能用缓存 |
| 手动刷新提示冷却 / 一直没反应 | 10 分钟冷却（跨重启保持） | 正常；看响应头 `retry-after` 或 `/api/health` 的 `profile.cooldownRemainingSec` |
| 重启服务后仍被冷却/退避 | 守卫时间戳在 `server/.cache/profile-guard.json` | 设计如此；真要重置就删这个文件（只会让冷却重新计时） |
| profile 一直旧数据 | 1h 缓存 / 10min 冷却 | 正常；手动刷新也只在冷却后生效 |
| 裂缝 `node` 是 `SolNode123` | `data/nodes.json` 没有或未覆盖 | 见「契约决策」第 1 条 |
| `/api/data/*` 返回 `[]` + `x-tl-missing` | `data/` 未生成 | 跑 `node tools/fetch-data.mjs` |
| 页面空白 | 前端资源没加载 | 确认通过 `http://127.0.0.1:8787` 访问；看 `/api/health` |

## 5. 契约决策（lead 已逐条批复，docs/ARCHITECTURE.md / RUNBOOK 由 lead 同步）

1. `data/nodes.json` 进 task-1 交付物 —— 已确认。server 接受数组或 `{SolNode1:{…}}` 对象；
   `name`/`systemName` 可以是 `/Lotus/Language/...` 本地化键，可选 `data/loc.json` / `data/dict.en.json` 翻译，
   翻译不到退化为键末段并标 `localized:false`。
2. `/api/fissures` **默认返回数组**（契约不变），stale 走响应头；前端统一用 `?envelope=1` 拿对象形状。
3. `/api/data/*` 缺失 ⇒ 200 + 同构空数据 + `x-tl-missing`，`?strict=1` 才 404。
4. `activation`/`expiry` = epoch 毫秒数字（附 `*Iso`）。
5. `/shared/*` 静态映射 —— 批准（前端 `import '/shared/formulas.mjs'`，不需要别名方案）。
6. `/api/settings`（GET/POST，仅内存，回显掩码）—— 批准。
7. `/api/routes` + `WF_PROFILE_FIXTURE` / `WF_PROFILE_DISABLED` —— 批准保留（调试期不碰 DE 接口的保障）。
8. **取消冷启动自动请求** —— 已实现：任何情况下都不自动请求，首次必须 `?force=1`；
   未取过数据返回 `400 PROFILE_NOT_FETCHED`；冷却 / 403 退避时间戳落盘到 `server/.cache/profile-guard.json`，
   跨重启保持。

### 仍然悬着的

* **战甲主力来源**：真实 profile 的 `Stats.Weapons[]` 是否包含战甲我无法验证（禁止真实请求）。
  解析器两种情况都兼容：有就按 `equipTime`；没有就用 `LoadOutInventory.Powersuit` 兜底
  （`source:'loadout'`, `equipTime:null`）。等有人用真实账号手动刷新**一次**后，请把实际 payload 形状告诉我，我再收紧。
* **`VoidT6` 的纪元名**：真实 worldState 里存在 `VoidT6`，我按社区惯例映射成 `Omnia`（`ERA_BY_TIER` 可改）。
