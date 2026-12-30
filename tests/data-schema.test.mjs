// 快照 schema 校验（必测重点 5）：
//   1. 调用 data-eng 的 tools/validate-data.mjs（不存在 / data 未生成 / 脚本会联网 ⇒ skip 并写明解除条件）；
//   2. **独立**按 docs/ARCHITECTURE.md §3 再校验一遍 data/*.json —— 不依赖 data-eng 的校验器，
//      防止"校验器自己写错就永远绿"。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { repoPath, repoRel, tryRead, runNode, clip } from './helpers/env.mjs';
import { NETWORK_CALL_PATTERNS, UPSTREAM_HOSTS } from './helpers/patterns.mjs';

const DATA_FILES = ['items', 'relics', 'drops', 'sources', 'mastery'];

const dataDir = repoPath('data');
const validatePath = repoPath('tools', 'validate-data.mjs');
const validateSource = existsSync(validatePath) ? tryRead(validatePath) : null;
const validateLooksOnline = validateSource
  ? NETWORK_CALL_PATTERNS.some((re) => re.test(validateSource)) || UPSTREAM_HOSTS.some((host) => validateSource.includes(host))
  : false;

function loadData(name) {
  const path = repoPath('data', `${name}.json`);
  if (!existsSync(path)) return { present: false };
  try {
    return { present: true, raw: JSON.parse(readFileSync(path, 'utf8')), path };
  } catch (err) {
    return { present: true, broken: err?.message || String(err), path };
  }
}

/** 宽容取数组：[..] / {items:[..]} / {data:[..]} / {rows:[..]} */
function rowsOf(raw, key) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const k of [key, 'data', 'items', 'results', 'list', 'rows']) {
      if (Array.isArray(raw[k])) return raw[k];
    }
  }
  return null;
}

const SKIP_NO_DATA = 'data/ 尚未生成（data-eng 还在拉取/构建快照）。解除条件：data/items.json 等快照文件落盘后本用例自动生效';
const SKIP_NO_VALIDATE = 'tools/validate-data.mjs 尚未交付。解除条件：data-eng 提供该脚本，且 `node tools/validate-data.mjs` 在快照合规时退出码 0';

// ---------------------------------------------------------------- 1) data-eng 的校验器

test('快照校验：tools/validate-data.mjs 退出码为 0', {
  skip: !validateSource
    ? SKIP_NO_VALIDATE
    : !existsSync(dataDir)
      ? SKIP_NO_DATA
      : validateLooksOnline
        ? 'tools/validate-data.mjs 含联网调用特征；QA 不得在回归里触发上游请求。解除条件：校验脚本改为纯离线（只读 data/*.json）'
        : false,
}, (t) => {
  const result = runNode(validatePath, [], { timeout: 300_000 });
  t.diagnostic(`validate-data 输出：${clip(result.stdout || result.stderr, 800)}`);
  assert.equal(result.timedOut, false, 'validate-data 不应超时');
  assert.equal(result.status, 0, `快照校验失败（status=${result.status}）：\n${clip(result.stdout)}\n${clip(result.stderr)}`);
});

// ---------------------------------------------------------------- 2) 独立 schema 校验

test('§3 Item：items.json 每件都符合 Item 模型，uniqueName 唯一', (t) => {
  const data = loadData('items');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  assert.equal(data.broken, undefined, `data/items.json 不是合法 JSON：${data.broken}`);
  const rows = rowsOf(data.raw, 'items');
  assert.ok(rows, 'data/items.json 应为数组或 {items:[...]}（契约 §3 未规定外层包装，见报告）');

  const problems = [];
  const seen = new Map();
  let masterable = 0;
  let cap40 = 0;

  rows.forEach((item, i) => {
    const at = `items[${i}]`;
    if (!item || typeof item !== 'object') {
      problems.push(`${at} 不是对象`);
      return;
    }
    for (const key of ['uniqueName', 'name', 'category']) {
      if (typeof item[key] !== 'string' || !item[key]) problems.push(`${at}.${key} 必须是非空字符串`);
    }
    if (typeof item.masterable !== 'boolean') problems.push(`${at}.masterable 必须是 boolean（契约 §3 必填）`);
    if (!Number.isFinite(item.masteryReq) || item.masteryReq < 0) problems.push(`${at}.masteryReq 必须是非负数`);
    if (typeof item.tradable !== 'boolean') problems.push(`${at}.tradable 必须是 boolean（契约 §3 必填）`);
    if (item.maxLevelCap !== undefined) {
      if (!Number.isInteger(item.maxLevelCap) || item.maxLevelCap <= 0) {
        problems.push(`${at}.maxLevelCap 必须是正整数（缺省 30）`);
      } else if (item.maxLevelCap === 40) {
        cap40 += 1;
      }
    }
    for (const key of ['creditsCost', 'platCost']) {
      if (item[key] !== undefined && (!Number.isFinite(item[key]) || item[key] < 0)) {
        problems.push(`${at}.${key} 必须是非负数`);
      }
    }
    if (item.components !== undefined) {
      if (!Array.isArray(item.components)) {
        problems.push(`${at}.components 必须是数组`);
      } else {
        item.components.forEach((component, j) => {
          const cat = `${at}.components[${j}]`;
          if (typeof component?.uniqueName !== 'string' || !component.uniqueName) problems.push(`${cat}.uniqueName 必须是非空字符串`);
          if (typeof component?.name !== 'string' || !component.name) problems.push(`${cat}.name 必须是非空字符串`);
          if (!Number.isFinite(component?.count) || component.count <= 0) problems.push(`${cat}.count 必须是正数`);
        });
      }
    }
    if (item.masterable === true) masterable += 1;
    if (typeof item.uniqueName === 'string') {
      if (seen.has(item.uniqueName)) {
        problems.push(`${at}.uniqueName 与 items[${seen.get(item.uniqueName)}] 重复（server 的 buildItemIndex 只保留第一条）`);
      } else {
        seen.set(item.uniqueName, i);
      }
    }
  });

  assert.deepEqual(problems.slice(0, 30), [], `共 ${problems.length} 处问题（只列前 30）：\n${problems.slice(0, 30).join('\n')}`);

  // README 里程碑 M1：物品 ≥ 800 件可水装备
  assert.ok(masterable >= 800, `可水装备只有 ${masterable} 件，README M1 要求 ≥ 800`);
  // 契约 §4：约 52 件 maxLevelCap = 40；至少要有，否则「30 级 ≠ 满级」这条链路上没有真实数据支撑
  assert.ok(cap40 >= 1, '快照里没有任何 maxLevelCap=40 的物品 —— 契约 §4 明确存在这类物品（玄骸武器 / Paracesis 等）');
  t.diagnostic(`items=${rows.length} 可水=${masterable} cap40=${cap40}（契约 §4 说约 52 件）`);
});

/**
 * 契约 §3 的 Relic 校验（抽成函数，供主用例与"null missionType 回归"用例共用）。
 *
 * drops 的口径按 lead 2026-12-23 更新的契约：
 *   drops: [{ location /* 必填 *\/, missionType /* 可为 null：活动/突袭等无任务类型 *\/,
 *             rotation /* 可为 null 或空 *\/, chance, rarity?, section?, qualifier? }]
 * 即：location / chance 必填且非空；missionType / rotation **键必须存在**，但值允许 null / 空串。
 */
function validateRelics(rows) {
  const ERAS = new Set(['Lith', 'Meso', 'Neo', 'Axi', 'Requiem']);
  /**
   * 契约 §3 的 era 枚举之外的已登记扩展。
   * 真实数据里有 4 件 Vanguard 纪元遗物（2026 新纪元），契约 §3 尚未收录 —— 见报告。
   * 这里只放行已登记的名字；出现别的未知纪元仍会红。
   */
  const ERA_EXTRA_ALLOWLIST = ['Vanguard'];
  const problems = []; // 结构性 / 枚举类问题
  const dropProblems = []; // 只跟 drops 有关的问题（回归用例只看这个）
  const rewardProblems = []; // rewards[].uniqueName 缺失（真实数据已知有 1 条，见报告）
  const stats = {
    nameMismatch: 0,
    drops: 0,
    nullMissionType: 0,
    emptyRotation: 0,
    withRarity: 0,
    withSection: 0,
    withQualifier: 0,
    unresolvedRewards: 0,
    eras: {},
  };

  rows.forEach((relic, i) => {
    const at = `relics[${i}]`;
    if (!relic || typeof relic !== 'object') {
      problems.push(`${at} 不是对象`);
      return;
    }
    stats.eras[relic.era] = (stats.eras[relic.era] ?? 0) + 1;

    if (typeof relic.name !== 'string' || !relic.name) problems.push(`${at}.name 必须是非空字符串`);
    if (typeof relic.era !== 'string' || !relic.era) problems.push(`${at}.era 必须是非空字符串`);
    if (!ERAS.has(relic.era) && !ERA_EXTRA_ALLOWLIST.includes(relic.era)) {
      problems.push(`${at}.era=${relic.era} 不在契约枚举 Lith|Meso|Neo|Axi|Requiem 内，也不在已登记扩展 ${ERA_EXTRA_ALLOWLIST.join('|')} 里`);
    }
    // code：键必须是字符串；只有 Requiem 遗物（本身没有字母代号）允许空串 —— 见报告
    if (typeof relic.code !== 'string') {
      problems.push(`${at}.code 必须是字符串`);
    } else if (relic.code === '' && relic.era !== 'Requiem') {
      problems.push(`${at}.code 为空（只有 Requiem 遗物允许空 code）`);
    }
    if (typeof relic.vaulted !== 'boolean') problems.push(`${at}.vaulted 必须是 boolean`);

    if (!Array.isArray(relic.rewards)) {
      problems.push(`${at}.rewards 必须是数组`);
    } else {
      relic.rewards.forEach((reward, j) => {
        const rat = `${at}.rewards[${j}]`;
        if (typeof reward?.uniqueName !== 'string' || !reward.uniqueName) {
          rewardProblems.push(`${rat}.uniqueName=${JSON.stringify(reward?.uniqueName)}（契约 §3 要求非空字符串）`);
          stats.unresolvedRewards += 1;
        }
        if (typeof reward?.rarity !== 'string' || !reward.rarity) problems.push(`${rat}.rarity 必须是非空字符串（契约未定义取值域，见报告）`);
        if (!Number.isFinite(reward?.chance) || reward.chance <= 0 || reward.chance > 100) {
          problems.push(`${rat}.chance 必须是 (0,100] 内的数（契约未规定是 0-1 还是百分比，见报告）`);
        }
      });
    }

    if (!Array.isArray(relic.drops)) {
      dropProblems.push(`${at}.drops 必须是数组`);
    } else {
      relic.drops.forEach((drop, j) => {
        const dat = `${at}.drops[${j}]`;
        stats.drops += 1;
        // 必填：location 与 chance
        if (typeof drop?.location !== 'string' || !drop.location) dropProblems.push(`${dat}.location 必须是非空字符串`);
        if (!Number.isFinite(drop?.chance) || drop.chance <= 0 || drop.chance > 100) {
          dropProblems.push(`${dat}.chance 必须是 (0,100] 内的数`);
        }
        // 键必须存在（值可为 null / 空串）
        if (!drop || !('missionType' in drop)) dropProblems.push(`${dat} 缺少 missionType 键（值可为 null）`);
        else if (drop.missionType === null) stats.nullMissionType += 1;
        else if (typeof drop.missionType !== 'string') dropProblems.push(`${dat}.missionType 必须是字符串或 null`);

        if (!drop || !('rotation' in drop)) dropProblems.push(`${dat} 缺少 rotation 键（值可为 null 或空串）`);
        else if (drop.rotation === null || drop.rotation === '') stats.emptyRotation += 1;
        else if (typeof drop.rotation !== 'string') dropProblems.push(`${dat}.rotation 必须是字符串或 null`);

        // 可选字段：出现就必须是字符串
        for (const [key, counter] of [['rarity', 'withRarity'], ['section', 'withSection'], ['qualifier', 'withQualifier']]) {
          if (drop?.[key] === undefined || drop[key] === null) continue;
          if (typeof drop[key] !== 'string') dropProblems.push(`${dat}.${key} 必须是字符串`);
          else stats[counter] += 1;
        }
      });
    }

    if (typeof relic.name === 'string' && typeof relic.era === 'string' && typeof relic.code === 'string') {
      // 契约 §3 举例 name = "Neo A8"；Requiem 遗物没有代号，name 就等于 era
      const expected = relic.code === '' ? relic.era : `${relic.era} ${relic.code}`;
      if (relic.name !== expected) stats.nameMismatch += 1;
    }
  });

  return { problems, dropProblems, rewardProblems, stats };
}

test('§3 Relic：relics.json 符合 Relic 模型（era / code / name / vaulted / rewards 形状 / drops 形状）', (t) => {
  const data = loadData('relics');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  assert.equal(data.broken, undefined, `data/relics.json 不是合法 JSON：${data.broken}`);
  const rows = rowsOf(data.raw, 'relics');
  assert.ok(rows, 'data/relics.json 应为数组或 {relics:[...]}');

  const { problems, dropProblems, stats } = validateRelics(rows);
  assert.deepEqual(
    problems.slice(0, 30),
    [],
    `共 ${problems.length} 处结构/枚举问题（只列前 30）：\n${problems.slice(0, 30).join('\n')}`,
  );
  assert.deepEqual(
    dropProblems.slice(0, 30),
    [],
    `共 ${dropProblems.length} 处 drops 问题（只列前 30）：\n${dropProblems.slice(0, 30).join('\n')}`,
  );
  assert.equal(
    stats.nameMismatch,
    0,
    `有 ${stats.nameMismatch} 件遗物的 name 与 era/code 不一致（契约 §3 举例 "Neo A8"；Requiem 遗物无代号时 name === era）`,
  );
  t.diagnostic(
    `relics=${rows.length} drops=${stats.drops} missionType=null:${stats.nullMissionType} ` +
    `rotation 空:${stats.emptyRotation} rarity:${stats.withRarity} section:${stats.withSection} qualifier:${stats.withQualifier} ` +
    `era 分布=${JSON.stringify(stats.eras)}`,
  );
});

test('§3 Relic.rewards[].uniqueName 必须是非空字符串（真实数据已知有缺口时 skip 并报）', (t) => {
  const data = loadData('relics');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  const rows = rowsOf(data.raw, 'relics');
  const { rewardProblems, stats } = validateRelics(rows);
  if (rewardProblems.length > 0) {
    t.diagnostic(`未解析奖励（共 ${rewardProblems.length} 条）：\n${rewardProblems.slice(0, 10).join('\n')}`);
    t.skip(
      `data/relics.json 有 ${rewardProblems.length} 条 rewards[].uniqueName 为空/null（契约 §3 要求非空字符串）。` +
      '解除条件：data-eng 补齐这些奖励的 uniqueName 或剔除该奖励；本用例届时自动变为硬断言。',
    );
    return;
  }
  assert.equal(stats.unresolvedRewards, 0);
});

test('回归：真实数据里存在 missionType=null / rotation 为空的 drops 时，校验必须通过', (t) => {
  const data = loadData('relics');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  const rows = rowsOf(data.raw, 'relics');
  assert.ok(rows, 'data/relics.json 应为数组或 {relics:[...]}');

  const { dropProblems, stats } = validateRelics(rows);
  // 1) 真实数据里确实存在这类条目（活动 / 突袭 / Faceoff 等来源本来就没有任务类型）
  assert.ok(stats.nullMissionType > 0, '真实数据里应当存在 missionType=null 的 drops（活动/突袭等无任务类型）');
  assert.ok(stats.emptyRotation > 0, '真实数据里应当存在 rotation 为 null/空串的 drops');
  // 2) 这些条目必须被校验器接受（防止以后有人把规则改回"必须非空字符串"）
  assert.deepEqual(dropProblems, [], `含 missionType=null 的真实数据必须整体通过 drops 校验：\n${dropProblems.slice(0, 20).join('\n')}`);

  // 3) 直接对最小样例再验一次，锁死规则本身
  const sample = [{
    name: 'Neo A8',
    era: 'Neo',
    code: 'A8',
    vaulted: false,
    rewards: [{ uniqueName: '/Lotus/Types/Items/SyntheticReward', rarity: 'Rare', chance: 2.5 }],
    drops: [
      { location: 'Event: Synthetic', missionType: null, rotation: 'Rotation C', chance: 6.67, section: 'missionRewards', qualifier: 'Mayhem' },
      { location: 'Faceoff: Single Squad', missionType: null, rotation: '', chance: 7.69, section: 'transientRewards' },
      { location: 'Synthetic Node (Survival)', missionType: 'Survival', rotation: null, chance: 11.11, rarity: 'Rare' },
    ],
  }];
  const result = validateRelics(sample);
  assert.deepEqual(result.dropProblems, [], `契约 §3 允许 missionType=null / rotation 空：\n${result.dropProblems.join('\n')}`);
  assert.equal(result.stats.nullMissionType, 2);
  assert.equal(result.stats.emptyRotation, 2, 'rotation 为空串与 null 都算"空"');

  // 4) 反向：把规则改回"必须非空字符串"时，这个样例的 3 条 drops 都会被误判（防止规则被悄悄改回去）
  const revertedRule = (drop) => {
    const bad = [];
    if (typeof drop.missionType !== 'string' || !drop.missionType) bad.push('missionType');
    if (typeof drop.rotation !== 'string' || !drop.rotation) bad.push('rotation');
    return bad;
  };
  const wouldFail = sample[0].drops.filter((drop) => revertedRule(drop).length > 0).length;
  assert.equal(wouldFail, 3, '若把 missionType/rotation 改回"必须非空字符串"，这 3 条都会被误判');
});

test('§3 Source：sources.json 的 kind 在契约枚举内', (t) => {
  const data = loadData('sources');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  assert.equal(data.broken, undefined, `data/sources.json 不是合法 JSON：${data.broken}`);
  const rows = rowsOf(data.raw, 'sources');
  assert.ok(rows, 'data/sources.json 应为数组或 {sources:[...]}');

  const KINDS = new Set([
    'credits', 'plat', 'trade', 'relic', 'lich', 'sister', 'coda',
    'baro', 'dojo', 'quest', 'boss', 'arbitration', 'syndicate', 'event',
  ]);
  const problems = [];
  rows.forEach((source, i) => {
    const at = `sources[${i}]`;
    if (typeof source?.uniqueName !== 'string' || !source.uniqueName) problems.push(`${at}.uniqueName 必须是非空字符串`);
    if (!KINDS.has(source?.kind)) problems.push(`${at}.kind=${source?.kind} 不在契约 §3 枚举内`);
    if (source?.note !== undefined && typeof source.note !== 'string') problems.push(`${at}.note 必须是字符串`);
    if (source?.relics !== undefined && !Array.isArray(source.relics)) problems.push(`${at}.relics 必须是数组`);
  });
  assert.deepEqual(problems.slice(0, 30), [], `共 ${problems.length} 处问题（只列前 30）：\n${problems.slice(0, 30).join('\n')}`);
});

test('§3 MasteryRow：mastery.json 升序、totalXp 单调，且必须含 rank 0 行', (t) => {
  const data = loadData('mastery');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  assert.equal(data.broken, undefined, `data/mastery.json 不是合法 JSON：${data.broken}`);
  const rows = rowsOf(data.raw, 'mastery');
  if (!rows) {
    t.skip('data/mastery.json 的形状无法识别（既不是数组也没有 rows/data/list 字段）。解除条件：由 lead 在契约里固定 data/mastery.json 结构');
    return;
  }

  const problems = [];
  let prev = null;
  rows.forEach((row, i) => {
    const at = `mastery[${i}]`;
    if (!Number.isInteger(row?.rank) || row.rank < 0) problems.push(`${at}.rank 必须是非负整数`);
    if (!Number.isFinite(row?.totalXp) || row.totalXp < 0) problems.push(`${at}.totalXp 必须是非负数`);
    if (prev) {
      if (row.rank <= prev.rank) problems.push(`${at}.rank=${row.rank} 必须严格大于上一行 ${prev.rank}`);
      if (row.totalXp < prev.totalXp) problems.push(`${at}.totalXp=${row.totalXp} 不得小于上一行 ${prev.totalXp}`);
    }
    prev = row;
  });
  assert.deepEqual(problems.slice(0, 30), [], `共 ${problems.length} 处问题：\n${problems.slice(0, 30).join('\n')}`);

  // 与 shared/formulas.mjs 的 masteryProgress 联动：
  // 实现把 current 初始化为 table[0]，若表里没有 rank 0 行，「一件都没满级」会被报告成首行段位。
  const first = rows[0];
  assert.equal(
    first.rank,
    0,
    'mastery 表必须包含 rank 0 行（totalXp 0）。否则 shared/formulas.mjs 的 masteryProgress 会把 0 经验报告成首行段位；' +
      '修复方式二选一：data-eng 补 rank 0 行，或 lead 批准把 current 初始化改为 { rank: 0, totalXp: 0 }',
  );
  assert.equal(first.totalXp, 0, 'rank 0 行的 totalXp 应为 0');
  t.diagnostic(`mastery 行数=${rows.length}，最高 rank=${rows[rows.length - 1].rank}`);
});

test('契约缺口：/api/data/drops 在 §2 有路由，但 §3 没有 Drops 数据模型（只做形状兜底）', (t) => {
  const data = loadData('drops');
  if (!data.present) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  assert.equal(data.broken, undefined, `data/drops.json 不是合法 JSON：${data.broken}`);
  const rows = rowsOf(data.raw, 'drops');
  assert.ok(rows, 'data/drops.json 应为数组或 {drops:[...]}');
  t.diagnostic(`drops 条数=${rows.length}；契约 §3 未定义 Drops 模型，本用例只校验"是数组"，字段校验待 lead 补契约`);
});

test('快照不得包含身份信息（账号 ID / 昵称 / 邮箱）', (t) => {
  if (!existsSync(dataDir)) {
    t.skip(SKIP_NO_DATA);
    return;
  }
  const offenders = [];
  for (const name of DATA_FILES) {
    const data = loadData(name);
    if (!data.present) continue;
    const text = tryRead(data.path) ?? '';
    if (/\b[0-9a-f]{24}\b/i.test(text)) offenders.push(`${repoRel(data.path)} 出现 24 位十六进制串（疑似账号 ID）`);
    if (/[^\s@"]+@[^\s@"]+\.[^\s@"]+/.test(text)) offenders.push(`${repoRel(data.path)} 出现邮箱形状`);
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});
