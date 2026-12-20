import { describe, expect, it } from 'vitest';
import { parseLinks, parseLinkLine, linkKeyOf } from '../../electron/profiles/links';

const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';

describe('share links → sing-box outbounds', () => {
  it('vless + reality', () => {
    const link = `vless://${UUID}@203.0.113.10:443?type=tcp&security=reality&pbk=t3j0bfbp5FkXqgikx-iq2-bF75rUkUn-fVvNTPc6ZyI&fp=chrome&sni=www.microsoft.com&sid=0123456789abcdef&flow=xtls-rprx-vision#%F0%9F%87%A9%F0%9F%87%AA%20%D0%93%D0%B5%D1%80%D0%BC%D0%B0%D0%BD%D0%B8%D1%8F`;
    const p = parseLinkLine(link)!;
    expect(p).not.toBeNull();
    expect(p.name).toBe('🇩🇪 Германия');
    expect(p.type).toBe('vless');
    expect(p.outbound).toMatchObject({
      type: 'vless',
      server: '203.0.113.10',
      server_port: 443,
      uuid: UUID,
      flow: 'xtls-rprx-vision',
      tls: {
        enabled: true,
        server_name: 'www.microsoft.com',
        utls: { enabled: true, fingerprint: 'chrome' },
        reality: { enabled: true, public_key: 't3j0bfbp5FkXqgikx-iq2-bF75rUkUn-fVvNTPc6ZyI', short_id: '0123456789abcdef' },
      },
    });
  });

  it('vless + ws + tls (path/host/sni/alpn/insecure)', () => {
    const link = `vless://${UUID}@v.example.com:443?type=ws&security=tls&path=%2Fws&host=cdn.example.com&sni=cdn.example.com&alpn=h2%2Chttp%2F1.1&fp=chrome&allowInsecure=1#WS`;
    const p = parseLinkLine(link)!;
    expect(p.outbound).toMatchObject({
      type: 'vless',
      tls: { enabled: true, server_name: 'cdn.example.com', insecure: true, alpn: ['h2', 'http/1.1'], utls: { enabled: true, fingerprint: 'chrome' } },
      transport: { type: 'ws', path: '/ws', headers: { Host: 'cdn.example.com' } },
    });
  });

  it('vless + grpc + reality', () => {
    const link = `vless://${UUID}@a.example:443?type=grpc&serviceName=svc&security=reality&pbk=KEY&sid=ab&sni=www.apple.com#gRPC`;
    const p = parseLinkLine(link)!;
    expect(p.outbound).toMatchObject({
      transport: { type: 'grpc', service_name: 'svc' },
      tls: { reality: { enabled: true, public_key: 'KEY', short_id: 'ab' }, utls: { enabled: true, fingerprint: 'chrome' }, server_name: 'www.apple.com' },
    });
  });

  it('vmess base64 JSON', () => {
    const json = { v: '2', ps: '🇳🇱 Амстердам', add: 'vm.example.com', port: '443', id: UUID, aid: '0', scy: 'auto', net: 'ws', type: 'none', host: 'cdn.example.com', path: '/vm', tls: 'tls', sni: 'cdn.example.com' };
    const link = 'vmess://' + Buffer.from(JSON.stringify(json)).toString('base64');
    const p = parseLinkLine(link)!;
    expect(p.name).toBe('🇳🇱 Амстердам');
    expect(p.outbound).toMatchObject({
      type: 'vmess',
      server: 'vm.example.com',
      server_port: 443,
      uuid: UUID,
      security: 'auto',
      alter_id: 0,
      tls: { enabled: true, server_name: 'cdn.example.com' },
      transport: { type: 'ws', path: '/vm', headers: { Host: 'cdn.example.com' } },
    });
  });

  it('vmess URI form', () => {
    const link = `vmess://${UUID}@vm2.example.com:8443?type=grpc&serviceName=g&security=tls&sni=vm2.example.com#URI`;
    const p = parseLinkLine(link)!;
    expect(p.outbound).toMatchObject({ type: 'vmess', server: 'vm2.example.com', server_port: 8443, uuid: UUID, transport: { type: 'grpc', service_name: 'g' } });
  });

  it('trojan defaults to tls', () => {
    const p = parseLinkLine('trojan://secret@t.example.com:443?sni=t.example.com#T')!;
    expect(p.outbound).toMatchObject({ type: 'trojan', password: 'secret', tls: { enabled: true, server_name: 't.example.com' } });
    expect((p.outbound as any).transport).toBeUndefined();
  });

  it('shadowsocks SIP002 with base64 userinfo', () => {
    const userinfo = Buffer.from('2022-blake3-aes-128-gcm:wirg2QBisC/lG55nKUg2AA==').toString('base64');
    const p = parseLinkLine(`ss://${userinfo}@203.0.113.11:8388#SS`)!;
    expect(p.outbound).toMatchObject({ type: 'shadowsocks', server: '203.0.113.11', server_port: 8388, method: '2022-blake3-aes-128-gcm', password: 'wirg2QBisC/lG55nKUg2AA==' });
  });

  it('shadowsocks legacy whole-body base64', () => {
    const body = Buffer.from('aes-256-gcm:pass123@1.2.3.4:9999').toString('base64');
    const p = parseLinkLine(`ss://${body}#Legacy`)!;
    expect(p.name).toBe('Legacy');
    expect(p.outbound).toMatchObject({ type: 'shadowsocks', server: '1.2.3.4', server_port: 9999, method: 'aes-256-gcm', password: 'pass123' });
  });

  it('shadowsocks with simple-obfs plugin', () => {
    const userinfo = Buffer.from('aes-128-gcm:pw').toString('base64');
    const p = parseLinkLine(`ss://${userinfo}@1.2.3.4:8388?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dbing.com#Obfs`)!;
    expect(p.outbound).toMatchObject({ plugin: 'obfs-local', plugin_opts: 'obfs=http;obfs-host=bing.com' });
  });

  it('hysteria2 with obfs, insecure and rates', () => {
    const p = parseLinkLine('hy2://hy2-password@hy.example.com:443?obfs=salamander&obfs-password=obfs-secret&sni=hy.example.com&insecure=1&upmbps=100&downmbps=200#HY')!;
    expect(p.outbound).toMatchObject({
      type: 'hysteria2',
      password: 'hy2-password',
      server_port: 443,
      up_mbps: 100,
      down_mbps: 200,
      obfs: { type: 'salamander', password: 'obfs-secret' },
      tls: { enabled: true, server_name: 'hy.example.com', insecure: true, alpn: ['h3'] },
    });
  });

  it('hysteria2 default port 443', () => {
    const p = parseLinkLine('hysteria2://pw@hy.example.com?insecure=1#NoPort')!;
    expect(p.port).toBe(443);
  });

  it('tuic v5', () => {
    const p = parseLinkLine(`tuic://${UUID}:tuic-password@tuic.example.com:443?congestion_control=bbr&udp_relay_mode=native&alpn=h3&sni=tuic.example.com#TUIC`)!;
    expect(p.outbound).toMatchObject({
      type: 'tuic',
      uuid: UUID,
      password: 'tuic-password',
      congestion_control: 'bbr',
      udp_relay_mode: 'native',
      tls: { enabled: true, server_name: 'tuic.example.com', alpn: ['h3'] },
    });
  });

  it('wireguard URI → endpoint shape', () => {
    const link = 'wg://YC%2F%2ByLQWo99FF226KHf7dHsZlqcLVzC9fylY5ZoEnlE%3D@203.0.113.20:51820?publickey=p3bt0bDQY4EhxD8XZHCmc4iu3SAbLhR14ffDzfAr7lE%3D&address=10.0.0.2%2F32&mtu=1408&reserved=1%2C2%2C3#WG';
    const p = parseLinkLine(link)!;
    expect(p.type).toBe('wireguard');
    expect(p.outbound).toMatchObject({
      type: 'wireguard',
      system: false,
      mtu: 1408,
      address: ['10.0.0.2/32'],
      private_key: 'YC/+yLQWo99FF226KHf7dHsZlqcLVzC9fylY5ZoEnlE=',
      peers: [{ address: '203.0.113.20', port: 51820, public_key: 'p3bt0bDQY4EhxD8XZHCmc4iu3SAbLhR14ffDzfAr7lE=', reserved: [1, 2, 3] }],
    });
  });

  it('wireguard .conf body', () => {
    const conf = `[Interface]
PrivateKey = YC/+yLQWo99FF226KHf7dHsZlqcLVzC9fylY5ZoEnlE=
Address = 10.0.0.2/32
MTU = 1420

[Peer]
PublicKey = p3bt0bDQY4EhxD8XZHCmc4iu3SAbLhR14ffDzfAr7lE=
Endpoint = 203.0.113.20:51820
AllowedIPs = 0.0.0.0/0
`;
    const r = parseLinks(conf);
    expect(r.profiles).toHaveLength(1);
    expect(r.profiles[0].type).toBe('wireguard');
    expect(r.profiles[0].server).toBe('203.0.113.20');
    expect(r.profiles[0].port).toBe(51820);
  });

  it('socks and http proxy lines', () => {
    const s = parseLinkLine('socks5://user:pass@127.0.0.1:1080#S')!;
    expect(s.outbound).toMatchObject({ type: 'socks', server: '127.0.0.1', server_port: 1080, version: '5', username: 'user', password: 'pass' });
    const h = parseLinkLine('https://u:p@proxy.example.com:8443#H')!;
    expect(h.outbound).toMatchObject({ type: 'http', server: 'proxy.example.com', server_port: 8443, username: 'u', password: 'p', tls: { enabled: true, server_name: 'proxy.example.com' } });
  });

  it('base64 subscription body with metadata comments', () => {
    const lines = [
      `vless://${UUID}@a.example.com:443?security=tls&sni=a.example.com#A`,
      'trojan://pw@b.example.com:443#B',
      'garbage-line-ignored',
    ].join('\n');
    const body = `# subscription-userinfo: upload=1; download=2; total=3; expire=4\n${Buffer.from(lines).toString('base64')}`;
    const r = parseLinks(body);
    expect(r.profiles.map((p) => p.name)).toEqual(['A', 'B']);
    expect(r.errors.length).toBe(1);
  });

  it('sing-box JSON config import', () => {
    const cfg = {
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'vless', tag: 'DE-1', server: 'a.example.com', server_port: 443, uuid: UUID, tls: { enabled: true, server_name: 'a.example.com' } },
        { type: 'selector', tag: 'proxy', outbounds: ['DE-1'] },
        { type: 'wireguard', tag: 'WG-1', system: false, mtu: 1408, address: ['10.0.0.2/32'], private_key: 'k', peers: [{ address: '203.0.113.20', port: 51820, public_key: 'pk', allowed_ips: ['0.0.0.0/0'] }] },
      ],
    };
    const r = parseLinks(JSON.stringify(cfg));
    expect(r.profiles.map((p) => [p.name, p.type])).toEqual([
      ['DE-1', 'vless'],
      ['WG-1', 'wireguard'],
    ]);
  });

  it('Clash YAML import', () => {
    const yaml = `proxies:
  - name: "🇩🇪 DE Reality"
    type: vless
    server: a.example.com
    port: 443
    uuid: ${UUID}
    network: tcp
    tls: true
    servername: www.microsoft.com
    flow: xtls-rprx-vision
    client-fingerprint: chrome
    reality-opts:
      public-key: PUBKEY
      short-id: abcd
  - name: "NL WS"
    type: vmess
    server: b.example.com
    port: 443
    uuid: ${UUID}
    alterId: 0
    cipher: auto
    tls: true
    network: ws
    ws-opts:
      path: /vm
      headers:
        Host: cdn.example.com
  - name: "SS"
    type: ss
    server: c.example.com
    port: 8388
    cipher: aes-256-gcm
    password: pw
`;
    const r = parseLinks(yaml);
    expect(r.errors).toEqual([]);
    expect(r.profiles).toHaveLength(3);
    expect(r.profiles[0].outbound).toMatchObject({
      type: 'vless',
      tls: { enabled: true, server_name: 'www.microsoft.com', utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: 'PUBKEY', short_id: 'abcd' } },
      flow: 'xtls-rprx-vision',
    });
    expect(r.profiles[1].outbound).toMatchObject({ type: 'vmess', tls: { enabled: true, server_name: 'b.example.com' }, transport: { type: 'ws', path: '/vm', headers: { Host: 'cdn.example.com' } } });
    expect(r.profiles[2].outbound).toMatchObject({ type: 'shadowsocks', method: 'aes-256-gcm', password: 'pw' });
  });

  it('rejects unsupported transports without throwing', () => {
    const r = parseLinks(`vless://${UUID}@a.example.com:443?type=xhttp&security=tls#X`);
    expect(r.profiles).toHaveLength(0);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('linkKey is stable and independent of tag/name', () => {
    const a = parseLinkLine(`vless://${UUID}@a.example.com:443?security=tls&sni=a.example.com#A`)!;
    const b = parseLinkLine(`vless://${UUID}@a.example.com:443?security=tls&sni=a.example.com#B`)!;
    expect(a.linkKey).toBe(b.linkKey);
    expect(linkKeyOf({ b: 1, a: 2 })).toBe(linkKeyOf({ a: 2, b: 1 }));
  });
});

describe('regressions found by review (links & config imports)', () => {
  it('normalizes v2rayN flow xtls-rprx-vision-udp443 to xtls-rprx-vision', () => {
    const p = parseLinkLine(`vless://${UUID}@a.example.com:443?security=reality&pbk=KEY&sid=ab&sni=www.apple.com&flow=xtls-rprx-vision-udp443#V`)!;
    expect((p.outbound as any).flow).toBe('xtls-rprx-vision');
  });

  it('keeps REALITY for trojan links instead of downgrading to plain TLS', () => {
    const p = parseLinkLine(`trojan://secret@t.example.com:443?security=reality&pbk=KEY&sid=ab&sni=www.apple.com&fp=chrome#T`)!;
    expect((p.outbound as any).tls).toMatchObject({ enabled: true, server_name: 'www.apple.com', reality: { enabled: true, public_key: 'KEY', short_id: 'ab' } });
  });

  it('WireGuard .conf: [__proto__] section is ignored, multiple Address lines are merged', () => {
    const conf = [
      '[Interface]',
      'PrivateKey = PRIV',
      'Address = 172.16.0.2/32',
      'Address = fd00::2/128',
      '[Peer]',
      'PublicKey = PUB',
      'Endpoint = wg.example.com:51820',
      '[__proto__]',
      'polluted = yes',
    ].join('\n');
    const r = parseLinks(conf);
    expect(r.errors).toEqual([]);
    const p = r.profiles[0];
    expect(p).toBeDefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect((p.outbound as any).address).toEqual(['172.16.0.2/32', 'fd00::2/128']);
    expect((p.outbound as any).peers[0]).toMatchObject({ address: 'wg.example.com', port: 51820, public_key: 'PUB' });
  });

  it('legacy sing-box wireguard outbound is converted into a valid endpoint', () => {
    const legacy = {
      outbounds: [
        {
          type: 'wireguard',
          tag: 'wg',
          server: 'wg.example.com',
          server_port: 51820,
          local_address: ['172.16.0.2/32'],
          private_key: 'PRIV',
          peer_public_key: 'PUB',
          peer_pre_shared_key: 'PSK',
          mtu: 1408,
        },
      ],
    };
    const r = parseLinks(JSON.stringify(legacy));
    expect(r.errors).toEqual([]);
    expect(r.profiles).toHaveLength(1);
    const o = r.profiles[0].outbound as any;
    expect(o).toMatchObject({ type: 'wireguard', private_key: 'PRIV', address: ['172.16.0.2/32'] });
    expect(o.server).toBeUndefined();
    expect(o.peers[0]).toMatchObject({ address: 'wg.example.com', port: 51820, public_key: 'PUB', pre_shared_key: 'PSK' });
  });

  it('sing-box JSON import strips foreign tag references (dial.detour / domain_resolver)', () => {
    const cfg = {
      outbounds: [
        {
          type: 'vless',
          tag: 'vless-out',
          server: 'a.example.com',
          server_port: 443,
          uuid: UUID,
          dial: { detour: 'warp', domain_resolver: 'dns-remote', tcp_fast_open: true },
          domain_resolver: 'dns-remote',
          tls: { enabled: true, server_name: 'a.example.com' },
        },
      ],
    };
    const r = parseLinks(JSON.stringify(cfg));
    expect(r.errors).toEqual([]);
    const o = r.profiles[0].outbound as any;
    expect(o.dial).toEqual({ tcp_fast_open: true });
    expect(o.domain_resolver).toBeUndefined();
    expect(o.tag).toBeUndefined();
  });

  it('hysteria2 port hopping: mport/mportinterval and Clash ports/hop-interval map to server_ports/hop_interval', () => {
    const p = parseLinkLine('hy2://pw@h.example.com:443?mport=20000-30000,40000&mportinterval=30#HY')!;
    expect((p.outbound as any).server_ports).toEqual(['20000:30000', '40000:40000']);
    expect((p.outbound as any).hop_interval).toBe('30s');
    const yaml = [
      'proxies:',
      '  - name: HY2',
      '    type: hysteria2',
      '    server: h.example.com',
      '    port: 443',
      '    password: pw',
      '    ports: "20000-30000"',
      '    hop-interval: 45',
    ].join('\n');
    const c = parseLinks(yaml).profiles[0].outbound as any;
    expect(c.server_ports).toEqual(['20000:30000']);
    expect(c.hop_interval).toBe('45s');
  });

  it('Clash shadowsocks: lowercase cipher, plugin name set, non-http obfs rejected', () => {
    const ok = [
      'proxies:',
      '  - name: SS',
      '    type: ss',
      '    server: s.example.com',
      '    port: 8388',
      '    cipher: AES-256-GCM',
      '    password: pw',
      '    plugin: obfs',
      '    plugin-opts: { mode: http, host: bing.com }',
    ].join('\n');
    const o = parseLinks(ok).profiles[0].outbound as any;
    expect(o).toMatchObject({ type: 'shadowsocks', method: 'aes-256-gcm', plugin: 'obfs-local', plugin_opts: 'obfs=http;obfs-host=bing.com' });
    const bad = ok.replace('mode: http', 'mode: tls');
    const r = parseLinks(bad);
    expect(r.profiles).toHaveLength(0);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('SIP002 shadowsocks plugin in tls mode is not rewritten into obfs=http', () => {
    const link = `ss://${Buffer.from('aes-128-gcm:pw').toString('base64')}@s.example.com:8388?plugin=${encodeURIComponent('simple-obfs;obfs=tls;obfs-host=x.com')}#TLS-OBFS`;
    const p = parseLinkLine(link)!;
    expect((p.outbound as any).plugin).toBeUndefined();
    expect((p.outbound as any).plugin_opts).toBeUndefined();
  });

  it('SOCKS link with base64 user:pass (v2rayN style)', () => {
    const auth = Buffer.from('user:secret').toString('base64');
    const p = parseLinkLine(`socks://${auth}@s.example.com:1080#S`)!;
    expect(p.outbound).toMatchObject({ type: 'socks', server: 's.example.com', server_port: 1080, username: 'user', password: 'secret' });
  });

  it('vmess base64 JSON with empty net defaults to tcp', () => {
    const json = { v: '2', ps: 'VM', add: 'vm.example.com', port: '443', id: UUID, aid: '0', scy: 'auto', net: '', tls: 'tls' };
    const p = parseLinkLine('vmess://' + Buffer.from(JSON.stringify(json)).toString('base64'))!;
    expect(p.outbound).toMatchObject({ type: 'vmess', server: 'vm.example.com', server_port: 443 });
    expect((p.outbound as any).transport).toBeUndefined();
  });

  it('JSON array with one malformed link keeps the valid ones', () => {
    const good = `vless://${UUID}@ok.example.com:443?security=tls#OK`;
    const r = parseLinks(JSON.stringify([good, 'vless://broken', good.replace('ok.example.com', 'ok2.example.com')]));
    expect(r.profiles).toHaveLength(2);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('Clash h2 host and Mihomo HTTPUpgrade flag are mapped', () => {
    const yaml = [
      'proxies:',
      '  - name: H2',
      '    type: vmess',
      '    server: h.example.com',
      '    port: 443',
      '    uuid: ' + UUID,
      '    alterId: 0',
      '    cipher: auto',
      '    tls: true',
      '    network: h2',
      '    h2-opts: { host: [cdn.example.com], path: /h2 }',
      '  - name: HU',
      '    type: vmess',
      '    server: u.example.com',
      '    port: 443',
      '    uuid: ' + UUID,
      '    alterId: 0',
      '    cipher: auto',
      '    tls: true',
      '    network: ws',
      '    ws-opts: { path: /up, headers: { Host: cdn.example.com }, v2ray-http-upgrade: true }',
    ].join('\n');
    const r = parseLinks(yaml);
    expect(r.errors).toEqual([]);
    expect((r.profiles[0].outbound as any).transport).toEqual({ type: 'http', path: '/h2', host: ['cdn.example.com'] });
    expect((r.profiles[1].outbound as any).transport).toEqual({ type: 'httpupgrade', path: '/up', host: 'cdn.example.com' });
  });

  it('Clash rules are parsed into portable subscription routing rules', () => {
    const yaml = [
      'proxies:',
      '  - name: P1',
      '    type: ss',
      '    server: 203.0.113.5',
      '    port: 8388',
      '    cipher: aes-128-gcm',
      '    password: pw1',
      'rules:',
      '  - DOMAIN-SUFFIX,example.com,DIRECT',
      '  - DOMAIN,exact.test,REJECT',
      '  - DOMAIN-KEYWORD,ads,REJECT-DROP',
      '  - IP-CIDR,198.51.100.0/24,PROXY,no-resolve',
      '  - GEOIP,RU,DIRECT',
      '  - GEOIP,LAN,DIRECT',
      '  - PROCESS-NAME,steam.exe,DIRECT',
      '  - MATCH,PROXY',
    ].join('\n');
    const r = parseLinks(yaml);
    expect(r.profiles).toHaveLength(1);
    expect(r.routing).toEqual([
      { kind: 'domain-suffix', value: 'example.com', target: 'direct' },
      { kind: 'domain', value: 'exact.test', target: 'block' },
      { kind: 'domain-keyword', value: 'ads', target: 'block' },
      { kind: 'ip-cidr', value: '198.51.100.0/24', target: 'proxy' },
      { kind: 'geoip', value: 'RU', target: 'direct' },
      { kind: 'process-name', value: 'steam.exe', target: 'direct' },
      { kind: 'final', value: '', target: 'proxy' },
    ]);
  });

  it('sing-box JSON route rules are parsed into subscription routing rules', () => {
    const cfg = {
      outbounds: [
        { type: 'shadowsocks', tag: 'proxy', server: '203.0.113.5', server_port: 8388, method: 'aes-128-gcm', password: 'pw1' },
      ],
      route: {
        rules: [
          { domain_suffix: ['direct.test'], outbound: 'direct' },
          { domain_keyword: 'ads', action: 'reject' },
          { ip_cidr: ['203.0.113.0/24'], outbound: 'proxy' },
          { rule_set: ['geosite-ru'], outbound: 'direct' }, // unsupported matcher → skipped safely
        ],
        final: 'proxy',
      },
    };
    const r = parseLinks(JSON.stringify(cfg));
    expect(r.profiles).toHaveLength(1);
    expect(r.routing).toEqual([
      { kind: 'domain-suffix', value: 'direct.test', target: 'direct' },
      { kind: 'domain-keyword', value: 'ads', target: 'block' },
      { kind: 'ip-cidr', value: '203.0.113.0/24', target: 'proxy' },
      { kind: 'final', value: '', target: 'proxy' },
    ]);
  });

  it('link-only subscription has no routing rules', () => {
    const r = parseLinks(`vless://${UUID}@ok.example.com:443?security=tls#OK`);
    expect(r.profiles).toHaveLength(1);
    expect(r.routing).toBeNull();
  });
});

describe('Xray subscription configs (Happ-style array with balancer)', () => {
  const vless = (tag: string, path: string) => ({
    tag,
    protocol: 'vless',
    settings: { address: 'vpn.example.com', port: 443, id: UUID, encryption: 'none', level: 8 },
    streamSettings: {
      network: 'ws',
      security: 'tls',
      tlsSettings: { serverName: 'vpn.example.com' },
      wsSettings: { host: 'vpn.example.com', path, headers: {} },
    },
  });
  const base = { inbounds: [], log: {}, dns: {} };
  const body = [
    {
      ...base,
      remarks: '🇪🇺Авто',
      outbounds: [
        vless('bal-1-vless', '/lab/cascade'),
        vless('bal-1-vless-2', '/lab/germany'),
        { tag: 'direct', protocol: 'freedom', settings: {} },
        { tag: 'block', protocol: 'blackhole', settings: {} },
      ],
      routing: {
        balancers: [{ tag: 'balancer', selector: ['bal-1-'], fallbackTag: 'bal-1-vless', strategy: { type: 'leastLoad' } }],
        rules: [{ type: 'field', network: 'tcp,udp', balancerTag: 'balancer' }],
      },
    },
    {
      ...base,
      remarks: '🇳🇱Нидерланды',
      outbounds: [vless('proxy', '/lab/cascade'), { tag: 'direct', protocol: 'freedom', settings: {} }],
      routing: { rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'proxy' }] },
    },
    {
      ...base,
      remarks: '🇩🇪Германия',
      outbounds: [vless('proxy', '/lab/germany'), { tag: 'direct', protocol: 'freedom', settings: {} }],
      routing: { rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'proxy' }] },
    },
  ];

  it('imports every config and turns the balancer into an auto group', () => {
    const r = parseLinks(JSON.stringify(body));
    expect(r.errors).toEqual([]);
    expect(r.profiles.map((p) => p.name)).toEqual(['🇪🇺Авто', '🇳🇱Нидерланды', '🇩🇪Германия']);

    const auto = r.profiles[0];
    expect(auto.type).toBe('vless');
    expect(auto.server).toBe('vpn.example.com');
    expect(auto.port).toBe(443);
    expect(auto.outbound).toMatchObject({
      type: 'vless',
      server: 'vpn.example.com',
      server_port: 443,
      uuid: UUID,
      tls: { enabled: true, server_name: 'vpn.example.com' },
      transport: { type: 'ws', path: '/lab/cascade', headers: { Host: 'vpn.example.com' } },
    });
    expect(auto.group?.strategy).toBe('urltest');
    expect(auto.group?.outbounds).toHaveLength(2);
    expect(auto.group?.outbounds[1]).toMatchObject({ transport: { type: 'ws', path: '/lab/germany' } });

    expect(r.profiles[1].outbound).toMatchObject({ transport: { type: 'ws', path: '/lab/cascade' } });
    expect(r.profiles[2].outbound).toMatchObject({ transport: { type: 'ws', path: '/lab/germany' } });
    expect(r.profiles[1].group ?? null).toBeNull();

    // The group has its own identity so the explicit NL/DE entries are not deduplicated away.
    expect(new Set(r.profiles.map((p) => p.linkKey)).size).toBe(3);
  });

  it('also accepts the nested vnext/users Xray outbound shape', () => {
    const cfg = {
      ...base,
      remarks: 'Nested',
      outbounds: [
        {
          tag: 'proxy',
          protocol: 'vless',
          settings: { vnext: [{ address: 'n.example.com', port: 8443, users: [{ id: UUID, encryption: 'none' }] }] },
          streamSettings: { network: 'ws', security: 'tls', tlsSettings: { serverName: 'n.example.com' }, wsSettings: { path: '/ws' } },
        },
      ],
      routing: { rules: [{ type: 'field', outboundTag: 'proxy' }] },
    };
    const r = parseLinks(JSON.stringify(cfg));
    expect(r.errors).toEqual([]);
    expect(r.profiles).toHaveLength(1);
    expect(r.profiles[0].outbound).toMatchObject({ server: 'n.example.com', server_port: 8443, transport: { type: 'ws', path: '/ws' } });
  });

  it('imports Happ/Xray routing rules (geosite, geoip, ports, processes) alongside the balancer', () => {
    const cfg = {
      ...base,
      remarks: 'Auto routing',
      outbounds: [
        vless('bal-1-vless', '/a'),
        vless('bal-1-vless-2', '/b'),
        { tag: 'direct', protocol: 'freedom', settings: {} },
        { tag: 'block', protocol: 'blackhole', settings: {} },
      ],
      routing: {
        balancers: [{ tag: 'balancer', selector: ['bal-1-'], fallbackTag: 'bal-1-vless', strategy: { type: 'leastLoad' } }],
        rules: [
          { type: 'field', domain: ['geosite:category-ads-all', 'domain:ads.example.com', 'full:exact.test', 'keyword:track', 'regexp:.*\\.ru$'], outboundTag: 'block' },
          { type: 'field', domain: ['geosite:category-ru', 'domain:ru.example'], outboundTag: 'direct' },
          { type: 'field', ip: ['geoip:ru', '203.0.113.0/24', '198.51.100.9'], port: '80,443,8000-8100', outboundTag: 'direct' },
          { type: 'field', process: ['C:\\\\Games\\\\steam.exe'], outboundTag: 'direct' },
          { type: 'field', network: 'tcp,udp', balancerTag: 'balancer' },
          { type: 'field', source: ['10.0.0.0/8'], outboundTag: 'direct' },
        ],
      },
    };
    const r = parseLinks(JSON.stringify([cfg]));
    expect(r.profiles.map((p) => p.name)).toEqual(['Auto routing']);
    expect(r.profiles[0].group?.outbounds).toHaveLength(2);
    expect(r.routing).toEqual([
      { kind: 'geosite', value: 'category-ads-all', target: 'block' },
      { kind: 'domain-suffix', value: 'ads.example.com', target: 'block' },
      { kind: 'domain', value: 'exact.test', target: 'block' },
      { kind: 'domain-keyword', value: 'track', target: 'block' },
      { kind: 'geosite', value: 'category-ru', target: 'direct' },
      { kind: 'domain-suffix', value: 'ru.example', target: 'direct' },
      { kind: 'geoip', value: 'RU', target: 'direct' },
      { kind: 'ip-cidr', value: '203.0.113.0/24', target: 'direct' },
      { kind: 'ip-cidr', value: '198.51.100.9/32', target: 'direct' },
      { kind: 'port', value: '80', target: 'direct' },
      { kind: 'port', value: '443', target: 'direct' },
      { kind: 'port', value: '8000-8100', target: 'direct' },
      { kind: 'process-name', value: 'steam.exe', target: 'direct' },
    ]);
  });
});
