import { describe, expect, it } from 'vitest';
import { sanitizeSettings } from '../../electron/data/store';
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
