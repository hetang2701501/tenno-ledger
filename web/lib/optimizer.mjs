const values = [15, 25, 45, 65, 100];

// 按报价的十进制表示统一精度，避免 0.1 + 0.2 与 0.3 的误差改变排序。
function decimal(ask) {
  const [mantissa, exponent = '0'] = String(ask).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { units: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
}

// 同面值选 k 件必取最便宜的 k 件。前缀成本为凸序列，因此同一余数下，
// 总额递增时最优前驱不会左移。按中点分治，避免逐件背包的二次开销。
function combine(previous, step, prefix) {
  const next = Array(previous.length);
  const taken = new Uint16Array(previous.length);
  const capacity = prefix.length - 1;
  function solve(base, lo, hi, left, right) {
    if (lo > hi) return;
    const mid = (lo + hi) >> 1;
    const index = base + mid * step;
    let best = Math.max(left, mid - capacity);
    for (let j = best; j <= Math.min(mid, right); j++) {
      const prior = previous[base + j * step];
      if (prior === undefined) continue;
      const score = prior + prefix[mid - j];
      if (next[index] === undefined || score < next[index]) {
        next[index] = score;
        best = j;
      }
    }
    taken[index] = mid - best;
    solve(base, lo, mid - 1, left, best);
    solve(base, mid + 1, hi, best, right);
  }
  for (let base = 0; base < step; base++) {
    const end = Math.floor((previous.length - 1 - base) / step);
    solve(base, 0, end, 0, end);
  }
  return { next, taken };
}

export function optimize(rows, target) {
  const empty = { ok: false, reason: 'invalid-target', total: 0, cost: 0, shortfall: 0, picks: [] };
  if (!Number.isSafeInteger(target) || target < 0) return empty;
  if (target > 50000) return { ...empty, reason: 'target-too-large' };
  if (!target) return { ...empty, ok: true, reason: '' };

  const groups = new Map(values.map(d => [d, []]));
  const seen = new Set();
  let places = 0, available = 0;
  for (const row of rows) {
    if (row?.action !== 'ducats') continue;
    const { key, name, d, extra, ask } = row;
    if (!groups.has(d) || !Number.isSafeInteger(extra) || extra <= 0 ||
        !Number.isFinite(ask) || ask <= 0 || key == null || key === '' || seen.has(key)) continue;
    seen.add(key);
    const price = decimal(ask);
    places = Math.max(places, price.places);
    groups.get(d).push({ key, name, d, extra, ask, ...price });
    available = Math.min(target, available + extra * d);
  }

  // 所有价格为正，达到目标后溢出若 ≥100，去掉任一件都会更好。
  // 以 5 为单位；把件数编码到成本的低位，仅在同总额、同成本时起作用。
  const goal = Math.ceil(target / 5), limit = goal + 19;
  const weight = BigInt(limit + 1);
  let scores = Array(limit + 1);
  scores[0] = 0n;
  const stages = [];
  for (const [d, items] of groups) {
    if (!items.length) continue;
    const step = d / 5, cap = Math.floor(limit / step);
    items.sort((a, b) => a.ask - b.ask);
    const prefix = [0n];
    for (const item of items) {
      if (prefix.length > cap) break;
      const price = item.units * 10n ** BigInt(places - item.places) * weight + 1n;
      const count = Math.min(item.extra, cap + 1 - prefix.length);
      for (let i = 0; i < count; i++) prefix.push(prefix.at(-1) + price);
    }
    const { next, taken } = combine(scores, step, prefix);
    stages.push({ step, items, taken });
    scores = next;
  }

  const ok = available >= target;
  let index = ok ? undefined : available / 5;
  // 从小到大扫描，成本相同则保留溢出较少的方案。
  for (let i = goal; i <= limit; i++) {
    if (scores[i] === undefined) continue;
    if (index === undefined || scores[i] / weight < scores[index] / weight) index = i;
  }
  const total = index * 5;
  const cost = Number(`${scores[index] / weight}e-${places}`);
  const picks = [];
  for (const { step, items, taken } of stages.reverse()) {
    let remaining = taken[index];
    index -= remaining * step;
    for (const { key, name, d, extra, ask } of items) {
      if (!remaining) break;
      const count = Math.min(remaining, extra);
      picks.push({ key, name, count, d, ask });
      remaining -= count;
    }
  }
  return { ok, reason: ok ? '' : 'insufficient', total, cost, shortfall: Math.max(0, target - total), picks };
}
