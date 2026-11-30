import { describe, expect, it, vi } from 'vitest';

const osState = vi.hoisted(() => ({
  networkInterfaces:
    undefined as undefined | (() => ReturnType<typeof import('node:os').networkInterfaces>),
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    networkInterfaces: () =>
      osState.networkInterfaces ? osState.networkInterfaces() : actual.networkInterfaces(),
  };
});

describe('listNetworkAddresses', () => {
  it('lists non-internal IPv4 addresses and global IPv6 addresses', async () => {
    osState.networkInterfaces = () => ({
      lo: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
      eth0: [
        {
          address: '192.168.1.5',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '02:00:00:00:00:01',
          internal: false,
          cidr: '192.168.1.5/24',
        },
        {
          address: 'fe80::1',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '02:00:00:00:00:01',
          internal: false,
          cidr: 'fe80::1/64',
        },
        {
          address: '2001:db8::1',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '02:00:00:00:00:01',
          internal: false,
          cidr: '2001:db8::1/64',
        },
      ],
    });
    try {
      const { listNetworkAddresses } = await import('#/cli/sub/web/networks');
      expect(listNetworkAddresses()).toEqual([
        { address: '192.168.1.5', family: 'IPv4' },
        { address: '2001:db8::1', family: 'IPv6' },
      ]);
    } finally {
      osState.networkInterfaces = undefined;
    }
  });

  it('returns no addresses when the platform cannot enumerate interfaces', async () => {
    osState.networkInterfaces = () => {
      throw Object.assign(
        new Error('uv_interface_addresses returned Unknown system error 13'),
        { code: 'ERR_SYSTEM_ERROR' },
      );
    };
    try {
      const { listNetworkAddresses } = await import('#/cli/sub/web/networks');
      expect(listNetworkAddresses()).toEqual([]);
    } finally {
      osState.networkInterfaces = undefined;
    }
  });
});
