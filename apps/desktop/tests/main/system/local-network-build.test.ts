import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => vi.fn(() => ({ status: 0 })));
vi.mock('node:child_process', () => ({ spawnSync: run }));
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(), realpath: vi.fn(async () => '/node/bin/node') }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  Object.defineProperty(process, 'arch', arch);
  vi.clearAllMocks();
});

const build = '../../../native/local-network/build.mjs';

describe('native local network build compatibility', () => {
  it.each([
    ['arm64', 'arm64'],
    ['x64', 'x86_64'],
  ])('compiles a macOS 12 N-API bundle linked against Network.framework for %s', async (nodeArch, targetArch) => {
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'arch', { value: nodeArch });
    await import(build);
    expect(run).toHaveBeenCalledTimes(1);
    const [command, args] = run.mock.calls[0] as unknown as [string, string[]];
    expect(command).toBe('xcrun');
    expect(args[0]).toBe('clang++');
    expect(args).toContain('-bundle');
    expect(args).toContain('-DNAPI_VERSION=8');
    expect(args[args.indexOf('-target') + 1]).toBe(`${targetArch}-apple-macosx12.0`);
    expect(args.slice(args.indexOf('-framework'))).toEqual([
      '-framework',
      'Foundation',
      '-framework',
      'Network',
      'macos/probe.mm',
      '-o',
      'dist/local-network-probe.node',
    ]);
  });

  it.each(['linux', 'win32'])('skips compilation on %s', async (hostPlatform) => {
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: hostPlatform });
    await import(build);
    expect(run).not.toHaveBeenCalled();
  });

  it('fails the build when clang exits non-zero', async () => {
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    run.mockReturnValueOnce({ status: 1 });
    await expect(import(build)).rejects.toThrow('xcrun exited with 1');
  });

  it('avoids underscore digit separators that clang parses as Objective-C++ UDLs', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../native/local-network/macos/probe.mm', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/\b\d[\d_]*_\d/);
  });
});
