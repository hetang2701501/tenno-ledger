// 获取途径（Source.kind）分类规则。全部是「可复跑的规则」，没有硬编码的物品清单，
// 唯一的人工补充入口是 OVERRIDES（目前为空，原因见文件末尾注释）。
//
// kind 词表来自 docs/ARCHITECTURE.md §3：
//   credits | plat | trade | relic | lich | sister | coda | baro | dojo | quest | boss | arbitration | syndicate | event

export const KINDS = [
  'credits', 'plat', 'trade', 'relic', 'lich', 'sister', 'coda',
  'baro', 'dojo', 'quest', 'boss', 'arbitration', 'syndicate', 'event',
];

/**
 * 主 kind 的优先级（越靠前越「容易拿到」）。
 * UI 的分组口径：credits → 现金可买；plat/trade → 只能交易或白金；其余 → 只能打。
 */
export const KIND_PRIORITY = [
  'credits', 'plat', 'trade', 'relic', 'syndicate', 'dojo', 'event',
  'arbitration', 'boss', 'quest', 'baro', 'lich', 'sister', 'coda',
];

export function primaryKind(kindSet) {
  for (const k of KIND_PRIORITY) if (kindSet.has(k)) return k;
  return null;
}

/** 名字/uniqueName 规则：玄骸 / 姊妹 / Coda */
export function nameKinds(item) {
  const out = [];
  const name = String(item.name ?? '');
  const un = String(item.uniqueName ?? '');
  if (/^Kuva\s/i.test(name) || /KuvaLich/i.test(un)) {
    out.push({ kind: 'lich', note: '玄骸（Kuva Lich）武器' });
  }
  if (/^Tenet\s/i.test(name)) {
    out.push({ kind: 'sister', note: '姊妹（Tenet）武器' });
  }
  if (/^Coda\s/i.test(name)) {
    out.push({ kind: 'coda', note: 'Coda（1999 感染者玄骸）武器' });
  }
  return out;
}

/** 掉落表分节 → kind */
const SECTION_KIND = {
  transientRewards: { kind: 'event', note: '动态地点奖励' },
  sortieRewards: { kind: 'event', note: '突击奖励' },
  cetusRewards: { kind: 'syndicate', note: '希图斯悬赏' },
  solarisRewards: { kind: 'syndicate', note: '奥布山谷悬赏' },
  deimosRewards: { kind: 'syndicate', note: '魔胎之境悬赏' },
  zarimanRewards: { kind: 'syndicate', note: '扎里曼悬赏' },
  entratiLabRewards: { kind: 'syndicate', note: '阿尔布雷希特实验室悬赏' },
  hexRewards: { kind: 'syndicate', note: '1999 六人组悬赏' },
  tauRewards: { kind: 'syndicate', note: 'Tau Fornax 悬赏' },
  blueprintByAvatar: { kind: 'boss', note: '敌人/Boss 掉落' },
  blueprintByDrop: { kind: 'boss', note: '敌人/Boss 掉落' },
  additionalItemByAvatar: { kind: 'boss', note: '敌人/Boss 额外掉落' },
  relicByAvatar: { kind: 'boss', note: '敌人/Boss 遗物掉落' },
};

const EVENT_SOURCE_RE = /plague star|fomorian|razorback|murmur|invasion|nokko|critter liberation|corporate restructuring|event/i;

/**
 * 一条掉落记录 → kind。
 * missionRewards / keyRewards 里的装备部件极少，且「普通任务奖励」在契约词表里没有对应项
 * （既不是 boss 也不是 event），这里如实返回 null（不猜），覆盖率在 manifest 里统计。
 */
export function dropKindFor(entry) {
  const src = String(entry.source ?? '');
  if (/arbitration/i.test(src)) return { kind: 'arbitration', note: `仲裁：${src}` };
  if (EVENT_SOURCE_RE.test(src)) return { kind: 'event', note: `活动：${src}` };
  const mapped = SECTION_KIND[entry.section];
  if (mapped) return { kind: mapped.kind, note: `${mapped.note}：${src}` };
  return null;
}

/** 商人清单（ExportVendors 的 key）→ kind */
const VENDOR_RULES = [
  { re: /PerrinSequence|Ironwake|Melica|Hunhow/i, kind: 'syndicate', note: '集团武器商店' },
  { re: /TeshinHardMode/i, kind: 'event', note: '钢铁之路（Teshin）商店' },
  { re: /\/Events\//i, kind: 'event', note: '活动商店' },
  { re: /FocusSchools/i, kind: 'syndicate', note: '专精学派商店' },
];
/** 其余都是各星球的声望/派系商人（扎里曼、1999、杜维里、虚空、卡ahl 等），归入 syndicate 并在 note 里写明 */
export const VENDOR_DEFAULT = { kind: 'syndicate', note: '派系/声望商人' };

export function vendorKindFor(manifestKey) {
  for (const rule of VENDOR_RULES) {
    if (rule.re.test(manifestKey)) return { kind: rule.kind, note: rule.note };
  }
  return { ...VENDOR_DEFAULT, note: `${VENDOR_DEFAULT.note}：${manifestKey.split('/').pop()}` };
}

/**
 * 人工补充来源（可复跑）。
 * 格式：{ uniqueName?, name?, kind, note, why }
 *  - uniqueName 精确匹配优先；否则用 name 精确匹配。
 *
 * 目前为空：baro（虚空商人）与 quest（任务奖励）在当前可达的数据源里都没有静态清单
 *   - 虚空商人的货架是运行时轮换的（worldState.voidTraders），静态数据里没有；
 *   - 任务奖励不在官方 droptables 里，DE 公开导出也没有 quest→reward 映射。
 * 需要补的时候在这里加条目，fetch-data.mjs 会自动合并并写进 manifest 的 overrideCount。
 */
export const OVERRIDES = [];

export function applyOverrides(item, kinds, notes) {
  for (const o of OVERRIDES) {
    const hit = (o.uniqueName && o.uniqueName === item.uniqueName)
      || (!o.uniqueName && o.name && o.name === item.name);
    if (!hit) continue;
    kinds.add(o.kind);
    notes.push(`${o.kind}：${o.note ?? o.why ?? '人工补充'}`);
  }
}
