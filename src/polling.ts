interface PollHost {
  state: AniLinkData.State;
  disposed?: boolean;
  lastPoll?: number;
  registerInterval(timer: number): void;
  background(key: string, fn: () => Promise<void>): Promise<unknown>;
  pullAccount(): Promise<unknown>;
  sync(): Promise<unknown>;
  qb(): { call(path: string): Promise<unknown> };
  refreshRssSubscriptions(): Promise<unknown>;
  refresh(manual: boolean): Promise<unknown>;
  retryFeedRemovals(): Promise<unknown>;
}
export function installPolling(p: PollHost) {
  let lastSync = Date.now(),
    lastAttempt = 0;
  const account = async () => {
    if (p.disposed || !p.state.settings.bgmToken) return;
    const token = p.state.settings.bgmToken;
    lastSync = Date.now();
    await p.pullAccount();
    if (!p.disposed && token === p.state.settings.bgmToken) await p.sync();
  };
  const downloads = async () => {
    if (p.disposed || p.state.settings.autoRefresh === false) return;
    const online = await p
      .qb()
      .call("app/version")
      .then(
        () => true,
        () => false,
      );
    if (p.disposed) return;
    if (online) {
      await p.retryFeedRemovals();
      if (!p.disposed) await p.refreshRssSubscriptions();
    }
    if (!p.disposed) await p.refresh(false);
  };
  const tick = () => {
    if (p.disposed) return;
    const s = p.state.settings,
      now = Date.now();
    const sync = Number(s.bgmSyncMinutes);
    if (
      s.bgmToken &&
      sync > 0 &&
      (now < lastSync || now - lastSync >= Math.max(1, sync) * 60000)
    ) {
      lastSync = now;
      void p.background("Bangumi 自动同步", account);
    }
    const last = Math.max(p.lastPoll || 0, lastAttempt);
    if (
      s.autoRefresh !== false &&
      (now < last ||
        now - last >= Math.max(1, Number(s.rssRefreshMinutes) || 1) * 60000)
    ) {
      lastAttempt = now;
      void p.background("下载刷新", downloads);
    }
  };
  p.registerInterval(window.setInterval(tick, 10000));
  if (p.state.settings.bgmSyncStartup !== false && p.state.settings.bgmToken)
    void p.background("Bangumi 自动同步", account);
}

interface SaveHost {
  state: AniLinkData.State;
  saveChain: Promise<void>;
  pendingSnapshot?: string;
  saveData(snapshot: AniLinkData.State): Promise<void>;
}
// Coalesce identical pending writes only. A later explicit save still repairs a missing file.
export function saveSnapshot(host: SaveHost) {
  const json = JSON.stringify(host.state);
  if (host.pendingSnapshot === json) return host.saveChain;
  host.pendingSnapshot = json;
  const next = host.saveChain
    .catch(() => {})
    .then(() => host.saveData(JSON.parse(json)))
    .finally(() => {
      if (host.saveChain === next) delete host.pendingSnapshot;
    });
  host.saveChain = next;
  return next;
}
