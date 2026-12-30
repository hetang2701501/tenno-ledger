// 数据源与规则的集中配置。改这里即可复跑，不改契约文件。
// 版本默认钉死（幂等、可复现）；`node tools/fetch-data.mjs --latest` 才重新解析最新版。

export const PINNED_VERSIONS = {
  items: { pkg: '@wfcd/items', version: '1.1276.74' },
  pep: { pkg: 'warframe-public-export-plus', version: '0.6.15' },
};

/** 官方掉落表：静态 HTML（会 302 到 CDN），一次请求拿全量 */
export const DROPTABLES_URL = 'https://www.warframe.com/droptables';

/** @wfcd/items 里我们要解出的文件（相对包根） */
export const ITEMS_FILES = [
  // 装备（全部进入 items.json）
  'package/data/json/Warframes.json',
  'package/data/json/Primary.json',
  'package/data/json/Secondary.json',
  'package/data/json/Melee.json',
  'package/data/json/Arch-Gun.json',
  'package/data/json/Arch-Melee.json',
  'package/data/json/Archwing.json',
  'package/data/json/Sentinels.json',
  'package/data/json/SentinelWeapons.json',
  'package/data/json/Pets.json',
  'package/data/json/Railjack.json',
  // 按需引用进入 items.json
  'package/data/json/Components.json',
  'package/data/json/Misc.json',
  // 仅用于「名字 ↔ uniqueName」索引
  'package/data/json/Resources.json',
  'package/data/json/Mods.json',
  'package/data/json/Arcanes.json',
  'package/data/json/Gear.json',
  'package/data/json/Relics.json',
  'package/data/json/Sigils.json',
  'package/data/json/Glyphs.json',
  'package/data/json/Fish.json',
  'package/data/json/Enemy.json',
  'package/data/json/Honoria.json',
  'package/data/json/Quests.json',
  'package/data/json/Node.json',
  'package/data/json/Skins.json',
  // 中文名
  'package/data/json/i18n/zh.json',
];

/** warframe-public-export-plus 里我们要解出的文件 */
export const PEP_FILES = [
  'package/ExportRelics.json',
  'package/ExportRewards.json',
  'package/ExportRecipes.json',
  'package/ExportRegions.json',
  'package/ExportWarframes.json',
  'package/ExportWeapons.json',
  'package/ExportSentinels.json',
  'package/ExportVendors.json',
  'package/ExportDojoRecipes.json',
  'package/ExportMissionTypes.json',
  'package/ExportSystems.json',
  'package/dict.en.json',
  'package/dict.zh.json',
];

/** 这些分类的条目全量进入 items.json */
export const CORE_CATEGORIES = [
  'Warframes', 'Primary', 'Secondary', 'Melee', 'Arch-Gun', 'Arch-Melee',
  'Archwing', 'Sentinels', 'SentinelWeapons', 'Pets', 'Railjack',
];

/** 这些分类只有「被引用 / 可水」时才进入 items.json */
export const REFERENCED_CATEGORIES = ['Components', 'Misc'];

/**
 * category 归一：契约 §4 与 shared/formulas.mjs 用单数（Warframe/Archwing/Sentinel/Pets），
 * 而 @wfcd/items 用复数（Warframes/Sentinels）。这里统一成公式认得的词表，
 * 原始值保留在 sourceCategory 里。
 */
export const CATEGORY_MAP = {
  Warframes: 'Warframe',
  Archwing: 'Archwing',
  Sentinels: 'Sentinel',
  Pets: 'Pets',
  SentinelWeapons: 'SentinelWeapon',
  Primary: 'Primary',
  Secondary: 'Secondary',
  Melee: 'Melee',
  'Arch-Gun': 'Arch-Gun',
  'Arch-Melee': 'Arch-Melee',
  Railjack: 'Railjack',
  Gear: 'Gear',
  Misc: 'Misc',
  Components: 'Component',
  Resources: 'Resource',
  Mods: 'Mod',
  Arcanes: 'Arcane',
  Relics: 'Relic',
  Sigils: 'Sigil',
  Glyphs: 'Glyph',
  Skins: 'Skin',
  Fish: 'Fish',
  Enemy: 'Enemy',
  Honoria: 'Honor',
  Quests: 'Quest',
  Node: 'Node',
};

/** 每级亲和系数 K=1000 的分类（契约 §4）；其余一律 500 */
export const K1000_CATEGORIES = new Set(['Warframe', 'Archwing', 'Sentinel', 'Pets']);

/** 遗物纪元（契约 §3 只列了 5 个；Vanguard 是 2026 新增，见报告） */
export const RELIC_ERAS = ['Lith', 'Meso', 'Neo', 'Axi', 'Requiem', 'Vanguard'];

/** DE 遗物品质 → 我们用的精炼档名 */
export const QUALITY_MAP = {
  VPQ_BRONZE: 'Intact',
  VPQ_SILVER: 'Exceptional',
  VPQ_GOLD: 'Flawless',
  VPQ_PLATINUM: 'Radiant',
};

export const REFINEMENTS = ['Intact', 'Exceptional', 'Flawless', 'Radiant'];
