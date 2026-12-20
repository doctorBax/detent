import { describe, expect, it } from 'vitest';
import {
  parseNetworksetupAutoProxy,
  parseNetworksetupBypass,
  parseNetworksetupProxy,
} from '../../electron/net/sysproxy-mac';

describe('macOS networksetup snapshot parsing', () => {
  it('parses enabled web proxy with server and port', () => {
    const out = ['Enabled: 1', 'Server: 127.0.0.1', 'Port: 2080', 'Authenticated Proxy Enabled: 0'].join('\n');
    expect(parseNetworksetupProxy(out)).toEqual({ enabled: true, server: '127.0.0.1', port: 2080 });
  });

  it('parses disabled proxy with empty server', () => {
    const out = ['Enabled: 0', 'Server:', 'Port: 0', 'Authenticated Proxy Enabled: 0'].join('\n');
    expect(parseNetworksetupProxy(out)).toEqual({ enabled: false, server: '', port: 0 });
  });

  it('parses AutoProxy URL state', () => {
    const out = ['URL: http://pac.example/proxy.pac', 'Enabled: 1'].join('\n');
    expect(parseNetworksetupAutoProxy(out)).toEqual({ enabled: true, url: 'http://pac.example/proxy.pac' });
  });

  it('parses bypass domain list and treats the macOS sentinel as empty', () => {
    expect(parseNetworksetupBypass('*.local\nlocalhost\n127.0.0.1\n')).toEqual(['*.local', 'localhost', '127.0.0.1']);
    expect(parseNetworksetupBypass("There aren't any bypass domains set on Wi-Fi.\n")).toEqual([]);
  });
});
