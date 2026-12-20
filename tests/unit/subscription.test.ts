import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SubscriptionFetchError,
  fetchSubscription,
  fetchSubscriptionParsed,
  normalizeSubUrl,
  parseSubscriptionMeta,
} from '../../electron/profiles/subscription';

const identity = { userId: '12345678901234567890', hwid: '0123456789abcdef' };
const servers: http.Server[] = [];

function serve(handler: http.RequestListener): Promise<{ url: string; port: number }> {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    servers.push(s);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      resolve({ url: `http://127.0.0.1:${port}`, port });
    });
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

const base = { userAgentPreset: 'happ' as const, customUserAgent: null, sendHwid: true, allowInsecureHttp: true };

describe('fetchSubscription redirects & header hygiene', () => {
  it('drops HWID / identity headers when a redirect leaves the origin', async () => {
    let seen: http.IncomingHttpHeaders = {};
    const target = await serve((req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    const origin = await serve((_req, res) => {
      res.writeHead(302, { location: `${target.url}/file` });
      res.end();
    });
    const r = await fetchSubscription({ ...base, url: `${origin.url}/sub` }, identity, 'ru-RU');
    expect(r.body).toBe('ok');
    expect(seen['x-hwid']).toBeUndefined();
    expect(seen['x-device-id']).toBeUndefined();
    expect(seen['x-device-os']).toBeUndefined();
    expect(seen['x-ver-os']).toBeUndefined();
    expect(String(seen['user-agent'])).toMatch(/^Dizo\//);
    expect(String(seen['user-agent'])).not.toContain(identity.userId);
  });

  it('keeps HWID headers for a same-origin redirect', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const s = await serve((req, res) => {
      seen.push(req.headers);
      if (req.url === '/sub') {
        res.writeHead(302, { location: '/sub/final' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('done');
    });
    const r = await fetchSubscription({ ...base, url: `${s.url}/sub` }, identity, 'ru-RU');
    expect(r.body).toBe('done');
    expect(seen).toHaveLength(2);
    expect(seen[1]['x-hwid']).toBe(identity.hwid);
    expect(String(seen[1]['user-agent'])).toContain(identity.userId);
  });

  it('stops a redirect loop with an error instead of hanging', async () => {
    const s = await serve((_req, res) => {
      res.writeHead(302, { location: '/again' });
      res.end();
    });
    await expect(fetchSubscription({ ...base, url: `${s.url}/sub` }, identity, 'ru-RU')).rejects.toBeInstanceOf(SubscriptionFetchError);
  });

  it('rejects http links unless allowInsecureHttp is on, and rejects credentials in the URL', async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200);
      res.end('x');
    });
    await expect(fetchSubscription({ ...base, allowInsecureHttp: false, url: `${s.url}/sub` }, identity, 'ru-RU')).rejects.toThrow(/TLS/);
    expect(normalizeSubUrl('https://user:pass@example.com/sub', false).ok).toBe(false);
    expect(normalizeSubUrl('example.com/sub', false)).toEqual({ ok: true, url: 'https://example.com/sub' });
  });

  it('surfaces HTTP errors and empty bodies as SubscriptionFetchError', async () => {
    const s = await serve((req, res) => {
      if (req.url === '/404') {
        res.writeHead(404);
        res.end('nope');
        return;
      }
      res.writeHead(200);
      res.end('   ');
    });
    await expect(fetchSubscription({ ...base, url: `${s.url}/404` }, identity, 'ru-RU')).rejects.toThrow('HTTP 404');
    await expect(fetchSubscription({ ...base, url: `${s.url}/empty` }, identity, 'ru-RU')).rejects.toThrow('Пустой ответ');
  });
});

describe('fetchSubscription error classification', () => {
  it('maps timeout cause chains to a timeout error', async () => {
    const err = new Error('fetch failed', {
      cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });
    const fetcher = async (): Promise<Response> => {
      throw err;
    };
    await expect(fetchSubscription({ ...base, url: 'https://example.com/sub' }, identity, 'ru-RU', fetcher)).rejects.toThrow('Таймаут соединения');
  });

  it('keeps DNS errors as network errors even if the hostname contains "timeout"', async () => {
    const err = new Error('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND timeout.example.com'), { code: 'ENOTFOUND' }),
    });
    const fetcher = async (): Promise<Response> => {
      throw err;
    };
    await expect(fetchSubscription({ ...base, url: 'https://timeout.example.com/sub' }, identity, 'ru-RU', fetcher)).rejects.toThrow(
      'Сеть недоступна: fetch failed: getaddrinfo ENOTFOUND timeout.example.com: ENOTFOUND',
    );
  });

  it('flattens multiline combined errors into a single line', async () => {
    const fetcher = async (): Promise<Response> => {
      throw new Error('fetch failed; net.fetch: line1\nline2; curl: (60) problem\nmore details');
    };
    await expect(fetchSubscription({ ...base, url: 'https://example.com/sub' }, identity, 'ru-RU', fetcher)).rejects.toThrow(
      'Сеть недоступна: fetch failed; net.fetch: line1 line2; curl: (60) problem more details',
    );
  });
});

describe('parseSubscriptionMeta', () => {
  it('decodes a valid base64 profile-title', () => {
    const title = Buffer.from('Моя подписка', 'utf8').toString('base64');
    expect(parseSubscriptionMeta({ 'profile-title': `base64:${title}` }, '').title).toBe('Моя подписка');
  });

  it('ignores a garbage base64 profile-title and falls back to content-disposition filename*', () => {
    const cd = `attachment; filename*=UTF-8''${encodeURIComponent('Моя Sub.txt')}`;
    const meta = parseSubscriptionMeta({ 'profile-title': 'base64:%%%', 'content-disposition': cd }, 'body');
    expect(meta.title).toBe('Моя Sub');
    expect(parseSubscriptionMeta({ 'profile-title': 'base64:' }, '').title).toBeNull();
  });

  it('reads a plain content-disposition filename', () => {
    expect(parseSubscriptionMeta({ 'content-disposition': 'attachment; filename="My Provider.txt"' }, '').title).toBe('My Provider');
  });

  it('converts the update interval from hours to minutes (up to 336 h)', () => {
    expect(parseSubscriptionMeta({ 'profile-update-interval': '12' }, '').updateIntervalMin).toBe(720);
    expect(parseSubscriptionMeta({ 'profile-update-interval': '336' }, '').updateIntervalMin).toBe(336 * 60);
    expect(parseSubscriptionMeta({ 'profile-update-interval': '99999' }, '').updateIntervalMin).toBe(336 * 60);
  });

  it('reads userinfo from headers or body comments and keeps the 336h cap', () => {
    const meta = parseSubscriptionMeta({}, '# subscription-userinfo: upload=10; download=20; total=1000; expire=1900000000\n# profile-update-interval: 24\nvless://x');
    expect(meta.usedBytes).toBe(30);
    expect(meta.totalBytes).toBe(1000);
    expect(meta.expireAt).toBe(1900000000);
    expect(meta.updateIntervalMin).toBe(1440);
  });
});


describe('fetchSubscriptionParsed auto-balancer fallback', () => {
  const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';
  const link = (name: string) => `vless://${UUID}@vpn.example.com:443?security=tls&sni=vpn.example.com&type=ws&path=%2F${name}&host=vpn.example.com#${encodeURIComponent(name)}`;
  const plain = Buffer.from(`${link('nl')}\n${link('de')}`).toString('base64');
  const outbound = (tag: string, path: string) => ({
    tag,
    protocol: 'vless',
    settings: { address: 'vpn.example.com', port: 443, id: UUID, encryption: 'none' },
    streamSettings: { network: 'ws', security: 'tls', tlsSettings: { serverName: 'vpn.example.com' }, wsSettings: { host: 'vpn.example.com', path } },
  });
  const happJson = JSON.stringify([
    {
      remarks: 'Auto',
      outbounds: [outbound('bal-1-vless', '/nl'), outbound('bal-1-vless-2', '/de'), { tag: 'direct', protocol: 'freedom', settings: {} }],
      routing: {
        balancers: [{ tag: 'balancer', selector: ['bal-1-'], fallbackTag: 'bal-1-vless', strategy: { type: 'leastLoad' } }],
        rules: [{ type: 'field', network: 'tcp,udp', balancerTag: 'balancer' }],
      },
    },
    { remarks: 'NL', outbounds: [outbound('proxy', '/nl'), { tag: 'direct', protocol: 'freedom', settings: {} }], routing: { rules: [{ type: 'field', outboundTag: 'proxy' }] } },
    { remarks: 'DE', outbounds: [outbound('proxy', '/de'), { tag: 'direct', protocol: 'freedom', settings: {} }], routing: { rules: [{ type: 'field', outboundTag: 'proxy' }] } },
  ]);

  it('retries as Happ when the Dizo response has no balancer group', async () => {
    const seen: string[] = [];
    const fetcher = async (_url: string, init?: RequestInit) => {
      const ua = String((init?.headers as Record<string, string>)['User-Agent'] || '');
      seen.push(ua);
      return new Response(ua.startsWith('Happ/') ? happJson : plain, { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const r = await fetchSubscriptionParsed({ url: 'https://sub.example.com/s', userAgentPreset: 'dizo', customUserAgent: null, sendHwid: true, allowInsecureHttp: false }, identity, 'ru-RU', fetcher);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatch(/^Dizo\//);
    expect(seen[1]).toMatch(/^Happ\//);
    expect(r.parsed.errors).toEqual([]);
    expect(r.parsed.profiles.map((p) => p.name)).toEqual(['Auto', 'NL', 'DE']);
    expect(r.parsed.profiles[0].group?.strategy).toBe('urltest');
    expect(r.parsed.profiles[0].group?.outbounds).toHaveLength(2);
  });

  it('keeps the original response when the Happ retry adds nothing', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return new Response(plain, { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const r = await fetchSubscriptionParsed({ url: 'https://sub.example.com/s', userAgentPreset: 'dizo', customUserAgent: null, sendHwid: true, allowInsecureHttp: false }, identity, 'ru-RU', fetcher);
    expect(calls).toBe(2);
    expect(r.parsed.profiles).toHaveLength(2);
    expect(r.parsed.profiles.every((p) => !p.group)).toBe(true);
  });

  it('does not retry when the user explicitly chose Happ or another preset', async () => {
    let calls = 0;
    const fetcher = async (_url: string, init?: RequestInit) => {
      calls++;
      const ua = String((init?.headers as Record<string, string>)['User-Agent'] || '');
      return new Response(ua.startsWith('Happ/') ? happJson : plain, { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const r = await fetchSubscriptionParsed({ url: 'https://sub.example.com/s', userAgentPreset: 'happ', customUserAgent: null, sendHwid: true, allowInsecureHttp: false }, identity, 'ru-RU', fetcher);
    expect(calls).toBe(1);
    expect(r.parsed.profiles[0].group?.strategy).toBe('urltest');
  });
});
