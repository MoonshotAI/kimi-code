import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { extract as extractTar } from 'tar';
import { ZipFile } from 'yazl';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  detectRemoteTarget,
  detectTarget,
  ensureRgPath,
  extractRgFromTarGz,
  extractRgFromZip,
  findExistingRg,
  markRemoteRgExecutable,
  rgUnavailableMessage,
  verifyArchiveChecksum,
  type RgProbe,
} from '#/os/backends/node-local/tools/rgLocator';
import {
  hasOhosElfCodeSign,
  selfSignOhosElf,
} from '#/os/backends/node-local/tools/ohosElfCodeSign';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import type { Environment } from '#/environment/environment';
import * as binaryInstall from '#/os/backends/node-local/tools/binaryInstall';
import { stubRgProbe } from '../../../stubs';

vi.mock('tar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tar')>();
  return { ...actual, extract: vi.fn() };
});

function probeWith(
  resolveExitCode: (args: readonly string[]) => number,
): RgProbe & { exec: ReturnType<typeof vi.fn> } {
  return stubRgProbe(resolveExitCode);
}

function noRgProbe(): RgProbe & { exec: ReturnType<typeof vi.fn> } {
  return probeWith(() => -1);
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('findExistingRg', () => {
  let fakeShare: string;
  let savedPath: string | undefined;
  beforeEach(() => {
    fakeShare = join(tmpdir(), `kimi-rg-${String(Date.now())}-${String(Math.random()).slice(2)}`);
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedPath = process.env['PATH'];
    process.env['PATH'] = '';
  });
  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedPath === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = savedPath;
    }
  });

  it('returns undefined when no rg anywhere', async () => {
    const result = await findExistingRg(noRgProbe(), fakeShare);
    expect(result).toBeUndefined();
  });

  it('resolves from share-dir when cached', async () => {
    const cached = join(fakeShare, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg');
    writeFileSync(cached, 'fake rg');
    const probe = noRgProbe();
    const result = await findExistingRg(probe, fakeShare);

    expect(result).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(probe.exec).not.toHaveBeenCalled();
  });

  it('prefers system PATH over share-dir when both are available', async () => {
    const binDir = join(fakeShare, 'path-bin');
    mkdirSync(binDir, { recursive: true });
    const systemRg = join(binDir, process.platform === 'win32' ? 'rg.exe' : 'rg');
    const cached = join(fakeShare, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg');
    writeFileSync(systemRg, 'fake system rg');
    writeFileSync(cached, 'fake cached rg');
    process.env['PATH'] = binDir;
    const probe = noRgProbe();
    const result = await findExistingRg(probe, fakeShare);

    expect(result).toEqual({ path: systemRg, source: 'system-path' });
    expect(probe.exec).not.toHaveBeenCalled();
  });
});

describe('ensureRgPath remote environment branch', () => {
  let savedFetch: typeof globalThis.fetch | undefined;
  beforeEach(() => {
    savedFetch = globalThis.fetch;
  });
  afterEach(() => {
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    vi.restoreAllMocks();
  });

  function remoteEnvironment(
    environmentId: string,
    options: {
      readonly generation?: string;
      readonly osKind?: string;
      readonly osArch?: string;
      readonly pathClass?: 'posix' | 'win32';
      readonly withFs?: boolean;
    } = {},
  ): Environment {
    const environment = new FakeEnvironment(
      { environmentId, generation: options.generation ?? `${environmentId}-g1` },
      {
        capabilities: ['fs', 'process'],
        pathClass: options.pathClass,
        host: {
          osKind: options.osKind ?? 'Linux',
          osArch: options.osArch ?? 'x64',
          homeDir: options.pathClass === 'win32' ? 'C:\\Users\\remote' : '/home/remote',
        },
      },
    );
    if (options.withFs !== false) {
      Object.assign(environment, {
        fs: {
          mkdir: vi.fn(async () => {}),
          writeBytes: vi.fn(async () => {}),
          rename: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
        process: {},
      });
    }
    return environment;
  }

  it('requires allowCachedFallback before touching the share bin or the network', async () => {
    const probe = noRgProbe();
    const environment = remoteEnvironment('remote-no-fallback');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ensureRgPath(probe, { environment })).rejects.toThrow(/on PATH/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(environment.fs!.mkdir as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('uses rg.exe and target-native paths for a Windows cache hit', async () => {
    const probe = probeWith((args) => (args[0] === 'rg' ? -1 : 0));
    const environment = remoteEnvironment('remote-windows', { osKind: 'Windows', pathClass: 'win32' });

    const resolution = await ensureRgPath(probe, { environment, allowCachedFallback: true });

    expect(resolution).toEqual({
      path: 'C:\\Users\\remote\\.kimi-code\\bin\\rg.exe',
      source: 'share-bin-cached',
    });
    expect(probe.exec).toHaveBeenCalledTimes(2);
    expect(probe.exec).toHaveBeenCalledWith(['C:\\Users\\remote\\.kimi-code\\bin\\rg.exe', '--version']);
    expect(environment.fs!.mkdir).not.toHaveBeenCalled();
  });

  it.each(['x64', 'arm64'])('downloads the target Windows ZIP on a cache miss (%s)', async (osArch) => {
    const probe = noRgProbe();
    const environment = remoteEnvironment(`remote-windows-download-${osArch}`, { osKind: 'Windows', pathClass: 'win32', osArch });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: bodyFromBuffer(Buffer.from('invalid checksum')) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ensureRgPath(probe, { environment, allowCachedFallback: true })).rejects.toThrow(/checksum mismatch/);

    const arch = osArch === 'x64' ? 'x86_64' : 'aarch64';
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(new RegExp(`ripgrep-15\\.0\\.0-${arch}-pc-windows-msvc\\.zip$`));
    expect(probe.exec).toHaveBeenCalledWith([String.raw`C:\Users\remote\.kimi-code\bin\rg.exe`, '--version']);
    expect(environment.fs!.writeBytes).not.toHaveBeenCalled();
  });

  it('keeps the local flow for the local environment', async () => {
    const probe = noRgProbe();
    const environment = new FakeEnvironment(
      { environmentId: 'local', generation: 'local-g1' },
      { capabilities: ['fs', 'process'] },
    );
    const fakeShare = join(tmpdir(), `kimi-rg-local-${String(Date.now())}-${String(Math.random()).slice(2)}`);
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    const savedPath = process.env['PATH'];
    process.env['PATH'] = '';
    try {
      writeFileSync(join(fakeShare, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg'), 'fake rg');
      const resolution = await ensureRgPath(probe, { environment, shareDir: fakeShare, allowCachedFallback: true });
      expect(resolution.source).toBe('share-bin-cached');
    } finally {
      if (savedPath === undefined) {
        delete process.env['PATH'];
      } else {
        process.env['PATH'] = savedPath;
      }
      rmSync(fakeShare, { recursive: true, force: true });
    }
  });
});

describe('detectTarget', () => {
  let savedArch: string;
  let savedPlatform: string;
  beforeEach(() => {
    savedArch = process.arch;
    savedPlatform = process.platform;
  });
  afterEach(() => {
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
  });

  function setPlatform(arch: string, platform: string): void {
    Object.defineProperty(process, 'arch', { value: arch });
    Object.defineProperty(process, 'platform', { value: platform });
  }

  it('darwin arm64 -> aarch64-apple-darwin', () => {
    setPlatform('arm64', 'darwin');
    expect(detectTarget()).toBe('aarch64-apple-darwin');
  });
  it('darwin x64 -> x86_64-apple-darwin', () => {
    setPlatform('x64', 'darwin');
    expect(detectTarget()).toBe('x86_64-apple-darwin');
  });
  it('linux x64 -> x86_64-unknown-linux-musl', () => {
    setPlatform('x64', 'linux');
    expect(detectTarget()).toBe('x86_64-unknown-linux-musl');
  });
  it('linux arm64 -> aarch64-unknown-linux-gnu', () => {
    setPlatform('arm64', 'linux');
    expect(detectTarget()).toBe('aarch64-unknown-linux-gnu');
  });
  it('win32 x64 -> x86_64-pc-windows-msvc', () => {
    setPlatform('x64', 'win32');
    expect(detectTarget()).toBe('x86_64-pc-windows-msvc');
  });
  it('win32 remote targets use Windows archives', () => {
    expect(detectRemoteTarget('Windows', 'x64')).toBe('x86_64-pc-windows-msvc');
    expect(detectRemoteTarget('Windows', 'arm64')).toBe('aarch64-pc-windows-msvc');
  });
  it('openharmony arm64 -> aarch64-unknown-linux-ohos', () => {
    setPlatform('arm64', 'openharmony');
    expect(detectTarget()).toBe('aarch64-unknown-linux-ohos');
  });
  it('openharmony x64 -> undefined', () => {
    setPlatform('x64', 'openharmony');
    expect(detectTarget()).toBeUndefined();
  });
  it('openharmony remote targets use OpenHarmony archives', () => {
    expect(detectRemoteTarget('openharmony', 'arm64')).toBe('aarch64-unknown-linux-ohos');
    expect(detectRemoteTarget('openharmony', 'x64')).toBeUndefined();
  });
  it('unsupported arch -> undefined', () => {
    setPlatform('mips', 'linux');
    expect(detectTarget()).toBeUndefined();
  });
});

describe('markRemoteRgExecutable', () => {
  const binPath = '/home/remote/.kimi-code/bin/rg';

  it('stops after bare chmod succeeds', async () => {
    const probe = probeWith(() => 0);
    await markRemoteRgExecutable(probe, binPath, 'openharmony');
    expect(probe.exec).toHaveBeenCalledTimes(1);
    expect(probe.exec).toHaveBeenCalledWith(['chmod', '755', binPath]);
  });

  it('falls back to /system/bin/chmod on OpenHarmony when bare chmod exits non-zero', async () => {
    const probe = probeWith((args) => (args[0] === '/system/bin/chmod' ? 0 : 127));
    await markRemoteRgExecutable(probe, binPath, 'openharmony');
    expect(probe.exec).toHaveBeenNthCalledWith(1, ['chmod', '755', binPath]);
    expect(probe.exec).toHaveBeenNthCalledWith(2, ['/system/bin/chmod', '755', binPath]);
  });

  it('falls back to /system/bin/chmod on OpenHarmony when bare chmod fails to spawn', async () => {
    const probe = {
      exec: vi.fn(async (args: readonly string[]) => {
        if (args[0] === 'chmod') throw Object.assign(new Error('spawn chmod EACCES'), { code: 'EACCES' });
        return { exitCode: 0 };
      }),
    };
    await markRemoteRgExecutable(probe, binPath, 'openharmony');
    expect(probe.exec).toHaveBeenNthCalledWith(2, ['/system/bin/chmod', '755', binPath]);
  });

  it('throws when both chmod paths fail on OpenHarmony', async () => {
    const probe = probeWith(() => -1);
    await expect(markRemoteRgExecutable(probe, binPath, 'openharmony')).rejects.toThrow(
      /failed to mark .* executable on the target/,
    );
    expect(probe.exec).toHaveBeenCalledTimes(2);
  });

  it('does not try /system/bin/chmod on non-OpenHarmony targets', async () => {
    const probe = probeWith(() => 1);
    await expect(markRemoteRgExecutable(probe, binPath, 'Linux')).rejects.toThrow(
      /failed to mark .* executable on the target/,
    );
    expect(probe.exec).toHaveBeenCalledTimes(1);
  });
});

describe('rgUnavailableMessage', () => {
  it('surfaces the underlying cause and install hints', () => {
    const savedPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      const msg = rgUnavailableMessage(new Error('fetch failed'));
      expect(msg).toContain('automatic bootstrap failed');
      expect(msg).toContain('fetch failed');
      expect(msg).toContain('brew install ripgrep');
      expect(msg).toContain('https://github.com/BurntSushi/ripgrep');
    } finally {
      Object.defineProperty(process, 'platform', { value: savedPlatform });
    }
  });

  it('handles non-Error causes (string, unknown)', () => {
    const a = rgUnavailableMessage('boom');
    expect(a).toContain('boom');
    const b = rgUnavailableMessage(42);
    expect(b).toContain('unknown error');
  });

  it('shows OpenHarmony guidance on a local OpenHarmony host when environment or host info is omitted', () => {
    const savedPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
    try {
      const withoutEnv = rgUnavailableMessage(new Error('offline'));
      expect(withoutEnv).toContain('OpenHarmony: install the HNP package');
      expect(withoutEnv).toContain('unsigned binaries are self-signed automatically');

      const localWithoutHost = new FakeEnvironment({ environmentId: 'local', generation: 'g1' });
      Object.defineProperty(localWithoutHost, 'host', { value: undefined });
      const withoutHost = rgUnavailableMessage(new Error('offline'), localWithoutHost);
      expect(withoutHost).toContain('OpenHarmony: install the HNP package');
      expect(withoutHost).toContain('unsigned binaries are self-signed automatically');

      const remoteWithoutHost = new FakeEnvironment({ environmentId: 'ssh-remote', generation: 'g1' });
      Object.defineProperty(remoteWithoutHost, 'host', { value: undefined });
      expect(rgUnavailableMessage(new Error('offline'), remoteWithoutHost)).toContain('brew install ripgrep');
    } finally {
      Object.defineProperty(process, 'platform', { value: savedPlatform });
    }
  });
});

describe('verifyArchiveChecksum', () => {
  let fakeDir: string;
  beforeEach(() => {
    fakeDir = join(tmpdir(), `kimi-rg-sha-${String(Date.now())}-${String(Math.random()).slice(2)}`);
    mkdirSync(fakeDir, { recursive: true });
  });
  afterEach(() => {
    rmSync(fakeDir, { recursive: true, force: true });
  });

  it('accepts a file whose SHA-256 matches the expected digest', async () => {
    const archivePath = join(fakeDir, 'archive.tar.gz');
    const payload = Buffer.from('trusted archive bytes', 'utf8');
    writeFileSync(archivePath, payload);
    const expectedSha256 = createHash('sha256').update(payload).digest('hex');

    await expect(
      verifyArchiveChecksum(archivePath, 'archive.tar.gz', expectedSha256),
    ).resolves.toBeUndefined();
  });

  it('rejects a file whose SHA-256 differs from the expected digest', async () => {
    const archivePath = join(fakeDir, 'archive.tar.gz');
    writeFileSync(archivePath, 'tampered archive bytes');

    await expect(
      verifyArchiveChecksum(archivePath, 'archive.tar.gz', '0'.repeat(64)),
    ).rejects.toThrow(/checksum mismatch/);
  });
});

describe('ensureRgPath download branch', () => {
  let fakeShare: string;
  let savedFetch: typeof globalThis.fetch | undefined;
  let savedPath: string | undefined;
  let savedArch: string;
  let savedPlatform: string;
  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-rg-dl-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    savedPath = process.env['PATH'];
    process.env['PATH'] = '';
    savedArch = process.arch;
    savedPlatform = process.platform;
    Object.defineProperty(process, 'arch', { value: 'x64' });
    Object.defineProperty(process, 'platform', { value: 'linux' });
  });
  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    if (savedPath === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = savedPath;
    }
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
    vi.restoreAllMocks();
  });

  it('does not bootstrap when allowCachedFallback is false', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ensureRgPath(noRgProbe(), { shareDir: fakeShare })).rejects.toThrow(/on PATH/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a network error when fetch rejects', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network unreachable')) as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/network unreachable/);
  });

  it('does not start bootstrap work when the caller is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), {
        shareDir: fakeShare,
        signal: controller.signal,
        allowCachedFallback: true,
      }),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not run probe subprocesses while lookup misses', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network unreachable')) as typeof fetch;
    const probe = noRgProbe();

    await expect(
      ensureRgPath(probe, { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/network unreachable/);

    expect(probe.exec).not.toHaveBeenCalled();
  });

  it('aborts the current caller wait while shared bootstrap work continues', async () => {
    const controller = new AbortController();
    const fetchResponse = deferred<{
      readonly ok: false;
      readonly status: number;
      readonly statusText: string;
      readonly body: null;
    }>();
    globalThis.fetch = vi.fn(() => fetchResponse.promise) as unknown as typeof fetch;

    const resultPromise = ensureRgPath(noRgProbe(), {
      shareDir: fakeShare,
      signal: controller.signal,
      allowCachedFallback: true,
    });

    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
    controller.abort();
    await expect(resultPromise).rejects.toHaveProperty('name', 'AbortError');

    fetchResponse.resolve({ ok: false, status: 499, statusText: 'Client Closed', body: null });
    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 499 Client Closed/);
  });

  it('does not share an in-flight download across different share directories', async () => {
    const shareA = join(fakeShare, 'home-a');
    const shareB = join(fakeShare, 'home-b');
    mkdirSync(join(shareA, 'bin'), { recursive: true });
    mkdirSync(join(shareB, 'bin'), { recursive: true });
    const releaseA = deferred<{ ok: false; status: number; statusText: string; body: null }>();
    const fetchMock = vi.fn().mockImplementation(async () => {
      if (fetchMock.mock.calls.length === 1) return releaseA.promise;
      return { ok: false, status: 503, statusText: 'Unavailable B', body: null };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const first = ensureRgPath(noRgProbe(), { shareDir: shareA, allowCachedFallback: true });
    let second: Promise<unknown> | undefined;
    try {
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      second = expect(
        ensureRgPath(noRgProbe(), { shareDir: shareB, allowCachedFallback: true }),
      ).rejects.toThrow(/HTTP 503 Unavailable B/);

      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
      await second;
    } finally {
      releaseA.resolve({ ok: false, status: 502, statusText: 'Unavailable A', body: null });
      await Promise.all([first.catch(() => {}), second?.catch(() => {})]);
    }
  });

  it('surfaces HTTP failure (non-2xx response) with status + statusText', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      body: null,
    }) as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 404 Not Found/);
  });

  it('fetches ripgrep over HTTPS', async () => {
    const body = bodyFromBuffer(Buffer.from('not a real archive', 'utf8'));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body,
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow();

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).protocol).toBe('https:');
  });

  it('downloads from the global CDN when the env pins the global region', async () => {
    const savedHost = process.env['KIMI_CODE_OAUTH_HOST'];
    process.env['KIMI_CODE_OAUTH_HOST'] = 'https://auth.kimi.ai';
    try {
      const body = bodyFromBuffer(Buffer.from('not a real archive', 'utf8'));
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body,
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
      ).rejects.toThrow();

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toMatch(/^https:\/\/code\.kimi\.ai\/kimi-code\/rg\/ripgrep-/);
    } finally {
      if (savedHost === undefined) delete process.env['KIMI_CODE_OAUTH_HOST'];
      else process.env['KIMI_CODE_OAUTH_HOST'] = savedHost;
    }
  });

  it('downloads from the cn CDN by default (no env override, no install marker)', async () => {
    const savedHost = process.env['KIMI_CODE_OAUTH_HOST'];
    const savedLegacyHost = process.env['KIMI_OAUTH_HOST'];
    const savedHome = process.env['KIMI_CODE_HOME'];
    delete process.env['KIMI_CODE_OAUTH_HOST'];
    delete process.env['KIMI_OAUTH_HOST'];
    process.env['KIMI_CODE_HOME'] = fakeShare;
    try {
      const body = bodyFromBuffer(Buffer.from('not a real archive', 'utf8'));
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body,
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
      ).rejects.toThrow();

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toMatch(/^https:\/\/code\.kimi\.com\/kimi-code\/rg\/ripgrep-/);
    } finally {
      if (savedHost === undefined) delete process.env['KIMI_CODE_OAUTH_HOST'];
      else process.env['KIMI_CODE_OAUTH_HOST'] = savedHost;
      if (savedLegacyHost === undefined) delete process.env['KIMI_OAUTH_HOST'];
      else process.env['KIMI_OAUTH_HOST'] = savedLegacyHost;
      if (savedHome === undefined) delete process.env['KIMI_CODE_HOME'];
      else process.env['KIMI_CODE_HOME'] = savedHome;
    }
  });

  it('rejects archives that do not match the pinned SHA-256 before extraction', async () => {
    const tarMock = vi.mocked(extractTar);
    tarMock.mockClear();
    const body = bodyFromBuffer(Buffer.from('tampered archive', 'utf8'));
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body,
    }) as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/checksum/i);

    expect(tarMock).not.toHaveBeenCalled();
    expect(existsSync(join(fakeShare, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg'))).toBe(
      false,
    );
  });
});

function buildFixtureZip(entries: Array<{ name: string; content: Buffer }>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile();
    for (const { name, content } of entries) {
      zip.addBuffer(content, name);
    }
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => {
      chunks.push(c);
    });
    zip.outputStream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    zip.outputStream.on('error', reject);
  });
}

function bodyFromBuffer(buf: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buf));
      controller.close();
    },
  });
}

describe('ensureRgPath Windows download branch', () => {
  let fakeShare: string;
  let savedFetch: typeof globalThis.fetch | undefined;
  let savedArch: string;
  let savedPlatform: string;
  let savedPath: string | undefined;
  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-rg-win-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    savedPath = process.env['PATH'];
    process.env['PATH'] = '';
    savedArch = process.arch;
    savedPlatform = process.platform;
    Object.defineProperty(process, 'arch', { value: 'x64' });
    Object.defineProperty(process, 'platform', { value: 'win32' });
  });
  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    if (savedPath === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = savedPath;
    }
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
    vi.restoreAllMocks();
  });

  it('fetches the .zip URL (not .tar.gz) on Windows target', async () => {
    const zipBuf = await buildFixtureZip([
      {
        name: 'ripgrep-15.0.0-x86_64-pc-windows-msvc/rg.exe',
        content: Buffer.from('MZfake-pe-bytes', 'utf8'),
      },
    ]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: bodyFromBuffer(zipBuf),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/checksum mismatch/);

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(/ripgrep-15\.0\.0-x86_64-pc-windows-msvc\.zip$/);
  });

  it('extracts rg.exe into <shareDir>/bin/rg.exe', async () => {
    const payload = Buffer.from('MZfake-pe-bytes-extracted', 'utf8');
    const zipBuf = await buildFixtureZip([
      {
        name: 'ripgrep-15.0.0-x86_64-pc-windows-msvc/rg.exe',
        content: payload,
      },
    ]);

    const archivePath = join(fakeShare, 'fixture.zip');
    const installed = join(fakeShare, 'bin', 'rg.exe');
    writeFileSync(archivePath, zipBuf);

    await extractRgFromZip(archivePath, installed);

    expect(existsSync(installed)).toBe(true);
    expect(readFileSync(installed)).toEqual(payload);
  });

  it('throws with "CDN content may have changed" when the zip omits rg.exe', async () => {
    const zipBuf = await buildFixtureZip([{ name: 'README.md', content: Buffer.from('readme') }]);
    const archivePath = join(fakeShare, 'fixture.zip');
    const installed = join(fakeShare, 'bin', 'rg.exe');
    writeFileSync(archivePath, zipBuf);

    await expect(extractRgFromZip(archivePath, installed)).rejects.toThrow(
      /CDN content may have changed/,
    );
  });

  it('surfaces HTTP failure on Windows with status + statusText', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      body: null,
    }) as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 502 Bad Gateway/);
  });
});

function buildUnsignedElf64(payload: Buffer): Buffer {
  const shstr = Buffer.from('\0.text\0.shstrtab\0', 'utf8');
  const textOffset = 64;
  const shstrOffset = textOffset + payload.length;
  const shoff = shstrOffset + shstr.length;
  const elf = Buffer.alloc(shoff + 3 * 64);
  elf.writeUInt32LE(0x464c457f, 0);
  elf.writeUInt8(2, 4);
  elf.writeUInt8(1, 5);
  elf.writeUInt8(1, 6);
  elf.writeUInt16LE(3, 16);
  elf.writeUInt16LE(183, 18);
  elf.writeUInt32LE(1, 20);
  elf.writeBigUInt64LE(BigInt(shoff), 40);
  elf.writeUInt16LE(64, 52);
  elf.writeUInt16LE(64, 58);
  elf.writeUInt16LE(3, 60);
  elf.writeUInt16LE(2, 62);
  payload.copy(elf, textOffset);
  shstr.copy(elf, shstrOffset);
  elf.writeUInt32LE(1, shoff + 64);
  elf.writeUInt32LE(1, shoff + 68);
  elf.writeBigUInt64LE(BigInt(textOffset), shoff + 88);
  elf.writeBigUInt64LE(BigInt(payload.length), shoff + 96);
  elf.writeUInt32LE(7, shoff + 128);
  elf.writeUInt32LE(3, shoff + 132);
  elf.writeBigUInt64LE(BigInt(shstrOffset), shoff + 152);
  elf.writeBigUInt64LE(BigInt(shstr.length), shoff + 160);
  return elf;
}

async function buildOhosRgTarGz(dir: string, rgBytes: Buffer): Promise<Buffer> {
  const actual = await vi.importActual<typeof import('tar')>('tar');
  const packageDir = 'ripgrep-15.1.0-aarch64-unknown-linux-ohos';
  mkdirSync(join(dir, packageDir), { recursive: true });
  writeFileSync(join(dir, packageDir, 'rg'), rgBytes, { mode: 0o755 });
  const chunks: Buffer[] = [];
  const stream = actual.create({ gzip: true, cwd: dir, portable: true }, [packageDir]);
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function expectedInstalledRgMode(hostPlatform: string): number {
  if (hostPlatform === 'win32') return 0o666;
  return hostPlatform === 'openharmony' ? 0o770 : 0o755;
}

describe('ensureRgPath OpenHarmony branch', () => {
  let fakeShare: string;
  let savedFetch: typeof globalThis.fetch | undefined;
  let savedPath: string | undefined;
  let savedArch: string;
  let savedPlatform: string;

  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-rg-ohos-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    savedPath = process.env['PATH'];
    process.env['PATH'] = '';
    savedArch = process.arch;
    savedPlatform = process.platform;
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
  });

  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    if (savedPath === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = savedPath;
    }
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
    vi.restoreAllMocks();
  });

  it.each([
    { region: 'mainland-cn' as const, cdnBase: 'https://code.kimi.com/kimi-code' },
    { region: 'global' as const, cdnBase: 'https://code.kimi.ai/kimi-code' },
  ])('requests the pinned ohos-ripgrep archive from the $region CDN and enforces its SHA-256', async ({ region, cdnBase }) => {
    const tarBuf = await buildOhosRgTarGz(
      join(fakeShare, 'fixture'),
      buildUnsignedElf64(Buffer.from('fixture rg')),
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: bodyFromBuffer(tarBuf),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      ensureRgPath(noRgProbe(), {
        shareDir: fakeShare,
        allowCachedFallback: true,
        resolveRegion: () => region,
      }),
    ).rejects.toThrow(/checksum mismatch for ripgrep-15\.1\.0-aarch64-unknown-linux-ohos\.tar\.gz/);

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe(`${cdnBase}/rg/ripgrep-15.1.0-aarch64-unknown-linux-ohos.tar.gz`);
    expect(existsSync(join(fakeShare, 'bin', 'rg'))).toBe(false);
  });

  it('extracts <archive>/rg from an OpenHarmony tar.gz archive and rejects archives missing it', async () => {
    const actual = await vi.importActual<typeof import('tar')>('tar');
    vi.mocked(extractTar).mockImplementation(actual.extract);
    const payload = Buffer.from('ohos rg payload from archive');
    const archivePath = join(fakeShare, 'ripgrep-15.1.0-aarch64-unknown-linux-ohos.tar.gz');
    const relativeBinaryPath = join('ripgrep-15.1.0-aarch64-unknown-linux-ohos', 'rg');
    writeFileSync(
      archivePath,
      await buildOhosRgTarGz(join(fakeShare, 'fixture'), buildUnsignedElf64(payload)),
    );

    const extracted = await extractRgFromTarGz(archivePath, relativeBinaryPath, join(fakeShare, 'out'));
    const extractedBytes = readFileSync(extracted);
    expect(extractedBytes.subarray(64, 64 + payload.length)).toEqual(payload);

    Object.defineProperty(process, 'platform', { value: 'win32' });
    const fromWinClient = await extractRgFromTarGz(
      archivePath,
      relativeBinaryPath,
      join(fakeShare, 'out-win-client'),
    );
    expect(readFileSync(fromWinClient).subarray(64, 64 + payload.length)).toEqual(payload);
    Object.defineProperty(process, 'platform', { value: 'openharmony' });

    await expect(
      extractRgFromTarGz(archivePath, join('bin', 'rg'), join(fakeShare, 'out-missing')),
    ).rejects.toThrow(/CDN content may have changed/);
  });

  it('self-signs an unsigned rg dropped into the share bin without network access', async () => {
    const cached = join(fakeShare, 'bin', 'rg');
    const payload = Buffer.from('manually dropped unsigned ohos rg');
    writeFileSync(cached, buildUnsignedElf64(payload));
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const resolution = await ensureRgPath(noRgProbe(), {
      shareDir: fakeShare,
      allowCachedFallback: true,
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(fetchMock).not.toHaveBeenCalled();
    const signed = readFileSync(cached);
    expect(hasOhosElfCodeSign(signed)).toBe(true);
    expect(signed.subarray(64, 64 + payload.length)).toEqual(payload);
    expect(statSync(cached).mode & 0o777).toBe(expectedInstalledRgMode(savedPlatform));
  });

  it('self-signs an unsigned rg found on PATH into the share bin without modifying PATH', async () => {
    const pathDir = join(fakeShare, 'system-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemRg = join(pathDir, 'rg');
    const unsigned = buildUnsignedElf64(Buffer.from('unsigned rg on PATH'));
    writeFileSync(systemRg, unsigned, { mode: 0o755 });
    process.env['PATH'] = pathDir;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const resolution = await ensureRgPath(noRgProbe(), {
      shareDir: fakeShare,
      allowCachedFallback: true,
    });

    expect(resolution).toEqual({ path: join(fakeShare, 'bin', 'rg'), source: 'share-bin-cached' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFileSync(systemRg)).toEqual(unsigned);
    expect(hasOhosElfCodeSign(readFileSync(join(fakeShare, 'bin', 'rg')))).toBe(true);
    expect(statSync(join(fakeShare, 'bin', 'rg')).mode & 0o777).toBe(
      expectedInstalledRgMode(savedPlatform),
    );
  });

  it('leaves an already-signed cached rg byte-identical', async () => {
    const cached = join(fakeShare, 'bin', 'rg');
    const alreadySigned = selfSignOhosElf(buildUnsignedElf64(Buffer.from('pre-signed rg')));
    writeFileSync(cached, alreadySigned);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const resolution = await ensureRgPath(noRgProbe(), {
      shareDir: fakeShare,
      allowCachedFallback: true,
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFileSync(cached)).toEqual(alreadySigned);
  });

  it('uses the OpenHarmony archive and cache path for a remote OpenHarmony environment', async () => {
    const environment = new FakeEnvironment(
      { environmentId: 'remote-ohos', generation: 'g1' },
      {
        capabilities: ['fs', 'process'],
        host: { osKind: 'openharmony', osArch: 'arm64', homeDir: '/home/remote' },
      },
    );
    const writeBytes = vi.fn(async () => {});
    Object.assign(environment, {
      fs: {
        mkdir: vi.fn(async () => {}),
        writeBytes,
        rename: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
      process: {},
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: bodyFromBuffer(Buffer.from('tampered remote archive')),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const probe = noRgProbe();

    await expect(
      ensureRgPath(probe, { environment, allowCachedFallback: true }),
    ).rejects.toThrow(/checksum mismatch for ripgrep-15\.1\.0-aarch64-unknown-linux-ohos\.tar\.gz/);

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(
      /^https:\/\/code\.kimi\.(?:com|ai)\/kimi-code\/rg\/ripgrep-15\.1\.0-aarch64-unknown-linux-ohos\.tar\.gz$/,
    );
    expect(probe.exec).toHaveBeenCalledWith(['/home/remote/.kimi-code/bin/rg', '--version']);
    expect(writeBytes).not.toHaveBeenCalled();

    const cachedProbe = probeWith((args) => (args[0] === 'rg' ? -1 : 0));
    const cached = await ensureRgPath(cachedProbe, { environment, allowCachedFallback: true });
    expect(cached).toEqual({
      path: '/home/remote/.kimi-code/bin/rg',
      source: 'share-bin-cached',
    });
  });

  it('reuses the signed share-bin cache on subsequent calls when PATH rg stays unsigned', async () => {
    const pathDir = join(fakeShare, 'system-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemRg = join(pathDir, 'rg');
    writeFileSync(systemRg, buildUnsignedElf64(Buffer.from('unsigned rg on PATH')), { mode: 0o755 });
    process.env['PATH'] = pathDir;
    const cached = join(fakeShare, 'bin', 'rg');

    const first = await ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true });
    expect(first).toEqual({ path: cached, source: 'share-bin-cached' });
    const signedOnce = readFileSync(cached);
    expect(hasOhosElfCodeSign(signedOnce)).toBe(true);

    const installSpy = vi.spyOn(binaryInstall, 'stageAndInstallBinary');
    const second = await ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true });

    expect(second).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(installSpy).not.toHaveBeenCalled();
    expect(readFileSync(cached)).toEqual(signedOnce);
  });

  it('shares a single self-signing install across concurrent calls for an unsigned PATH rg', async () => {
    const pathDir = join(fakeShare, 'system-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemRg = join(pathDir, 'rg');
    writeFileSync(systemRg, buildUnsignedElf64(Buffer.from('unsigned rg on PATH')), { mode: 0o755 });
    process.env['PATH'] = pathDir;
    const cached = join(fakeShare, 'bin', 'rg');
    const installSpy = vi.spyOn(binaryInstall, 'stageAndInstallBinary');

    const results = await Promise.all([
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ]);

    expect(results).toEqual([
      { path: cached, source: 'share-bin-cached' },
      { path: cached, source: 'share-bin-cached' },
      { path: cached, source: 'share-bin-cached' },
    ]);
    expect(installSpy).toHaveBeenCalledTimes(1);
  });

  it('prefers an already-signed PATH rg over the signed share-bin cache', async () => {
    const pathDir = join(fakeShare, 'system-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemRg = join(pathDir, 'rg');
    writeFileSync(systemRg, selfSignOhosElf(buildUnsignedElf64(Buffer.from('signed system rg'))), {
      mode: 0o755,
    });
    writeFileSync(
      join(fakeShare, 'bin', 'rg'),
      selfSignOhosElf(buildUnsignedElf64(Buffer.from('signed cached rg'))),
    );
    process.env['PATH'] = pathDir;
    const installSpy = vi.spyOn(binaryInstall, 'stageAndInstallBinary');

    const resolution = await ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true });

    expect(resolution).toEqual({ path: systemRg, source: 'system-path' });
    expect(installSpy).not.toHaveBeenCalled();
  });
});
