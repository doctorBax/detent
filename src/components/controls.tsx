import { useEffect, useState } from 'react';
import type { PingState, ServerProfile, TunnelPhase, TunnelSnapshot } from '@shared/types';
import { Icon } from './Icon';
import { FlagTile, Spinner } from './ui';
import { useI18n } from '../i18n';
import { classNames, formatPing, formatTimer, pingTone, splitServerTitle, stripFlag } from '../lib/format';

export type Tone = 'idle' | 'connected' | 'warn' | 'danger' | 'muted';

/** Live elapsed session time. Counts only while actually connected; pauses offline. */
export function useSessionElapsed(tunnel: TunnelSnapshot | null): number {
  const [, force] = useState(0);
  const running = !!tunnel && tunnel.sessionSince != null;
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => force((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, [running]);
  if (!tunnel) return 0;
  return tunnel.sessionBaseMs + (tunnel.sessionSince != null ? Math.max(0, Date.now() - tunnel.sessionSince) : 0);
}

export function phaseTone(phase: TunnelPhase): Tone {
  switch (phase) {
    case 'connected':
      return 'connected';
    case 'degraded':
      return 'warn';
    case 'failed':
      return 'danger';
    case 'waiting-network':
      return 'muted';
    default:
      return 'idle';
  }
}

export function phaseLabel(t: ReturnType<typeof useI18n>['t'], tunnel: TunnelSnapshot): { text: string; sub?: string } {
  switch (tunnel.phase) {
    case 'disconnected':
      return { text: t('phase.disconnected'), sub: t('home.tapConnect') };
    case 'connecting':
      return { text: t('phase.connecting'), sub: tunnel.targetServerName ? stripFlag(tunnel.targetServerName) : undefined };
    case 'connected':
      return { text: t('phase.connected'), sub: t('home.tapDisconnect') };
    case 'degraded':
      return { text: t('phase.degraded'), sub: tunnel.failoverPausedUntil ? undefined : t('home.degradedHint') };
    case 'switching':
      return tunnel.targetServerName
        ? { text: t('phase.switchingTo', { name: stripFlag(tunnel.targetServerName) }) }
        : { text: t('phase.searching') };
    case 'reconnecting':
      return { text: t('phase.reconnecting'), sub: tunnel.attempt > 0 ? t('home.reconnectingHint', { n: tunnel.attempt }) : undefined };
    case 'waiting-network':
      return { text: t('phase.waiting-network'), sub: t('home.offlineHint') };
    case 'disconnecting':
      return { text: t('phase.disconnecting') };
    case 'failed': {
      const key = tunnel.lastError ? (`err.${tunnel.lastError}` as const) : null;
      const localized = key ? t(key as never) : '';
      return { text: localized && localized !== key ? localized : t('phase.failed'), sub: t('home.retryHint') };
    }
  }
}

function isBusy(phase: TunnelPhase): boolean {
  return phase === 'connecting' || phase === 'switching' || phase === 'reconnecting' || phase === 'disconnecting';
}

/** Classic round control (Happ-like). Carries the timer inside when connected. */
export function RoundControl({ tunnel, onToggle }: { tunnel: TunnelSnapshot; onToggle: () => void }) {
  const { t } = useI18n();
  const elapsed = useSessionElapsed(tunnel);
  const tone = phaseTone(tunnel.phase);
  const busy = isBusy(tunnel.phase);
  const label = phaseLabel(t, tunnel);
  const showTimer = tunnel.phase === 'connected' || tunnel.phase === 'degraded' || tunnel.phase === 'switching';
  const pausedElapsed = tunnel.phase === 'waiting-network' ? tunnel.sessionBaseMs : 0;

  return (
    <button
      type="button"
      className="round-ctl"
      data-tone={tone}
      onClick={onToggle}
      aria-label={`${label.text}. ${label.sub ?? ''}`}
      aria-live="polite"
    >
      <span className={classNames('round-ctl__ring')} aria-hidden="true">
        <svg viewBox="0 0 154 154" fill="none">
          {/* Hairline ring. No marker on it in idle/connected states — only the spinning arc
              while the engine is busy, and a warn-coloured ring when the link is degraded. */}
          <circle
            cx="77"
            cy="77"
            r="76"
            stroke={tunnel.phase === 'degraded' ? 'var(--warn)' : 'currentColor'}
            strokeOpacity={tunnel.phase === 'degraded' ? 0.85 : 0.14}
            strokeWidth={tunnel.phase === 'degraded' ? 1.8 : 1.4}
          />
          {busy && (
            <g className={classNames('round-ctl__orbit', 'round-ctl__orbit--spinning')} style={{ transformOrigin: '77px 77px' }}>
              <path d="M 77 3 A 74 74 0 0 1 141 41" stroke="currentColor" strokeOpacity="0.75" strokeWidth="2" strokeLinecap="round" />
            </g>
          )}
        </svg>
      </span>
      <span className="round-ctl__content">
        {tunnel.phase === 'disconnected' && <Icon name="power" size={36} stroke={1.7} />}
        {tunnel.phase === 'failed' && <Icon name="power" size={34} stroke={1.7} />}
        {tunnel.phase === 'disconnecting' && <Spinner />}
        {tunnel.phase === 'connecting' && (
          <>
            <Icon name="power" size={30} stroke={1.7} style={{ opacity: 0.55 }} />
            {tunnel.targetServerName && <span className="round-ctl__sub">{stripFlag(tunnel.targetServerName)}</span>}
          </>
        )}
        {tunnel.phase === 'reconnecting' && <Spinner />}
        {tunnel.phase === 'waiting-network' && (
          <>
            <Icon name="wifi-off" size={30} stroke={1.7} />
            {pausedElapsed > 0 && <span className="round-ctl__sub t-num">{formatTimer(pausedElapsed)}</span>}
          </>
        )}
        {(showTimer || tunnel.phase === 'reconnecting') && (
          <>
            {tunnel.phase === 'reconnecting' ? (
              <span className="round-ctl__sub">{t('phase.reconnecting')}</span>
            ) : (
              <>
                <span className="round-ctl__timer">{formatTimer(elapsed)}</span>
                {tunnel.phase === 'switching' && tunnel.targetServerName && (
                  <span className="round-ctl__sub">{stripFlag(tunnel.targetServerName)}</span>
                )}
                {tunnel.phase === 'degraded' && <span className="round-ctl__sub">{t('home.degradedHint')}</span>}
              </>
            )}
          </>
        )}
      </span>
    </button>
  );
}

/** Thumb-zone capsule control used in the "under the thumb" placement. */
export function CapsuleControl({ tunnel, onToggle }: { tunnel: TunnelSnapshot; onToggle: () => void }) {
  const { t } = useI18n();
  const tone = phaseTone(tunnel.phase);
  const busy = isBusy(tunnel.phase);
  const label = phaseLabel(t, tunnel);
  let text = t('action.connect');
  if (tunnel.phase === 'connecting') text = t('phase.connecting');
  else if (tunnel.phase === 'switching')
    text = tunnel.targetServerName ? t('phase.switchingTo', { name: stripFlag(tunnel.targetServerName) }) : t('phase.searching');
  else if (tunnel.phase === 'connected' || tunnel.phase === 'degraded') text = t('action.disconnect');
  else if (tunnel.phase === 'reconnecting') text = t('phase.reconnecting');
  else if (tunnel.phase === 'waiting-network') text = t('phase.waiting-network');
  else if (tunnel.phase === 'disconnecting') text = t('phase.disconnecting');
  else if (tunnel.phase === 'failed') text = t('action.retry');

  return (
    <button
      type="button"
      className="capsule-ctl"
      data-tone={tone}
      onClick={onToggle}
      disabled={tunnel.phase === 'disconnecting'}
      aria-label={text}
    >
      {busy && tunnel.phase !== 'disconnecting' ? (
        <Spinner small />
      ) : tunnel.phase === 'disconnected' ? (
        <Icon name="power" size={21} stroke={1.9} />
      ) : tunnel.phase === 'waiting-network' ? (
        <Icon name="wifi-off" size={21} stroke={1.8} />
      ) : tunnel.phase === 'failed' ? (
        <Icon name="refresh" size={20} stroke={1.9} />
      ) : (
        <span className="capsule-ctl__dot" aria-hidden="true" />
      )}
      <span>{text}</span>
    </button>
  );
}

/** Prominent latency readout for Home. Tap = measure again. */
export function PingReadout({
  ping,
  serverId,
  onTap,
}: {
  ping: PingState;
  serverId: string | null;
  onTap: () => void;
}) {
  const { t, lang } = useI18n();
  const mine = ping.serverId === serverId ? ping : null;
  const ms = mine?.ms ?? null;
  const measuring = !!mine?.measuring;
  const tone = pingTone(ms);
  const muted = ms == null;
  const unit = lang === 'ru' ? 'мс' : 'ms';
  let caption = t('home.ping');
  if (measuring) caption = `${t('home.ping')} · ${t('home.measuring')}`;
  else if (mine?.lossPct != null) caption = `${t('home.ping')} · ${t('home.loss')} ${mine.lossPct}%`;
  else caption = `${t('home.ping')} · ${t('home.pingTap')}`;
  return (
    <button
      type="button"
      className="ping-readout"
      data-tone={tone ?? undefined}
      data-muted={muted}
      onClick={onTap}
      title={t('home.pingTap')}
      aria-label={`${t('home.ping')}: ${formatPing(ms)}. ${t('home.pingTap')}`}
    >
      <span className="ping-readout__main">
        <span className="ping-readout__num">{measuring ? '…' : ms != null ? Math.round(ms) : '—'}</span>
        {!measuring && ms != null && <span className="ping-readout__unit">{unit}</span>}
      </span>
      <span className="ping-readout__caption">
        <span className="ping-dot" data-tone={tone ?? undefined} data-pulse={measuring ? 'true' : undefined} />
        {caption}
      </span>
    </button>
  );
}

/** The selected-server card. Tapping opens the server list. */
export function ServerCard({
  server,
  subscriptionName,
  onClick,
  badge,
}: {
  server: ServerProfile | null;
  subscriptionName: string | null;
  onClick: () => void;
  badge?: React.ReactNode;
}) {
  const { t } = useI18n();
  if (!server) {
    return (
      <button type="button" className="server-card server-card--empty" onClick={onClick}>
        <FlagTile code={null} size={42} radius={13} />
        <span className="server-card__text">
          <span className="server-card__name" style={{ color: 'var(--text-2)' }}>
            {t('home.serverFallback')}
          </span>
        </span>
        <Icon name="plus" size={20} className="server-card__chev" />
      </button>
    );
  }
  const { flag, title } = splitServerTitle(server.name);
  const code = flag ?? server.countryCode;
  return (
    <button type="button" className="server-card" onClick={onClick}>
      <FlagTile code={code} size={42} radius={13} />
      <span className="server-card__text">
        <span className="server-card__sub">
          {subscriptionName ? `${subscriptionName} →` : `${t('home.manual')} · ${server.type.toUpperCase()}`}
        </span>
        <span className="server-card__name">{title}</span>
      </span>
      {badge}
      <Icon name="chevron-right" size={20} className="server-card__chev" />
    </button>
  );
}

export type TabId = 'home' | 'stats' | 'settings';

export function TabBar({ tab, onChange }: { tab: TabId; onChange: (t: TabId) => void }) {
  const { t } = useI18n();
  const items: { id: TabId; icon: 'home' | 'chart' | 'gear'; label: string }[] = [
    { id: 'home', icon: 'home', label: t('tab.home') },
    { id: 'stats', icon: 'chart', label: t('tab.stats') },
    { id: 'settings', icon: 'gear', label: t('tab.settings') },
  ];
  return (
    <nav className="tabbar" role="tablist" aria-label="Detent">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="tab"
          aria-selected={tab === it.id}
          className="tabbar__item"
          onClick={() => onChange(it.id)}
        >
          <span className="tabbar__icon">
            <Icon name={it.icon} size={22} stroke={tab === it.id ? 1.9 : 1.7} />
          </span>
          <span>{it.label}</span>
        </button>
      ))}
    </nav>
  );
}
