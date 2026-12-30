// 测试用的模式清单（单独放一个非 *.test.mjs 文件，避免扫描时命中自己）。
// 这里只放"字符串模式"，不做任何网络/进程操作。

/** 写内存 / 注入 / 提权类 API —— 契约 §0.2 与 README 风险纪律 1：仓库任何文件都不得出现 */
export const WRITE_MEMORY_APIS = [
  'WriteProcessMemory',
  'NtWriteVirtualMemory',
  'ZwWriteVirtualMemory',
  'VirtualAllocEx',
  'VirtualProtectEx',
  'CreateRemoteThread',
  'NtCreateThreadEx',
  'RtlCreateUserThread',
  'QueueUserAPC',
  'SetWindowsHookEx',
  'NtMapViewOfSection',
  'PROCESS_VM_WRITE',
  'PROCESS_ALL_ACCESS',
  'PAGE_EXECUTE_READWRITE',
  'SeDebugPrivilege',
  'AdjustTokenPrivileges',
];

/** 允许的只读进程访问常量（采集器 M1 只能用它） */
export const READ_ONLY_PROCESS_APIS = ['PROCESS_VM_READ', 'PROCESS_QUERY_INFORMATION', 'OpenProcess'];

/** 上游数据源主机名 —— 测试套件与校验脚本都不得在离线场景下触发它们（契约 §0.3） */
export const UPSTREAM_HOSTS = [
  'api.warframe.com',
  'www.warframe.com',
  'api.warframestat.us',
  'api.warframe.market',
  'raw.githubusercontent.com',
  'api.github.com',
];

/** 联网调用特征 */
export const NETWORK_CALL_PATTERNS = [
  /fetch\s*\(/,
  /from\s+['"]node:https?['"]/,
  /require\s*\(\s*['"]node:https?['"]\s*\)/,
  /https?:\/\/(?!127\.0\.0\.1|localhost)/,
  /XMLHttpRequest/,
  /new\s+WebSocket\s*\(/,
];

/** 零依赖检查：import/require 的说明符必须以 . / node: 开头（契约 §0.1） */
export const IMPORT_SPECIFIER_PATTERNS = [
  /(?:^|\n)\s*import\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g,
  /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g,
  /(?:^|\n)\s*export\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g,
  /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/**
 * "唯一实现"检查（契约 §4）：shared/ 与 tests/ 之外不得重算等级公式。
 * 分两类：
 *   - MATH：真正的"重算"信号（自己开平方 / 自己算 cap² / 自己 floor(xp/k)），
 *     只有同文件里还出现 xp/affinity 字样才算命中（避免误伤图表里的 Math.sqrt）。
 *   - DEFINITION：自己**定义**公式函数（function/const/let/class + 公式名）。
 *     只看"定义"，不看属性访问（x.xpToMax）与注释 —— 断言别人的输出字段不是重算。
 */
export const FORMULA_MATH_PATTERNS = [
  /Math\.sqrt\s*\(/,
  /cap\s*\*\s*cap/,
  /cap\s*\*\*\s*2/,
  /Math\.floor\s*\(\s*\w*xp\w*\s*\/\s*\w+\s*\)/i,
];

export const FORMULA_DEFINITION_RE =
  /(?:function|const|let|var|class)\s+(?:xpForMax|xpForRank|rankOf|isMaxed|formaCount|xpToNextRank|xpToMax|masteryProgress|masteryXpFor|isqrt|kFor|capOf|describeItem)\b/;

export const XP_TOKEN_RE = /\bxp\b|XPInfo|affinity|亲和/i;

/** 合法引用公式实现的 import 特征 */
export const FORMULA_IMPORT_RE = /from\s+['"][^'"]*formulas(\.mjs)?['"]/;

/** 契约 §2 要求的路由与字面量已移到 helpers/routes.mjs（含宽容匹配） */
