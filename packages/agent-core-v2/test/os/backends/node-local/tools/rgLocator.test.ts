import { afterEach, beforeEach, describe, expect, it, mock, type Mock } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

import { join } from 'pathe';
import { extract as extractTar } from 'tar';
import { ZipFile } from 'yazl';

import type { FetchLike } from '#/_base/utils/fetchLike';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import type { Environment } from '#/environment/environment';
import {
  detectRemoteTarget,
  detectTarget,
  ensureRgPath,
  extractRgFromZip,
  findExistingRg,
  rgUnavailableMessage,
  verifyArchiveChecksum,
  type RgProbe,
} from '#/os/backends/host/tools/rgLocator';
import { asGlobalFetch } from '#test/helpers/stubs';
import { waitForAssertion } from '#test/helpers/waitFor';

void mock.module('tar', () => ({ extract: mock() }));

function probeWith(
  resolveExitCode: (args: readonly string[]) => number,
): RgProbe & { exec: ReturnType<typeof mock> } {
  return {
    exec: mock(async (args: readonly string[]) => ({ exitCode: resolveExitCode(args) })),
  };
}

function noRgProbe(): RgProbe & { exec: ReturnType<typeof mock> } {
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
    writeFileSync(cached, 'fake rg', { mode: 0o755 });
    const probe = noRgProbe();
    const result = await findExistingRg(probe, fakeShare);

    expect(result).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(probe.exec).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')(
    'ignores a cached entry that lost its executable bit',
    async () => {
      const cached = join(fakeShare, 'bin', 'rg');
      writeFileSync(cached, 'fake rg', { mode: 0o644 });

      expect(await findExistingRg(noRgProbe(), fakeShare)).toBeUndefined();

      chmodSync(cached, 0o755);
      expect(await findExistingRg(noRgProbe(), fakeShare)).toEqual({
        path: cached,
        source: 'share-bin-cached',
      });
    },
  );

  it('prefers system PATH over share-dir when both are available', async () => {
    const binDir = join(fakeShare, 'path-bin');
    mkdirSync(binDir, { recursive: true });
    const systemRg = join(binDir, process.platform === 'win32' ? 'rg.exe' : 'rg');
    const cached = join(fakeShare, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg');
    writeFileSync(systemRg, 'fake system rg', { mode: 0o755 });
    writeFileSync(cached, 'fake cached rg', { mode: 0o755 });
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
    mock.restore();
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
          mkdir: mock(async () => {}),
          writeBytes: mock(async () => {}),
          rename: mock(async () => {}),
          remove: mock(async () => {}),
        },
        process: {},
      });
    }
    return environment;
  }

  it('requires allowCachedFallback before touching the share bin or the network', async () => {
    const probe = noRgProbe();
    const environment = remoteEnvironment('remote-no-fallback');
    const fetchMock = mock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ensureRgPath(probe, { environment })).rejects.toThrow(/on PATH/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(environment.fs!.mkdir as Mock<() => Promise<void>>).not.toHaveBeenCalled();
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

  it('drops a superseded generation so the cache cannot grow per connection', async () => {
    const probe = probeWith((args) => (args[0] === 'rg' ? 0 : -1));
    const first = remoteEnvironment('remote-generation-cache', { generation: 'g1' });
    const second = remoteEnvironment('remote-generation-cache', { generation: 'g2' });

    await ensureRgPath(probe, { environment: first });
    const afterFirst = probe.exec.mock.calls.length;
    await ensureRgPath(probe, { environment: second });
    const afterSecond = probe.exec.mock.calls.length;
    expect(afterSecond).toBeGreaterThan(afterFirst);

    await ensureRgPath(probe, { environment: first });
    expect(probe.exec.mock.calls.length).toBeGreaterThan(afterSecond);
  });

  it('bounds the remote resolution cache across environment ids', async () => {
    const probe = probeWith((args) => (args[0] === 'rg' ? 0 : -1));
    const first = remoteEnvironment('remote-cap-0');
    await ensureRgPath(probe, { environment: first });
    for (let index = 1; index <= 32; index += 1) {
      await ensureRgPath(probe, { environment: remoteEnvironment(`remote-cap-${String(index)}`) });
    }
    const before = probe.exec.mock.calls.length;

    await ensureRgPath(probe, { environment: first });

    expect(probe.exec.mock.calls.length).toBeGreaterThan(before);
  });

  it('keeps the local flow for the local environment', async () => {    const probe = noRgProbe();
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
  it('unsupported arch -> undefined', () => {
    setPlatform('mips', 'linux');
    expect(detectTarget()).toBeUndefined();
  });
  it('darwin arm32 -> undefined (unsupported)', () => {
    setPlatform('arm', 'darwin');
    expect(detectTarget()).toBeUndefined();
  });
  it('win32 arm64 -> aarch64-pc-windows-msvc', () => {
    setPlatform('arm64', 'win32');
    expect(detectTarget()).toBe('aarch64-pc-windows-msvc');
  });
});

describe('rgUnavailableMessage', () => {
  it('surfaces the underlying cause and install hints', () => {
    const msg = rgUnavailableMessage(new Error('fetch failed'));
    expect(msg).toContain('automatic bootstrap failed');
    expect(msg).toContain('fetch failed');
    expect(msg).toContain('brew install ripgrep');
    expect(msg).toContain('https://github.com/BurntSushi/ripgrep');
  });

  it('handles non-Error causes (string, unknown)', () => {
    const a = rgUnavailableMessage('boom');
    expect(a).toContain('boom');
    const b = rgUnavailableMessage(42);
    expect(b).toContain('unknown error');
  });

  it('handles Error causes with no message', () => {
    const msg = rgUnavailableMessage(new Error());
    expect(msg).toContain('automatic bootstrap failed');
    expect(msg).toContain('brew');
  });

  it('falls back to "unknown error" for Error-like thrown values', () => {
    const like = { message: 'disk full' };
    const msg = rgUnavailableMessage(like);
    expect(msg).toContain('unknown error');
    expect(msg).not.toContain('disk full');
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
  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-rg-dl-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    savedPath = process.env['PATH'];
    process.env['PATH'] = '';
  });
  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: FetchLike }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    if (savedPath === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = savedPath;
    }
    mock.restore();
  });

  it('does not bootstrap when allowCachedFallback is false', async () => {
    const fetchMock = mock();
    globalThis.fetch = asGlobalFetch(fetchMock);

    await expect(ensureRgPath(noRgProbe(), { shareDir: fakeShare })).rejects.toThrow(/on PATH/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a network error when fetch rejects', async () => {
    globalThis.fetch = asGlobalFetch(mock().mockRejectedValue(new Error('network unreachable')));

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/network unreachable/);
  });

  it('does not start bootstrap work when the caller is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = mock();
    globalThis.fetch = asGlobalFetch(fetchMock);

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
    globalThis.fetch = asGlobalFetch(mock().mockRejectedValue(new Error('network unreachable')));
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
    globalThis.fetch = asGlobalFetch(mock(() => fetchResponse.promise));

    const resultPromise = ensureRgPath(noRgProbe(), {
      shareDir: fakeShare,
      signal: controller.signal,
      allowCachedFallback: true,
    });

    await waitForAssertion(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
    controller.abort();
    await expect(resultPromise).rejects.toHaveProperty('name', 'AbortError');

    fetchResponse.resolve({ ok: false, status: 499, statusText: 'Client Closed', body: null });
    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 499 Client Closed/);
  });

  it('surfaces HTTP failure (non-2xx response) with status + statusText', async () => {
    globalThis.fetch = asGlobalFetch(
      mock().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        body: null,
      }),
    );

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 404 Not Found/);
  });

  it('fetches ripgrep over HTTPS', async () => {
    const body = bodyFromBuffer(Buffer.from('not a real archive', 'utf8'));
    const fetchMock = mock().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body,
    });
    globalThis.fetch = asGlobalFetch(fetchMock);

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
      const fetchMock = mock().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body,
      });
      globalThis.fetch = asGlobalFetch(fetchMock);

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
      const fetchMock = mock().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body,
      });
      globalThis.fetch = asGlobalFetch(fetchMock);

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
    const tarMock = extractTar as unknown as Mock<typeof extractTar>;
    tarMock.mockClear();
    const body = bodyFromBuffer(Buffer.from('tampered archive', 'utf8'));
    globalThis.fetch = asGlobalFetch(
      mock().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body,
      }),
    );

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
      delete (globalThis as unknown as { fetch?: FetchLike }).fetch;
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
    mock.restore();
  });

  it('fetches the .zip URL (not .tar.gz) on Windows target', async () => {
    const zipBuf = await buildFixtureZip([
      {
        name: 'ripgrep-15.0.0-x86_64-pc-windows-msvc/rg.exe',
        content: Buffer.from('MZfake-pe-bytes', 'utf8'),
      },
    ]);
    const fetchMock = mock().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: bodyFromBuffer(zipBuf),
    });
    globalThis.fetch = asGlobalFetch(fetchMock);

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

  it('atomically replaces a stale, read-only cached binary', async () => {
    const payload = Buffer.from('MZfresh-pe-bytes', 'utf8');
    const zipBuf = await buildFixtureZip([
      {
        name: 'ripgrep-15.0.0-x86_64-pc-windows-msvc/rg.exe',
        content: payload,
      },
    ]);

    const archivePath = join(fakeShare, 'fixture.zip');
    const installed = join(fakeShare, 'bin', 'rg.exe');
    writeFileSync(archivePath, zipBuf);
    writeFileSync(installed, 'MZtruncated-pe-bytes', { mode: 0o444 });

    try {
      await expect(extractRgFromZip(archivePath, installed)).resolves.toBeUndefined();

      expect(readFileSync(installed)).toEqual(payload);
      expect(readdirSync(join(fakeShare, 'bin'))).toEqual(['rg.exe']);
    } finally {
      chmodSync(installed, 0o644);
    }
  });

  it('leaves no staging file behind when the install cannot be completed', async () => {
    const zipBuf = await buildFixtureZip([
      {
        name: 'ripgrep-15.0.0-x86_64-pc-windows-msvc/rg.exe',
        content: Buffer.from('MZfake-pe-bytes', 'utf8'),
      },
    ]);
    const archivePath = join(fakeShare, 'fixture.zip');
    const installed = join(fakeShare, 'bin', 'rg.exe');
    writeFileSync(archivePath, zipBuf);
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'occupied'), 'not replaceable');

    await expect(extractRgFromZip(archivePath, installed)).rejects.toThrow();

    expect(readdirSync(join(fakeShare, 'bin'))).toEqual(['rg.exe']);
  });

  it('throws with "CDN content may have changed" when the zip omits rg.exe', async () => {
    const zipBuf = await buildFixtureZip([{ name: 'README.md', content: Buffer.from('readme') }]);
    const archivePath = join(fakeShare, 'fixture.zip');
    const installed = join(fakeShare, 'bin', 'rg.exe');
    writeFileSync(archivePath, zipBuf);

    await expect(extractRgFromZip(archivePath, installed)).rejects.toThrow(
      /CDN content may have changed/,
    );
    expect(existsSync(installed)).toBe(false);
  });

  it('surfaces HTTP failure on Windows with status + statusText', async () => {
    globalThis.fetch = asGlobalFetch(
      mock().mockResolvedValue({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        body: null,
      }),
    );

    await expect(
      ensureRgPath(noRgProbe(), { shareDir: fakeShare, allowCachedFallback: true }),
    ).rejects.toThrow(/HTTP 502 Bad Gateway/);
  });
});
