import type { AccentColor, TunnelPhase } from '../shared/types';

/** Phases in which the VPN is switched on (tray icon takes the accent colour). */
export const TRAY_ON_PHASES: readonly TunnelPhase[] = [
  'connecting',
  'connected',
  'degraded',
  'switching',
  'reconnecting',
  'waiting-network',
  'disconnecting',
];

/**
 * Tray icon file for the current state.
 * `darkTaskbar` (nativeTheme.shouldUseDarkColors) picks the brighter `-light` variant for dark
 * taskbars; `-dark` is the deeper variant for light taskbars. Idle icons are neutral grey.
 */
export function trayIconName(phase: TunnelPhase, accent: AccentColor, darkTaskbar: boolean): string {
  const variant = darkTaskbar ? 'light' : 'dark';
  return TRAY_ON_PHASES.includes(phase) ? `tray-${accent}-${variant}.ico` : `tray-idle-${variant}.ico`;
}
