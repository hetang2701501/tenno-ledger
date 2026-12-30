// M1 只读内存采集结果的转发层。
// 默认关闭：/api/inventory 一律 501 {error:{code:"MEMORY_READER_DISABLED"}}（契约 §2）。
// 只有 TL_MEMORY_READER=1（或设置里显式打开）才去读 collector 产出的 inventory.json，
// 且读取后立刻脱敏（丢掉账号 ID / 昵称 / 邮箱 / 白金余额）。
//
// ⚠️ **两个开关是独立的**（前端常见困惑「我开了为什么没反应」）：
//   * server 侧：`TL_MEMORY_READER=1`（或设置页开关）——只决定 server 愿不愿意转发；
//   * 采集器侧：`node collector/mem-read.mjs --enable-memory --i-accept-policy-risk`
//     ——只决定 collector 会不会真的去读游戏内存。
// 只开一边 ⇒ 一边会「看起来没反应」。collector 把自己为什么没数据写在
// `collector/state/m1-status.json`，server 原样透出到 /api/health 的 features.memoryStatus
// 与 /api/inventory 的 error.reason / collectorStatus。

import path from 'node:path';
import { spawn } from 'node:child_process';
import { readJsonFile } from './fsjson.mjs';
import { normalizeTimestamp, scrubIdentity, toCount } from './scrub.mjs';
import { createOfficialInventoryService } from './official-inventory.mjs';

export const INVENTORY_CANDIDATES = Object.freeze([
  path.join('collector', 'state', 'inventory.json'),
  path.join('collector', 'inventory.json'),
]);

/** collector 的 M1 状态文件（记录启用与否 / 降级原因）。 */
export const M1_STATUS_CANDIDATES = Object.freeze([
  path.join('collector', 'state', 'm1-status.json'),
]);

function asArray(raw, key) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray(raw[key])) return raw[key];
  return [];
}

/**
 * 归一化为契约 §2 的 { capturedAt, items:[{uniqueName,count,xp}], foundry:[{uniqueName,remainingSec}] }。纯函数。
 */
export function normalizeInventory(raw) {
  const items = asArray(raw, 'items')
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const uniqueName = entry.uniqueName ?? entry.item ?? entry.type;
      if (typeof uniqueName !== 'string' || !uniqueName) return null;
      const out = {
        uniqueName,
        count: toCount(entry.count ?? entry.quantity, 1),
        xp: toCount(entry.xp ?? entry.XP, 0),
      };
      // 官方库存的标记字段透传：instance（装备实例）/ trainedOnly（练过但不在仓库，卖了/吞噬）
      if (entry.instance) out.instance = true;
      if (entry.trainedOnly) out.trainedOnly = true;
      return out;
    })
    .filter(Boolean);

  const foundry = asArray(raw, 'foundry')
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const uniqueName = entry.uniqueName ?? entry.item ?? entry.type;
      if (typeof uniqueName !== 'string' || !uniqueName) return null;
      return {
        uniqueName,
        remainingSec: toCount(entry.remainingSec ?? entry.remaining ?? entry.secondsLeft, 0),
      };
    })
    .filter(Boolean);

  // 官方 Helminth 吞噬记录（硬证据）：透出路径列表
  const consumedSuits = Array.isArray(raw?.consumedSuits)
    ? raw.consumedSuits.filter((u) => typeof u === 'string' && u.startsWith('/Lotus/'))
    : [];

  return {
    capturedAt: normalizeTimestamp(raw?.capturedAt ?? raw?.at ?? raw?.timestamp),
    items,
    foundry,
    consumedSuits,
  };
}

/** 启用但没有数据时的空结构。纯函数。 */
export function emptyInventory({ warning = null, reason = null, collectorStatus = null } = {}) {
  const body = { capturedAt: null, items: [], foundry: [], available: false, stale: true };
  if (warning) body.warning = warning;
  if (reason) body.reason = reason;
  if (collectorStatus) body.collectorStatus = collectorStatus;
  return body;
}

/**
 * collector 的 m1-status.json：**原样透出**，只补两个兜底字段方便前端。
 * collector 现在写的是 `{updatedAt, ok, code, message}`；若它哪天改成 `{enabled, reason}`，
 * 这里的兜底不会覆盖它。纯函数。
 * @param {any} raw 文件内容；null / 非对象 ⇒ 视为「没有状态文件」
 * @param {string} [fallbackReason] 没有状态文件 / 文件损坏时用的 reason
 */
export function normalizeM1Status(raw, fallbackReason = 'no-status-file') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, reason: fallbackReason };
  }
  const out = { ...raw }; // 原样透出
  if (out.enabled === undefined) out.enabled = raw.ok === true;
  if (out.reason === undefined) {
    out.reason = typeof raw.reason === 'string' ? raw.reason : typeof raw.code === 'string' ? raw.code : null;
  }
  return out;
}

/**
 * /api/inventory 错误体里的 `reason`：说明「为什么现在拿不到数据」。纯函数。
 * @param {{serverEnabled:boolean, status:object, inventoryMissing?:boolean}} input
 */
export function inventoryReason({ serverEnabled, status, inventoryMissing = false }) {
  const collectorReason = typeof status?.reason === 'string' && status.reason ? status.reason : null;
  if (!serverEnabled) {
    // server 开关没开是主因；采集器如果自己也降级了，一并告诉用户（两个开关是独立的）
    return collectorReason && collectorReason !== 'no-status-file' && collectorReason !== 'status-file-broken'
      ? `server-switch-off; collector: ${collectorReason}`
      : 'server-switch-off';
  }
  if (status?.enabled !== true) return collectorReason || 'collector-disabled';
  if (inventoryMissing) return 'inventory-file-missing';
  return null;
}

/**
 * @param {{rootDir:string, settings:any, logger?:any, statusCandidates?:string[]}} deps
 *        statusCandidates 仅供 selftest 指向合成 fixture（只读，不写任何文件）
 */
export function createInventoryService({ rootDir, settings, logger = console, statusCandidates = M1_STATUS_CANDIDATES, profile = null }) {
  const official = createOfficialInventoryService({ rootDir, logger });
  async function readInventoryFile() {
    for (const rel of INVENTORY_CANDIDATES) {
      const filePath = path.join(rootDir, rel);
      const parsed = await readJsonFile(filePath);
      if (parsed.ok) return { ok: true, data: parsed.data, path: filePath };
      if (parsed.missing) continue;
      logger.warn?.(`[inventory] ${rel} 读取/解析失败：${parsed.error?.message || parsed.error}`);
      return { ok: false, data: null, path: filePath, error: parsed.error };
    }
    return { ok: false, data: null, path: null, error: null };
  }

  /** 读 collector 的 M1 状态（原样透出 + enabled/reason 兜底）。文件缺失/损坏都不抛。 */
  async function m1Status() {
    for (const rel of statusCandidates) {
      const filePath = path.join(rootDir, rel);
      const parsed = await readJsonFile(filePath);
      if (parsed.ok) {
        const status = normalizeM1Status(parsed.data);
        return { ...status, source: path.relative(rootDir, filePath) };
      }
      if (parsed.missing) continue;
      logger.warn?.(`[inventory] ${rel} 读取/解析失败：${parsed.error?.message || parsed.error}`);
      return { ...normalizeM1Status(null, 'status-file-broken'), source: path.relative(rootDir, filePath) };
    }
    return { ...normalizeM1Status(null, 'no-status-file'), source: null };
  }

  /**
   * 手动触发一次库存采集。两条路，官方优先：
   *   ① 官方接口：读游戏内存里的会话令牌（Nonce+accountId，只读）→ 调 DE inventory.php → 完整仓库
   *      （不碰密码/登录/踢号；令牌用完即丢，不落盘）
   *   ② 回落：扫内存（docscan）→ 片段仓库（游戏分区懒加载，只有 ~20% 装备）
   * 只在 server 侧 memoryReader 开启时可用（两条路都读游戏进程，保持同一个开关纪律）。
   */
  async function capture() {
    if (!settings.memoryReader) {
      return {
        status: 501,
        body: {
          error: {
            code: 'MEMORY_READER_DISABLED',
            message: '库存采集默认关闭。server 侧开关：TL_MEMORY_READER=1 或设置页开启。',
            reason: 'server-switch-off',
          },
        },
      };
    }

    // ① 官方接口优先
    const officialResult = await official.capture();
    if (officialResult.ok) {
      const data = officialResult.data;
      // 落盘为契约形状（GET /api/inventory 读这个文件）；已归一化 + 脱敏，不含令牌/财务/身份字段
      const file = path.join(rootDir, INVENTORY_CANDIDATES[0]);
      const { mkdir, writeFile } = await import('node:fs/promises');
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ ...data, stats: data.stats }, null, 2));
      // 自动绑定账号：令牌里带着 accountId（login.php 响应），不用用户手填设置页。
      // 只在未设置或与当前不同时写入；displayName 只回显，不落盘。
      const ident = officialResult.identity || {};
      let autoBound = false;
      if (ident.accountId && /^[0-9a-f]{24}$/i.test(ident.accountId) && ident.accountId.toLowerCase() !== (settings.accountId || '').toLowerCase()) {
        settings.update({ accountId: ident.accountId.toLowerCase() });
        autoBound = true;
        logger.info?.(`[inventory] 已从会话令牌自动绑定账号${ident.displayName ? `：${ident.displayName}` : ''}`);
      }
      // 账号已绑定 ⇒ 顺手把 profile 也拉了（走手动刷新通道，受 10 分钟冷却约束；冷却中就跳过，不报错）
      let profilePulled = false;
      if (settings.accountId && settings.hasAccountId?.()) {
        try { const p = await profile.get({ force: true }); profilePulled = Boolean(p?.body?.hasData); } catch { profilePulled = false; }
      }
      return {
        status: 200,
        body: {
          ...data,
          ok: true,
          available: true,
          stale: false,
          source: 'official-inventory-api',
          capture: {
            route: 'official', items: data.items.length, foundry: data.foundry.length, stats: data.stats,
            autoBound, profilePulled, displayName: ident.displayName || null,
          },
        },
      };
    }
    // 游戏没开 / 令牌读不到 → 不再回落扫内存（同样需要游戏运行），直接报错说清楚
    if (/GAME_NOT_RUNNING|TOKEN_/.test(officialResult.code || '')) {
      return {
        status: 200,
        body: { ok: false, error: { code: officialResult.code, message: officialResult.message, route: 'official' } },
      };
    }
    // 官方接口其他失败（HTTP 错误 / 令牌过期）→ 回落扫内存，并说明是降级
    const docscan = path.join(rootDir, 'collector', 'docscan.mjs');
    const captured = await new Promise((resolve) => {
      const child = spawn(process.execPath, [docscan, '--enable-memory', '--i-accept-policy-risk', '--reset'], {
        cwd: rootDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        finish({ ok: false, code: 'CAPTURE_TIMEOUT', message: '采集超过 5 分钟，已终止（游戏内存过大或系统繁忙）' });
      }, 5 * 60 * 1000);
      child.stdout?.on('data', (d) => { stdout += d; });
      child.stderr?.on('data', (d) => { stderr += d; });
      child.on('error', (err) => finish({ ok: false, code: 'SPAWN_FAILED', message: String(err?.message ?? err) }));
      child.on('close', (code) => {
        const text = String(stdout).trim();
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        let parsed = null;
        if (start >= 0 && end > start) {
          try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { /* 解析失败走原始文本 */ }
        }
        if (parsed && parsed.ok) {
          finish({ ok: true, items: parsed.items ?? 0, foundry: parsed.foundry ?? 0, clusters: parsed.clusters ?? [] });
        } else {
          finish({
            ok: false,
            code: parsed?.code || 'CAPTURE_FAILED',
            message: parsed?.message || `docscan 退出码 ${code}：${String(stderr).trim().slice(0, 200) || text.slice(0, 200)}`,
          });
        }
      });
    });

    if (!captured.ok) {
      return {
        status: 200,
        body: { ok: false, error: { code: captured.code, message: captured.message } },
      };
    }
    // 采集成功：立即读回新文件给前端（复用 get() 的归一化 + 脱敏）
    const fresh = await get();
    return {
      status: 200,
      body: { ...fresh.body, ok: true, capture: { route: 'docscan-fallback', officialError: officialResult.code, items: captured.items, foundry: captured.foundry, clusters: captured.clusters } },
    };
  }

  async function get() {
    const status = await m1Status();
    if (!settings.memoryReader) {
      // 契约 §2：默认 501。额外带 reason / collectorStatus，让前端能说清「到底哪边没开」。
      const reason = inventoryReason({ serverEnabled: false, status });
      return {
        status: 501,
        body: {
          error: {
            code: 'MEMORY_READER_DISABLED',
            message:
              '只读内存采集（M1）默认关闭。server 侧开关：TL_MEMORY_READER=1；采集器侧开关：' +
              'node collector/mem-read.mjs --enable-memory --i-accept-policy-risk。两者独立，只开一边不会生效。' +
              '详见 collector/README.md 的风险说明',
            reason,
            collectorStatus: status,
          },
        },
      };
    }

    const r = await readInventoryFile();
    if (!r.ok) {
      const reason = inventoryReason({ serverEnabled: true, status, inventoryMissing: !r.error });
      return {
        status: 200,
        body: emptyInventory({
          warning: {
            code: r.error ? 'INVENTORY_BROKEN' : 'INVENTORY_MISSING',
            message: r.error
              ? '采集结果文件损坏，已降级为空数据'
              : status.enabled === true
                ? 'M1 已开启但 collector 尚未产出 inventory.json（游戏未运行 / 采集器刚启动），返回空数据'
                : `M1 已开启（server 侧），但采集器当前不可用：${status.message || status.reason || '未知原因'}，返回空数据`,
          },
          reason,
          collectorStatus: status,
        }),
      };
    }

    const normalized = normalizeInventory(r.data);
    return {
      status: 200,
      body: {
        ...normalized,
        available: true,
        stale: false,
        source: path.relative(rootDir, r.path),
        collectorStatus: status,
        // 再过一遍筛子：即使 collector 写进了身份字段也不会外泄
        ...scrubIdentity({ items: normalized.items, foundry: normalized.foundry }),
      },
    };
  }

  return { get, m1Status, readInventoryFile, capture };
}
