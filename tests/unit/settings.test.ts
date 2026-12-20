import { describe, expect, it } from 'vitest';
import { sanitizeSettings } from '../../electron/data/store';
import { TRAY_ON_PHASES, trayIconName } from '../../electron/tray-state';
import { ACCENT_COLORS, normalizeAccent } from '../../shared/types';

describe('accent palette', () => {
  it('exposes the six selectable accents with green first', () => {
    expect(ACCENT_COLORS).toEqual(['green', 'blue', 'cyan', 'amber', 'pink', 'mono']);
  });

  it('defaults to green when nothing is stored', () => {
    expect(normalizeAccent(undefined, undefined)).toBe('green');
    expect(sanitizeSettings({}).accentColor).toBe('green');
  });

  it('accepts every palette value and rejects unknown ones', () => {
    for (const c of ACCENT_COLORS) expect(normalizeAccent(c)).toBe(c);
    expect(normalizeAccent('purple', true)).toBe('green');
    expect(normalizeAccent(42, false)).toBe('mono');
  });

  it('migrates the legacy boolean greenAccent=false to mono', () => {
    const s = sanitizeSettings({ greenAccent: false });
    expect(s.accentColor).toBe('mono');
    expect(s.greenAccent).toBe(false);
    expect(sanitizeSettings({ greenAccent: true }).accentColor).toBe('green');
  });

  it('derives the legacy greenAccent mirror from accentColor', () => {
    for (const c of ACCENT_COLORS) {
      const s = sanitizeSettings({ accentColor: c, greenAccent: c === 'mono' });
      expect(s.accentColor).toBe(c);
      expect(s.greenAccent).toBe(c !== 'mono');
    }
  });
});

describe('error report opt-in', () => {
  it('is off by default and only enabled by an explicit boolean true', () => {
    expect(sanitizeSettings({}).sendErrorReports).toBe(false);
    expect(sanitizeSettings({ sendErrorReports: undefined }).sendErrorReports).toBe(false);
    expect(sanitizeSettings({ sendErrorReports: 'yes' as unknown as boolean }).sendErrorReports).toBe(false);
    expect(sanitizeSettings({ sendErrorReports: true }).sendErrorReports).toBe(true);
  });
});

describe('tray icon state', () => {
  it('uses the grey idle icon while the VPN is off or failed', () => {
    expect(trayIconName('disconnected', 'green', true)).toBe('tray-idle-light.ico');
    expect(trayIconName('disconnected', 'blue', false)).toBe('tray-idle-dark.ico');
    expect(trayIconName('failed', 'pink', true)).toBe('tray-idle-light.ico');
  });

  it('uses the accent-coloured icon while the VPN is on', () => {
    for (const phase of TRAY_ON_PHASES) {
      expect(trayIconName(phase, 'amber', true)).toBe('tray-amber-light.ico');
      expect(trayIconName(phase, 'amber', false)).toBe('tray-amber-dark.ico');
    }
    expect(trayIconName('connected', 'blue', true)).toBe('tray-blue-light.ico');
    expect(trayIconName('connected', 'mono', false)).toBe('tray-mono-dark.ico');
  });
});
