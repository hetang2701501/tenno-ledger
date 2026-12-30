// 契约 §2 的路由清单 + 宽容匹配（文档与 server 源码的写法不同：文档用花括号合并，源码用前缀分支）。

export const CONTRACT_ROUTES = [
  '/api/health',
  '/api/profile',
  '/api/data/{items,relics,drops,sources,mastery,nodes,manifest}',
  '/api/fissures',
  '/api/market/price',
  '/api/eelog/summary',
  '/api/inventory',
  '/api/settings',
  '/api/routes',
  '/shared/*',
];

/** server 源码里必须出现的字面量 */
export const CONTRACT_LITERALS = ['MEMORY_READER_DISABLED', 'stale', 'PROFILE_NOT_FETCHED'];

/**
 * 文本里是否"能路由到"这条契约路由。
 * - `/api/data/{a,b,c}`：要求前缀出现，且每个名字在文本里作为独立词出现
 * - `/shared/*`：只要求前缀 `/shared/` 出现
 * - 其它：要求完整路径字面量出现
 */
export function routePresent(text, route) {
  const brace = /^(.*)\{([^{}]+)\}(.*)$/.exec(route);
  if (brace) {
    const [, prefix, names] = brace;
    if (!text.includes(prefix)) return false;
    return names.split(',').every((name) => new RegExp(`\\b${name.trim()}\\b`).test(text));
  }
  if (route.endsWith('/*')) return text.includes(route.slice(0, -1));
  return text.includes(route);
}

/** 文本里缺失的契约路由 */
export function missingRoutes(text, routes = CONTRACT_ROUTES) {
  return routes.filter((route) => !routePresent(text, route));
}
