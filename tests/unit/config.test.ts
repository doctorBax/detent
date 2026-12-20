import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig, describeRules, serverTag } from '../../electron/singbox/config';
import { DEFAULT_SETTINGS, type ServerProfile } from '../../shared/types';

const SING_BOX = path.resolve(__dirname, '../../resources/bin/sing-box.exe');

function makeServers(): ServerProfile[] {
  const base = { subscriptionId: 'sub1', pinned: false, hidden: false, lastUsedAt: null, lastDelayMs: null, lastProbeAt: null, countryCode: null };
  const s = (id: string, name: string, type: ServerProfile['type'], server: string, port: number, outbound: Record<string, unknown>, order: number): ServerProfile => ({
    ...base,
    id,
    name,
    type,
    server,
    port,
    outbound,
    order,
  });
  return [
    s('a1', 'A1', 'vless', '203.0.113.10', 443, {
      type: 'vless',
      server: '203.0.113.10',
      server_port: 443,
      uuid: 'bf000d23-0752-40b4-affe-68f7707a9661',
      flow: 'xtls-rprx-vision',
      tls: {
        enabled: true,
        server_name: 'www.microsoft.com',
        utls: { enabled: true, fingerprint: 'chrome' },
        reality: { enabled: true, public_key: 't3j0bfbp5FkXqgikx-iq2-bF75rUkUn-fVvNTPc6ZyI', short_id: '0123456789abcdef' },
      },
    }, 0),
    s('a2', 'A2', 'vless', 'v.example.com', 443, {
      type: 'vless',
      server: 'v.example.com',
      server_port: 443,
      uuid: 'bf000d23-0752-40b4-affe-68f7707a9661',
      tls: { enabled: true, server_name: 'v.example.com', alpn: ['h2', 'http/1.1'] },
      transport: { type: 'ws', path: '/ws', headers: { Host: 'v.example.com' } },
    }, 1),
    s('a3', 'A3', 'vmess', 'vm.example.com', 443, {
      type: 'vmess',
      server: 'vm.example.com',
      server_port: 443,
      uuid: 'bf000d23-0752-40b4-affe-68f7707a9661',
      security: 'auto',
      alter_id: 0,
      tls: { enabled: true, server_name: 'vm.example.com' },
      transport: { type: 'ws', path: '/vm' },
    }, 2),
    s('a4', 'A4', 'trojan', 't.example.com', 443, {
      type: 'trojan',
      server: 't.example.com',
      server_port: 443,
      password: 'trojan-password',
      tls: { enabled: true, server_name: 't.example.com' },
    }, 3),
    s('a5', 'A5', 'shadowsocks', '203.0.113.11', 8388, {
      type: 'shadowsocks',
      server: '203.0.113.11',
      server_port: 8388,
      method: '2022-blake3-aes-128-gcm',
      password: 'wirg2QBisC/lG55nKUg2AA==',
    }, 4),
    s('a6', 'A6', 'hysteria2', 'hy.example.com', 443, {
      type: 'hysteria2',
      server: 'hy.example.com',
      server_port: 443,
      password: 'hy2-password',
      obfs: { type: 'salamander', password: 'obfs-secret' },
      tls: { enabled: true, server_name: 'hy.example.com' },
    }, 5),
    s('a7', 'A7', 'tuic', 'tuic.example.com', 443, {
      type: 'tuic',
      server: 'tuic.example.com',
      server_port: 443,
      uuid: '2dd61d93-75d8-4da4-ac0e-6aece7eac365',
      password: 'tuic-password',
      congestion_control: 'bbr',
      udp_relay_mode: 'native',
      tls: { enabled: true, server_name: 'tuic.example.com', alpn: ['h3'] },
    }, 6),
    s('a8', 'A8', 'wireguard', '203.0.113.20', 51820, {
      type: 'wireguard',
      system: false,
      mtu: 1408,
      address: ['10.0.0.2/32'],
      private_key: 'YC/+yLQWo99FF226KHf7dHsZlqcLVzC9fylY5ZoEnlE=',
      peers: [
        {
          address: '203.0.113.20',
          port: 51820,
          public_key: 'p3bt0bDQY4EhxD8XZHCmc4iu3SAbLhR14ffDzfAr7lE=',
          allowed_ips: ['0.0.0.0/0', '::/0'],
          persistent_keepalive_interval: 25,
        },
      ],
    }, 7),
    s('a9', 'A9', 'socks', '127.0.0.1', 1080, { type: 'socks', server: '127.0.0.1', server_port: 1080, version: '5' }, 8),
    s('a10', 'A10', 'http', '127.0.0.1', 8080, { type: 'http', server: '127.0.0.1', server_port: 8080 }, 9),
  ];
}

function check(config: Record<string, unknown>): { ok: boolean; out: string } {
  const file = path.join(os.tmpdir(), `dizo-check-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const r = spawnSync(SING_BOX, ['check', '-c', file], { encoding: 'utf8', windowsHide: true });
  try {
    fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

describe('buildConfig', () => {
  const servers = makeServers();
  const cachePath = path.join(os.tmpdir(), 'dizo-check-cache.db');
  const common = { clashPort: 19190, clashSecret: 'secret', cachePath, logLevel: 'warn' as const };

  it('system-proxy tunnel config passes sing-box check with smart routing', () => {
    for (const includeRuleSets of [true, false]) {
      const built = buildConfig({
        ...common,
        servers,
        settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
        mode: 'tunnel',
        proxyPort: 2080,
        defaultServerId: 'a2',
        includeRuleSets,
      });
      const r = check(built.config);
      expect(r.out, r.out).toBe('');
      expect(r.ok).toBe(true);
      const cfg = built.config as any;
      expect(cfg.inbounds[0]).toMatchObject({ type: 'mixed', listen: '127.0.0.1', listen_port: 2080 });
      expect(cfg.outbounds[0]).toMatchObject({ type: 'selector', tag: 'proxy', default: serverTag('a2') });
      expect(cfg.outbounds[0].outbounds).toContain(serverTag('a1'));
      expect(cfg.outbounds[0].outbounds).toContain('direct');
      // WireGuard lives in endpoints, not outbounds
      expect(cfg.endpoints).toHaveLength(1);
      expect(cfg.endpoints[0]).toMatchObject({ type: 'wireguard', tag: serverTag('a8') });
      expect(cfg.outbounds.some((o: any) => o.type === 'wireguard')).toBe(false);
      expect(cfg.route.final).toBe('proxy');
      expect(cfg.route.default_domain_resolver).toBe('dns-local');
      expect(cfg.experimental.clash_api).toEqual({ external_controller: '127.0.0.1:19190', secret: 'secret' });
      // cache_file must live under experimental (top-level cache_file is rejected by sing-box 1.14).
      expect(cfg.experimental.cache_file).toEqual({ enabled: true, path: cachePath });
      expect(cfg.cache_file).toBeUndefined();
      if (includeRuleSets) {
        expect(cfg.route.rule_set.map((x: any) => x.tag)).toEqual(['geosite-ads', 'geosite-ru', 'geoip-ru']);
      } else {
        expect(cfg.route.rule_set).toBeUndefined();
      }
    }
  });

  it('TUN tunnel config passes sing-box check', () => {
    const built = buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'tun' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: false,
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.inbounds[0]).toMatchObject({ type: 'tun', interface_name: 'dizo-tun', auto_route: true });
  });

  it('probe config has no inbounds and passes sing-box check', () => {
    const built = buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
      mode: 'probe',
      proxyPort: 2080,
      defaultServerId: null,
      includeRuleSets: false,
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.inbounds).toEqual([]);
    expect(cfg.outbounds[0].default).toBe(serverTag('a1'));
  });

  it('routing modes produce valid configs and matching readable rules', () => {
    for (const routingMode of ['smart', 'all', 'rules', 'subscription'] as const) {
      const built = buildConfig({
        ...common,
        servers,
        settings: { routingMode, connectionMode: 'system-proxy' },
        mode: 'tunnel',
        proxyPort: 2080,
        defaultServerId: 'a1',
        includeRuleSets: routingMode === 'smart' || routingMode === 'rules',
      });
      const r = check(built.config);
      expect(r.out, `${routingMode}: ${r.out}`).toBe('');
      const cfg = built.config as any;
      // QUIC/UDP is never blocked: UDP goes through the tunnel like any other traffic.
      expect(cfg.route.rules.some((x: any) => x.network === 'udp' && x.port === 443)).toBe(false);
      expect(built.ruleViews.rules.some((r) => r.id === 'quic')).toBe(false);
      expect(built.ruleViews.rules.length).toBeGreaterThanOrEqual(3);
      expect(built.ruleViews.rules[built.ruleViews.rules.length - 1].kind).toBe('final');
    }
  });

  it('blockIpv6 rejects IPv6 before sniff so clients fall back to IPv4', () => {
    const built = buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'tun' },
      mode: 'tunnel',
      proxyPort: 0,
      defaultServerId: 'a1',
      includeRuleSets: false,
      blockIpv6: true,
    });
    const r = check(built.config);
    expect(r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.route.rules[0]).toEqual({ ip_cidr: ['::/0'], action: 'reject', method: 'default', no_drop: true });
    expect(cfg.route.rules.findIndex((x: any) => x.action === 'sniff')).toBe(1);

    // IPv4-only configs (desktop/probe) must not include the IPv6 reject.
    const plain = buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'tun' },
      mode: 'tunnel',
      proxyPort: 0,
      defaultServerId: 'a1',
      includeRuleSets: false,
    });
    expect((plain.config as any).route.rules.some((x: any) => Array.isArray(x.ip_cidr) && x.ip_cidr.includes('::/0'))).toBe(false);
  });

  it('hides hidden servers from the selector and survives an empty server list', () => {
    const withHidden = [{ ...servers[0], hidden: true }, servers[1]];
    const built = buildConfig({
      ...common,
      servers: withHidden,
      settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: false,
    });
    const cfg = built.config as any;
    expect(cfg.outbounds[0].outbounds).not.toContain(serverTag('a1'));
    expect(cfg.outbounds[0].default).toBe(serverTag('a2'));

    const empty = buildConfig({
      ...common,
      servers: [],
      settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
      mode: 'probe',
      proxyPort: 2080,
      defaultServerId: null,
      includeRuleSets: false,
    });
    expect(check(empty.config).ok).toBe(true);
    expect((empty.config as any).route.final).toBe('direct');
  });

  it('describeRules lists rule-sets only when enabled', () => {
    expect(describeRules('smart', true).ruleSets).toHaveLength(3);
    expect(describeRules('smart', false).ruleSets).toHaveLength(0);
    expect(describeRules('all', true).rules.some((r) => r.id === 'ru-domains')).toBe(false);
  });

  it('rules mode honors per-rule toggles in config, rule-sets and the rule view', () => {
    const mk = (rulesConfig: Record<string, boolean>, routingMode: 'rules' | 'smart' = 'rules') => {
      const built = buildConfig({
        ...common,
        servers,
        settings: { routingMode, connectionMode: 'system-proxy', rulesConfig },
        mode: 'tunnel',
        proxyPort: 2080,
        defaultServerId: 'a1',
        includeRuleSets: true,
      });
      const r = check(built.config);
      expect(r.out, `${routingMode}/${JSON.stringify(rulesConfig)}: ${r.out}`).toBe('');
      return built;
    };

    const allOff = mk({ ruDomains: false, ruIp: false, ads: false });
    const offCfg = allOff.config as any;
    expect(offCfg.route.rule_set).toBeUndefined();
    expect(offCfg.route.rules.some((x: any) => x.action === 'reject')).toBe(false);
    expect(offCfg.route.rules.some((x: any) => x.rule_set)).toBe(false);
    expect(offCfg.route.rules.some((x: any) => x.ip_is_private === true)).toBe(true);
    expect(offCfg.route.final).toBe('proxy');
    expect(allOff.ruleViews.ruleSets).toHaveLength(0);
    const toggleRows = allOff.ruleViews.rules.filter((r) => r.toggleKey);
    expect(toggleRows.map((r) => r.id)).toEqual(['ads', 'ru-domains', 'ru-ip']);
    expect(toggleRows.every((r) => r.enabled === false)).toBe(true);
    expect(allOff.ruleViews.rules[allOff.ruleViews.rules.length - 1].kind).toBe('final');

    const adsOff = mk({ ruDomains: true, ruIp: true, ads: false });
    const adsCfg = adsOff.config as any;
    expect(adsCfg.route.rule_set.map((rs: any) => rs.tag)).toEqual(['geosite-ru', 'geoip-ru']);
    expect(adsCfg.route.rules.some((x: any) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ads'))).toBe(false);
    expect(adsCfg.route.rules.some((x: any) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ru'))).toBe(true);
    expect(adsCfg.route.rules.some((x: any) => x.network === 'udp' && x.port === 443)).toBe(false);
    expect(adsOff.ruleViews.rules.find((r) => r.id === 'ads')?.enabled).toBe(false);
    expect(adsOff.ruleViews.rules.find((r) => r.id === 'ru-domains')?.enabled).toBe(true);
    expect(adsOff.ruleViews.ruleSets.map((rs) => rs.tag)).toEqual(['geosite-ru', 'geoip-ru']);

    // Smart is a fixed preset: stale toggles must not change it.
    const smartOff = mk({ ruDomains: false, ruIp: false, ads: false }, 'smart');
    const smartCfg = smartOff.config as any;
    expect(smartCfg.route.rule_set.map((rs: any) => rs.tag)).toEqual(['geosite-ads', 'geosite-ru', 'geoip-ru']);
    expect(smartCfg.route.rules.some((x: any) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ads') && x.action === 'reject')).toBe(true);
    expect(smartCfg.route.rules.some((x: any) => x.network === 'udp' && x.port === 443)).toBe(false);
    expect(smartOff.ruleViews.rules.some((r) => r.id === 'quic')).toBe(false);
    expect(smartOff.ruleViews.rules.some((r) => r.toggleKey)).toBe(false);
    expect(smartOff.ruleViews.ruleSets).toHaveLength(3);
  });

  it('per-app rules compile to process_name rules and appear in the rule view', () => {
    const appRules = [
      { id: 'a1', process: 'steam.exe', target: 'proxy' as const, enabled: true },
      { id: 'a2', process: 'qbittorrent.exe', target: 'direct' as const, enabled: true },
      { id: 'a3', process: 'bad.exe', target: 'block' as const, enabled: true },
      { id: 'a4', process: 'off.exe', target: 'block' as const, enabled: false },
    ];
    const built = buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'tun', appRules },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: true,
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    const procRules = cfg.route.rules.filter((x: any) => Array.isArray(x.process_name));
    expect(procRules).toEqual([
      { process_name: ['steam.exe'], action: 'route', outbound: 'proxy' },
      { process_name: ['qbittorrent.exe'], action: 'route', outbound: 'direct' },
      { process_name: ['bad.exe'], action: 'reject', method: 'default' },
    ]);
    // App rules sit before the geo/ru rules so they override them.
    const firstProc = cfg.route.rules.findIndex((x: any) => Array.isArray(x.process_name));
    const firstGeosite = cfg.route.rules.findIndex((x: any) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ru'));
    expect(firstProc).toBeGreaterThan(-1);
    expect(firstProc).toBeLessThan(firstGeosite);
    expect(cfg.route.find_process).toBe(true);
    const appViews = built.ruleViews.rules.filter((x) => x.kind === 'app');
    expect(appViews.map((x) => `${x.title}:${x.target}`)).toEqual(['steam.exe:proxy', 'qbittorrent.exe:direct', 'bad.exe:block']);
  });

  it('subscription routing mode applies rules from the selected server subscription', () => {
    const subscriptions = [
      {
        id: 'sub1',
        name: 'Go VPN',
        url: 'https://example.com/sub',
        userAgentPreset: 'dizo' as const,
        customUserAgent: null,
        sendHwid: false,
        allowInsecureHttp: false,
        autoUpdate: true,
        updateIntervalMin: 60,
        lastUpdatedAt: null,
        lastError: null,
        expireAt: null,
        totalBytes: null,
        usedBytes: null,
        routing: [
          { kind: 'domain-suffix' as const, value: 'example.com', target: 'direct' as const },
          { kind: 'domain-keyword' as const, value: 'ads', target: 'block' as const },
          { kind: 'ip-cidr' as const, value: '198.51.100.0/24', target: 'proxy' as const },
          { kind: 'geoip' as const, value: 'RU', target: 'direct' as const },
          { kind: 'final' as const, value: '', target: 'proxy' as const },
        ],
      },
    ];
    const built = buildConfig({
      ...common,
      servers,
      subscriptions,
      settings: { routingMode: 'subscription', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: true,
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.route.rule_set.map((x: any) => x.tag)).toEqual(['sub-geoip-ru']);
    expect(cfg.route.rule_set[0].url).toContain('geoip-ru.srs');
    const rules = cfg.route.rules;
    expect(rules).toContainEqual({ domain_suffix: ['example.com'], action: 'route', outbound: 'direct' });
    expect(rules).toContainEqual({ domain_keyword: ['ads'], action: 'reject', method: 'default' });
    expect(rules).toContainEqual({ ip_cidr: ['198.51.100.0/24'], action: 'route', outbound: 'proxy' });
    expect(rules).toContainEqual({ rule_set: ['sub-geoip-ru'], action: 'route', outbound: 'direct' });
    expect(cfg.route.final).toBe('proxy');
    expect(built.ruleViews.mode).toBe('subscription');
    expect(built.ruleViews.rules.some((x) => x.id.startsWith('sub-') && x.detail === 'example.com')).toBe(true);
    expect(built.ruleViews.rules[built.ruleViews.rules.length - 1].kind).toBe('final');
    expect(built.ruleViews.ruleSets.map((x) => x.tag)).toEqual(['sub-geoip-ru']);

    // Without rule sets the geoip rule is dropped from config and view, and MATCH,DIRECT makes final direct.
    const directFinal = subscriptions.map((s) => ({
      ...s,
      routing: [
        { kind: 'domain' as const, value: 'ok.test', target: 'direct' as const },
        { kind: 'final' as const, value: '', target: 'direct' as const },
      ],
    }));
    const built2 = buildConfig({
      ...common,
      servers,
      subscriptions: directFinal,
      settings: { routingMode: 'subscription', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: false,
    });
    expect(check(built2.config).out).toBe('');
    expect((built2.config as any).route.final).toBe('direct');
    expect(built2.ruleViews.rules[built2.ruleViews.rules.length - 1].target).toBe('direct');

    // Fallback: no subscription rules behaves like all-traffic.
    const plain = buildConfig({
      ...common,
      servers,
      subscriptions: [{ ...subscriptions[0], routing: null }],
      settings: { routingMode: 'subscription', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: true,
    });
    expect(check(plain.config).out).toBe('');
    expect((plain.config as any).route.final).toBe('proxy');
    expect(plain.ruleViews.rules[plain.ruleViews.rules.length - 1].detail).toBe('весь трафик через туннель');
  });
});

describe('buildConfig auto balancer group', () => {
  it('emits a urltest outbound over its members and passes sing-box check', () => {
    const member = (path: string) => ({
      type: 'vless',
      server: 'vpn.example.com',
      server_port: 443,
      uuid: 'bf000d23-0752-40b4-affe-68f7707a9661',
      tls: { enabled: true, server_name: 'vpn.example.com' },
      transport: { type: 'ws', path, headers: { Host: 'vpn.example.com' } },
    });
    const auto: ServerProfile = {
      id: 'auto1',
      subscriptionId: 'sub1',
      name: '🇪🇺Авто',
      type: 'vless',
      server: 'vpn.example.com',
      port: 443,
      outbound: member('/lab/cascade'),
      group: { strategy: 'urltest', outbounds: [member('/lab/cascade'), member('/lab/germany')] },
      pinned: false,
      hidden: false,
      order: 0,
      lastUsedAt: null,
      lastDelayMs: null,
      lastProbeAt: null,
      countryCode: 'EU',
    };
    const built = buildConfig({
      servers: [auto],
      settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      clashPort: 19191,
      clashSecret: 'secret',
      cachePath: null,
      logLevel: 'warn',
      defaultServerId: 'auto1',
      includeRuleSets: false,
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    expect(r.ok).toBe(true);
    const cfg = built.config as any;
    const tag = serverTag('auto1');
    expect(built.tagByServerId.auto1).toBe(tag);
    expect(cfg.outbounds[0]).toMatchObject({ type: 'selector', tag: 'proxy', default: tag });
    expect(cfg.outbounds[0].outbounds).toContain(tag);
    const group = cfg.outbounds.find((o: any) => o.type === 'urltest');
    expect(group).toMatchObject({ tag, outbounds: [`${tag}-m0`, `${tag}-m1`] });
    const members = cfg.outbounds.filter((o: any) => o.tag === `${tag}-m0` || o.tag === `${tag}-m1`);
    expect(members.map((o: any) => o.transport.path).sort()).toEqual(['/lab/cascade', '/lab/germany']);
    expect(cfg.outbounds[0].outbounds).not.toContain(`${tag}-m0`);
  });
});

describe('routing pipeline', () => {
  const servers = makeServers();
  const common = { clashPort: 19290, clashSecret: 'secret', cachePath: path.join(os.tmpdir(), 'dizo-pipeline-cache.db'), logLevel: 'warn' as const };
  const build = (over: Partial<Parameters<typeof buildConfig>[0]> = {}) =>
    buildConfig({
      ...common,
      servers,
      settings: { routingMode: 'smart', connectionMode: 'system-proxy' },
      mode: 'tunnel',
      proxyPort: 2080,
      defaultServerId: 'a1',
      includeRuleSets: true,
      ...over,
    });

  it('blocks ads before RU direct, resolves before IP rules and splits DNS for direct domains', () => {
    const built = build();
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    const rules: any[] = cfg.route.rules;
    const idx = (pred: (x: any) => boolean) => rules.findIndex(pred);
    const ads = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ads') && x.action === 'reject');
    const ruDomains = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ru'));
    const resolve = idx((x) => x.action === 'resolve');
    const ruIp = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geoip-ru'));
    expect(ads).toBeGreaterThan(-1);
    expect(ruDomains).toBeGreaterThan(ads);
    expect(resolve).toBeGreaterThan(ruDomains);
    expect(ruIp).toBeGreaterThan(resolve);
    expect(rules[resolve]).toEqual({ action: 'resolve' });

    // DNS: local names and direct (RU) domains use the local resolver, everything else DoH via tunnel.
    expect(cfg.dns.rules).toContainEqual({ rule_set: ['geosite-ru'], action: 'route', server: 'dns-local' });
    expect(cfg.dns.rules[0]).toMatchObject({ action: 'route', server: 'dns-local' });
    expect(cfg.dns.final).toBe('dns-remote');
    expect(cfg.dns.servers.find((s: any) => s.tag === 'dns-remote')).toMatchObject({ detour: 'proxy' });

    // The readable rule view mirrors the config order.
    const viewIds = built.ruleViews.rules.map((x) => x.id);
    expect(viewIds.indexOf('ads')).toBeGreaterThan(-1);
    expect(viewIds.indexOf('ads')).toBeLessThan(viewIds.indexOf('ru-domains'));
    expect(viewIds.indexOf('ru-domains')).toBeLessThan(viewIds.indexOf('ru-ip'));
  });

  it('skips resolve and remote DNS rules when no IP rule needs them', () => {
    const built = build({ settings: { routingMode: 'rules', connectionMode: 'system-proxy', rulesConfig: { ruDomains: true, ruIp: false, ads: true } } });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.route.rules.some((x: any) => x.action === 'resolve')).toBe(false);
    expect(cfg.dns.rules).toContainEqual({ rule_set: ['geosite-ru'], action: 'route', server: 'dns-local' });
  });

  it('compiles custom rules before presets, groups IP matchers after resolve and adds DNS rules for direct domains', () => {
    const customRules = [
      { id: 'c1', kind: 'domain-suffix' as const, value: 'Ads.Example.com', target: 'proxy' as const, enabled: true },
      { id: 'c2', kind: 'ip-cidr' as const, value: '203.0.113.7', target: 'direct' as const, enabled: true },
      { id: 'c3', kind: 'port' as const, value: '8000-8100', target: 'block' as const, enabled: true },
      { id: 'c4', kind: 'geosite' as const, value: 'YouTube', target: 'direct' as const, enabled: true },
      { id: 'c5', kind: 'geoip' as const, value: 'de', target: 'direct' as const, enabled: true },
      { id: 'c6', kind: 'domain' as const, value: 'off.example', target: 'block' as const, enabled: false },
    ];
    const built = build({ settings: { routingMode: 'smart', connectionMode: 'system-proxy', customRules } });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    const rules: any[] = cfg.route.rules;
    const idx = (pred: (x: any) => boolean) => rules.findIndex(pred);
    expect(cfg.route.rule_set.map((x: any) => x.tag)).toEqual([
      'custom-geosite-youtube',
      'custom-geoip-de',
      'geosite-ads',
      'geosite-ru',
      'geoip-ru',
    ]);
    const domainRule = idx((x) => Array.isArray(x.domain_suffix) && x.domain_suffix[0] === 'ads.example.com');
    const portRule = idx((x) => Array.isArray(x.port_range) && x.port_range[0] === '8000:8100');
    const adsRule = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ads'));
    const resolve = idx((x) => x.action === 'resolve');
    const ipRule = idx((x) => Array.isArray(x.ip_cidr) && x.ip_cidr[0] === '203.0.113.7/32');
    const geoRule = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('custom-geoip-de'));
    const ruIp = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geoip-ru'));
    expect(domainRule).toBeGreaterThan(-1);
    expect(domainRule).toBeLessThan(portRule);
    expect(portRule).toBeLessThan(adsRule);
    expect(adsRule).toBeLessThan(resolve);
    expect(resolve).toBeLessThan(ipRule);
    expect(ipRule).toBeLessThan(geoRule);
    expect(geoRule).toBeLessThan(ruIp);
    expect(rules[domainRule]).toEqual({ domain_suffix: ['ads.example.com'], action: 'route', outbound: 'proxy' });
    expect(rules[portRule]).toEqual({ port_range: ['8000:8100'], action: 'reject', method: 'default' });
    expect(rules.some((x) => Array.isArray(x.domain) && x.domain.includes('off.example'))).toBe(false);

    // Direct domain rules also resolve locally; proxy/block ones do not.
    expect(cfg.dns.rules).toContainEqual({ rule_set: ['custom-geosite-youtube'], action: 'route', server: 'dns-local' });
    expect(cfg.dns.rules.some((x: any) => Array.isArray(x.domain_suffix) && x.domain_suffix.includes('ads.example.com'))).toBe(false);

    // The view lists custom rules with their matcher kind, in execution order.
    const customViews = built.ruleViews.rules.filter((x) => x.id.startsWith('custom-'));
    expect(customViews.map((x) => `${x.id}:${x.ruleKind}:${x.target}`)).toEqual([
      'custom-c1:domain-suffix:proxy',
      'custom-c3:port:block',
      'custom-c4:geosite:direct',
      'custom-c2:ip-cidr:direct',
      'custom-c5:geoip:direct',
    ]);

    // Without remote rule-sets GeoIP/GeoSite custom rules are omitted instead of producing a broken config.
    const noSets = build({ settings: { routingMode: 'smart', connectionMode: 'system-proxy', customRules }, includeRuleSets: false });
    const r2 = check(noSets.config);
    expect(r2.out, r2.out).toBe('');
    const cfg2 = noSets.config as any;
    expect(cfg2.route.rule_set).toBeUndefined();
    expect(cfg2.route.rules.some((x: any) => Array.isArray(x.rule_set))).toBe(false);
    expect(noSets.ruleViews.rules.some((x) => x.id === 'custom-c4' || x.id === 'custom-c5')).toBe(false);
    expect(noSets.ruleViews.rules.some((x) => x.id === 'custom-c1')).toBe(true);
  });

  it('subscription rules support geosite/port, resolve IP matchers and keep view order aligned', () => {
    const subscriptions = [
      {
        id: 'sub1',
        name: 'Sub',
        url: 'https://example.com/sub',
        userAgentPreset: 'dapp' as never,
        customUserAgent: null,
        sendHwid: false,
        allowInsecureHttp: false,
        autoUpdate: true,
        updateIntervalMin: 60,
        lastUpdatedAt: null,
        lastError: null,
        expireAt: null,
        totalBytes: null,
        usedBytes: null,
        routing: [
          { kind: 'domain-suffix' as const, value: 'direct.test', target: 'direct' as const },
          { kind: 'geosite' as const, value: 'category-ads-all', target: 'block' as const },
          { kind: 'port' as const, value: '443', target: 'proxy' as const },
          { kind: 'geoip' as const, value: 'ru', target: 'direct' as const },
          { kind: 'final' as const, value: '', target: 'proxy' as const },
        ],
      },
    ];
    const built = build({ subscriptions, settings: { routingMode: 'subscription', connectionMode: 'system-proxy' } });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    const rules: any[] = cfg.route.rules;
    const idx = (pred: (x: any) => boolean) => rules.findIndex(pred);
    const port = idx((x) => Array.isArray(x.port) && x.port[0] === 443);
    const resolve = idx((x) => x.action === 'resolve');
    const geo = idx((x) => Array.isArray(x.rule_set) && x.rule_set.includes('sub-geoip-ru'));
    expect(port).toBeGreaterThan(-1);
    expect(port).toBeLessThan(resolve);
    expect(geo).toBeGreaterThan(resolve);
    expect(cfg.route.rule_set.map((x: any) => x.tag)).toEqual(['sub-geosite-category-ads-all', 'sub-geoip-ru']);
    expect(cfg.dns.rules).toContainEqual({ domain_suffix: ['direct.test'], action: 'route', server: 'dns-local' });
    expect(built.ruleViews.rules.filter((x) => x.id.startsWith('sub-')).map((x) => `${x.id}:${x.ruleKind}:${x.target}`)).toEqual([
      'sub-0:domain-suffix:direct',
      'sub-1:geosite:block',
      'sub-2:port:proxy',
      'sub-3:geoip:direct',
    ]);
  });
});

describe('android package app rules', () => {
  it('compiles app rules to package_name and passes sing-box check', () => {
    const appRules = [
      { id: 'p1', process: 'org.telegram.messenger', label: 'Telegram', target: 'direct' as const, enabled: true, icon: 'data:image/png;base64,AAAA' },
      { id: 'p2', process: 'com.example.bank', label: 'Мой Банк', target: 'block' as const, enabled: true },
      { id: 'p3', process: 'com.example.off', label: 'Off', target: 'direct' as const, enabled: false },
    ];
    const built = buildConfig({
      servers: makeServers(),
      settings: { routingMode: 'smart', connectionMode: 'tun', appRules },
      mode: 'tunnel',
      proxyPort: 0,
      clashPort: 19390,
      clashSecret: 'secret',
      cachePath: path.join(os.tmpdir(), 'dizo-android-apps.db'),
      logLevel: 'warn',
      defaultServerId: 'a1',
      includeRuleSets: false,
      blockIpv6: true,
      appRuleKind: 'package',
    });
    const r = check(built.config);
    expect(r.out, r.out).toBe('');
    const cfg = built.config as any;
    expect(cfg.route.rules).toContainEqual({ package_name: ['org.telegram.messenger'], action: 'route', outbound: 'direct' });
    expect(cfg.route.rules).toContainEqual({ package_name: ['com.example.bank'], action: 'reject', method: 'default' });
    expect(cfg.route.rules.some((x: any) => Array.isArray(x.process_name))).toBe(false);
    expect(cfg.route.rules.some((x: any) => Array.isArray(x.package_name) && x.package_name.includes('com.example.off'))).toBe(false);
    expect(cfg.route.find_process).toBe(true);
    const appViews = built.ruleViews.rules.filter((x) => x.kind === 'app');
    expect(appViews.map((x) => `${x.title}:${x.target}`)).toEqual(['Telegram:direct', 'Мой Банк:block']);
    // Process-name mode stays the default for desktop.
    const desktop = buildConfig({
      servers: makeServers(),
      settings: { routingMode: 'smart', connectionMode: 'tun', appRules },
      mode: 'tunnel',
      proxyPort: 0,
      clashPort: 19391,
      clashSecret: 'secret',
      cachePath: null,
      logLevel: 'warn',
      defaultServerId: 'a1',
      includeRuleSets: false,
    });
    expect((desktop.config as any).route.rules).toContainEqual({ process_name: ['org.telegram.messenger'], action: 'route', outbound: 'direct' });
  });
});
