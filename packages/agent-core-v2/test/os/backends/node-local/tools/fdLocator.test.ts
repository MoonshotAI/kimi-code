import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as nativeJoin } from 'node:path';

import { create as createTar } from 'tar';
import { ZipFile } from 'yazl';
import { dirname, join, relative } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { isOpenHarmonyEnvironment } from '#/environment/shareBinRg';
import {
  ensureFdPath,
  fdArchiveUrl,
  getFdAssetName,
  getRemoteFdAssetName,
} from '#/os/backends/node-local/tools/fdLocator';
import {
  hasOhosElfCodeSign,
  isElfBinary,
  selfSignOhosElf,
} from '#/os/backends/node-local/tools/ohosElfCodeSign';
import { stubRgProbe } from '../../../stubs';

const hostPathsCarryDriveColons = process.platform === 'win32';

const OHOS_FD_ASSET = 'fd-v10.4.2-aarch64-unknown-linux-ohos.tar.gz';
const OHOS_FD_ENTRY = 'fd-v10.4.2-aarch64-unknown-linux-ohos/fd';

function probeWith(
  resolveExitCode: (args: readonly string[]) => number,
): ReturnType<typeof stubRgProbe> {
  return stubRgProbe(resolveExitCode);
}

function noFdProbe(): ReturnType<typeof probeWith> {
  return probeWith(() => -1);
}

function probeForRunnableBinary(
  installedPath: string,
  platform: string,
): ReturnType<typeof probeWith> {
  return probeWith((args) => {
    if (args[0] !== installedPath || args[1] !== '--version') return -1;
    if (!existsSync(installedPath)) return -1;
    if (platform === 'openharmony') {
      const bytes = readFileSync(installedPath);
      if (isElfBinary(bytes) && !hasOhosElfCodeSign(bytes)) return -1;
    }
    return 0;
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

function okResponse(buf: Buffer): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    body: bodyFromBuffer(buf),
  } as unknown as Response;
}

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

async function buildTarGz(dir: string, files: Record<string, Buffer>): Promise<Buffer> {
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, { mode: 0o755 });
  }
  const chunks: Buffer[] = [];
  const stream = createTar({ gzip: true, cwd: dir, portable: true }, Object.keys(files));
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildZip(entries: Array<{ name: string; content: Buffer }>): Promise<Buffer> {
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

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('fd asset mapping', () => {
  it('maps OpenHarmony arm64 to the pinned ohos-fd archive and regional CDN URLs', () => {
    expect(getFdAssetName('openharmony', 'arm64')).toBe(OHOS_FD_ASSET);
    expect(getFdAssetName('openharmony', 'x64')).toBeNull();
    expect(getRemoteFdAssetName('openharmony', 'arm64')).toBe(OHOS_FD_ASSET);
    expect(fdArchiveUrl(OHOS_FD_ASSET, () => 'mainland-cn')).toBe(
      `https://code.kimi.com/kimi-code/fd/${OHOS_FD_ASSET}`,
    );
    expect(fdArchiveUrl(OHOS_FD_ASSET, () => 'global')).toBe(
      `https://code.kimi.ai/kimi-code/fd/${OHOS_FD_ASSET}`,
    );
  });

  it('keeps existing desktop and server asset names and CDN URLs unchanged', () => {
    expect(getFdAssetName('darwin', 'arm64')).toBe('fd-v10.4.2-aarch64-apple-darwin.tar.gz');
    expect(getFdAssetName('darwin', 'x64')).toBe('fd-v10.3.0-x86_64-apple-darwin.tar.gz');
    expect(getFdAssetName('linux', 'arm64')).toBe('fd-v10.4.2-aarch64-unknown-linux-gnu.tar.gz');
    expect(getFdAssetName('linux', 'x64')).toBe('fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz');
    expect(getFdAssetName('win32', 'x64')).toBe('fd-v10.4.2-x86_64-pc-windows-msvc.zip');
    expect(getRemoteFdAssetName('Windows', 'arm64')).toBe('fd-v10.4.2-aarch64-pc-windows-msvc.zip');
    expect(getRemoteFdAssetName('macOS', 'arm64')).toBe('fd-v10.4.2-aarch64-apple-darwin.tar.gz');
    expect(getRemoteFdAssetName('Linux', 'x64')).toBe('fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz');
    expect(getFdAssetName('freebsd', 'x64')).toBeNull();
    expect(fdArchiveUrl('fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz', () => 'global')).toBe(
      'https://code.kimi.ai/kimi-code/fd/fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz',
    );
  });

  it('detects OpenHarmony from the environment host, falling back to process.platform only for local environments without host info', () => {
    const savedPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
    try {
      const remoteOhos = new FakeEnvironment(
        { environmentId: 'ssh-ohos', generation: 'g1' },
        { host: { osKind: 'openharmony' } },
      );
      const remoteLinux = new FakeEnvironment(
        { environmentId: 'ssh-linux', generation: 'g1' },
        { host: { osKind: 'Linux' } },
      );
      const remoteNoHost = new FakeEnvironment({ environmentId: 'ssh-nohost', generation: 'g1' });
      Object.defineProperty(remoteNoHost, 'host', { value: undefined });
      const localLinux = new FakeEnvironment(
        { environmentId: 'local', generation: 'g1' },
        { host: { osKind: 'Linux' } },
      );
      const localNoHost = new FakeEnvironment({ environmentId: 'local', generation: 'g1' });
      Object.defineProperty(localNoHost, 'host', { value: undefined });

      expect(isOpenHarmonyEnvironment(remoteOhos)).toBe(true);
      expect(isOpenHarmonyEnvironment(remoteLinux)).toBe(false);
      expect(isOpenHarmonyEnvironment(remoteNoHost)).toBe(false);
      expect(isOpenHarmonyEnvironment(localLinux)).toBe(false);
      expect(isOpenHarmonyEnvironment(localNoHost)).toBe(true);
      expect(isOpenHarmonyEnvironment()).toBe(true);

      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(isOpenHarmonyEnvironment(localNoHost)).toBe(false);
      expect(isOpenHarmonyEnvironment()).toBe(false);
    } finally {
      Object.defineProperty(process, 'platform', { value: savedPlatform });
    }
  });
});

describe('ensureFdPath probing and platform downloads', () => {
  let fakeShare: string;
  let savedFetch: typeof globalThis.fetch | undefined;
  let savedArch: string;
  let savedPlatform: string;

  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-fd-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    vi.stubEnv('PATH', '');
    savedArch = process.arch;
    savedPlatform = process.platform;
    Object.defineProperty(process, 'arch', { value: 'x64' });
    Object.defineProperty(process, 'platform', { value: 'linux' });
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
    vi.restoreAllMocks();
  });

  it('probes system fd, fdfind, and cache in order without downloading by default', async () => {
    const cached = join(fakeShare, 'bin', 'fd');
    const system = await ensureFdPath(probeWith((args) => (args[0] === 'fd' ? 0 : -1)), {
      shareDir: fakeShare,
    });
    expect(system).toEqual({ path: 'fd', source: 'system-path' });

    const fdfind = await ensureFdPath(probeWith((args) => (args[0] === 'fdfind' ? 0 : -1)), {
      shareDir: fakeShare,
    });
    expect(fdfind).toEqual({ path: 'fdfind', source: 'system-path' });

    writeFileSync(cached, '#!/bin/sh\n', { mode: 0o755 });
    const fromCache = await ensureFdPath(probeForRunnableBinary(cached, 'linux'), {
      shareDir: fakeShare,
    });
    expect(fromCache).toEqual({ path: cached, source: 'share-bin-cached' });

    const preferred = await ensureFdPath(probeWith(() => 0), {
      shareDir: fakeShare,
      preferCached: true,
    });
    expect(preferred).toEqual({ path: cached, source: 'share-bin-cached' });

    await expect(ensureFdPath(noFdProbe(), { shareDir: fakeShare })).rejects.toThrow(
      'fd is not available',
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('runs the fd on PATH by its full path on Windows, so one in the project folder is not picked up', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('PATHEXT', '.EXE');
    const tools = nativeJoin(fakeShare, 'tools');
    const installed = nativeJoin(tools, 'fd.exe');
    mkdirSync(tools);
    writeFileSync(installed, '', { mode: 0o755 });
    vi.stubEnv('PATH', tools);
    const probe = probeWith((args) => (args[0] === join(fakeShare, 'bin', 'fd.exe') ? -1 : 0));

    await expect(ensureFdPath(probe, { shareDir: fakeShare })).resolves.toEqual({ path: installed, source: 'system-path' });

    vi.stubEnv('PATH', '');
    await expect(ensureFdPath(probe, { shareDir: fakeShare })).rejects.toThrow('fd is not available');
  });

  it('uses resolveSystemCandidate absolute paths when provided', async () => {
    const resolver = vi.fn((name: string) => (name === 'fd' ? '/opt/tools/fd' : undefined));
    const resolution = await ensureFdPath(
      probeWith((args) => (args[0] === '/opt/tools/fd' ? 0 : -1)),
      {
        shareDir: fakeShare,
        resolveSystemCandidate: resolver,
      },
    );
    expect(resolution).toEqual({ path: '/opt/tools/fd', source: 'system-path' });
    expect(resolver).toHaveBeenCalledWith('fd');
  });

  it('extracts fd.exe from a Windows zip in pure JS without external unzip or tar', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const payload = Buffer.from('MZfake-fd-pe-bytes', 'utf8');
    const zipBuf = await buildZip([
      { name: 'fd-v10.4.2-x86_64-pc-windows-msvc/fd.exe', content: payload },
      { name: 'fd-v10.4.2-x86_64-pc-windows-msvc/README.md', content: Buffer.from('readme') },
    ]);
    vi.spyOn(
      await import('#/os/backends/node-local/tools/binaryArchive'),
      'verifyBinaryArchiveChecksum',
    ).mockResolvedValue();
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(zipBuf)) as unknown as typeof fetch;
    const destination = join(fakeShare, 'bin', 'fd.exe');

    const resolution = await ensureFdPath(probeForRunnableBinary(destination, 'win32'), {
      shareDir: fakeShare,
      allowDownload: true,
    });

    expect(resolution).toEqual({ path: destination, source: 'share-bin-downloaded' });
    expect(readFileSync(destination)).toEqual(payload);
  });

  it('downloads and verifies the pinned SHA-256 on Linux CDN archives', async () => {
    const tarBuf = await buildTarGz(join(fakeShare, 'fixture-linux'), {
      'fd-v10.4.2-x86_64-unknown-linux-musl/fd': Buffer.from('linux fd'),
    });
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(tarBuf)) as unknown as typeof fetch;

    await expect(
      ensureFdPath(probeForRunnableBinary(join(fakeShare, 'bin', 'fd'), 'linux'), {
        shareDir: fakeShare,
        allowDownload: true,
      }),
    ).rejects.toThrow(/fd archive checksum mismatch for fd-v10\.4\.2-x86_64-unknown-linux-musl\.tar\.gz/);
    expect(sha256(tarBuf)).not.toBe('e3257d48e29a6be965187dbd24ce9af564e0fe67b3e73c9bdcd180f4ec11bdde');
    expect(existsSync(join(fakeShare, 'bin', 'fd'))).toBe(false);
  });
});

describe('ensureFdPath OpenHarmony branch', () => {
  let fakeShare: string;
  let savedFetch: typeof globalThis.fetch | undefined;
  let savedArch: string;
  let savedPlatform: string;

  beforeEach(() => {
    fakeShare = join(
      tmpdir(),
      `kimi-fd-ohos-${String(Date.now())}-${String(Math.random()).slice(2)}`,
    );
    mkdirSync(join(fakeShare, 'bin'), { recursive: true });
    savedFetch = globalThis.fetch;
    vi.stubEnv('PATH', '');
    savedArch = process.arch;
    savedPlatform = process.platform;
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    rmSync(fakeShare, { recursive: true, force: true });
    if (savedFetch === undefined) {
      delete (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = savedFetch;
    }
    Object.defineProperty(process, 'arch', { value: savedArch });
    Object.defineProperty(process, 'platform', { value: savedPlatform });
    vi.restoreAllMocks();
  });

  it.each([
    { region: 'mainland-cn' as const, cdnBase: 'https://code.kimi.com/kimi-code' },
    { region: 'global' as const, cdnBase: 'https://code.kimi.ai/kimi-code' },
  ])('enforces the pinned OpenHarmony $region CDN URL and SHA-256 before installing', async ({ region, cdnBase }) => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(Buffer.from('tampered archive')));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      ensureFdPath(probeForRunnableBinary(join(fakeShare, 'bin', 'fd'), 'openharmony'), {
        shareDir: fakeShare,
        allowDownload: true,
        resolveRegion: () => region,
      }),
    ).rejects.toThrow(new RegExp(`fd archive checksum mismatch for ${OHOS_FD_ASSET.replaceAll('.', '\\.')}`));

    expect(fetchMock).toHaveBeenCalledWith(
      `${cdnBase}/fd/${OHOS_FD_ASSET}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(existsSync(join(fakeShare, 'bin', 'fd'))).toBe(false);
  });

  it('extracts <archive>/fd (ignoring AppleDouble ._fd), self-signs it, and installs executable', async () => {
    const payload = Buffer.from('ohos fd payload from archive');
    const unsignedElf = buildUnsignedElf64(payload);
    const tarBuf = await buildTarGz(join(fakeShare, 'fixture'), {
      'fd-v10.4.2-aarch64-unknown-linux-ohos/._fd': Buffer.from('appledouble fd'),
      [OHOS_FD_ENTRY]: unsignedElf,
    });
    const checksumSpy = vi
      .spyOn(await import('#/os/backends/node-local/tools/binaryArchive'), 'verifyBinaryArchiveChecksum')
      .mockImplementation(async (path, name, expected, tool) => {
        expect(name).toBe(OHOS_FD_ASSET);
        expect(tool).toBe('fd');
        expect(sha256(readFileSync(path))).toBe(sha256(tarBuf));
        expect(expected).toBe('8ba3735349877517de8a0fcee84acdac2c3c1e460f3dc432ee1eacff22986886');
      });
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(tarBuf)) as unknown as typeof fetch;
    const destination = join(fakeShare, 'bin', 'fd');

    const resolution = await ensureFdPath(probeForRunnableBinary(destination, 'openharmony'), {
      shareDir: fakeShare,
      allowDownload: true,
    });

    expect(checksumSpy).toHaveBeenCalledOnce();
    expect(resolution).toEqual({ path: destination, source: 'share-bin-downloaded' });
    const installed = readFileSync(destination);
    expect(hasOhosElfCodeSign(installed)).toBe(true);
    expect(installed.subarray(64, 64 + payload.length)).toEqual(payload);
    const expectedMode = savedPlatform === 'win32' ? 0o666 : savedPlatform === 'openharmony' ? 0o770 : 0o755;
    expect(statSync(destination).mode & 0o777).toBe(expectedMode);
  });

  it('self-signs an unsigned cached fd without network access', async () => {
    const cached = join(fakeShare, 'bin', 'fd');
    const payload = Buffer.from('manually dropped unsigned ohos fd');
    writeFileSync(cached, buildUnsignedElf64(payload));

    const resolution = await ensureFdPath(probeForRunnableBinary(cached, 'openharmony'), {
      shareDir: fakeShare,
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const signed = readFileSync(cached);
    expect(hasOhosElfCodeSign(signed)).toBe(true);
    expect(signed.subarray(64, 64 + payload.length)).toEqual(payload);
  });

  it.skipIf(hostPathsCarryDriveColons)('self-signs an unsigned fd found on PATH into the share bin without modifying PATH', async () => {
    const pathDir = join(fakeShare, 'system-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemFd = join(pathDir, 'fd');
    const unsigned = buildUnsignedElf64(Buffer.from('unsigned fd on PATH'));
    writeFileSync(systemFd, unsigned, { mode: 0o755 });
    vi.stubEnv('PATH', pathDir);
    const cached = join(fakeShare, 'bin', 'fd');

    const resolution = await ensureFdPath(probeForRunnableBinary(cached, 'openharmony'), {
      shareDir: fakeShare,
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(readFileSync(systemFd)).toEqual(unsigned);
    expect(hasOhosElfCodeSign(readFileSync(cached))).toBe(true);
  });

  it('ignores unsigned fd binaries in relative PATH directories instead of self-signing workspace files', async () => {
    const workspaceDir = join(fakeShare, 'workspace');
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(join(workspaceDir, 'fd'), buildUnsignedElf64(Buffer.from('workspace fd')), {
      mode: 0o755,
    });
    const cached = join(fakeShare, 'bin', 'fd');
    vi.stubEnv('PATH', relative(process.cwd(), workspaceDir));

    await expect(
      ensureFdPath(probeForRunnableBinary(cached, 'openharmony'), { shareDir: fakeShare }),
    ).rejects.toThrow('fd is not available');

    expect(existsSync(cached)).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('self-signs an unsigned fd resolved via resolveSystemCandidate', async () => {
    const pathDir = join(fakeShare, 'trusted-bin');
    mkdirSync(pathDir, { recursive: true });
    const systemFd = join(pathDir, 'fd');
    writeFileSync(systemFd, buildUnsignedElf64(Buffer.from('trusted unsigned fd')), { mode: 0o755 });
    const cached = join(fakeShare, 'bin', 'fd');

    const resolution = await ensureFdPath(probeForRunnableBinary(cached, 'openharmony'), {
      shareDir: fakeShare,
      preferCached: true,
      resolveSystemCandidate: (name) => (name === 'fd' ? systemFd : undefined),
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(hasOhosElfCodeSign(readFileSync(cached))).toBe(true);
  });

  it('leaves a runnable already-signed cached fd byte-identical', async () => {
    const cached = join(fakeShare, 'bin', 'fd');
    const alreadySigned = selfSignOhosElf(buildUnsignedElf64(Buffer.from('pre-signed fd')));
    writeFileSync(cached, alreadySigned);

    const resolution = await ensureFdPath(probeForRunnableBinary(cached, 'openharmony'), {
      shareDir: fakeShare,
    });

    expect(resolution).toEqual({ path: cached, source: 'share-bin-cached' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(readFileSync(cached)).toEqual(alreadySigned);
  });

  it('keeps the single-flight download running when one caller aborts', async () => {
    const tarBuf = await buildTarGz(join(fakeShare, 'fixture-abort'), {
      [OHOS_FD_ENTRY]: buildUnsignedElf64(Buffer.from('abortable fd')),
    });
    let releaseArchive!: (response: Response) => void;
    const archiveReady = new Promise<Response>((resolve) => {
      releaseArchive = resolve;
    });
    const fetchMock = vi.fn().mockImplementation(async () => archiveReady);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    vi.spyOn(
      await import('#/os/backends/node-local/tools/binaryArchive'),
      'verifyBinaryArchiveChecksum',
    ).mockResolvedValue();
    const destination = join(fakeShare, 'bin', 'fd');
    const controller = new AbortController();

    const first = ensureFdPath(probeForRunnableBinary(destination, 'openharmony'), {
      shareDir: fakeShare,
      allowDownload: true,
      signal: controller.signal,
    });
    const second = ensureFdPath(probeForRunnableBinary(destination, 'openharmony'), {
      shareDir: fakeShare,
      allowDownload: true,
    });
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });

    releaseArchive(okResponse(tarBuf));
    await expect(second).resolves.toEqual({ path: destination, source: 'share-bin-downloaded' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hasOhosElfCodeSign(readFileSync(destination))).toBe(true);
  });

  it('installs a self-signed fd onto a remote OpenHarmony environment and falls back to /system/bin/chmod', async () => {
    const environment = new FakeEnvironment(
      { environmentId: 'remote-ohos-fd', generation: 'g1' },
      {
        capabilities: ['fs', 'process'],
        host: { osKind: 'openharmony', osArch: 'arm64', homeDir: '/home/remote' },
      },
    );
    let installed = false;
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const rename = vi.fn(async () => {
      installed = true;
    });
    Object.assign(environment, {
      fs: {
        mkdir: vi.fn(async () => {}),
        writeBytes,
        rename,
        remove: vi.fn(async () => {}),
      },
      process: {},
    });
    const payload = Buffer.from('remote ohos fd');
    const tarBuf = await buildTarGz(join(fakeShare, 'fixture-remote'), {
      [OHOS_FD_ENTRY]: buildUnsignedElf64(payload),
    });
    vi.spyOn(
      await import('#/os/backends/node-local/tools/binaryArchive'),
      'verifyBinaryArchiveChecksum',
    ).mockResolvedValue();
    const fetchMock = vi.fn().mockResolvedValue(okResponse(tarBuf));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const remoteBin = '/home/remote/.kimi-code/bin/fd';
    const probe = probeWith((args) => {
      if (args[0] === 'chmod') return 1;
      if (args[0] === '/system/bin/chmod' && args[2] === remoteBin) return 0;
      if (installed && args[0] === remoteBin && args[1] === '--version') return 0;
      return -1;
    });

    const resolution = await ensureFdPath(probe, {
      environment,
      allowDownload: true,
      resolveRegion: () => 'global',
    });

    expect(resolution).toEqual({ path: remoteBin, source: 'share-bin-downloaded' });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://code.kimi.ai/kimi-code/fd/${OHOS_FD_ASSET}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(rename).toHaveBeenCalledWith(expect.stringContaining(`${remoteBin}.download-`), remoteBin);
    const written = writeBytes.mock.calls[0]![1];
    expect(hasOhosElfCodeSign(written)).toBe(true);
    expect(written.subarray(64, 64 + payload.length)).toEqual(payload);
    expect(probe.exec).toHaveBeenCalledWith(['chmod', '755', remoteBin]);
    expect(probe.exec).toHaveBeenCalledWith(['/system/bin/chmod', '755', remoteBin]);
  });
});
