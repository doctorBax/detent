import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import {
  CapsuleControl,
  PingReadout,
  RoundControl,
  ServerCard,
  phaseTone,
  useSessionElapsed,
} from '../components/controls';
import { useI18n } from '../i18n';
import { store, useStore } from '../state/store';
import { formatTimeHM, formatTimer, stripFlag } from '../lib/format';

function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, active]);
  return now;
}

export function HomeScreen() {
  const { t } = useI18n();
  const tunnel = useStore((s) => s.tunnel);
  const settings = useStore((s) => s.settings);
  const servers = useStore((s) => s.servers);
  const subscriptions = useStore((s) => s.subscriptions);
  const ping = useStore((s) => s.ping);
  useNow(15_000); // periodic re-render keeps the failover-pause countdown fresh

  if (!tunnel) return null;

  const visible = servers.filter((s) => !s.hidden);
  const server = servers.find((s) => s.id === tunnel.serverId) ?? null;
  const subName = server?.subscriptionId ? subscriptions.find((x) => x.id === server.subscriptionId)?.name ?? null : null;
  const placement = settings.buttonPlacement;
  const elapsed = useSessionElapsed(tunnel);
  const tone = phaseTone(tunnel.phase);

  const onToggle = () => {
    void store.command({ type: 'toggle' });
  };
  const openServers = () => store.push('servers');
  const onPingTap = () => {
    void store.command({ type: 'remeasurePing' });
  };

  if (visible.length === 0) {
    return (
      <div className="home tab-enter">
        <div className="home__inner home__inner--empty">
          <div className="empty">
            <div className="empty__icon">
              <Icon name="shield" size={44} stroke={1.4} />
            </div>
            <div className="empty__title">{t('home.noServers')}</div>
            <div className="empty__hint">{t('home.noServersHint')}</div>
            <button type="button" className="btn btn--primary" style={{ marginTop: 14 }} onClick={() => store.openAdd('sub')}>
              <Icon name="plus" size={18} stroke={2} />
              {t('home.addServer')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---- state label for the current phase --------------------------------
  let stateText: string = t('phase.disconnected');
  let stateSub: string | null = t('home.tapConnect');
  let stateTone = tone;
  switch (tunnel.phase) {
    case 'disconnected':
      stateText = t('phase.disconnected');
      stateSub = t('home.tapConnect');
      break;
    case 'connecting':
      stateText = t('phase.connecting');
      stateSub = tunnel.targetServerName ? stripFlag(tunnel.targetServerName) : null;
      break;
    case 'connected':
      stateText = t('phase.connected');
      stateSub = t('home.tapDisconnect');
      break;
    case 'degraded':
      stateText = t('phase.degraded');
      stateTone = 'warn';
      if (tunnel.failoverPausedUntil && tunnel.failoverPausedUntil > Date.now()) {
        stateSub = t('home.failoverPaused', { min: Math.max(1, Math.ceil((tunnel.failoverPausedUntil - Date.now()) / 60_000)) });
      } else if (!tunnel.failoverEnabled) {
        stateSub = t('home.degradedNoFailover');
      } else {
        stateSub = t('home.degradedHint');
      }
      break;
    case 'switching':
      stateText = tunnel.targetServerName
        ? t('phase.switchingTo', { name: stripFlag(tunnel.targetServerName) })
        : t('phase.searching');
      stateSub = tunnel.switchReason === 'auto' && tunnel.fromServerName ? stripFlag(tunnel.fromServerName) : null;
      break;
    case 'reconnecting':
      stateText = t('phase.reconnecting');
      stateSub = tunnel.attempt > 0 ? t('home.reconnectingHint', { n: tunnel.attempt }) : null;
      break;
    case 'waiting-network':
      stateText = t('phase.waiting-network');
      stateSub = t('home.offlineHint');
      stateTone = 'muted';
      break;
    case 'disconnecting':
      stateText = t('phase.disconnecting');
      // Keep a second line so the state block height stays constant and the server card below
      // does not jump up while the tunnel is tearing down.
      stateSub = tunnel.serverName ? stripFlag(tunnel.serverName) : null;
      break;
    case 'failed': {
      const key = tunnel.lastError ? (`err.${tunnel.lastError}` as const) : null;
      const localized = key ? t(key as never) : '';
      // t() returns the key itself when it is missing — never show a raw "err.xxx" to the user.
      stateText = localized && localized !== key ? localized : t('phase.failed');
      stateSub = t('home.retryHint');
      stateTone = 'danger';
      break;
    }
  }

  // ---- contextual notice under the server card --------------------------
  let notice: React.ReactNode = null;
  if (tunnel.phase === 'switching' && tunnel.switchReason === 'auto') {
    notice = (
      <div className="notice" role="status">
        <Icon name="bolt" size={14} />
        <span className="notice__text">
          {t('home.failoverSwitched', {
            from: tunnel.fromServerName ? stripFlag(tunnel.fromServerName) : '—',
            to: tunnel.targetServerName ? stripFlag(tunnel.targetServerName) : '…',
          })}
        </span>
      </div>
    );
  } else if (tunnel.phase === 'waiting-network') {
    notice = (
      <div className="notice" role="status">
        <Icon name="wifi-off" size={14} />
        <span className="notice__text">{t('home.offlineHint')}</span>
      </div>
    );
  } else if (tunnel.phase === 'connected' || tunnel.phase === 'degraded') {
    if (tunnel.lastAutoSwitchAt && tunnel.lastAutoSwitchFrom && tunnel.lastAutoSwitchToId === tunnel.serverId) {
      notice = (
        <div className="notice" role="status">
          <Icon name="bolt" size={14} />
          <span className="notice__text">
            {t('home.failoverSwitchedAt', {
              from: stripFlag(tunnel.lastAutoSwitchFrom),
              to: tunnel.serverName ? stripFlag(tunnel.serverName) : '—',
              time: formatTimeHM(tunnel.lastAutoSwitchAt),
            })}
          </span>
        </div>
      );
    } else if (tunnel.phase === 'degraded' && tunnel.failoverPausedUntil && tunnel.failoverPausedUntil > Date.now()) {
      notice = (
        <div className="notice notice--warn" role="status">
          <Icon name="pause" size={14} />
          <span className="notice__text">
            {t('home.failoverPaused', { min: Math.max(1, Math.ceil((tunnel.failoverPausedUntil - Date.now()) / 60_000)) })}
          </span>
        </div>
      );
    }
  }

  // Only the non-default TUN capture mode earns a chip on the card; proxy is the quiet default
  // and the chip used to squeeze the server name.
  const modeChip =
    settings.connectionMode === 'tun' ? (
      <span className="server-card__badge">
        <span className="mode-chip" data-mode="tun" title={t('home.modeChipHint')}>
          TUN
        </span>
      </span>
    ) : undefined;
  const card = (
    <ServerCard server={server} subscriptionName={subName} onClick={openServers} badge={modeChip} />
  );

  if (placement === 'thumb') {
    const timerRunning = tunnel.sessionSince != null;
    return (
      <div className="home home--thumb tab-enter">
        <div className="home__inner">
          <div className="home__spacer" aria-hidden="true" />
          <div className="home__stack">
            <div className="home__state home__state--row" data-tone={stateTone}>
              <span className="home__state-text" data-tone={stateTone}>
                {stateText}
              </span>
            </div>
            <div className="home__timer t-num" data-dim={!timerRunning || undefined} data-tone={stateTone}>
              {formatTimer(elapsed)}
            </div>
            <div className="home__ping">
              <PingReadout ping={ping} serverId={tunnel.serverId} onTap={onPingTap} />
            </div>
            <div className="home__cards">
              {card}
              {notice}
            </div>
            <div className="home__capsule">
              <CapsuleControl tunnel={tunnel} onToggle={onToggle} accent={settings.accentColor} />
            </div>
            {stateSub &&
              tunnel.phase !== 'connected' &&
              tunnel.phase !== 'disconnected' &&
              tunnel.phase !== 'connecting' &&
              tunnel.phase !== 'disconnecting' &&
              tunnel.phase !== 'switching' && <div className="home__hint">{stateSub}</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="home home--top tab-enter">
      <div className="home__inner">
        <div className="home__btn-wrap">
          <RoundControl tunnel={tunnel} onToggle={onToggle} accent={settings.accentColor} />
        </div>
        <div className="home__state" data-tone={stateTone}>
          <span className="home__state-text" data-tone={stateTone}>
            {stateText}
          </span>
          {stateSub && <span className="home__state-sub">{stateSub}</span>}
        </div>
        <div className="home__ping">
          <PingReadout ping={ping} serverId={tunnel.serverId} onTap={onPingTap} />
        </div>
        <div className="home__cards">
          {card}
          {notice}
        </div>
      </div>
    </div>
  );
}
