# collector/ —— 采集器（F1 日志 + M1 只读内存）

> 写作用域：仅 `collector/`。契约见 `docs/ARCHITECTURE.md`（本目录不改契约；需要改动的地方列在最后一节）。

## 0. 两条路线的风险定位（先读这段）

| 路线 | 做什么 | 政策风险 | 默认 |
|---|---|---|---|
| **F1 · EE.log 监听** | 只读一个纯文本文件 `%LOCALAPPDATA%\Warframe\EE.log`，**不碰游戏进程** | 零（读自己的日志文件） | **默认启用** |
| **M1 · 只读内存采集** | 读游戏进程内存 | **与 AlecaFrame 同级**：DE 政策是"运行第三方软件风险自负、没有白名单"。只读不在"篡改/作弊/牟利"红线内，但**也没有豁免** | **默认关闭**，需显式开启 |

**诚实说明**：M1 的所有技术手段（只申请读权限、不声明任何写入口、启动自检）**只降低技术风险，不降低政策风险**。是否开启由用户自己决定；不开也不影响其它功能。

## 1. 文件清单

| 文件 | 作用 |
|---|---|
| `eelog-patterns.mjs` | F1 规则表（唯一事实来源：解析器 / 测试 / 文档共用），每条规则带 `verified` 标记与样例行 |
| `eelog-parse.mjs` | F1 解析器（纯函数 + 可序列化状态，零 I/O） |
| `eelog-tail.mjs` | F1 增量 tail：断点续跑、轮转检测、写 `state/eelog-summary.json` |
| `sanitize.mjs` | 采集即脱敏：**白名单**字段 + `assertClean` 兜底（F1/M1 共用） |
| `mem-read.mjs` | M1 入口：门禁（默认关闭）、native 调用、采集、**自测**、一键关闭 |
| `mem-decode.mjs` | 内存字节 → 结构的解码器（纯函数，布局完全由签名文件驱动） |
| `native/ReadOnlyMemory.cs` | 只读 native 辅助（`Add-Type` 编译，零 npm 依赖） |
| `native/readmem.ps1` | native 入口（find / probe / read / scan），输出 JSON |
| `signatures.json` | M1 签名/布局表 —— **默认为空**（见 §5） |
| `selfcheck.mjs` | 只读自检（qa 调用）：扫全目录 + native 入口白名单 + M1 默认关闭行为验证 |
| `tests/` | 单元测试（`node --test collector/`） |
| `state/` | 运行时产物（`.gitignore` 已忽略），含 `eelog-summary.json` / `eelog-state.json` / `m1-status.json` / `inventory.json` |

## 2. F1 · EE.log 监听

### 用法

```powershell
node collector/eelog-tail.mjs --once            # 读一次增量，写 state/eelog-summary.json
node collector/eelog-tail.mjs --once --print    # 顺便把 summary 打到 stdout
node collector/eelog-tail.mjs --watch           # 持续监听（默认 2s 轮询）
node collector/eelog-tail.mjs --once --reset    # 清空已累积记录后重新开始
```

- 只读文本文件，**不打开任何进程句柄**。
- 日志每次启动游戏重置：检测到"文件变短"或"首行签名变了"就开新会话，**旧记录保留**（每条记录带 `session` 字段）。
- 半行不算完整行：只推进到最后一个换行，写到一半的日志不会丢数据也不会产生半条记录。
- 日志路径含 Windows 用户名，所以**落盘的是路径哈希**，不是路径本身。
- 输出前过 `sanitize` 白名单 + `assertClean`；断言失败 ⇒ **拒绝写盘**。

### 输出形状（契约 §2 `/api/eelog/summary` + 扩展字段）

```json
{
  "version": 1,
  "since": "2026-12-17T10:54:34.000Z",
  "updatedAt": "…", "build": "2026.12.16.14.24", "session": "2026-12-17T10:54:34.000Z",
  "foundry":   [{ "item": "/Lotus/…", "count": 1, "at": "…", "elapsed": 2439.567, "session": "…", "confidence": "heuristic" }],
  "trades":    [{ "items": [{ "item": "/Lotus/…" }], "at": "…", "confidence": "unverified-format", "note": "partner-not-collected" }],
  "purchases": [{ "item": "/Lotus/…", "count": 1, "at": "…", "confidence": "verified-format" }],
  "credits":   [{ "amount": 4800, "at": "…", "source": "mission-credits" }],
  "rewards":   [{ "item": "/Lotus/…", "count": 2, "at": "…", "confidence": "unverified-format" }],
  "stats": { "lines": 176071, "entries": 175521, "continuation": 550, "unrecognized": 175402, "malformed": 0, "matched": {…}, "dropped": {…} }
}
```

`credits` / `rewards` / `stats` 是契约之外的**扩展字段**（见 §7）。无法识别的行只计数（`stats.unrecognized`），不抛错、不中断。

### 已验证的样例行格式

验证环境：本机真实 `%LOCALAPPDATA%\Warframe\EE.log`，build `2026.12.16.14.24`，会话起点 `2026-12-17T10:54:34Z`，共 176,071 行。**下面这些行是真实出现过的**（物品路径已核对，身份信息不摘录）：

| 规则 id | 真实样例行（已脱敏） | 产出 |
|---|---|---|
| `session-start` | `0.074 Sys [Diag]: Current time: Thu Dec 17 18:54:34 2026 [UTC: Thu Dec 17 10:54:34 2026]` | 会话起点（把"会话内秒数"换算成绝对时间） |
| `build-label` | `0.071 Sys [Diag]: Build Label: 2026.12.16.14.24 Retail Windows x64 [Stripped]` | `build` |
| `purchase-dialog` | `867.029 Script [Info]: ThemedDetailedPurchaseDialog.lua: PopulateInfo->/Lotus/StoreItems/Upgrades/Mods/Pistol/WeaponStatusChanceSPMod` | 只记为"待确认"，**不等于买成功** |
| `purchase-confirm` | `875.630 Sys [Info]: Created /Lotus/Interface/PurchaseCelebration.swf` | 与上一条在 180s 内配对 ⇒ `purchases` |
| `mission-credits` | `1227.722 Script [Info]: EndOfMatch.lua: NotifyTagMultiple(MISSION_REWARD_CREDITS): 4800` | `credits`（变动量，不是余额） |
| `mission-credit-bonus` | `1683.201 Script [Info]: EndOfMatch.lua: GetMissionCompleteCreditBonus: 0` | 0 不产出记录 |
| `foundry-open` | `2437.037 Script [Info]: DiegeticFoundry.lua: InitializeGrid()` | 打开"铸造厂窗口"计时 |
| `level-change` | `1060.742 Game [Info]: FrameworkCmd::OpenLevel - /Lotus/Levels/Proc/…` | 关闭铸造厂窗口 |
| `recipe-spot-build` | `2439.567 Sys [Info]: Spot-building /Lotus/Types/Recipes/WarframeRecipes/NokkoSystemsBlueprint` | `foundry`，**启发式**（见下） |

真实运行结果（`--once`，176,071 行）：`purchases 1 / credits 5 / foundry 1 / trades 0 / rewards 0`，`unrecognized 175402`，`malformed 0`。

### 铸造为什么只是"启发式"

真实日志里 `Spot-building <蓝图类型>` 出现过 2 次：一次在铸造厂界面打开期间（疑似开始铸造），一次在任务中（蓝图掉落时引擎实例化该类型）。**日志里没有找到能唯一确定"开始铸造"的行**，所以：

- 只有"铸造厂窗口打开时（≤900s）"的 `Spot-building /Lotus/Types/Recipes/…` 才计入 `foundry`，且 `confidence: "heuristic"`；
- 窗口外的同类行只计数（`stats.dropped["foundry.outside-window"]`）；
- 窗口期内的这条记录**也可能是"打开铸造厂时引擎实例化了某个蓝图"**，需要真实场景再确认。

### 未验证的部分（不要当成已验证）

| 规则 id | 来源 | 状态 |
|---|---|---|
| `got-reward` | 社区维基样例 `… Got Reward: /Lotus/… with count: 1` | **未验证**：本机这次会话里没出现过 |
| `trade-dialog` | 社区文档提到的检索串 `CreateOkCancel(description=TradingCandidatePlayer …` | **未验证**：本机会话里没有玩家交易；且**交易对象名字一律不采集** |
| `dialog-currency` | 本地化弹窗里的金额文本 | **未验证且默认关闭**（文本随语言变化，金额解析不可靠） |
| 杜卡德变动 | —— | **未验证**：本机日志里 0 命中，没有任何样例 |

要补齐这些，需要一次"真的铸造 / 真的交易 / 真的卖杜卡德"的日志。用 `--once --print` 跑完看 `stats.unrecognized`，再把新行补进 `eelog-patterns.mjs` 即可（规则表是唯一事实来源）。

## 3. M1 · 只读内存采集（默认关闭）

### 一键关闭 / 卸载

```powershell
node collector/mem-read.mjs --disable     # 写 kill switch（state/M1_DISABLED）+ 删 inventory.json / m1-status.json
node collector/mem-read.mjs               # 默认就是关的：打印 {"enabled":false,"reason":"not-requested"}
```

- **默认不启动、不枚举进程、不读任何内存**（`selfcheck.mjs` 会真的跑一遍来验证）。
- 关闭是"删掉开关"级别：本项目不装服务、不写注册表、不注入 DLL、不改游戏文件、不加开机自启。
- 彻底卸载：删掉 `collector/` 目录即可（含 `state/`），系统里不会留下任何东西。

### 开启方式（需要两个显式开关）

```powershell
node collector/mem-read.mjs --enable-memory --i-accept-policy-risk --capture
node collector/mem-read.mjs --enable-memory --i-accept-policy-risk --probe   # 只验证"能不能只读打开"
```

或环境变量 `TENNO_M1_ENABLE=1` + `TENNO_M1_CONSENT=1`。少任何一个都拒绝启动。
开启后、真正碰目标进程之前，会先跑一遍 `selfcheck.mjs`，不通过就拒绝采集。

### 只读保证：三层，怎么证明

1. **系统层（权限位）**：句柄只申请 `0x0010 | 0x1000 = 0x1010`（读内存 + 有限信息查询）。写内存需要 `0x0020`，**不申请 ⇒ 系统层面无法写入**。运行时用 `NtQueryObject(ObjectBasicInformation)` 读回**实际被授予**的掩码，一旦出现任何写/控制位就判失败并退出。
   实测（对自建靶子进程）：`grantedAccess = 4112 (0x1010)`、`writeBitsPresent = false`。
2. **代码层（入口白名单）**：`native/ReadOnlyMemory.cs` 只声明 5 个入口 —— `OpenProcess` / `ReadProcessMemory` / `VirtualQueryEx` / `CloseHandle` / `NtQueryObject`，全部是读/查询语义；写内存、远程分配、远程线程一类入口在这个文件里**不存在**。`selfcheck.mjs` 逐文件扫描（比对前去掉所有非字母数字字符，`Xxx_Yyy` 这类变体也跑不掉），并核对 native 声明的入口是否都在白名单里。
3. **数据层（脱敏）**：解码只取布局里声明的字段（`uniqueName` / `count` / `xp` / `remainingSec`），输出再过 `sanitize` 白名单 + `assertClean`；账号 ID、昵称、邮箱、白金余额等身份字段不落盘。自测靶子里故意塞了一段账号 ID / 邮箱，输出里没有。

### 失效时的降级行为

| 情况 | 行为 |
|---|---|
| 没有签名（当前状态） | `MEMORY_READER_NO_SIGNATURE`，**不写** `inventory.json`，只写 `m1-status.json` |
| 游戏没在跑 | `GAME_NOT_RUNNING` |
| 打不开进程（权限不足） | `OPEN_FAILED` |
| 签名没命中（**游戏更新后最常见**） | `SIGNATURE_NOT_FOUND` + `stale: true` |
| 指针链解不开 / 表头计数不可信 | `POINTER_CHAIN_BROKEN` / `DECODE_FAILED` + `stale: true` |
| 任何异常 | 捕获后降级，不 5xx、不崩；上一份 `inventory.json` 保持原样 |

### 当前状态：**未验证 / 不可用**

`signatures.json` 的 `signatures` 是**空数组**：本项目没有逆向过游戏内存，没有任何经验证的偏移或字节模式。所以 `--capture` 现在一定会以 `MEMORY_READER_NO_SIGNATURE` 降级（实测如此）。已验证的只有"只读链路本身可用"——见下一节的自测。

## 4. 验证方法与实际输出

```powershell
node collector/selfcheck.mjs          # 只读自检（qa 调用），exit 0 = 通过
node --test collector/                # 单元测试（20 条）
$env:TENNO_RUN_NATIVE_TESTS='1'; node --test collector/   # 额外跑 native 自测（需要 PowerShell）
node collector/mem-read.mjs --selftest                   # 单独跑 native 自测
```

实际输出（本机，Node v26.15.0，Windows PowerShell 5.1）：

```
collector 只读自检
  扫描文件：18（跳过 0）
  [OK] native-allowlist 入口：OpenProcess, ReadProcessMemory, VirtualQueryEx, CloseHandle, NtQueryObject
  [OK] deny-list-intact
  [OK] m1-default-off
结果：通过（未发现写内存 / 注入类 API，句柄权限只读，M1 默认关闭）
```

（扫描数量会随 `state/` 里运行时产物的多少变化；源码部分固定 15 个文件。）

```
node collector/mem-read.mjs --selftest
{"ok":true,"code":"OK","grantedAccess":4112,"writeBitsPresent":false,"readApiAvailable":true,
 "matches":8,"bytesScanned":22568960,
 "items":[{"uniqueName":"/Lotus/Types/Items/MiscItems/ExampleResource","count":25,"xp":0},
          {"uniqueName":"/Lotus/Powersuits/Example/ExampleSuit","count":1,"xp":123456}],
 "foundry":[{"uniqueName":"/Lotus/Types/Recipes/ExampleBlueprint","remainingSec":3600}]}
```

自测对象是 `tests/fixtures/fake-target.mjs` —— **我们自己启动的靶子进程，不是游戏**。它证明：只读打开 → 扫描 → 读取 → 解码 → 脱敏全链路可用，且句柄确实只有 `0x1010`。

**反向验证**（确认自检真的能失败）：往 `collector/` 里临时放一个含被禁 API 名称的文件，`node collector/selfcheck.mjs` 退出码变成 1 并指出文件名与命中的标识符；删掉后恢复 0。（做法：临时文件里的名称从 `selfcheck.mjs` 的 `DENY_APIS` 导入生成，不在仓库任何文件里留下字面量。）

## 5. 已知缺口

1. **M1 没有签名**：`signatures.json` 为空，`--capture` 必然降级。要真正可用，需要在真实环境里逆向出布局并填表 —— 这本身也意味着更高的政策风险，需要 lead / 用户先决策是否值得做。
2. **F1 的铸造 / 交易 / 杜卡德未验证**：见 §2 的"未验证"表。缺一次包含真实铸造、交易、卖杜卡德的日志。
3. **F1 的 `foundry` 是启发式**，见 §2。
4. 本机只有 Windows PowerShell 5.1（没有 `pwsh`）：`mem-read.mjs` 会依次尝试 `TENNO_POWERSHELL` → `pwsh` → `powershell` → 常见安装路径。native 两个文件**刻意只写 ASCII**（5.1 无 BOM 时会把中文注释解成乱码，导致解析失败）。

## 6. 环境

- 零依赖：只用 Node 内置模块；native 能力通过 PowerShell `Add-Type` 编译仓库内的 C# 获得，不引入任何 npm 包。
- Node ≥ 20（实测 v26.15.0）。
- 仅 Windows（M1）；F1 的解析器本身跨平台，只是默认日志路径取 `%LOCALAPPDATA%`。

## 7. 需要 lead 决策 / 可能要改契约的事项

1. `/api/eelog/summary` 契约目前只有 `{ since, foundry, trades, purchases }`；实际输出多了 `credits`、`rewards`、`stats`、`build`、`session`，记录里多了 `elapsed` / `session` / `confidence` / `note`。**都是加法**，但请确认是否接受，或由 lead 在 `docs/ARCHITECTURE.md` 里补上。
2. `trades` 里的**物品数量**目前无法解析（未验证格式），只记录正文里出现的物品路径；交易对象名字**不采集**。是否需要"双方物品与数量"要等真实日志。
3. **白金**：F1 不采集任何白金数量/余额；交易记录里如果出现白金条目，按"物品路径 + 数量"处理（不是余额）。如果 lead 认为连交易里的白金数量也不该落盘，需要在 `sanitize.mjs` 里加一条规则。
4. `/api/inventory`（M1）目前**没有可用数据源**（无签名）。server 侧建议继续返回 `501 MEMORY_READER_DISABLED`；即便用户开启 M1，也应把 `m1-status.json` 的 `code` / `stale` 透出去，而不是假装有数据。
5. F1 的 `state/eelog-summary.json` 由采集器自己写；如果 server 想直接读它，请确认"server 只读、collector 只写"这条边界（collector 不主动起 HTTP 服务）。

### 与 server 的对接现状（已核对 `server/eelog.mjs` / `server/inventory.mjs`，未改动）

- 路径对得上：server 读 `collector/state/eelog-summary.json` 与 `collector/state/inventory.json`，正是本目录写出的位置。
- 形状对得上：server 归一化时读 `foundry[].item/count/at`、`purchases[]`/`trades[]` 的 `at`，以及 `items[].uniqueName/count/xp`、`foundry[].uniqueName/remainingSec` —— 本目录输出的字段名一致。
- **两个开关是独立的**：server 侧是 `TL_MEMORY_READER=1`（`settings.memoryReader`），采集器侧是 `--enable-memory --i-accept-policy-risk`。只开 server ⇒ 返回空数据（`INVENTORY_MISSING`）；只开采集器 ⇒ 写出了 `inventory.json` 但 server 仍然 501。这是有意的双保险，但需要在 UI / 文档里说清楚，否则用户会以为"开了没反应"。
- server 目前**不读** `collector/state/m1-status.json`，所以"签名失效 / 游戏没跑"这些降级原因传不到前端。建议 lead 让 proxy-dev 把它透出去（例如 `warning.code`）。
