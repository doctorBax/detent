import type { EngineEvent } from '@shared/types';
import type { TFunc } from '../i18n';
import { stripFlag } from './format';

/** Localized rendering of an engine event (RU/EN), falling back to the engine's own text. */
export function eventText(t: TFunc, ev: EngineEvent): string {
  try {
    switch (ev.kind) {
      case 'connect':
        return t('event.connect', { name: stripFlag(ev.name ?? '') });
      case 'connected':
        return t('event.connected', { name: stripFlag(ev.name ?? '') });
      case 'user-switch':
        return t('event.user-switch', { name: stripFlag(ev.name ?? '') });
      case 'failover-start':
        return t('event.failover-start', { from: stripFlag(ev.from ?? '—') });
      case 'failover-done':
        return t('event.failover-done', { from: stripFlag(ev.from ?? '—'), to: stripFlag(ev.to ?? '—') });
      case 'failover-failed':
        return ev.detail === 'final' ? t('event.failover-failed-final') : t('event.failover-failed');
      case 'failover-paused':
        return t('event.failover-paused');
      case 'network-offline':
        return t('event.network-offline');
      case 'network-online':
        return t('event.network-online');
      case 'core-restart':
        return t('event.core-restart', { n: ev.n ?? 0 });
      case 'recovered':
        return t('event.recovered');
      case 'restored':
        return t('event.restored');
      case 'disconnect':
        return t('event.disconnect');
      case 'info':
        if (ev.detail === 'switched') return t('event.switched', { name: stripFlag(ev.name ?? '') });
        if (ev.detail === 'failover-resumed') return t('event.failoverResumed');
        return ev.text;
      case 'failed': {
        if (ev.detail) {
          const key = `err.${ev.detail}` as Parameters<TFunc>[0];
          const tr = t(key);
          if (tr && tr !== key) return t('event.failed', { reason: tr });
        }
        return t('event.failed', { reason: ev.reason ?? ev.text });
      }
      default:
        return ev.text;
    }
  } catch {
    return ev.text;
  }
}
