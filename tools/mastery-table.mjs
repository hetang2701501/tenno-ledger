// 段位（Mastery Rank）总经验阈值表。
//
// 出处（npm 源与官方公开导出里都没有这张表，官方 droptables 也不含）：
//   https://warframe.fandom.com/wiki/Mastery_Rank （2026-07 抓取的表格）
//   交叉核对：https://namu.wiki/w/Warframe/마스터리_랭크 （2026-11）
//   交叉核对：https://wikiwiki.jp/warframe/マスタリーランク （2026-10）
// 规则（与上述三处一致）：
//   rank 0..30 ：累计经验 = 2500 × rank²            （例：MR10 = 250,000，MR30 = 2,250,000）
//   传奇段位 LRn：累计经验 = 2,250,000 + 147,500 × n （LR1 = 2,397,500）
//   当前上限 LR6（wiki Mastery Rank Checklist，2026-11）。
//
// 校验方式（tools/validate-data.mjs 会复算）：
//   1) 逐行复算上面两条公式；
//   2) 单调递增、rank 0 为 0；
//   3) 真机校验（需要账号，lead/qa 用真实 profile 做）：profile 的 PlayerLevel 应等于
//      masteryProgress(maxedItems, table).rank —— 若不等，说明「满级贡献 6·K」或本表需要修正。
//
// 注意：段位经验不只来自装备满级，还来自星图节点（ExportRegions.masteryExp）、
// 枢纽（Junction）、内融等。shared/formulas.mjs 的 masteryProgress 目前只累加满级装备，
// 因此算出的 rank 会偏低 —— 这是契约层面的已知缺口，已在报告里提出。

export const MASTERY_SOURCE = {
  primary: 'https://warframe.fandom.com/wiki/Mastery_Rank',
  crossCheck: [
    'https://namu.wiki/w/Warframe/%EB%A7%88%EC%8A%A4%ED%84%B0%EB%A6%AC%20%EB%9E%AD%ED%81%AC',
    'https://wikiwiki.jp/warframe/%E3%83%9E%E3%82%B9%E3%82%BF%E3%83%AA%E3%83%BC%E3%83%A9%E3%83%B3%E3%82%AF',
  ],
  formula: 'totalXp(rank<=30) = 2500 * rank^2 ; totalXp(legendary n) = 2250000 + 147500 * n',
  maxRank: 36, // 30 + LR6
  verified: 'manual-cross-check-2026-12',
};

/** 段位名（英文），来自 DE 语言包 Challenge_PlayerRank*_Name */
export const RANK_NAMES = [
  'Unranked', 'Initiate', 'Silver Initiate', 'Gold Initiate', 'Novice', 'Silver Novice',
  'Gold Novice', 'Disciple', 'Silver Disciple', 'Gold Disciple', 'Seeker', 'Silver Seeker',
  'Gold Seeker', 'Hunter', 'Silver Hunter', 'Gold Hunter', 'Eagle', 'Silver Eagle',
  'Gold Eagle', 'Tiger', 'Silver Tiger', 'Gold Tiger', 'Dragon', 'Silver Dragon',
  'Gold Dragon', 'Sage', 'Silver Sage', 'Gold Sage', 'Master', 'Middle Master', 'True Master',
];

export const LEGENDARY_MAX = 6;

export function totalXpForRank(rank) {
  if (rank <= 30) return 2500 * rank * rank;
  return 2250000 + 147500 * (rank - 30);
}

/**
 * @param {Record<string,string>} [zhDict] DE 中文语言包（用于段位中文名）
 * @returns {Array<{rank:number,totalXp:number,name:string,nameZh?:string,legendary?:number}>}
 */
export function buildMasteryRows(zhDict = null) {
  const rows = [];
  for (let rank = 0; rank <= 30; rank += 1) {
    const row = { rank, totalXp: totalXpForRank(rank), name: RANK_NAMES[rank] ?? `Rank ${rank}` };
    const zh = zhDict?.[`/Lotus/Language/Challenges/Challenge_PlayerRank${rank}_Name`];
    if (zh) row.nameZh = zh;
    rows.push(row);
  }
  for (let l = 1; l <= LEGENDARY_MAX; l += 1) {
    const rank = 30 + l;
    rows.push({
      rank,
      totalXp: totalXpForRank(rank),
      name: `Legendary ${l}`,
      legendary: l,
    });
  }
  return rows;
}
