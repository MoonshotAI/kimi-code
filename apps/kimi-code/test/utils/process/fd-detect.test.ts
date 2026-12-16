import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { detectFdPath, ensureFdPath, fdArchiveUrl, getFdAssetName } from '#/utils/process/fd-detect';
import { getBinDir, getDataDir } from '#/utils/paths';

const mocks = vi.hoisted(() => ({
  resolveCommandPath: vi.fn(),
  spawnSync: vi.fn(),
  execFile: vi.fn(),
  locateFdPath: vi.fn(),
  currentKimiRegion: vi.fn(() => 'global' as const),
}));

vi.mock('#/utils/process/resolve-command', () => ({
  resolveCommandPath: mocks.resolveCommandPath,
}));
vi.mock('#/utils/region', () => ({
  currentKimiRegion: mocks.currentKimiRegion,
}));
vi.mock(
  '@moonshot-ai/agent-core-v2/os/backends/node-local/tools/fdLocator',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@moonshot-ai/agent-core-v2/os/backends/node-local/tools/fdLocator')
    >()),
    ensureFdPath: mocks.locateFdPath,
  }),
);
vi.mock('node:child_process', () => ({ execFile: mocks.execFile, spawnSync: mocks.spawnSync }));

let tempHome: string | undefined;

afterEach(() => {
  if (tempHome !== undefined) {
    rmSync(tempHome, { recursive: true, force: true });
    tempHome = undefined;
  }
  vi.clearAllMocks();
});

describe('getFdAssetName', () => {
  it('returns the macOS arm64 asset name', () => {
    expect(getFdAssetName('darwin', 'arm64')).toBe('fd-v10.4.2-aarch64-apple-darwin.tar.gz');
  });

  it('returns the macOS x64 asset name pinned to the available upstream release', () => {
    expect(getFdAssetName('darwin', 'x64')).toBe('fd-v10.3.0-x86_64-apple-darwin.tar.gz');
  });

  it('returns the Linux x64 musl asset name', () => {
    expect(getFdAssetName('linux', 'x64')).toBe('fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz');
  });

  it('returns the Windows x64 asset name', () => {
    expect(getFdAssetName('win32', 'x64')).toBe('fd-v10.4.2-x86_64-pc-windows-msvc.zip');
  });

  it('returns the OpenHarmony arm64 asset name and regional CDN URLs', () => {
    const asset = getFdAssetName('openharmony', 'arm64');
    expect(asset).toBe('fd-v10.4.2-aarch64-unknown-linux-ohos.tar.gz');
    expect(getFdAssetName('openharmony', 'x64')).toBeNull();
    expect(fdArchiveUrl(asset!, () => 'mainland-cn')).toBe(
      'https://code.kimi.com/kimi-code/fd/fd-v10.4.2-aarch64-unknown-linux-ohos.tar.gz',
    );
    expect(fdArchiveUrl(asset!, () => 'global')).toBe(
      'https://code.kimi.ai/kimi-code/fd/fd-v10.4.2-aarch64-unknown-linux-ohos.tar.gz',
    );
  });

  it('returns null for unsupported platforms or architectures', () => {
    expect(getFdAssetName('freebsd', 'x64')).toBeNull();
    expect(getFdAssetName('darwin', 'arm')).toBeNull();
  });
});

describe('detectFdPath', () => {
  it('returns the absolute resolved path for a system fd binary', () => {
    tempHome = mkdtempSync(join(tmpdir(), 'kimi-fd-home-'));
    vi.stubEnv('KIMI_CODE_HOME', tempHome);
    mocks.resolveCommandPath.mockImplementation((name: string) =>
      name === 'fd' ? '/usr/local/bin/fd' : undefined,
    );
    mocks.spawnSync.mockReturnValue({ status: 0 });

    expect(detectFdPath()).toBe('/usr/local/bin/fd');
    expect(mocks.spawnSync).toHaveBeenCalledWith('/usr/local/bin/fd', ['--version'], {
      stdio: 'ignore',
    });
  });

  it.each(['linux', 'win32'])('prefers the managed fd binary under KIMI_CODE_HOME on %s', (platform) => {
    const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      tempHome = mkdtempSync(join(tmpdir(), 'kimi-fd-home-'));
      vi.stubEnv('KIMI_CODE_HOME', tempHome);
      mkdirSync(getBinDir(), { recursive: true });

      const binaryPath = join(getBinDir(), platform === 'win32' ? 'fd.exe' : 'fd');
      writeFileSync(binaryPath, '#!/bin/sh\necho fd 10.4.2\n');
      chmodSync(binaryPath, 0o755);
      mocks.spawnSync.mockReturnValue({ status: 0 });

      expect(detectFdPath()).toBe(binaryPath);
      expect(mocks.spawnSync).toHaveBeenCalledWith(binaryPath, ['--version'], { stdio: 'ignore' });
    } finally {
      Object.defineProperty(process, 'platform', savedPlatform);
    }
  });
});

describe('ensureFdPath', () => {
  it('delegates bootstrap to the shared locator with CLI region, cache preference and trusted PATH resolution', async () => {
    tempHome = mkdtempSync(join(tmpdir(), 'kimi-fd-home-'));
    vi.stubEnv('KIMI_CODE_HOME', tempHome);
    mocks.locateFdPath.mockResolvedValue({
      path: join(getBinDir(), 'fd'),
      source: 'share-bin-downloaded',
    });

    await expect(ensureFdPath()).resolves.toBe(join(getBinDir(), 'fd'));
    expect(mocks.locateFdPath).toHaveBeenCalledTimes(1);
    expect(mocks.spawnSync).not.toHaveBeenCalled();
    const [, options] = mocks.locateFdPath.mock.calls[0]!;
    expect(options).toMatchObject({
      shareDir: getDataDir(),
      preferCached: true,
      allowDownload: true,
      resolveRegion: mocks.currentKimiRegion,
      resolveSystemCandidate: mocks.resolveCommandPath,
    });
  });

  it('probes binaries asynchronously with a timeout instead of blocking the event loop', async () => {
    tempHome = mkdtempSync(join(tmpdir(), 'kimi-fd-home-'));
    vi.stubEnv('KIMI_CODE_HOME', tempHome);
    mocks.locateFdPath.mockImplementation(
      async (probe: { exec(args: readonly string[]): Promise<{ exitCode: number }> }) => {
        await expect(probe.exec(['/usr/bin/fd', '--version'])).resolves.toEqual({ exitCode: 0 });
        expect(mocks.execFile).toHaveBeenLastCalledWith(
          '/usr/bin/fd',
          ['--version'],
          { timeout: 10_000 },
          expect.any(Function),
        );
        await expect(probe.exec(['/missing/fd', '--version'])).resolves.toEqual({ exitCode: -1 });
        await expect(probe.exec(['/old/fd', '--version'])).resolves.toEqual({ exitCode: 2 });
        await expect(probe.exec([])).resolves.toEqual({ exitCode: -1 });
        return { path: '/usr/bin/fd', source: 'system-path' };
      },
    );
    mocks.execFile.mockImplementation(
      (
        cmd: string,
        _args: readonly string[],
        _opts: unknown,
        cb: (error: (Error & { code?: string | number }) | null) => void,
      ) => {
        if (cmd === '/usr/bin/fd') cb(null);
        else if (cmd === '/missing/fd') cb(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
        else cb(Object.assign(new Error('exit 2'), { code: 2 }));
      },
    );

    await expect(ensureFdPath()).resolves.toBe('/usr/bin/fd');
    expect(mocks.spawnSync).not.toHaveBeenCalled();
  });

  it('returns null when the shared locator fails', async () => {
    tempHome = mkdtempSync(join(tmpdir(), 'kimi-fd-home-'));
    vi.stubEnv('KIMI_CODE_HOME', tempHome);
    mocks.locateFdPath.mockRejectedValue(new Error('offline'));

    await expect(ensureFdPath()).resolves.toBeNull();
  });
});
