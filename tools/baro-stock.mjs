// Node 18+: node tools/baro-stock.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function json(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function market() {
  if (process.env.TEMP) {
    try {
      const cache = JSON.parse(await readFile(join(process.env.TEMP, 'wfm-items.json'), 'utf8'));
      if (cache.data?.length) return cache.data;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(error.message);
    }
  }
  return (await json('https://api.warframe.market/v2/items', { Language: 'zh-hans' })).data;
}

// Public Export Plus: localize non-market items, including ship decorations.
async function translations() {
  const load = file => json(`https://cdn.jsdelivr.net/gh/calamity-inc/warframe-public-export-plus@senpai/${file}.json`);
  const [zh, en, ...groups] = await Promise.all(['dict.zh', 'dict.en', 'ExportCustoms',
    'ExportResources', 'ExportFlavour', 'ExportGear', 'ExportBoosterPacks', 'ExportRegions'].map(load));
  const records = Object.assign({}, ...groups);
  return key => {
    const { name, systemName } = records[key] ?? {};
    return { name: zh[name], en: en[name], planet: zh[systemName] };
  };
}

const tips = {
  primed_reach: [1, '近战攻击范围直接增加，清群更顺手。常玩近战又缺这张，优先拿。'],
  primed_point_blank: [1, '霰弹枪通用基础伤害，未成型时尤其好用。已有高阶主武器伤害赋能可稍后补。'],
  primed_pistol_gambit: [1, '提高副武器暴击率，不像匍匐靶心会降低射速，适合连射暴击流。'],
  primed_pistol_ammo_mutation: [2, '高耗弹副武器经常打空备弹再换，普通弹药转换够用就省下杜卡德。'],
  primed_rifle_ammo_mutation: [2, '给缺弹的步枪补续航，先用普通版测试是否真的需要升级。'],
  maim: [2, '提高副武器切割伤害和切割触发权重，适合本身切割占比高的武器。'],
  primed_fast_hands: [2, '缩短步枪换弹空窗，优先给换弹慢、弹匣小的主武器。'],
  shell_shock: [2, '霰弹枪电击兼触发几率，配腐蚀或辐射都方便；也可刷清巢任务缓存。'],
  primed_charged_shell: [2, '霰弹枪需要堆高电击或腐蚀伤害时选；缺触发几率则看电冲弹药。'],
  primed_chilling_grasp: [2, '霰弹枪堆冰冻或组合元素伤害可选，病毒流留意元素权重。'],
  primed_deadly_efficiency: [2, '重型武器打空弹匣再换弹才有伤害加成，习惯提前换弹可跳过。'],
  primed_combustion_rounds: [2, '重型武器补火焰伤害，常玩曲翼枪或殁世机甲再考虑。'],
  mark_of_the_beast: [2, '用投掷近战连杀给副武器叠暴击和触发增益，适合战刃搭单持手枪。'],
  prisma_machete: [3, '偏好砍刀架势或想补精通再买，近战通用提升先选剑风。'],
  glaxion_vandal: [2, '喜欢持续冰冻光束可入手，已有信条版本则主要用来补精通。'],
  prisma_lenz: [2, '蓄力箭带延迟范围爆炸，适合喜欢预判清群的玩家，注意自我硬直。'],
  prisma_tetra: [2, '喜欢全自动能量步枪或缺精通可买，已有信条特拉不必急。'],
  prisma_twin_gremlins: [2, '喜欢双持连射副武器可试，弹道有飞行时间，远距离需要提前量。'],
  vulkar_wraith: [2, '偏好高倍率瞄准的狙击玩家可收，日常清群不必优先。'],
  axi_a2_relic: [2, '可开出雷克斯双枪 Prime 蓝图或连接器；缺稀有连接器建议组队开光辉遗物。'],
  axi_a5_relic: [2, '可开出瓦斯托双枪 Prime 蓝图或连接器，也含单枪部件，按缺件购买。'],
  sands_of_inaros: [2, '未完成 Inaros 之沙可买蓝图开启系列任务，获取普通 Inaros；已完成不必重复买。'],
  AssassinBaitC: [2, '召唤 Grustrag 三霸，缺布拉克部件时可组队轮流用信标。'],
  BaroTreasureBox: [2, '每人限购一份，花星币随机拿一件余货，不耗杜卡德但无法指定奖励。'],
  UmbraPedestal: [3, '只花星币的展示基座，先确保留够强化模组的星币。'],
  FootstepsMaple: [3, '只需 15 杜卡德即可解锁足迹特效，先检查是否已经拥有。'],
  inaros_tomb_scene: [3, '喜欢拍摄沙漠神殿主题画面再买，不能用来开启 Inaros 任务。'],
};

function classify(key) {
  if (key.includes('/Mods/')) return '模组';
  if (key.startsWith('/Lotus/Weapons/')) return '武器';
  if (key.includes('/Projections/')) return '遗物';
  if (key.includes('/ShipDecos/')) return '装饰';
  if (key.includes('/SongItems/')) return '音乐';
  if (key.includes('/Keys/')) return '任务';
  if (key.includes('/Consumable/')) return '消耗品';
  if (key.includes('/BoosterPacks/')) return '礼包';
  if (key.includes('/Photobooth')) return '场景';
  if (/\/Skins\/|\/SuitCustomizations\/|\/AvatarImages\//.test(key)) return '外观';
  return '其他';
}

function recommend(slug, key, kind, name) {
  const tip = tips[slug] ?? tips[key.split('/').pop()];
  if (tip) return tip;
  const faction = slug.match(/^primed_(smite|bane|expel|cleanse)_/);
  if (faction) {
    const weapon = { smite: '近战', bane: '步枪', expel: '副武器', cleanse: '霰弹枪' }[faction[1]];
    return [2, `${weapon}对${name.slice(2, -6).trim()}专用增伤，适合高等级持续伤害配装；日常不换派系卡可跳过。`];
  }
  if (key.includes('/Plushies/')) return [3, '飞船摆件，按喜欢的角色挑选，不必集齐整套玩偶。'];
  if (key.includes('ColourPicker')) return [3, '可用于多套配色，先预览与已有调色板的色差再买。'];
  if (key.includes('/Armor/')) return [3, '护甲部件单独出售，先预览整套搭配，不增加战甲护甲值。'];
  if (kind === '音乐') return [3, '喜欢这首登录曲再为飞船点唱机解锁。'];
  if (kind === '装饰') return [3, '仅用于布置飞船，留有合适的展示位置再买。'];
  if (kind === '外观') return [3, '纯外观，先预览搭配，预算有限时优先补齐实用模组。'];
  return [2, '按现有装备和收藏缺口决定，购买前请核对游戏内说明。'];
}

const { VoidTraders } = await json('https://api.warframe.com/cdn/worldState.php');
const asOf = Date.now();
const ms = time => Number(time.$date.$numberLong);
const trader = VoidTraders.find(t => ms(t.Activation) <= asOf && asOf < ms(t.Expiry) && t.Manifest?.length);
if (!trader) throw Error('当前没有开放的虚空商人货单，保留原文件。');
const [catalog, lookup, relicText] = await Promise.all([market(), translations(),
  readFile(new URL('../data/relics.json', import.meta.url), 'utf8')]);
const byRef = new Map(catalog.map(i => [i.gameRef, i]));
const relics = new Map(JSON.parse(relicText).map(i => [i.uniqueName, i.name]));
const relay = lookup(trader.Node);
const location = [relay.planet, relay.name ?? trader.Node].filter(Boolean).join(' · ');
const items = trader.Manifest.map(({ ItemType, PrimePrice: ducats, RegularPrice: credits }) => {
  const key = ItemType.replace(/^\/Lotus\/StoreItems\//, '/Lotus/');
  const kind = classify(key);
  const relic = relics.get(key);
  const quest = key.endsWith('/MummyQuestKeyBlueprint');
  const ref = quest ? '/Lotus/Types/Keys/MummyQuest/MummyQuestKeyChain' : relic ? key.replace(/Bronze$/, '') : key;
  const entry = byRef.get(ref);
  const slug = entry?.slug ?? '';
  const localized = lookup(key);
  const name = quest ? 'Inaros 之沙蓝图' : entry?.i18n['zh-hans']?.name ?? localized.name ?? relic ?? key.split('/').pop();
  const en = quest ? 'Sands of Inaros Blueprint' : entry?.i18n.en?.name ?? localized.en ?? relic ?? key.split('/').pop();
  const [priority, reason] = recommend(slug, key, kind, name);
  if (!key.startsWith('/Lotus/') || ![ducats, credits].every(Number.isSafeInteger)) throw Error(`无效货单：${key}`);
  return { key, name, en, ducats, credits, kind, priority, reason, slug };
});
const result = { asOf, start: ms(trader.Activation), end: ms(trader.Expiry), location, items };
await writeFile(new URL('../web/baro-stock.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(location, items.length, '件');
