// 深遍历小工具：给"脱敏 / 身份字段泄露"类断言用。
// 不用 JSON.stringify + includes，避免 "1234" 命中 "12345" 这类误报。

/** 深度收集所有原始值与所有键名 */
export function collectPrimitives(node, values = [], keys = []) {
  if (node === null || typeof node !== 'object') {
    values.push(node);
    return { values, keys };
  }
  if (Array.isArray(node)) {
    for (const child of node) collectPrimitives(child, values, keys);
    return { values, keys };
  }
  for (const [key, child] of Object.entries(node)) {
    keys.push(key);
    collectPrimitives(child, values, keys);
  }
  return { values, keys };
}

const DEFAULT_IDENTITY_KEY_RE =
  /account_?id|player_?id|user_?id|profile_?id|nick_?name|in-?game_?name|ingamename|steam_?id|e-?mail|plat_?balance|platinum_?balance|password|secret|token/i;

/**
 * 找出"身份信息泄露"：值命中 forbiddenValues，或键名命中 identityKeyRe。
 * @returns {string[]} 泄露点描述；空数组表示干净
 */
export function identityLeaks(node, { forbiddenValues = [], keyRe = DEFAULT_IDENTITY_KEY_RE } = {}) {
  const { values, keys } = collectPrimitives(node);
  const leaks = [];
  for (const value of forbiddenValues) {
    if (value === null || value === undefined || value === '') continue;
    if (values.includes(value)) leaks.push(`值 ${String(value)}`);
  }
  for (const key of new Set(keys)) {
    if (keyRe.test(key)) leaks.push(`键 ${key}`);
  }
  return leaks;
}
