import { EventEmitter } from 'node:events';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  randomBytes: vi.fn(() => Buffer.from([0x12, 0x34, 0xab, 0xcd, 0x00, 0x01, 0xff, 0xee])),
  createSocket: vi.fn(),
  requireNative: vi.fn(),
  probe: vi.fn(),
  app: { isPackaged: false, getAppPath: () => '/desktop' },
  warn: vi.fn(),
}));

vi.mock('node:crypto', () => ({ randomBytes: mocks.randomBytes }));
vi.mock('node:dgram', () => ({ createSocket: mocks.createSocket }));
vi.mock('node:module', () => ({ createRequire: () => mocks.requireNative }));
vi.mock('electron', () => ({ app: mocks.app }));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: { info: vi.fn(), warn: mocks.warn } }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');

type Module = typeof import('../../../src/main/system/local-network-permission');
let mod: Module;

function fakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    connect: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  socket.connect = vi.fn((_port: number, _address: string, callback: () => void) => {
    queueMicrotask(callback);
  });
  socket.close = vi.fn();
  mocks.createSocket.mockReturnValue(socket);
  return socket;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: '/packed' });
  mocks.app.isPackaged = false;
  mocks.requireNative.mockReturnValue({ probe: mocks.probe });
  mocks.probe.mockResolvedValue('granted');
  mod = await import('../../../src/main/system/local-network-permission');
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath);
  else Reflect.deleteProperty(process, 'resourcesPath');
});

describe('randomLinkLocalIpv6Address', () => {
  it('formats eight random bytes as a valid compressed fe80::/10 IPv6 literal', () => {
    const address = mod.randomLinkLocalIpv6Address(Buffer.from([0x12, 0x34, 0xab, 0xcd, 0x00, 0x01, 0xff, 0xee]));
    expect(address).toBe('fe80::1234:abcd:1:ffee');
    expect(isIPv6(address)).toBe(true);
    expect(isIPv6(mod.randomLinkLocalIpv6Address())).toBe(true);
  });

  it('derives distinct valid IPv6 literals from distinct entropy within fe80::/10', () => {
    const first = mod.randomLinkLocalIpv6Address();
    expect(first).toBe('fe80::1234:abcd:1:ffee');
    mocks.randomBytes.mockReturnValueOnce(Buffer.alloc(8, 0xff));
    const second = mod.randomLinkLocalIpv6Address();
    expect(second).toBe('fe80::ffff:ffff:ffff:ffff');
    expect(isIPv6(second)).toBe(true);
    expect(second).not.toBe(first);
  });

  it('rejects short entropy buffers', () => {
    expect(() => mod.randomLinkLocalIpv6Address(Buffer.alloc(4))).toThrow('at least 8 bytes');
  });
});

describe('triggerLocalNetworkPermissionPrompt', () => {
  it('connects a udp6 socket to port 9 without sending any datagram', async () => {
    const socket = fakeSocket();
    await mod.triggerLocalNetworkPermissionPrompt('fe80::abcd');
    expect(mocks.createSocket).toHaveBeenCalledWith('udp6');
    expect(socket.connect).toHaveBeenCalledWith(9, 'fe80::abcd', expect.any(Function));
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('closes the socket when connect emits an error', async () => {
    const socket = fakeSocket();
    socket.connect.mockImplementation((_port, _address, callback) => {
      queueMicrotask(() => {
        socket.emit('error', new Error('ENETUNREACH'));
        callback();
      });
    });
    await mod.triggerLocalNetworkPermissionPrompt('fe80::abcd');
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('is a no-op outside macOS', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await mod.triggerLocalNetworkPermissionPrompt();
    expect(mocks.createSocket).not.toHaveBeenCalled();
  });
});

describe('probeLocalNetworkPermission', () => {
  it('loads the development bundle and maps native results', async () => {
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('granted');
    expect(mocks.requireNative).toHaveBeenCalledWith(
      join('/desktop', 'native', 'local-network', 'dist', 'local-network-probe.node'),
    );
    expect(mocks.probe).toHaveBeenCalledWith('fe80::1234:abcd:1:ffee', 9, 2_500);
    mocks.probe.mockResolvedValueOnce('denied');
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('denied');
    mocks.probe.mockResolvedValueOnce('not-determined');
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('not-determined');
  });

  it('loads the packaged bundle from process.resourcesPath', async () => {
    mocks.app.isPackaged = true;
    await mod.probeLocalNetworkPermission();
    expect(mocks.requireNative).toHaveBeenCalledWith(join('/packed', 'local-network', 'local-network-probe.node'));
  });

  it('degrades to unknown when the native module is missing or rejects', async () => {
    mocks.requireNative.mockImplementation(() => {
      throw new Error('Cannot find module');
    });
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('unknown');
    expect(mocks.warn).toHaveBeenCalledOnce();

    mocks.requireNative.mockReturnValue({ probe: mocks.probe });
    mocks.probe.mockRejectedValueOnce(new Error('probe crashed'));
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('unknown');
  });

  it('returns unknown outside macOS without loading native code', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await expect(mod.probeLocalNetworkPermission()).resolves.toBe('unknown');
    expect(mocks.requireNative).not.toHaveBeenCalled();
  });
});
