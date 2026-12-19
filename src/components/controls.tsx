import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AccentColor, PingState, ServerProfile, TunnelPhase, TunnelSnapshot } from '@shared/types';
import { Icon } from './Icon';
import { OrbLabelCanvas, OrbSphere, type OrbLabel } from './Orb';
import { FlagTile } from './ui';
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

/**
 * Classic round control (top placement): a glossy orb matching the app icon.
 * The active orb follows the accent palette; the idle orb is dark grey and keeps its highlights.
 * The timer / power / wifi glyph is flat and wrapped over the sphere surface.
 */
export function RoundControl({ tunnel, onToggle, accent }: { tunnel: TunnelSnapshot; onToggle: () => void; accent: AccentColor }) {
  const { t } = useI18n();
  const elapsed = useSessionElapsed(tunnel);
  const tone = phaseTone(tunnel.phase);
  const busy = isBusy(tunnel.phase);
  const label = phaseLabel(t, tunnel);
  const showTimer = tunnel.phase === 'connected' || tunnel.phase === 'degraded' || tunnel.phase === 'switching';

  const idleLabel: OrbLabel = tunnel.phase === 'waiting-network' ? { kind: 'wifiOff' } : { kind: 'power' };
  const timerLabel: OrbLabel = { kind: 'timer', text: formatTimer(showTimer ? elapsed : 0) };

  return (
    <button
      type="button"
      className="round-ctl"
      data-tone={tone}
      data-orb={showTimer ? 'active' : 'idle'}
      data-accent={accent}
      onClick={onToggle}
      aria-label={`${label.text}. ${label.sub ?? ''}`}
      aria-live="polite"
    >
      {/* Both layers stay mounted: switching state cross-fades grey ↔ accent and icon ↔ timer. */}
      <OrbSphere accent={accent} active={false} />
      <OrbSphere accent={accent} active />
      <OrbLabelCanvas label={idleLabel} layer="idle" />
      <OrbLabelCanvas label={timerLabel} layer="active" />
      {showTimer && <span className="round-ctl__timer sr-only">{formatTimer(elapsed)}</span>}
      {busy && (
        <span className="round-ctl__ring" aria-hidden="true">
          <svg viewBox="0 0 154 154" fill="none">
            <g className={classNames('round-ctl__orbit', 'round-ctl__orbit--spinning')} style={{ transformOrigin: '77px 77px' }}>
              <path d="M 77 3 A 74 74 0 0 1 141 41" stroke="currentColor" strokeOpacity="0.8" strokeWidth="2" strokeLinecap="round" />
            </g>
          </svg>
        </span>
      )}
    </button>
  );
}

/**
 * Thumb-placement control: the same glossy orb as the top control (grey with highlights when
 * idle, accent sphere when connected), but its flat white wrapped label is the action word
 * ("Подключить" / "Disconnect") instead of the session timer or an icon.
 */
export function CapsuleControl({
  tunnel,
  onToggle,
  accent,
}: {
  tunnel: TunnelSnapshot;
  onToggle: () => void;
  accent: AccentColor;
}) {
  const { t } = useI18n();
  const tone = phaseTone(tunnel.phase);
  const busy = isBusy(tunnel.phase);
  let text = t('action.connect');
  if (tunnel.phase === 'connecting') text = t('phase.connecting');
  else if (tunnel.phase === 'switching')
    text = tunnel.targetServerName ? t('phase.switchingTo', { name: stripFlag(tunnel.targetServerName) }) : t('phase.searching');
  else if (tunnel.phase === 'connected' || tunnel.phase === 'degraded') text = t('action.disconnect');
  else if (tunnel.phase === 'reconnecting') text = t('phase.reconnecting');
  else if (tunnel.phase === 'waiting-network') text = t('phase.waiting-network');
  else if (tunnel.phase === 'disconnecting') text = t('phase.disconnecting');
  else if (tunnel.phase === 'failed') text = t('action.retry');
  const activeOrb = tunnel.phase === 'connected' || tunnel.phase === 'degraded' || tunnel.phase === 'switching';
  const caption: OrbLabel = { kind: 'text', text };

  return (
    <button
      type="button"
      className="capsule-ctl"
      data-tone={tone}
      data-orb={activeOrb ? 'active' : 'idle'}
      data-accent={accent}
      onClick={onToggle}
      disabled={tunnel.phase === 'disconnecting'}
      aria-label={text}
    >
      <OrbSphere accent={accent} active={false} />
      <OrbSphere accent={accent} active />
      <OrbLabelCanvas label={caption} layer="idle" />
      <OrbLabelCanvas label={caption} layer="active" />
      <span className="sr-only">{text}</span>
      {busy && (
        <span className="round-ctl__ring" aria-hidden="true">
          <svg viewBox="0 0 154 154" fill="none">
            <g className={classNames('round-ctl__orbit', 'round-ctl__orbit--spinning')} style={{ transformOrigin: '77px 77px' }}>
              <path d="M 77 3 A 74 74 0 0 1 141 41" stroke="currentColor" strokeOpacity="0.8" strokeWidth="2" strokeLinecap="round" />
            </g>
          </svg>
        </span>
      )}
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
  if (measuring) caption = `${t('home.ping')}, ${t('home.measuring')}`;
  else if (mine?.lossPct != null) caption = `${t('home.ping')}, ${t('home.loss')} ${mine.lossPct}%`;
  else caption = `${t('home.ping')}, ${t('home.pingTap')}`;
  const numKey = measuring ? 'measuring' : ms != null ? String(Math.round(ms)) : 'none';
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
        <span className="ping-readout__num" key={numKey}>
          {measuring ? '…' : ms != null ? Math.round(ms) : '—'}
        </span>
        {!measuring && ms != null && <span className="ping-readout__unit">{unit}</span>}
      </span>
      <span className="ping-readout__caption">{caption}</span>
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
          {subscriptionName ?? `${t('home.manual')}, ${server.type.toUpperCase()}`}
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
  const navRef = useRef<HTMLElement>(null);
  const iconRefs = useRef<Record<TabId, HTMLSpanElement | null>>({ home: null, stats: null, settings: null });
  const [pill, setPill] = useState<{ x: number; y: number } | null>(null);
  const [pillAnimated, setPillAnimated] = useState(false);

  const measure = useCallback(() => {
    const nav = navRef.current;
    const icon = iconRefs.current[tab];
    if (!nav || !icon) return;
    const nr = nav.getBoundingClientRect();
    const ir = icon.getBoundingClientRect();
    setPill({ x: ir.left - nr.left, y: ir.top - nr.top });
  }, [tab]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    let raf = 0;
    // Arm the slide only after the first position is painted so the pill never flies in from 0,0.
    raf = requestAnimationFrame(() => setPillAnimated(true));
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && navRef.current) {
      ro = new ResizeObserver(() => measure());
      ro.observe(navRef.current);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [measure]);

  return (
    <nav className="tabbar" role="tablist" aria-label="Detent" ref={navRef}>
      <span
        className={classNames('tabbar__pill', pillAnimated && 'tabbar__pill--animated')}
        style={pill ? { transform: `translate3d(${pill.x}px, ${pill.y}px, 0)` } : undefined}
        aria-hidden="true"
      />
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="tab"
          aria-selected={tab === it.id}
          className="tabbar__item"
          onClick={() => onChange(it.id)}
        >
          <span
            className="tabbar__icon"
            ref={(el) => {
              iconRefs.current[it.id] = el;
            }}
          >
            <Icon name={it.icon} size={22} stroke={tab === it.id ? 1.9 : 1.7} />
          </span>
          <span>{it.label}</span>
        </button>
      ))}
    </nav>
  );
}
