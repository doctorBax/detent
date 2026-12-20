import { describe, expect, it } from 'vitest';
import { ANALYTICS_ENDPOINT, buildAnalyticsPayload, sanitizeAnalyticsContext, sanitizeAnalyticsText } from '../../shared/analytics';
import { ErrorReporter } from '../../electron/analytics';

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe('analytics sanitization', () => {
  it('strips URL paths/queries (subscription tokens) and user home directories', () => {
    const raw = 'fetch failed for https://panel.example/sub/abcdef?token=secret123\nC:\\Users\\Alice\\AppData\\x /Users/bob/file /home/carol/x';
    const s = sanitizeAnalyticsText(raw);
    expect(s).not.toContain('abcdef');
    expect(s).not.toContain('secret123');
    expect(s).not.toContain('Alice');
    expect(s).not.toContain('bob');
    expect(s).not.toContain('carol');
    expect(s).toContain('https://panel.example/…');
    expect(s).toContain('%USERPROFILE%');
  });

  it('bounds text length and drops control characters', () => {
    const s = sanitizeAnalyticsText('a\u0000b' + 'x'.repeat(500), 50, false);
    expect(s.length).toBeLessThanOrEqual(50);
    expect(s).not.toContain('\u0000');
  });

  it('keeps only primitive context fields and strips secrets inside them', () => {
    const ctx = sanitizeAnalyticsContext({
      action: 'addSubscription',
      url: 'https://user:pass@example.com/secret',
      nested: { ok: true, link: 'https://example.com/token' },
      fn: () => 1,
    });
    expect(ctx.action).toBe('addSubscription');
    expect(ctx.url).toBe('https://example.com/…');
    expect(ctx.nested).toEqual({ ok: true, link: 'https://example.com/…' });
    expect('fn' in ctx).toBe(false);
  });

  it('builds the server payload shape', () => {
    const p = buildAnalyticsPayload(
      { appVersion: '0.1.13', platform: 'darwin', arch: 'arm64', osRelease: '24.6.0', language: 'ru-RU' },
      'subscription',
      'Сеть недоступна: fetch failed',
      { action: 'updateSubscription' },
    );
    expect(p.v).toBe(1);
    expect(p.appVersion).toBe('0.1.13');
    expect(p.source).toBe('subscription');
    expect(p.context).toEqual({ action: 'updateSubscription' });
    expect(String(p.occurredAt)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('ErrorReporter', () => {
  it('does not send anything while disabled (default)', async () => {
    const calls: unknown[] = [];
    const r = new ErrorReporter({
      appVersion: '0.1.13',
      systemLocale: 'ru-RU',
      enabled: () => false,
      language: () => 'system',
      fetcher: async (url, init) => {
        calls.push({ url, init });
        return new Response('{}', { status: 201 });
      },
    });
    r.report('app', 'boom');
    await wait();
    expect(calls).toHaveLength(0);
  });

  it('posts sanitized reports over the configured endpoint when enabled', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const r = new ErrorReporter({
      appVersion: '0.1.13',
      systemLocale: 'en-US',
      enabled: () => true,
      language: () => 'system',
      fetcher: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response('{"ok":true}', { status: 201 });
      },
    });
    r.report('subscription', 'Сеть недоступна: https://example.com/sub?token=abc', { action: 'addSubscription' });
    await wait();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(ANALYTICS_ENDPOINT);
    expect(String(calls[0].body.message)).not.toContain('token=abc');
    expect(calls[0].body.platform).toBe(process.platform);
    expect(calls[0].body.language).toBe('en-US');
    expect(calls[0].body.context).toEqual({ action: 'addSubscription' });
  });
});
