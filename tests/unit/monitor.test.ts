import { describe, expect, it } from 'vitest';
import { rankInterfaces } from '../../electron/net/monitor';

describe('rankInterfaces', () => {
  it('puts real Wi-Fi/Ethernet first, other adapters next, virtual/TUN adapters last', () => {
    const list = [
      { name: 'vEthernet (WSL)', address: '172.24.0.1' },
      { name: 'VirtualBox Host-Only Network', address: '192.168.56.1' },
      { name: 'Ethernet 2', address: '10.0.0.5' },
      { name: 'Корпоративная', address: '10.1.0.9' },
      { name: 'Беспроводная сеть', address: '192.168.1.7' },
      { name: 'Tailscale', address: '100.64.0.2' },
      { name: 'Hyper-V Virtual Ethernet Adapter', address: '172.20.0.1' },
    ];
    const ranked = rankInterfaces(list).map((x) => x.name);
    expect(ranked.slice(0, 2)).toEqual(['Ethernet 2', 'Беспроводная сеть']);
    expect(ranked[2]).toBe('Корпоративная');
    expect(ranked.slice(3).every((n) => /vEthernet|VirtualBox|Tailscale|Hyper-V/.test(n))).toBe(true);
  });

  it('is stable inside a tier and handles an empty list', () => {
    const list = [
      { name: 'Подключение по локальной сети', address: '10.0.0.2' },
      { name: 'Ethernet', address: '10.0.0.3' },
    ];
    expect(rankInterfaces(list).map((x) => x.name)).toEqual(['Ethernet', 'Подключение по локальной сети']);
    expect(rankInterfaces([])).toEqual([]);
  });
});
