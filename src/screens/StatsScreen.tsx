import { useEffect, useMemo, useState } from 'react';
import type { ConnectionEntry, ConnectionsState, EngineEvent } from '@shared/types';
import { DailyBars, TrafficChart } from '../components/charts';
import { Icon } from '../components/Icon';
import { useSessionElapsed } from '../components/controls';
import { Segmented, Spinner } from '../components/ui';
import { useI18n } from '../i18n';
import { eventText } from '../lib/events';
import { formatBytes, formatDurationShort, formatSpeed, formatTimeHM, stripFlag } from '../lib/format';
import { store, useStore } from '../state/store';

export function StatsScreen() {
  const { t } = useI18n();
  const statsTab = useStore((s) => s.statsTab);
  const showInspector = useStore((s) => s.settings.showInspector);
  const tunnel = useStore((s) => s.tunnel);
  const events = tunnel?.events ?? [];

  return (
    <div className="stats screen-enter">
      <div className="stats__inner">
        <div className="stats__head">
          <h1 className="t-large">{t('stats.title')}</h1>
          {showInspector && (
            <Segmented
              value={statsTab}
              onChange={(v) => store.setStatsTab(v)}
              options={[
                { value: 'overview', label: t('stats.overview') },
                { value: 'connections', label: t('stats.connections') },
              ]}
              ariaLabel={t('stats.title')}
            />
          )}
        </div>
      </div>
      <div className="stats__scroll">
        <div className="stats__inner">
          {!showInspector || statsTab === 'overview' ? <Overview events={events} /> : <Inspector />}
        </div>
      </div>
    </div>
  );
}

function Overview({ events }: { events: EngineEvent[] }) {
  const { t, lang } = useI18n();
  const traffic = useStore((s) => s.traffic);
  const tunnel = useStore((s) => s.tunnel);
  const showInspector = useStore((s) => s.settings.showInspector);
  const elapsed = useSessionElapsed(tunnel);

  const connected = tunnel?.phase === 'connected' || tunnel?.phase === 'degraded' || tunnel?.phase === 'switching';
  const serverName = tunnel?.serverName ? stripFlag(tunnel.serverName) : null;
  const todayTotal = traffic.todayDown + traffic.todayUp;
  const recent = useMemo(() => [...events].reverse().slice(0, 6), [events]);
  const hiddenInspectorNote = !showInspector;

  return (
    <div className="stats__cards">
      {/* Speed now */}
      <section className="card stats-card">
        <div className="stats-card__head">
          <div className="stats-card__title">{t('stats.speedNow')}</div>
          <div className="stats-card__meta" data-live={connected || undefined}>
            <span className="ping-dot" data-tone={connected ? 'good' : undefined} data-pulse={connected ? 'true' : undefined} />
            {connected ? t('phase.connected') : t('phase.disconnected')}
          </div>
        </div>
        <div className="speed-row">
          <div className="speed-cell">
            <div className="speed-cell__label">
              <Icon name="arrow-down" size={14} stroke={2} />
              {t('stats.download')}
            </div>
            <div className="speed-cell__value t-num">{formatSpeed(traffic.downBps, lang)}</div>
          </div>
          <div className="speed-cell">
            <div className="speed-cell__label">
              <Icon name="arrow-up" size={14} stroke={2} />
              {t('stats.upload')}
            </div>
            <div className="speed-cell__value t-num">{formatSpeed(traffic.upBps, lang)}</div>
          </div>
        </div>
        <TrafficChart history={traffic.history} live={connected} />
      </section>

      {/* Session + today */}
      <div className="stats-grid">
        <section className="card stats-card stats-card--compact">
          <div className="stats-card__title">{t('stats.session')}</div>
          <div className="stat-big t-num">{formatDurationShort(elapsed, lang)}</div>
          <div className="stat-sub ellipsis">{serverName ?? '—'}</div>
          <div className="stat-pair">
            <span>
              <Icon name="arrow-down" size={12} stroke={2.2} /> {formatBytes(traffic.sessionDown, lang)}
            </span>
            <span>
              <Icon name="arrow-up" size={12} stroke={2.2} /> {formatBytes(traffic.sessionUp, lang)}
            </span>
          </div>
        </section>
        <section className="card stats-card stats-card--compact">
          <div className="stats-card__title">{t('stats.today')}</div>
          <div className="stat-big t-num">{formatBytes(todayTotal, lang)}</div>
          <div className="stat-sub">
            {t('stats.total')} · {connected ? t('phase.connected').toLowerCase() : t('phase.disconnected').toLowerCase()}
          </div>
          <div className="stat-pair">
            <span>
              <Icon name="arrow-down" size={12} stroke={2.2} /> {formatBytes(traffic.todayDown, lang)}
            </span>
            <span>
              <Icon name="arrow-up" size={12} stroke={2.2} /> {formatBytes(traffic.todayUp, lang)}
            </span>
          </div>
        </section>
      </div>

      {/* 14 days */}
      <section className="card stats-card">
        <div className="stats-card__head">
          <div className="stats-card__title">{t('stats.twoWeeks')}</div>
          <div className="stats-card__meta">
            {formatBytes(traffic.daily.slice(-14).reduce((a, d) => a + d.down + d.up, 0), lang)}
          </div>
        </div>
        <DailyBars daily={traffic.daily} />
      </section>

      {/* Events */}
      <section className="card stats-card">
        <div className="stats-card__title" style={{ marginBottom: 8 }}>
          {t('stats.events')}
        </div>
        {recent.length === 0 ? (
          <div className="stats-empty-line">{t('stats.noEvents')}</div>
        ) : (
          <div className="events">
            {recent.map((ev, i) => (
              <div className="event-row" key={`${ev.ts}-${i}`}>
                <span className="event-row__time t-num">{formatTimeHM(ev.ts)}</span>
                <span className="event-row__dot" data-kind={ev.kind} />
                <span className="event-row__text">{eventText(t, ev)}</span>
              </div>
            ))}
          </div>
        )}
        {hiddenInspectorNote && <div className="stats-footnote">{t('stats.connectionsPaused')}</div>}
      </section>
    </div>
  );
}

function Inspector() {
  const { t, lang } = useI18n();
  const tunnel = useStore((s) => s.tunnel);
  const servers = useStore((s) => s.servers);
  const connections = useStore((s) => s.connections);
  const [loading, setLoading] = useState(true);

  const alive = tunnel?.phase === 'connected' || tunnel?.phase === 'degraded' || tunnel?.phase === 'switching';

  useEffect(() => {
    let cancelled = false;
    // Nothing is running behind a disconnected tunnel: drop the previous session's list and stop polling.
    if (!alive) {
      setLoading(false);
      store.setConnections({ entries: [], uploadTotal: 0, downloadTotal: 0, at: Date.now() });
      return () => {
        cancelled = true;
      };
    }
    const poll = async () => {
      if (document.hidden) return; // hidden in the tray: don't poll the core
      const res = await store.command({ type: 'getConnections' });
      if (cancelled) return;
      setLoading(false);
      if (res.ok && res.data) store.setConnections(res.data as ConnectionsState);
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1300);
    const onVis = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [alive]);

  const chainLabel = (chains: string[]): { text: string; kind: 'direct' | 'block' | 'proxy' } => {
    const flat = chains.join(' ');
    if (/\bdirect\b/i.test(flat) || chains.includes('direct')) return { text: t('stats.direct'), kind: 'direct' };
    if (/block|reject/i.test(flat)) return { text: t('stats.blocked'), kind: 'block' };
    for (const c of chains) {
      const m = c.match(/^s[-:](.+)$/);
      if (m) {
        const srv = servers.find((s) => s.id === m[1] || `s-${s.id}` === c || `s-${s.id.replace(/[^A-Za-z0-9_-]/g, '_')}` === c);
        if (srv) return { text: stripFlag(srv.name), kind: 'proxy' };
      }
    }
    return { text: t('stats.proxy'), kind: 'proxy' };
  };

  const entries = connections.entries;

  return (
    <div className="inspector">
      <div className="inspector__bar">
        <div className="inspector__count">
          {t('stats.active', { n: entries.length })}
          {entries.length > 0 && (
            <span className="inspector__totals t-num">
              <Icon name="arrow-down" size={11} stroke={2.2} /> {formatBytes(connections.downloadTotal, lang)} <Icon name="arrow-up" size={11} stroke={2.2} /> {formatBytes(connections.uploadTotal, lang)}
            </span>
          )}
        </div>
        {entries.length > 0 && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void store.command({ type: 'closeAllConnections' })}>
            {t('stats.closeAll')}
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="empty" style={{ paddingTop: 44 }}>
          <div className="empty__icon">{loading ? <Spinner /> : <Icon name="list" size={38} stroke={1.4} />}</div>
          <div className="empty__title">{alive ? t('stats.noConnections') : t('phase.disconnected')}</div>
          <div className="empty__hint">{t('stats.noConnectionsHint')}</div>
        </div>
      ) : (
        <div className="card conn-list">
          {entries.map((c) => (
            <ConnRow key={c.id} c={c} chain={chainLabel(c.chains)} onClose={() => void store.command({ type: 'closeConnection', id: c.id })} />
          ))}
        </div>
      )}
    </div>
  );
}

function ConnRow({
  c,
  chain,
  onClose,
}: {
  c: ConnectionEntry;
  chain: { text: string; kind: 'direct' | 'block' | 'proxy' };
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const host = c.host || c.destinationIP || '—';
  const isDefaultRule = !c.rule || c.rule === 'Match' || c.rule === 'match' || c.rule === 'default';
  const ruleText = !isDefaultRule && c.rulePayload ? c.rulePayload : null;
  return (
    <div className="conn-row">
      <div className="conn-row__main">
        <div className="conn-row__host ellipsis">{host}</div>
        <div className="conn-row__meta ellipsis">
          <span className="conn-badge" data-kind={chain.kind}>
            {chain.text}
          </span>
          {ruleText && <span className="conn-row__rule">{ruleText}</span>}
          <span className="conn-row__addr t-num">
            {c.destinationIP}
            {c.destinationPort ? `:${c.destinationPort}` : ''}
          </span>
        </div>
      </div>
      <div className="conn-row__sizes t-num">
        <span>
          <Icon name="arrow-down" size={11} stroke={2.2} /> {formatBytes(c.download, lang)}
        </span>
        <span>
          <Icon name="arrow-up" size={11} stroke={2.2} /> {formatBytes(c.upload, lang)}
        </span>
      </div>
      <button type="button" className="conn-row__close" aria-label={t('stats.closeConn')} title={t('stats.closeConn')} onClick={onClose}>
        <Icon name="close" size={14} stroke={2} />
      </button>
    </div>
  );
}
