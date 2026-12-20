import type { AppInfo, AppSettings, ConnectionMode, RoutingMode } from '@shared/types';
import type { TFunc } from '../i18n';
import { store } from '../state/store';
import { isAndroid } from './platform';

/**
 * Apply a routing-mode choice. On desktop, picking "all traffic" while in system-proxy mode
 * explains that Steam/games ignore the Windows proxy and asks for explicit confirmation (OK)
 * before switching to TUN (which may trigger UAC + relaunch). Nothing changes until OK is pressed.
 */
export function applyRoutingMode(mode: RoutingMode, settings: AppSettings, appInfo: AppInfo, t: TFunc): void {
  if (mode === settings.routingMode) return;
  if (mode === 'all' && settings.connectionMode === 'system-proxy' && !isAndroid() && appInfo.platform !== 'darwin') {
    store.askConfirm({
      message: t(appInfo.isElevated ? 'tun.promptAllElevated' : 'tun.promptAll'),
      confirmLabel: t('confirm.ok'),
      cancelLabel: t('action.cancel'),
      onConfirm: () => {
        void store.command({ type: 'updateSettings', patch: { routingMode: 'all', connectionMode: 'tun' } });
      },
    });
    return;
  }
  void store.command({ type: 'updateSettings', patch: { routingMode: mode } });
}

/**
 * Apply a connection-mode choice. On desktop, switching to TUN without administrator rights shows
 * a confirmation dialog; the app only requests UAC / relaunches after the user presses OK.
 */
export function applyConnectionMode(mode: ConnectionMode, settings: AppSettings, appInfo: AppInfo, t: TFunc): void {
  if (mode === settings.connectionMode) return;
  if (appInfo.platform === 'darwin') return; // macOS port: system proxy only
  if (mode === 'tun' && !appInfo.isElevated && !isAndroid()) {
    store.askConfirm({
      message: t('tun.promptAdmin'),
      confirmLabel: t('confirm.ok'),
      cancelLabel: t('action.cancel'),
      onConfirm: () => {
        void store.command({ type: 'updateSettings', patch: { connectionMode: 'tun' } });
      },
    });
    return;
  }
  void store.command({ type: 'updateSettings', patch: { connectionMode: mode } });
}
