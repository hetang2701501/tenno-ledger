// 生成 web/mock/profile.json（ProfileView，形状严格按 docs/ARCHITECTURE.md §3）。
// 用法：node web/mock/build-mock-profile.mjs
// 等级/经验/段位一律走 shared/formulas.mjs（唯一实现），这里只负责"喂种子数据 + 落盘"。
// 注意：mock 是**合成示例数据**，物品名/段位表/遗物表仅供离线评审，不代表真实快照。

import { readFile, writeFile } from 'node:fs/promises';
import { describeItem, masteryProgress } from '../../shared/formulas.mjs';

const items = JSON.parse(await readFile(new URL('./items.json', import.meta.url), 'utf8'));
const masteryTable = JSON.parse(await readFile(new URL('./mastery.json', import.meta.url), 'utf8'));
const byName = new Map(items.map((it) => [it.uniqueName, it]));

/** 账号里"有经验记录"的装备：uniqueName → 累计亲和 */
const XP = {
  // —— 已满级（19 件）——
  '/Lotus/Powersuits/Excalibur/Excalibur': 900000,
  '/Lotus/Powersuits/Excalibur/ExcaliburUmbra': 900000,
  '/Lotus/Powersuits/Volt/Volt': 900000,
  '/Lotus/Powersuits/Rhino/Rhino': 900000,
  '/Lotus/Powersuits/Saryn/SarynPrime': 900000,
  '/Lotus/Weapons/Tenno/Rifle/Braton': 450000,
  '/Lotus/Weapons/Tenno/Rifle/Karak': 450000,
  '/Lotus/Weapons/Tenno/Rifle/BratonPrime': 700000, // 超过满级值 ⇒ 推断 Forma 过
  '/Lotus/Weapons/Tenno/Rifle/SomaPrime': 450000,
  '/Lotus/Weapons/Tenno/Rifle/IgnisWraith': 450000,
  '/Lotus/Weapons/Tenno/Rifle/Tigris': 450000,
  '/Lotus/Weapons/Tenno/Pistol/Lato': 450000,
  '/Lotus/Weapons/Tenno/Pistol/LatoVandal': 450000,
  '/Lotus/Weapons/Tenno/Melee/Skana': 450000,
  '/Lotus/Weapons/Tenno/Melee/Amphis': 450000,
  '/Lotus/Weapons/Tenno/Melee/Paracesis': 800000, // 40 级上限
  '/Lotus/Types/Sentinels/Sentinel/Carrier': 900000,
  '/Lotus/Types/Pets/Kubrow/Kubrow': 900000,
  '/Lotus/Weapons/Archwing/ArchGun/Imperator': 450000,
  // —— 未满级（15 件）——
  '/Lotus/Powersuits/Ash/AshPrime': 120000,
  '/Lotus/Powersuits/Wisp/WispPrime': 640000,
  '/Lotus/Powersuits/Frost/FrostPrime': 30000,
  '/Lotus/Powersuits/Nova/NovaPrime': 0,
  '/Lotus/Weapons/Tenno/Rifle/KuvaBramma': 500000, // 40 级上限
  '/Lotus/Weapons/Tenno/Rifle/BratonVandal': 449000,
  '/Lotus/Weapons/Tenno/Rifle/PrismaGrakata': 445000,
  '/Lotus/Weapons/Tenno/Rifle/VaykorHek': 0,
  '/Lotus/Weapons/Tenno/Pistol/MaraDetron': 1000,
  '/Lotus/Weapons/Tenno/Pistol/TenetCycron': 200000, // 40 级上限
  '/Lotus/Weapons/Tenno/Melee/VenkaPrime': 200000,
  '/Lotus/Types/Sentinels/SentinelWeapons/Sweeper': 100000,
  '/Lotus/Types/Pets/Kavat/SmeetaKavat': 500000,
  '/Lotus/Powersuits/Archwing/Itzal': 450000,
  '/Lotus/Weapons/Archwing/ArchMelee/Veritux': 250000,
};

/** 主力槽：equipTime 最高者（守护武器必须排除在外，见 formulas.isSentinelWeapon） */
const MAINS = {
  warframe: { uniqueName: '/Lotus/Powersuits/Saryn/SarynPrime', equipTime: 7_200_000 },
  primary: { uniqueName: '/Lotus/Weapons/Tenno/Rifle/SomaPrime', equipTime: 3_600_000 },
  secondary: { uniqueName: '/Lotus/Weapons/Tenno/Pistol/LatoVandal', equipTime: 1_800_000 },
  melee: { uniqueName: '/Lotus/Weapons/Tenno/Melee/Paracesis', equipTime: 2_400_000 },
};

const xpInfo = Object.entries(XP).map(([uniqueName, xp]) => ({ uniqueName, xp }));

const itemViews = [];
for (const [uniqueName, xp] of Object.entries(XP)) {
  const it = byName.get(uniqueName);
  if (!it) throw new Error(`mock profile 引用了索引里不存在的物品：${uniqueName}`);
  const d = describeItem(it, xp);
  itemViews.push({
    uniqueName,
    name: it.name,
    category: it.category,
    xp,
    rank: d.rank,
    cap: d.cap,
    maxed: d.maxed,
    xpToMax: d.xpToMax,
    xpToNextRank: d.xpToNextRank,
    formaHint: d.forma,
  });
}

const maxed = itemViews.filter((v) => v.maxed).map((v) => byName.get(v.uniqueName));
const progress = masteryProgress(maxed, masteryTable);
const DECLARED_RANK = 8;
if (progress.rank !== DECLARED_RANK) {
  throw new Error(`mock 段位不自洽：公式算出 ${progress.rank}，声明 ${DECLARED_RANK}`);
}

const profile = {
  displayName: 'TennoDemo',
  masteryRank: DECLARED_RANK,
  fetchedAt: '2026-12-23T06:00:00.000Z',
  stale: false,
  xpInfo,
  items: itemViews,
  mains: Object.fromEntries(
    Object.entries(MAINS).map(([slot, m]) => {
      const it = byName.get(m.uniqueName);
      const d = describeItem(it, XP[m.uniqueName]);
      return [slot, {
        uniqueName: m.uniqueName,
        name: it.name,
        category: it.category,
        xp: XP[m.uniqueName],
        rank: d.rank,
        cap: d.cap,
        maxed: d.maxed,
        xpToMax: d.xpToMax,
        xpToNextRank: d.xpToNextRank,
        formaHint: d.forma,
        equipTime: m.equipTime,
      }];
    }),
  ),
  totals: {
    totalXp: itemViews.reduce((s, v) => s + v.xp, 0),
    maxedCount: itemViews.filter((v) => v.maxed).length,
    unmasteredOwnedCount: itemViews.filter((v) => !v.maxed).length,
  },
};

await writeFile(new URL('./profile.json', import.meta.url), JSON.stringify(profile, null, 2) + '\n', 'utf8');
console.log(
  `profile.json 已生成：拥有 ${itemViews.length} 件 / 满级 ${profile.totals.maxedCount} 件 / ` +
  `公式段位 MR${progress.rank}（距 MR${progress.nextRank} 还差 ${progress.xpToNextRank}）`,
);
