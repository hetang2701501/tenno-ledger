// EE.log 解析规则表 —— 唯一事实来源（解析器 / 测试 / 文档都读它）。
//
// 每一行日志的通用格式（已在本机真实日志上确认）：
//   <会话内秒数.毫秒> <来源> [<级别>]: <消息>
//   例：875.630 Sys [Info]: Created /Lotus/Interface/PurchaseCelebration.swf
//
// 规则里的正则匹配的是"去掉时间戳之后的正文"，也就是 `来源 [级别]: 消息`。
//
// verified 字段的含义（**不要夸大**）：
//   true  = 该行格式已在本机真实 EE.log（build 2026.12.16.14.24）里出现过并逐条核对
//   false = 只有社区文档 / 自造样例，本机日志里没出现过 —— 命中时记录会带 confidence 标记
//
// 任何规则命中失败都只是被计数（stats.unrecognized），不会抛错、不会中断。

/** 行头：允许行首有 1~2 个杂字符（真实日志里出现过 `!1236.512 Script [Info]: ...`） */
export const LINE_RE =
  /^[^\d\n]{0,2}(\d{1,7}(?:\.\d{1,4})?)\s+([A-Za-z]{2,12})\s+\[(Info|Error|Warning|Diag)\]:\s?(.*?)\r?$/;

/** 疑似"条目头但结构不完整"的行（有时间戳 + 来源 + 方括号，却解析失败）⇒ 计入 malformed。
 *  其它解析失败的行（多行弹窗的后续行等）一律算 continuation。 */
export const NEAR_LINE_RE = /^\s*!?\d{1,7}(?:\.\d{1,4})?\s+[A-Za-z]{2,12}\s+\[/;

/** 允许出现在记录里的物品路径（与 sanitize.ITEM_PATH_RE 一致，这里只用于从正文里抠出来） */
export const PATH_TOKEN_RE = /\/Lotus\/[A-Za-z0-9_\-./]+/g;

export const RULES = [
  {
    id: 'session-start',
    kind: 'meta-session-start',
    verified: true,
    re: /^Sys \[Diag\]: Current time: .*\[UTC: ([A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4})\]/,
    sample: '0.074 Sys [Diag]: Current time: Thu Dec 17 18:54:34 2026 [UTC: Thu Dec 17 10:54:34 2026]',
    note: '日志每次启动重置；用这里的 UTC 起点把"会话内秒数"换算成绝对时间',
  },
  {
    id: 'build-label',
    kind: 'meta-build',
    verified: true,
    re: /^Sys \[Diag\]: Build Label: (\S+)/,
    sample: '0.071 Sys [Diag]: Build Label: 2026.12.16.14.24 Retail Windows x64 [Stripped]',
    note: '记录 build 号，格式变了能第一时间发现',
  },
  {
    id: 'purchase-dialog',
    kind: 'purchase-pending',
    verified: true,
    re: /^Script \[Info\]: ThemedDetailedPurchaseDialog\.lua: PopulateInfo->(\/Lotus\/[A-Za-z0-9_\-./]+)/,
    sample:
      '867.029 Script [Info]: ThemedDetailedPurchaseDialog.lua: PopulateInfo->/Lotus/StoreItems/Upgrades/Mods/Pistol/WeaponStatusChanceSPMod',
    note: '只是"打开/浏览了某个商品的购买弹窗"，**不等于买成功**',
  },
  {
    id: 'purchase-confirm',
    kind: 'purchase-confirm',
    verified: true,
    re: /^Sys \[Info\]: Created \/Lotus\/Interface\/PurchaseCelebration\.swf$/,
    sample: '875.630 Sys [Info]: Created /Lotus/Interface/PurchaseCelebration.swf',
    note: '购买成功动画；与 purchase-dialog 配对（默认 180s 窗口）才产出 purchases 记录',
  },
  {
    id: 'mission-credits',
    kind: 'credits',
    verified: true,
    re: /^Script \[Info\]: EndOfMatch\.lua: NotifyTagMultiple\(MISSION_REWARD_CREDITS\): (\d+)$/,
    sample: '1227.722 Script [Info]: EndOfMatch.lua: NotifyTagMultiple(MISSION_REWARD_CREDITS): 4800',
    note: '任务结算现金；这是"变动量"，不是余额',
  },
  {
    id: 'mission-credit-bonus',
    kind: 'credits',
    verified: true,
    re: /^Script \[Info\]: EndOfMatch\.lua: GetMissionCompleteCreditBonus: (\d+)$/,
    sample: '1683.201 Script [Info]: EndOfMatch.lua: GetMissionCompleteCreditBonus: 0',
    note: '任务结算额外现金；0 不产出记录',
  },
  {
    id: 'foundry-open',
    kind: 'foundry-open',
    verified: true,
    re: /^Script \[Info\]: DiegeticFoundry\.lua: InitializeGrid\(\)$/,
    sample: '2437.037 Script [Info]: DiegeticFoundry.lua: InitializeGrid()',
    note: '铸造厂界面打开（只开窗口，不产生记录）',
  },
  {
    id: 'level-change',
    kind: 'foundry-close',
    verified: true,
    re: /^(?:Game \[Info\]: FrameworkCmd::OpenLevel|Sys \[Info\]: RegionMgrImpl::SetLevel) /,
    sample: '1060.742 Game [Info]: FrameworkCmd::OpenLevel - /Lotus/Levels/Proc/Corpus/CorpusGasCityDefense',
    note: '离开飞船/切场景 ⇒ 铸造厂窗口视为关闭',
  },
  {
    id: 'recipe-spot-build',
    kind: 'foundry-candidate',
    verified: true,
    re: /^Sys \[Info\]: Spot-building (\/Lotus\/Types\/Recipes\/[A-Za-z0-9_\-./]+)$/,
    sample: '2439.567 Sys [Info]: Spot-building /Lotus/Types/Recipes/WarframeRecipes/NokkoSystemsBlueprint',
    note:
      '**启发式**：引擎实例化某个蓝图类型。本机日志里它既出现在铸造厂打开期间（疑似开始铸造），' +
      '也出现在任务中（蓝图掉落）。因此只有"铸造厂窗口打开时"才计入 foundry，且 confidence=heuristic',
  },
  {
    id: 'got-reward',
    kind: 'reward',
    verified: false,
    re: /^Script \[Info\]: [A-Za-z0-9_]+\.lua: [A-Za-z0-9_]+:: Got Reward: (\/Lotus\/[A-Za-z0-9_\-./]+) with count: (\d+)/,
    sample:
      '2377.726 Script [Info]: EidolonMissionComplete.lua: EidolonMissionComplete:: Got Reward: /Lotus/StoreItems/Types/Recipes/Weapons/TnBrokenWarfanBlueprint with count: 1',
    note: '来自社区维基的样例行；本机日志（本会话）里没有出现过，未验证',
  },
  {
    id: 'trade-dialog',
    kind: 'trade',
    verified: false,
    re: /^Script \[Info\]: Dialog\.lua: Dialog::CreateOkCancel\(description=TradingCandidatePlayer/,
    sample: '（社区文档提到的检索串；本机日志里没有交易，未验证）',
    note: '只记录"发起过交易"与正文里出现的物品路径；**交易对象名字一律不采集**',
  },
  {
    id: 'dialog-currency',
    kind: 'dialog-currency',
    verified: false,
    enabled: false,
    re: /^Script \[Info\]: Dialog\.lua: Dialog::CreateOkCancel\(description=/,
    sample: '（本地化弹窗文本，金额格式随语言变化，默认关闭）',
    note: '默认关闭：弹窗文本是本地化的，金额解析不可靠；需要时在 patterns 覆盖里显式打开',
  },
];

export const RULE_BY_ID = Object.fromEntries(RULES.map((r) => [r.id, r]));
