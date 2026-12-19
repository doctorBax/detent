import { useEffect, useRef } from 'react';
import type { LogLine } from '@shared/types';
import { Icon } from '../components/Icon';
import { useI18n } from '../i18n';
import { pad2 } from '../lib/format';
import { store, useStore } from '../state/store';

function fmt(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function LogsScreen() {
  const { t } = useI18n();
  const logs = useStore((s) => s.logs);
  const boxRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  useEffect(() => {
    const fetchLogs = () =>
      store.command({ type: 'getLogs' }).then((res) => {
        if (res.ok && Array.isArray(res.data)) store.setLogs(res.data as LogLine[]);
      });
    void fetchLogs();
    // Do not poll while the window is hidden in the tray; refresh as soon as it is shown again.
    const id = window.setInterval(() => {
      if (!document.hidden) void fetchLogs();
    }, 1500);
    const onVis = () => {
      if (!document.hidden) void fetchLogs();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    const el = boxRef.current;
    // Follow new lines only while the user is at the bottom; reading history must not be interrupted.
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(logs.map((l) => `${fmt(l.ts)} [${l.source}/${l.level}] ${l.text}`).join('\n'));
      store.toast(t('toast.copied'));
    } catch {
      store.toast(t('toast.copyFailed'), 'error');
    }
  };

  return (
    <div className="push screen-enter">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={() => store.push('settings-data')}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{t('settings.dataBack')}</span>
        </button>
        <div className="push__title">{t('logs.title')}</div>
        <div className="push__actions">
          <button type="button" className="icon-btn" aria-label={t('logs.copyAll')} title={t('logs.copyAll')} onClick={() => void copyAll()} disabled={logs.length === 0}>
            <Icon name="copy" size={17} />
          </button>
        </div>
      </div>
      <div
        className="push__scroll logs-scroll"
        ref={boxRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}
      >
        {logs.length === 0 ? (
          <div className="empty" style={{ paddingTop: 60 }}>
            <div className="empty__icon">
              <Icon name="list" size={38} stroke={1.4} />
            </div>
            <div className="empty__hint">{t('logs.empty')}</div>
          </div>
        ) : (
          <div className="logs">
            {logs.map((l, i) => (
              <div className="log-line" key={i} data-level={l.level}>
                <span className="log-line__time t-num">{fmt(l.ts)}</span>
                <span className="log-line__src">{l.source === 'core' ? t('logs.core') : t('logs.app')}</span>
                <span className="log-line__text">{l.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
