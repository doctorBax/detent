import { describe, expect, it } from 'vitest';
import { MAX_UPDATE_INTERVAL_MIN } from '../../shared/types';
import { parseLinks } from '../../electron/profiles/links';
import { appendManualProfiles, mergeSubscriptionProfiles, newSubscriptionRecord, serverIdForSubscription } from '../../electron/profiles/service';

const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';
const link = (host: string, name: string) => `vless://${UUID}@${host}:443?security=tls&sni=${host}#${encodeURIComponent(name)}`;

describe('mergeSubscriptionProfiles', () => {
  it('dedupes identical new profiles inside one response (no duplicate ids)', () => {
    // Clash/JSON imports do not pre-dedupe: two entries may describe the same connection.
    const proxy = (name: string, host: string) =>
      [`  - name: ${name}`, '    type: vless', `    server: ${host}`, '    port: 443', `    uuid: ${UUID}`, '    tls: true'].join('\n');
    const yaml = ['proxies:', proxy('A', 'a.example.com'), proxy('A duplicate', 'a.example.com'), proxy('B', 'b.example.com')].join('\n');
    const parsed = parseLinks(yaml).profiles;
    expect(parsed).toHaveLength(3);
    expect(parsed[0].linkKey).toBe(parsed[1].linkKey);
    const m = mergeSubscriptionProfiles([], 'sub1', parsed);
    expect(m.added).toBe(2);
    expect(m.skipped).toBe(1);
    const ids = m.servers.map((s) => s.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe(serverIdForSubscription('sub1', parsed[0].linkKey));
  });

  it('keeps user-owned flags across a refresh and drops servers removed upstream', () => {
    const first = parseLinks([link('a.example.com', 'A'), link('b.example.com', 'B')].join('\n')).profiles;
    const m1 = mergeSubscriptionProfiles([], 'sub1', first);
    const a = m1.servers.find((s) => s.name === 'A')!;
    a.pinned = true;
    a.lastDelayMs = 42;
    a.lastUsedAt = 777;
    const second = parseLinks([link('a.example.com', 'A renamed'), link('c.example.com', 'C')].join('\n')).profiles;
    const m2 = mergeSubscriptionProfiles(m1.servers, 'sub1', second);
    expect(m2.added).toBe(1);
    expect(m2.removed).toBe(1);
    const a2 = m2.servers.find((s) => s.id === a.id)!;
    expect(a2).toBeDefined();
    expect(a2.name).toBe('A renamed');
    expect(a2.pinned).toBe(true);
    expect(a2.lastDelayMs).toBe(42);
    expect(a2.lastUsedAt).toBe(777);
    expect(m2.servers.some((s) => s.name === 'B')).toBe(false);
  });
});

describe('appendManualProfiles', () => {
  it('skips duplicates already in the manual pool', () => {
    const parsed = parseLinks([link('a.example.com', 'A'), link('b.example.com', 'B')].join('\n')).profiles;
    const m1 = appendManualProfiles([], parsed);
    expect(m1.added).toBe(2);
    const m2 = appendManualProfiles(m1.servers, parseLinks([link('a.example.com', 'A again'), link('c.example.com', 'C')].join('\n')).profiles);
    expect(m2.added).toBe(1);
    expect(m2.skipped).toBe(1);
  });
});

describe('newSubscriptionRecord', () => {
  it('clamps the auto-update interval to 1 min … 336 h', () => {
    expect(newSubscriptionRecord({ url: 'https://x/sub' }).updateIntervalMin).toBe(24 * 60);
    expect(newSubscriptionRecord({ url: 'https://x/sub', updateIntervalMin: 999999 }).updateIntervalMin).toBe(MAX_UPDATE_INTERVAL_MIN);
    expect(newSubscriptionRecord({ url: 'https://x/sub', updateIntervalMin: 0 }).updateIntervalMin).toBe(1);
  });
});
