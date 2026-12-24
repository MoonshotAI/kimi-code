import { createWriteStream } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { dirname, isAbsolute, join } from 'pathe';
import { kimiRegionProfile, type KimiRegion } from '#/features/serviceRegion/profile';
import { resolveKimiRegion } from '#/features/serviceRegion/resolve';

import { abortable } from '#/_base/utils/abort';
import { Error2 } from '#/_base/errors/errors';
import { type Environment, LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { installedProgram } from '#/environment/programPath';
import { isRemoteEnvironment } from '#/environment/shareBinRg';
import { OsFsErrors } from '#/os/interface/hostFsErrors';
import {
  extractBinaryFromTarGz,
  extractBinaryFromZip,
  verifyBinaryArchiveChecksum,
} from './binaryArchive';
import {
  markRemoteBinaryExecutable,
  stageAndInstallBinary,
  writeRemoteStagedBinary,
} from './binaryInstall';
import { hasOhosElfCodeSign, isElfBinary, selfSignOhosElf } from './ohosElfCodeSign';

const FD_VERSION = '10.4.2';
const OHOS_FD_TARGET = 'aarch64-unknown-linux-ohos';
const OHOS_FD_ASSET = `fd-v${FD_VERSION}-${OHOS_FD_TARGET}.tar.gz`;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const FD_CANDIDATES = ['fd', 'fdfind'] as const;

const FD_ARCHIVE_SHA256: Record<string, string> = {
  'fd-v10.4.2-aarch64-apple-darwin.tar.gz':
    '623dc0afc81b92e4d4606b380d7bc91916ba7b97814263e554d50923a39e480a',
  'fd-v10.3.0-x86_64-apple-darwin.tar.gz':
    '50d30f13fe3d5914b14c4fff5abcbd4d0cdab4b855970a6956f4f006c17117a3',
  'fd-v10.4.2-aarch64-unknown-linux-gnu.tar.gz':
    '6c51f7c5446b3338b1e401ff15dc194c590bb2fa64fd43ff3278300f073adec5',
  'fd-v10.4.2-x86_64-unknown-linux-musl.tar.gz':
    'e3257d48e29a6be965187dbd24ce9af564e0fe67b3e73c9bdcd180f4ec11bdde',
  'fd-v10.4.2-aarch64-pc-windows-msvc.zip':
    '4f9110c2d5b33a7f760bfa5510f4c113d828109f7277d421b1053a9943c0fc92',
  'fd-v10.4.2-x86_64-pc-windows-msvc.zip':
    'b2816e506390a89941c63c9187d58a3cc10e9a55f2ef0685f9ea0eccaf7c98c8',
  [OHOS_FD_ASSET]:
    '8ba3735349877517de8a0fcee84acdac2c3c1e460f3dc432ee1eacff22986886',
};

export type FdResolutionSource =
  | 'system-path'
  | 'share-bin-cached'
  | 'share-bin-downloaded';

export interface FdResolution {
  readonly path: string;
  readonly source: FdResolutionSource;
}

export interface FdProbe {
  exec(args: readonly string[]): Promise<{ readonly exitCode: number }>;
}

export interface EnsureFdPathOptions {
  readonly shareDir?: string;
  readonly signal?: AbortSignal;
  readonly allowDownload?: boolean;
  readonly preferCached?: boolean;
  readonly environment?: Environment;
  readonly resolveRegion?: () => KimiRegion | undefined;
  readonly resolveSystemCandidate?: (name: string) => string | undefined;
}

interface FdArchive {
  readonly assetName: string;
  readonly expectedSha256: string;
  readonly url: string;
  readonly isWindows: boolean;
  readonly isOhos: boolean;
  readonly extractedBinaryPath: string;
}

function getShareDir(): string {
  const override = process.env['KIMI_CODE_HOME'];
  if (override !== undefined && override !== '') return override;
  return join(homedir(), '.kimi-code');
}

function fdBinaryName(isWindows: boolean): string {
  return isWindows ? 'fd.exe' : 'fd';
}

function localFdBinaryName(): string {
  return fdBinaryName(process.platform === 'win32');
}

function cachedFdPath(shareDir: string, environment?: Environment): string {
  if (isRemoteEnvironment(environment)) {
    const homeDir = environment.host?.homeDir;
    if (homeDir !== undefined) {
      const binary = fdBinaryName(environment.host?.pathClass === 'win32');
      return environment.path?.join(homeDir, '.kimi-code', 'bin', binary) ?? `${homeDir}/.kimi-code/bin/${binary}`;
    }
  }
  return join(shareDir, 'bin', localFdBinaryName());
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

export function getFdAssetName(
  plat: string = process.platform,
  architecture: string = process.arch,
): string | null {
  if (plat === 'darwin') {
    if (architecture === 'arm64') return `fd-v${FD_VERSION}-aarch64-apple-darwin.tar.gz`;
    if (architecture === 'x64') return 'fd-v10.3.0-x86_64-apple-darwin.tar.gz';
    return null;
  }
  if (plat === 'linux') {
    if (architecture === 'arm64') return `fd-v${FD_VERSION}-aarch64-unknown-linux-gnu.tar.gz`;
    if (architecture === 'x64') return `fd-v${FD_VERSION}-x86_64-unknown-linux-musl.tar.gz`;
    return null;
  }
  if (plat === 'win32') {
    if (architecture === 'arm64') return `fd-v${FD_VERSION}-aarch64-pc-windows-msvc.zip`;
    if (architecture === 'x64') return `fd-v${FD_VERSION}-x86_64-pc-windows-msvc.zip`;
    return null;
  }
  if (plat === 'openharmony') {
    return architecture === 'arm64' ? OHOS_FD_ASSET : null;
  }
  return null;
}

export function getRemoteFdAssetName(osKind: string, osArch: string): string | null {
  const plat: string =
    osKind === 'macOS' ? 'darwin'
      : osKind === 'Linux' ? 'linux'
        : osKind === 'Windows' ? 'win32'
          : osKind;
  return getFdAssetName(plat, osArch);
}

export function fdArchiveUrl(
  assetName: string,
  resolveRegion?: () => KimiRegion | undefined,
): string {
  const region = resolveRegion?.() ?? resolveKimiRegion();
  return `${kimiRegionProfile(region).cdnBase}/fd/${assetName}`;
}

function fdArchiveForAsset(
  assetName: string,
  resolveRegion?: () => KimiRegion | undefined,
): FdArchive {
  const expectedSha256 = FD_ARCHIVE_SHA256[assetName];
  if (expectedSha256 === undefined) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `No pinned SHA-256 is configured for fd archive ${assetName}`,
      { details: { assetName } },
    );
  }
  const isOhos = assetName === OHOS_FD_ASSET;
  const isWindows = assetName.endsWith('.zip');
  const binName = fdBinaryName(isWindows);
  const extractedBinaryPath = isWindows
    ? binName
    : join(assetName.slice(0, -'.tar.gz'.length), binName);
  return {
    assetName,
    expectedSha256,
    url: fdArchiveUrl(assetName, resolveRegion),
    isWindows,
    isOhos,
    extractedBinaryPath,
  };
}

async function probeVersion(probe: FdProbe, binary: string): Promise<boolean> {
  const result = await probe.exec([binary, '--version']).catch(() => ({ exitCode: -1 }));
  return result.exitCode === 0;
}

function systemCandidates(
  resolveSystemCandidate?: (name: string) => string | undefined,
): readonly string[] {
  const resolved: string[] = [];
  for (const name of FD_CANDIDATES) {
    const candidate = (resolveSystemCandidate ?? installedProgram)(name);
    if (candidate !== undefined) resolved.push(candidate);
  }
  return resolved;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function readUnsignedOhosElf(path: string): Promise<Buffer | undefined> {
  try {
    const bytes = await readFile(path);
    if (isElfBinary(bytes) && !hasOhosElfCodeSign(bytes)) return bytes;
  } catch {}
  return undefined;
}

async function findUnsignedOhosFdOnPath(
  resolveSystemCandidate?: (name: string) => string | undefined,
): Promise<Buffer | undefined> {
  if (resolveSystemCandidate !== undefined) {
    for (const candidate of systemCandidates(resolveSystemCandidate)) {
      const bytes = await readUnsignedOhosElf(candidate);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of (process.env['PATH'] ?? '').split(sep)) {
    if (!isAbsolute(dir)) continue;
    for (const name of FD_CANDIDATES) {
      const candidate = join(dir, name);
      if (!(await isFile(candidate))) continue;
      const bytes = await readUnsignedOhosElf(candidate);
      if (bytes !== undefined) return bytes;
    }
  }
  return undefined;
}

async function fetchFdArchive(archive: FdArchive, archivePath: string): Promise<void> {
  const resp = await fetch(archive.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!resp.ok || resp.body === null) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `Failed to download fd: HTTP ${String(resp.status)} ${resp.statusText}`,
      { details: { url: archive.url, status: resp.status, statusText: resp.statusText } },
    );
  }
  await pipeline(Readable.fromWeb(resp.body as never), createWriteStream(archivePath));
  await verifyBinaryArchiveChecksum(archivePath, archive.assetName, archive.expectedSha256, 'fd');
}

async function extractFdArchive(archive: FdArchive, archivePath: string, tmp: string): Promise<string> {
  const binName = fdBinaryName(archive.isWindows);
  if (archive.isWindows) {
    const destination = join(tmp, binName);
    await extractBinaryFromZip(archivePath, binName, destination, 'fd');
    return destination;
  }
  return extractBinaryFromTarGz(archivePath, archive.extractedBinaryPath, join(tmp, 'extract'), 'fd');
}

async function fetchAndExtractFdArchive(archive: FdArchive, tmp: string): Promise<string> {
  const archivePath = join(tmp, archive.assetName);
  await fetchFdArchive(archive, archivePath);
  return extractFdArchive(archive, archivePath, tmp);
}

async function readFdBinary(
  assetName: string,
  resolveRegion?: () => KimiRegion | undefined,
): Promise<Buffer> {
  const archive = fdArchiveForAsset(assetName, resolveRegion);
  const tmp = await mkdtemp(join(tmpdir(), 'kimi-fd-'));
  try {
    const bytes = await readFile(await fetchAndExtractFdArchive(archive, tmp));
    return archive.isOhos ? selfSignOhosElf(bytes) : bytes;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const localFdDownloads = new Map<string, Promise<FdResolution>>();

function downloadLocalFdWithLock(
  probe: FdProbe,
  shareDir: string,
  resolveRegion?: () => KimiRegion | undefined,
): Promise<FdResolution> {
  const destination = join(shareDir, 'bin', localFdBinaryName());
  let pending = localFdDownloads.get(destination);
  if (pending === undefined) {
    pending = (async (): Promise<FdResolution> => {
      const assetName = getFdAssetName();
      if (assetName === null) {
        throw new Error2(
          OsFsErrors.codes.OS_FS_UNAVAILABLE,
          `Unsupported platform/arch for fd download: ${process.platform}/${process.arch}`,
          { details: { platform: process.platform, arch: process.arch } },
        );
      }
      const archive = fdArchiveForAsset(assetName, resolveRegion);
      const tmp = await mkdtemp(join(tmpdir(), 'kimi-fd-'));
      try {
        const extracted = await fetchAndExtractFdArchive(archive, tmp);
        await stageAndInstallBinary(join(shareDir, 'bin'), localFdBinaryName(), async (staged) => {
          if (archive.isOhos) {
            await writeFile(staged, selfSignOhosElf(await readFile(extracted)));
          } else {
            await copyFile(extracted, staged);
          }
        });
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
      if (!(await probeVersion(probe, destination))) {
        throw new Error2(
          OsFsErrors.codes.OS_FS_UNAVAILABLE,
          `fd was installed to ${destination} but failed to run`,
        );
      }
      return { path: destination, source: 'share-bin-downloaded' };
    })().finally(() => {
      localFdDownloads.delete(destination);
    });
    localFdDownloads.set(destination, pending);
  }
  return pending;
}

const remoteFdResolutions = new Map<string, Promise<FdResolution>>();

function downloadRemoteFdWithLock(
  probe: FdProbe,
  environment: Environment,
  shareDir: string,
  resolveRegion?: () => KimiRegion | undefined,
): Promise<FdResolution> {
  const key = `${environment.identity.environmentId} ${environment.identity.generation}`;
  let pending = remoteFdResolutions.get(key);
  if (pending === undefined) {
    pending = installRemoteFd(probe, environment, shareDir, resolveRegion).finally(() => {
      remoteFdResolutions.delete(key);
    });
    remoteFdResolutions.set(key, pending);
  }
  return pending;
}

async function installRemoteFd(
  probe: FdProbe,
  environment: Environment,
  shareDir: string,
  resolveRegion?: () => KimiRegion | undefined,
): Promise<FdResolution> {
  const host = environment.host;
  const fs = environment.fs;
  if (host === undefined || fs === undefined) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      'environment does not provide host information and fs for the fd install',
    );
  }
  const assetName = getRemoteFdAssetName(host.osKind, host.osArch);
  if (assetName === null) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `Unsupported platform/arch for fd download: ${host.osKind}/${host.osArch}`,
      { details: { osKind: host.osKind, osArch: host.osArch } },
    );
  }
  const binPath = cachedFdPath(shareDir, environment);
  const binDir = environment.path?.dirname(binPath) ?? dirname(binPath);
  const bytes = await readFdBinary(assetName, resolveRegion);
  await writeRemoteStagedBinary(fs, binDir, binPath, bytes);
  if (host.pathClass !== 'win32') {
    await markRemoteBinaryExecutable(probe, binPath, host.osKind);
  }
  if (!(await probeVersion(probe, binPath))) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `fd was installed to ${binPath} but failed to run`,
    );
  }
  return { path: binPath, source: 'share-bin-downloaded' };
}

async function resolveLocalFdPath(
  probe: FdProbe,
  shareDir: string,
  options: EnsureFdPathOptions,
): Promise<FdResolution> {
  const cached = join(shareDir, 'bin', localFdBinaryName());
  const system = systemCandidates(options.resolveSystemCandidate);
  const ordered = options.preferCached === true
    ? [
        { path: cached, source: 'share-bin-cached' as const },
        ...system.map((path) => ({ path, source: 'system-path' as const })),
      ]
    : [
        ...system.map((path) => ({ path, source: 'system-path' as const })),
        { path: cached, source: 'share-bin-cached' as const },
      ];
  for (const candidate of ordered) {
    throwIfAborted(options.signal);
    if (await probeVersion(probe, candidate.path)) {
      return { path: candidate.path, source: candidate.source };
    }
  }
  if (getFdAssetName() === OHOS_FD_ASSET) {
    const unsigned =
      (await isFile(cached) ? await readUnsignedOhosElf(cached) : undefined) ??
      (await findUnsignedOhosFdOnPath(options.resolveSystemCandidate));
    if (unsigned !== undefined) {
      const binPath = await stageAndInstallBinary(
        join(shareDir, 'bin'),
        localFdBinaryName(),
        (staged) => writeFile(staged, selfSignOhosElf(unsigned)),
      );
      if (await probeVersion(probe, binPath)) {
        return { path: binPath, source: 'share-bin-cached' };
      }
    }
  }
  throwIfAborted(options.signal);
  if (options.allowDownload === true) {
    return downloadLocalFdWithLock(probe, shareDir, options.resolveRegion);
  }
  throw new Error2(OsFsErrors.codes.OS_FS_UNAVAILABLE, 'fd is not available');
}

async function resolveRemoteFdPath(
  probe: FdProbe,
  environment: Environment,
  options: EnsureFdPathOptions,
): Promise<FdResolution> {
  for (const binary of FD_CANDIDATES) {
    throwIfAborted(options.signal);
    if (await probeVersion(probe, binary)) return { path: binary, source: 'system-path' };
  }
  throwIfAborted(options.signal);
  const shareDir = options.shareDir ?? getShareDir();
  const cached = cachedFdPath(shareDir, environment);
  if (await probeVersion(probe, cached)) return { path: cached, source: 'share-bin-cached' };
  throwIfAborted(options.signal);
  if (options.allowDownload === true) {
    return downloadRemoteFdWithLock(probe, environment, shareDir, options.resolveRegion);
  }
  throw new Error2(OsFsErrors.codes.OS_FS_UNAVAILABLE, 'fd is not available');
}

export async function ensureFdPath(
  probe: FdProbe,
  options: EnsureFdPathOptions = {},
): Promise<FdResolution> {
  throwIfAborted(options.signal);
  const environment = options.environment;
  const resolution = environment !== undefined && environment.identity.environmentId !== LOCAL_ENVIRONMENT_ID
    ? resolveRemoteFdPath(probe, environment, options)
    : resolveLocalFdPath(probe, options.shareDir ?? getShareDir(), options);
  return options.signal === undefined ? resolution : abortable(resolution, options.signal);
}
