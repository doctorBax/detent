import { describe, expect, it } from 'vitest';
import {
  parseNetworksetupAutoProxy,
  parseNetworksetupBypass,
  parseNetworksetupProxy,
} from '../../electron/net/sysproxy-mac';

describe('macOS networksetup snapshot parsing', () => {
  it('parses enabled web proxy (real macOS Sequoia output uses Enabled: Yes)', () => {
    const out = ['Enabled: Yes', 'Server: 127.0.0.1', 'Port: 2080', 'Authenticated Proxy Enabled: 0'].join('\n');
    expect(parseNetworksetupProxy(out)).toEqual({ enabled: true, server: '127.0.0.1', port: 2080 });
  });

  it('parses disabled proxy with empty server (Enabled: No)', () => {
    const out = ['Enabled: No', 'Server: ', 'Port: 0', 'Authenticated Proxy Enabled: 0'].join('\n');
    expect(parseNetworksetupProxy(out)).toEqual({ enabled: false, server: '', port: 0 });
  });

  it('also accepts legacy 1/0 enabled values', () => {
    expect(parseNetworksetupProxy('Enabled: 1\nServer: 10.0.0.1\nPort: 3128\n').enabled).toBe(true);
    expect(parseNetworksetupProxy('Enabled: 0\nServer:\nPort: 0\n').enabled).toBe(false);
  });

  it('parses AutoProxy URL state', () => {
    expect(parseNetworksetupAutoProxy('URL: http://pac.example/proxy.pac\nEnabled: Yes\n')).toEqual({
      enabled: true,
      url: 'http://pac.example/proxy.pac',
    });
    expect(parseNetworksetupAutoProxy('URL: (null)\nEnabled: No\n')).toEqual({ enabled: false, url: '' });
  });

  it('parses bypass domain list and treats the macOS sentinel as empty', () => {
    expect(parseNetworksetupBypass('*.local\nlocalhost\n127.0.0.1\n')).toEqual(['*.local', 'localhost', '127.0.0.1']);
    expect(parseNetworksetupBypass("There aren't any bypass domains set on Wi-Fi.\n")).toEqual([]);
  });
});
