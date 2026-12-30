// 仅消费本机服务已经发布的快照。不访问进程、日志或远程账号接口。
export function nextSnapshot(previous, response) {
  const next = response?.data;
  if (!response?.ok || !next?.available || next.stale) {
    const disabled = response?.error?.includes('MEMORY_READER_DISABLED');
    return { issue: disabled ? '本机快照转发未开启' : '本机快照暂不可用' };
  }
  const time = Date.parse(next.capturedAt);
  const old = Date.parse(previous?.capturedAt);
  if (!Number.isFinite(time) || !Array.isArray(next.items) || !Array.isArray(next.foundry) ||
      !next.items.every(i=>typeof i?.uniqueName==='string' && i.uniqueName.startsWith('/Lotus/') && Number.isSafeInteger(i.count) && i.count>=0)) {
    return { issue:'快照格式异常' };
  }
  if (time < old) return {issue:'收到旧快照，未回退'};
  if (time === old && JSON.stringify([next.items,next.foundry]) === JSON.stringify([previous.items,previous.foundry])) return {};
  if (!next.items.length && previous?.items?.length) return { issue:'收到空快照，保留上次记录' };
  return { next:response };
}

export function watchSnapshots({active, source, read, apply}) {
  let busy = false;
  return async () => {
    if (busy || !active()) return;
    const token = source();
    busy = true;
    try {
      const result = await read().catch(()=>null);
      if (active() && source() === token) apply(result);
    } finally { busy=false; }
  };
}
