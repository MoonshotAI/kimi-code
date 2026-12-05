import { networkInterfaces } from 'node:os';

import { isLinkLocalIPv6 } from '@moonshot-ai/kap-server';

export interface NetworkAddress {
  address: string;
  family: 'IPv4' | 'IPv6';
}

export function listNetworkAddresses(): NetworkAddress[] {
  const raw: NetworkAddress[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const info of entries ?? []) {
      if (info.internal) {
        continue;
      }
      if (info.family === 'IPv4') {
        raw.push({ address: info.address, family: 'IPv4' });
      } else if (info.family === 'IPv6') {
        raw.push({ address: info.address, family: 'IPv6' });
      }
    }
  }
  return filterDisplayAddresses(raw);
}

export function filterDisplayAddresses(
  addrs: readonly NetworkAddress[],
): NetworkAddress[] {
  const seen = new Set<string>();
  const kept: NetworkAddress[] = [];
  for (const addr of addrs) {
    if (addr.family === 'IPv6' && isLinkLocalIPv6(addr.address)) {
      continue;
    }
    if (seen.has(addr.address)) {
      continue;
    }
    seen.add(addr.address);
    kept.push(addr);
  }
  return [
    ...kept.filter((a) => a.family === 'IPv4'),
    ...kept.filter((a) => a.family === 'IPv6'),
  ];
}

export function formatHostForUrl(address: string, family: NetworkAddress['family']): string {
  return family === 'IPv6' ? `[${address}]` : address;
}
