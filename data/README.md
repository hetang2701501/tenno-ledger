# 数据快照（`data/`）

> 由 `node tools/fetch-data.mjs` 生成，`node tools/validate-data.mjs` 校验。
> 契约定义见 `docs/ARCHITECTURE.md` §3。本文件由 lead（集成评审时）补记，数据产出由 data-eng 的管线完成。

## 文件清单

| 文件 | 条数 | 内容 | 来源 |
|---|---|---|---|
| `items.json` | 3129（masterable 816，cap40 52） | Item：uniqueName / name / nameZh / category / masterable / masteryReq / maxLevelCap / tradable / creditsCost / platCost / components | `@wfcd/items@1.1276.74`（npmmirror tarball，sha256 见 manifest） |
| `relics.json` | 841（vaulted 783 / active 58） | Relic：name / era / code / rewards / drops / vaulted | `warframe.com/droptables`（2026-12-16 版）+ public-export |
| `drops.json` | 9406（遗物 4489 + 物品 4917） | 物品与遗物的掉落来源 | 同上 |
| `sources.json` | 1965 | Source：uniqueName / kind / note / relics | 规则推导 + 人工补录，kind 分布见下 |
| `mastery.json` | 37 行 | MasteryRow：rank / totalXp / name / nameZh（Unranked → Legendary 6） | 公开段位表（tools/mastery-table.mjs 硬编码 + 出处） |
| `nodes.json` | 366（SolNode 244 / TauNode 12 / CrewBattleNode 44 / other 66） | Node：id / name / systemName / missionType / faction / nameZh / systemNameZh | `warframe-public-export-plus@0.6.15` |
| `manifest.json` | — | 版本、生成时间、来源 URL + sha256、条数、degraded 标记 | 生成器自述 |

## 字段要点（容易踩的坑）

- **`relics[].drops[]` 的 `missionType` / `rotation` 允许为 null**：活动 / Faceoff / 突袭类来源没有任务类型（真实数据里 1241 / 4489 条如此）。键必须存在，值可为 null。
- **`vaulted ⇔ drops 为空`**：入库判定 = 当前掉落表无活跃来源。校验器会复核这条不变量（841/841 吻合）。
- **`era` 有第六纪元 `Vanguard`**（2026 新增的 T4 保险库遗物，`T4VanguardVault*`），奖励混合现役与复刻 Prime；无对应常规裂缝纪元。已登记于 `tools/config.mjs RELIC_ERAS` 与契约 §3。
- **`maxLevelCap=40` 共 52 件**（玄骸 / Tenet / Coda 武器、Paracesis 等）——"30 级 ≠ 满级"的数据链，缺了它等级判定会错。
- **`nodes[].nameZh / systemNameZh / missionNameZh`**：中文名来自 public-export 本地化字典；`localized:true` 表示是真名字，`false` 表示只是从键名截断的兜底。
- **`manifest.degraded:true`** 表示那次生成有来源失败、数据不全——重新跑 `node tools/fetch-data.mjs` 可修复。

## sources kind 分布（2026-12-23 快照）

plat 213 · trade 979 · credits 181 · syndicate 60 · event 99 · boss 171 · arbitration 1 · relic 14 · dojo 161 · sister 31 · lich 42 · coda 13

规则推导覆盖现金/白金/交易/遗物/氏族/集团/Boss/仲裁；玄骸 / Tenet / Coda / 活动为人工补录。**缺口**：Baro 专属物品与 Void Storm 限定来源未单列（分别并入 trade 与 event）。

## 已知缺口

1. `sources.json` 未标注"仅 steel path"或"限时轮换"粒度——规划页按大类分组，够用但不精确。
2. 段位经验（每件满级物品贡献 6·K）仍是公式估计值，与官方总盘（3,213,138，wiki Mastery_Rank_Checklist）的精确对账未做——见 qa 报告的 skip 项。
3. 掉落表是官方页面的解析快照，**每次游戏更新后需要重新生成**（`node tools/fetch-data.mjs`）。
