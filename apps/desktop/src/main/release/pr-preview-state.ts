import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomicJsonSync } from '../app/atomic-json';
import {
  asPrPreviewActiveInfo,
  asPrPreviewManifest,
  asPrPreviewRollbackNotice,
  asPrPreviewUpdateInfo,
  normalizeActivePrPreviewUpdate,
  PR_PREVIEW_REPO_FULL_NAME,
  type HostCompatFingerprint,
  type PrPreviewActiveInfo,
  type PrPreviewManifest,
  type PrPreviewRollbackNotice,
  type PrPreviewRollbackReason,
  type PrPreviewStartFailureCode,
  type PrPreviewUpdateInfo,
} from '../../shared/pr-preview';

export const MAX_BOOT_FAILURES_BEFORE_ROLLBACK = 2;
export const MAX_CACHED_PREVIEW_BUNDLES = 3;

export interface PersistedPrPreviewState {
  schemaVersion: 1;
  active: PrPreviewActiveInfo | null;
  bootFailures: number;
  lastBootError?: string;
  lastRollback: PrPreviewRollbackNotice | null;
  update?: PrPreviewUpdateInfo | null;
}

export type ManifestCompatibilityResult =
  | {
      ok: true;
      nativeDir: string | null;
      nativeIncluded: boolean;
      nativeFallback: boolean;
    }
  | {
      ok: false;
      code: Extract<PrPreviewStartFailureCode, 'fork-not-allowed' | 'incompatible-abi' | 'corrupt-bundle'>;
      message: string;
      detail?: string;
    };

export function prPreviewRootDir(userDataDir: string): string {
  return join(userDataDir, 'pr-preview');
}

export function prPreviewStatePath(userDataDir: string): string {
  return join(prPreviewRootDir(userDataDir), 'state.json');
}

export function prPreviewBundlesDir(userDataDir: string): string {
  return join(prPreviewRootDir(userDataDir), 'bundles');
}

export function prPreviewStagingDir(userDataDir: string): string {
  return join(prPreviewRootDir(userDataDir), 'staging');
}

export function prPreviewBundleDir(userDataDir: string, commitSha: string): string {
  const safeSha = commitSha.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(safeSha)) {
    throw new Error(`Invalid commit SHA: ${commitSha}`);
  }
  return join(prPreviewBundlesDir(userDataDir), safeSha);
}

export function emptyPersistedPrPreviewState(): PersistedPrPreviewState {
  return {
    schemaVersion: 1,
    active: null,
    bootFailures: 0,
    lastRollback: null,
  };
}

export function readPersistedPrPreviewState(userDataDir: string): PersistedPrPreviewState {
  const filePath = prPreviewStatePath(userDataDir);
  if (!existsSync(filePath)) return emptyPersistedPrPreviewState();
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return emptyPersistedPrPreviewState();
    }
    const candidate = raw as Record<string, unknown>;
    const active = candidate['active'] === null ? null : asPrPreviewActiveInfo(candidate['active']);
    const lastRollback =
      candidate['lastRollback'] === null ? null : asPrPreviewRollbackNotice(candidate['lastRollback']);
    const parsedUpdate =
      candidate['update'] === null || candidate['update'] === undefined
        ? null
        : asPrPreviewUpdateInfo(candidate['update']);
    const update = normalizeActivePrPreviewUpdate(active, parsedUpdate);
    const bootFailures =
      typeof candidate['bootFailures'] === 'number' &&
      Number.isInteger(candidate['bootFailures']) &&
      candidate['bootFailures'] >= 0
        ? candidate['bootFailures']
        : 0;
    return {
      schemaVersion: 1,
      active,
      bootFailures,
      ...(typeof candidate['lastBootError'] === 'string' ? { lastBootError: candidate['lastBootError'] } : {}),
      lastRollback,
      ...(update !== null ? { update } : {}),
    };
  } catch {
    return emptyPersistedPrPreviewState();
  }
}

export function writePersistedPrPreviewState(userDataDir: string, state: PersistedPrPreviewState): void {
  writeAtomicJsonSync(prPreviewStatePath(userDataDir), state);
}

export function buildRollbackNotice(
  active: PrPreviewActiveInfo,
  reason: PrPreviewRollbackReason,
  detail?: string,
  now = new Date(),
): PrPreviewRollbackNotice {
  return {
    pr: active.pr,
    commitSha: active.commitSha,
    shortSha: active.shortSha,
    branch: active.branch,
    ...(active.title !== undefined ? { title: active.title } : {}),
    reason,
    ...(detail !== undefined && detail.trim() !== '' ? { detail: detail.trim().slice(0, 500) } : {}),
    rolledBackAt: now.toISOString(),
  };
}

export function readBundleManifestSync(bundleDir: string): PrPreviewManifest | null {
  const manifestPath = join(bundleDir, 'manifest.json');
  if (!existsSync(manifestPath)) return null;
  try {
    return asPrPreviewManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  } catch {
    return null;
  }
}

export function verifyBundleFilesSync(bundleDir: string): boolean {
  for (const rel of [
    ['manifest.json'],
    ['out', 'main.cjs'],
    ['out', 'preload.cjs'],
    ['desktop-dist', 'index.html'],
  ]) {
    const target = join(bundleDir, ...rel);
    try {
      if (!statSync(target).isFile()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function checkBundleCompatibility(
  bundleDir: string,
  manifest: PrPreviewManifest,
  hostCompat: HostCompatFingerprint,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ManifestCompatibilityResult {
  const expectedRepo = PR_PREVIEW_REPO_FULL_NAME.toLowerCase();
  if (manifest.repo.toLowerCase() !== expectedRepo || manifest.headRepo.toLowerCase() !== expectedRepo) {
    return {
      ok: false,
      code: 'fork-not-allowed',
      message: 'External fork pull requests cannot be previewed',
      detail: `${manifest.headRepo} -> ${manifest.repo}`,
    };
  }

  if (manifest.electronMajor !== hostCompat.electronMajor) {
    return {
      ok: false,
      code: 'incompatible-abi',
      message: 'Electron runtime version is incompatible with this Canary build',
      detail: `Canary Electron ${hostCompat.electronVersion} vs PR Electron ${manifest.electronVersion}`,
    };
  }

  if (manifest.nodePtyVersion !== hostCompat.nodePtyVersion) {
    return {
      ok: false,
      code: 'incompatible-abi',
      message: 'Native terminal dependency (node-pty) changed in this PR',
      detail: `Canary node-pty ${hostCompat.nodePtyVersion} vs PR node-pty ${manifest.nodePtyVersion}`,
    };
  }

  if (!verifyBundleFilesSync(bundleDir)) {
    return {
      ok: false,
      code: 'corrupt-bundle',
      message: 'Preview bundle is missing required entry files',
    };
  }

  if (platform === 'linux' || manifest.nativeSourceHash === hostCompat.nativeSourceHash) {
    return {
      ok: true,
      nativeDir: null,
      nativeIncluded: false,
      nativeFallback: false,
    };
  }

  const targetKey = `${platform}-${arch}`;
  const candidateNativeDir = join(bundleDir, 'native', targetKey);
  if (manifest.nativePlatforms.includes(targetKey) && existsSync(candidateNativeDir)) {
    return {
      ok: true,
      nativeDir: candidateNativeDir,
      nativeIncluded: true,
      nativeFallback: false,
    };
  }

  return {
    ok: true,
    nativeDir: null,
    nativeIncluded: false,
    nativeFallback: true,
  };
}

function directoryBytesSync(dirPath: string): number {
  if (!existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        total += directoryBytesSync(full);
      } else if (entry.isFile()) {
        total += statSync(full).size;
      }
    } catch {}
  }
  return total;
}

export function inspectCachedBundlesSync(userDataDir: string): Array<{ sha: string; path: string; mtimeMs: number; bytes: number }> {
  const bundlesRoot = prPreviewBundlesDir(userDataDir);
  if (!existsSync(bundlesRoot)) return [];
  const list: Array<{ sha: string; path: string; mtimeMs: number; bytes: number }> = [];
  for (const entry of readdirSync(bundlesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{40}$/i.test(entry.name)) continue;
    const full = join(bundlesRoot, entry.name);
    try {
      const stat = statSync(full);
      list.push({
        sha: entry.name.toLowerCase(),
        path: full,
        mtimeMs: stat.mtimeMs,
        bytes: directoryBytesSync(full),
      });
    } catch {}
  }
  return list.toSorted((a, b) => b.mtimeMs - a.mtimeMs);
}

export function findLatestCompatibleCachedBundleForPrSync(
  userDataDir: string,
  pr: number,
  hostCompat: HostCompatFingerprint,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { bundleDir: string; manifest: PrPreviewManifest } | null {
  const candidates: Array<{ bundleDir: string; manifest: PrPreviewManifest; builtAtMs: number; mtimeMs: number }> = [];
  for (const item of inspectCachedBundlesSync(userDataDir)) {
    const manifest = readBundleManifestSync(item.path);
    if (manifest === null || manifest.pr !== pr) continue;
    const compat = checkBundleCompatibility(item.path, manifest, hostCompat, platform, arch);
    if (!compat.ok) continue;
    const parsedBuiltAt = Date.parse(manifest.builtAt);
    candidates.push({
      bundleDir: item.path,
      manifest,
      builtAtMs: Number.isFinite(parsedBuiltAt) ? parsedBuiltAt : 0,
      mtimeMs: item.mtimeMs,
    });
  }
  candidates.sort((a, b) => (b.builtAtMs !== a.builtAtMs ? b.builtAtMs - a.builtAtMs : b.mtimeMs - a.mtimeMs));
  const best = candidates[0];
  return best === undefined ? null : { bundleDir: best.bundleDir, manifest: best.manifest };
}

export function pruneCachedBundlesSync(
  userDataDir: string,
  keepShas: ReadonlySet<string>,
  maxTotal = MAX_CACHED_PREVIEW_BUNDLES,
): { removedCount: number; freedBytes: number } {
  const stagingRoot = prPreviewStagingDir(userDataDir);
  if (existsSync(stagingRoot)) {
    try {
      rmSync(stagingRoot, { recursive: true, force: true });
    } catch {}
  }

  const bundles = inspectCachedBundlesSync(userDataDir);
  const pinnedCount = bundles.filter((bundle) => keepShas.has(bundle.sha)).length;
  const maxNonPinned = Math.max(0, maxTotal - pinnedCount);
  let keptNonPinned = 0;
  let removedCount = 0;
  let freedBytes = 0;

  for (const bundle of bundles) {
    if (keepShas.has(bundle.sha)) {
      continue;
    }
    if (keptNonPinned < maxNonPinned) {
      keptNonPinned += 1;
      continue;
    }
    try {
      rmSync(bundle.path, { recursive: true, force: true });
      removedCount += 1;
      freedBytes += bundle.bytes;
    } catch {}
  }
  return { removedCount, freedBytes };
}
