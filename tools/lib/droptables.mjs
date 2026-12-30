// 官方掉落表（https://www.warframe.com/droptables → 静态 HTML）解析器。
// 该页面是 DE 官方数据，结构为「<h3 id=...> 分节 + <table> 表格」，每节一种表型：
//   - relicRewards          遗物奖励表（每个遗物 × 4 档精炼）
//   - missionRewards 等     「来源表」：来源表头 + 可选的轮换/阶段表头 + 数据行
//   - modByDrop 等          「物品表」：物品表头 + 列名行 + 数据行（来源在行内）
// 解析结果保持原始语义，不做业务判断（业务判断在 fetch-data.mjs）。
import { stripTags } from './text.mjs';

const RE_CHANCE = /^(.*?)\s*\(([\d.]+)%\)\s*$/;
const RE_DROP_CHANCE = /Drop Chance:\s*([\d.]+)%/i;
const RE_PCT = /([\d.]+)%/;
const RE_RELIC_HEADER = /^(.*?)\s+Relic\s*\((Intact|Exceptional|Flawless|Radiant)\)\s*$/i;
const RE_ROTATION = /^rotation\b/i;
const RE_STAGE = /^(stage|final stage|bonus)\b/i;

/** 「物品表」型分节：表头是物品，行内是来源 */
export const ITEM_TABLE_SECTIONS = new Set(['modByDrop', 'blueprintByDrop', 'resourceByDrop']);

export const RELIC_SECTION = 'relicRewards';

function parseCells(rowHtml) {
  const cells = [];
  const re = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(rowHtml)) !== null) {
    cells.push({ tag: m[1].toLowerCase(), attrs: m[2] ?? '', text: stripTags(m[3]) });
  }
  return cells;
}

function parseRows(bodyHtml) {
  const rows = [];
  const re = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = re.exec(bodyHtml)) !== null) {
    rows.push({ attrs: m[1] ?? '', cells: parseCells(m[2]) });
  }
  return rows;
}

function splitSections(html) {
  const marks = [...html.matchAll(/<h3\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/h3>/gi)];
  const sections = [];
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : html.length;
    sections.push({ id: marks[i][1], title: stripTags(marks[i][2]), body: html.slice(start, end) });
  }
  return sections;
}

/** 数据行判定：最后一格是 "<Rarity> (xx.xx%)" */
function asDataRow(cells) {
  if (cells.length < 2) return null;
  const last = cells[cells.length - 1];
  if (last.tag !== 'td') return null;
  const m = RE_CHANCE.exec(last.text);
  if (!m) return null;
  const itemCell = cells[cells.length - 2];
  const item = itemCell.text.trim();
  if (!item) return null;
  return { item, rarity: m[1].trim(), chance: Number.parseFloat(m[2]) };
}

/** 已知任务类型（droptables 的来源表头括号里写的东西）；认不出来的括号内容放到 qualifier */
const MISSION_TYPE_RE = new RegExp(`^(${[
  'survival', 'defense', 'interception', 'extermination', 'capture', 'sabotage', 'rescue', 'spy',
  'assassination', 'mobile defense', 'hijack', 'excavation', 'defection', 'disruption', 'onslaught',
  'sanctuary', 'infested salvage', 'raid', 'arena', 'pursuit', 'race', 'assault', 'territory',
  'retrieval', 'purge', 'hive', 'recovery', 'counter intel', 'intel', 'endless', 'ascension',
  'alchemy', 'volatile', 'vault', 'paint flood', 'netracell', 'deep archimedea', 'meditate',
  'conjunction', 'duviri', 'void cascade', 'void flood', 'void armageddon', 'skirmish', 'attrition',
  'free roam', 'landscape', 'junction', 'bounty', 'meditation', 'showdown', 'conquest', 'hex',
  'archimedea', 'mirror defense', 'surge', 'index', 'the index', 'annihilation', 'frontline',
  'defense \\(conjunction\\)', 'survival \\(conjunction\\)', 'endless capture', 'tau war', 'descent',
].join('|')})$`, 'i');

/**
 * 来源表头 → { location, missionType, qualifier }
 *   "Mercury/Apollodorus (Survival)"            ⇒ location=Mercury/Apollodorus, missionType=Survival
 *   "Earth/Cetus (Level 15 - 25 Plague Star)"   ⇒ location=Earth/Cetus, missionType=null, qualifier="Level 15 - 25 Plague Star"
 *   "Level 5 - 15 Cetus Bounty"                 ⇒ location=整串, missionType=null
 */
export function parseSourceHeader(raw) {
  const text = String(raw ?? '').trim();
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text);
  if (m && m[1].includes('/')) {
    const inner = m[2].trim();
    if (MISSION_TYPE_RE.test(inner)) {
      return { location: m[1].trim(), missionType: inner, qualifier: null };
    }
    return { location: m[1].trim(), missionType: null, qualifier: inner };
  }
  return { location: text, missionType: null, qualifier: null };
}

function parseSourceTable(sectionId, rows) {
  const entries = [];
  let source = null;
  let sourceChance = null;
  let rotation = null;
  let stage = null;

  for (const row of rows) {
    const data = asDataRow(row.cells);
    if (data) {
      if (source === null) continue; // 没有来源上下文的数据行，丢弃（理论上不会出现）
      entries.push({
        section: sectionId,
        source,
        sourceChance,
        rotation,
        stage,
        item: data.item,
        rarity: data.rarity,
        chance: data.chance,
      });
      continue;
    }

    const thTexts = row.cells.filter((c) => c.tag === 'th').map((c) => c.text).filter(Boolean);
    if (thTexts.length === 0) continue; // 空行 / 分隔行
    if (thTexts[0] === 'Source') continue; // 列名行

    if (RE_ROTATION.test(thTexts[0])) {
      rotation = thTexts[0];
      stage = null;
      continue;
    }
    if (RE_STAGE.test(thTexts[0])) {
      stage = thTexts[0];
      continue;
    }

    source = thTexts[0];
    rotation = null;
    stage = null;
    const joined = thTexts.join(' | ');
    const dm = RE_DROP_CHANCE.exec(joined);
    sourceChance = dm ? Number.parseFloat(dm[1]) : null;
  }

  return entries;
}

function parseItemTable(sectionId, rows) {
  const entries = [];
  let item = null;

  for (const row of rows) {
    const data = asDataRow(row.cells);
    if (data) {
      if (!item) continue;
      const sourceCell = row.cells[0];
      const chanceCell = row.cells.length >= 3 ? row.cells[1] : null;
      const pm = chanceCell ? RE_PCT.exec(chanceCell.text) : null;
      entries.push({
        section: sectionId,
        source: sourceCell.text.trim(),
        sourceChance: pm ? Number.parseFloat(pm[1]) : null,
        rotation: null,
        stage: null,
        item,
        rarity: data.rarity,
        chance: data.chance,
      });
      continue;
    }

    const thTexts = row.cells.filter((c) => c.tag === 'th').map((c) => c.text).filter(Boolean);
    if (thTexts.length === 0) continue;
    if (thTexts[0] === 'Source') continue; // 列名行
    if (thTexts.length === 1) item = thTexts[0];
  }

  return entries;
}

function parseRelicSection(rows) {
  const tables = [];
  let current = null;
  for (const row of rows) {
    const data = asDataRow(row.cells);
    if (data) {
      if (!current) continue;
      current.rewards.push({ name: data.item, rarity: data.rarity, chance: data.chance });
      continue;
    }
    const thTexts = row.cells.filter((c) => c.tag === 'th').map((c) => c.text).filter(Boolean);
    if (thTexts.length === 0) continue;
    const m = RE_RELIC_HEADER.exec(thTexts[0]);
    if (!m) continue;
    current = {
      name: m[1].trim(),
      quality: m[2][0].toUpperCase() + m[2].slice(1).toLowerCase(),
      rewards: [],
    };
    tables.push(current);
  }
  return tables;
}

/**
 * @param {string} html
 * @returns {{lastUpdate: string|null, sections: {id:string,title:string}[], entries: object[], relicTables: object[]}}
 */
export function parseDropTables(html) {
  const lu = /Last Update:<\/b>\s*([^<]+)/i.exec(html);
  const lastUpdate = lu ? stripTags(lu[1]) : null;

  const sections = splitSections(html);
  const entries = [];
  const relicTables = [];

  for (const section of sections) {
    const rows = parseRows(section.body);
    if (section.id === RELIC_SECTION) {
      relicTables.push(...parseRelicSection(rows));
      continue;
    }
    if (ITEM_TABLE_SECTIONS.has(section.id)) {
      entries.push(...parseItemTable(section.id, rows));
      continue;
    }
    entries.push(...parseSourceTable(section.id, rows));
  }

  return {
    lastUpdate,
    sections: sections.map((s) => ({ id: s.id, title: s.title })),
    entries,
    relicTables,
  };
}

/** 掉落表里的遗物名："Lith G15 Relic" ⇒ { era, code } */
export function parseRelicDropName(itemName) {
  const m = /^([A-Za-z]+)\s+(\S+)\s+Relic$/.exec(String(itemName ?? '').trim());
  if (!m) return null;
  return { era: m[1], code: m[2] };
}
