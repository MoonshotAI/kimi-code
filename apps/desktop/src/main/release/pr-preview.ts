import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { app } from 'electron';
import {
  normalizeActivePrPreviewUpdate,
  parsePrNumberInput,
  PR_PREVIEW_PACKAGE_NAME,
  PR_PREVIEW_REPO_FULL_NAME,
  type HostCompatFingerprint,
  type PrPreviewActiveInfo,
  type PrPreviewExitResult,
  type PrPreviewManifest,
  type PrPreviewProgress,
  type PrPreviewStartResult,
  type PrPreviewState,
  type PrPreviewUpdateInfo,
  type PrPreviewUpdatePhase,
} from '../../shared/pr-preview';
import { log } from '../diagnostics/log';
import { scheduleDesktopRelaunch } from '../app/relaunch';
import { isCanaryChannelEnabled } from './release-channel';
import { extractNpmTarballToDirectory } from './pr-preview-tgz';
import { getEffectiveHostCompat, getPrPreviewRuntimeContext } from './pr-preview-runtime';
import {
  checkBundleCompatibility,
  findLatestCompatibleCachedBundleForPrSync,
  prPreviewBundleDir,
  prPreviewBundlesDir,
  prPreviewStagingDir,
  pruneCachedBundlesSync,
  readBundleManifestSync,
  readPersistedPrPreviewState,
  writePersistedPrPreviewState,
} from './pr-preview-state';

const GITHUB_API_BASE = 'https://api.github.com';
const PKG_PR_NEW_BASE = 'https://pkg.pr.new';
const PROGRESS_THROTTLE_MS = 80;
const REQUEST_TIMEOUT_MS = 60_000;
const UPDATE_CHECK_TIMEOUT_MS = 15_000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 2_000;
const PENDING_UPDATE_POLL_MS = 20_000;
const IDLE_UPDATE_POLL_MS = 60_000;

interface ResolvedGitHubPull {
  pr: number;
  headSha?: string;
  branch?: string;
  title?: string;
  author?: string;
}

export interface PrPreviewServiceDeps {
  fetchImpl?: typeof fetch;
  userDataDir?: string;
  hostVersion?: string;
  isPackaged?: boolean;
  hostCompat?: HostCompatFingerprint;
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (progress: PrPreviewProgress) => void;
  onStateChanged?: (state: PrPreviewState) => void;
  shouldBlockRelaunch?: () => Promise<boolean>;
  triggerRelaunch?: () => void;
}

export interface PrPreviewUpdateMonitorOptions extends PrPreviewServiceDeps {
  initialDelayMs?: number;
  pendingIntervalMs?: number;
  idleIntervalMs?: number;
}

interface CachedPullEtagEntry {
  etag: string;
  headSha?: string;
  isFirstParty: boolean;
}

let activeAbortController: AbortController | null = null;
let stopActiveUpdateMonitor: (() => void) | null = null;
const pullEtagCache = new Map<string, CachedPullEtagEntry>();
const inFlightUpdateChecks = new Map<string, Promise<PrPreviewState>>();
const stateListeners = new Set<(state: PrPreviewState) => void>();

export function onPrPreviewStateChange(listener: (state: PrPreviewState) => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function emitStateChanged(state: PrPreviewState, extra?: (state: PrPreviewState) => void): void {
  extra?.(state);
  for (const listener of stateListeners) {
    try {
      listener(state);
    } catch {}
  }
}

function pkgPrNewTarballUrl(ref: string): string {
  return `${PKG_PR_NEW_BASE}/${PR_PREVIEW_REPO_FULL_NAME}/${PR_PREVIEW_PACKAGE_NAME}@${ref}`;
}

function parsePkgPrNewCommitKey(headerValue: string | null): string | null {
  if (headerValue === null) return null;
  const trimmed = headerValue.trim();
  const expectedPrefix = `${PR_PREVIEW_REPO_FULL_NAME.toLowerCase()}:`;
  if (!trimmed.toLowerCase().startsWith(expectedPrefix)) return null;
  const sha = trimmed.slice(expectedPrefix.length).toLowerCase();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'kimi-code-desktop-pr-preview',
  };
  const token = process.env['GITHUB_TOKEN']?.trim() || process.env['GH_TOKEN']?.trim();
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  return headers;
}

function isPreviewFeatureAvailable(deps: PrPreviewServiceDeps): boolean {
  const version = deps.hostVersion ?? getPrPreviewRuntimeContext()?.hostVersion ?? app.getVersion();
  const isPackaged = deps.isPackaged ?? app.isPackaged;
  return isCanaryChannelEnabled(version, isPackaged);
}

export function getPrPreviewState(deps: PrPreviewServiceDeps = {}): PrPreviewState {
  const runtime = getPrPreviewRuntimeContext();
  const hostVersion = deps.hostVersion ?? runtime?.hostVersion ?? app.getVersion();
  const available = isPreviewFeatureAvailable(deps);
  if (!available) {
    return {
      available: false,
      hostVersion,
      active: null,
      lastRollback: null,
      update: null,
    };
  }
  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const persisted = readPersistedPrPreviewState(userDataDir);
  const active = runtime?.active ?? persisted.active;
  return {
    available: true,
    hostVersion,
    active,
    lastRollback: persisted.lastRollback,
    update: normalizeActivePrPreviewUpdate(active, persisted.update),
  };
}

export function dismissPrPreviewRollbackNotice(deps: PrPreviewServiceDeps = {}): void {
  if (!isPreviewFeatureAvailable(deps)) return;
  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const persisted = readPersistedPrPreviewState(userDataDir);
  if (persisted.lastRollback === null) return;
  writePersistedPrPreviewState(userDataDir, {
    ...persisted,
    lastRollback: null,
  });
}

export function cancelPrPreviewDownload(): void {
  if (activeAbortController !== null) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

async function resolvePullRequestMetadata(
  pr: number,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ ok: true; pull: ResolvedGitHubPull } | { ok: false; result: PrPreviewStartResult }> {
  const url = `${GITHUB_API_BASE}/repos/${PR_PREVIEW_REPO_FULL_NAME}/pulls/${pr}`;
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: githubHeaders(), signal });
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, result: { status: 'cancelled' } };
    }
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'network-error',
        message: 'Failed to reach GitHub API',
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }

  if (response.status === 404) {
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'not-found',
        message: `PR #${pr} does not exist in ${PR_PREVIEW_REPO_FULL_NAME}`,
      },
    };
  }

  if (response.status === 403 || response.status === 429) {
    return { ok: true, pull: { pr } };
  }

  if (!response.ok) {
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'network-error',
        message: `GitHub API returned HTTP ${response.status}`,
      },
    };
  }

  const data = (await response.json()) as Record<string, unknown>;
  const head = data['head'] as Record<string, unknown> | undefined;
  const headRepo = head?.['repo'] as Record<string, unknown> | null | undefined;
  const headFullName = typeof headRepo?.['full_name'] === 'string' ? headRepo['full_name'] : '';

  if (headFullName.toLowerCase() !== PR_PREVIEW_REPO_FULL_NAME.toLowerCase()) {
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'fork-not-allowed',
        message: 'External fork pull requests are blocked for security',
        detail: headFullName || 'unknown fork',
      },
    };
  }

  const headSha = typeof head?.['sha'] === 'string' && /^[0-9a-f]{40}$/i.test(head['sha'])
    ? head['sha'].toLowerCase()
    : undefined;
  const branch = typeof head?.['ref'] === 'string' ? head['ref'] : undefined;
  const title = typeof data['title'] === 'string' ? data['title'] : undefined;
  const user = data['user'] as Record<string, unknown> | undefined;
  const author = typeof user?.['login'] === 'string' ? user['login'] : undefined;

  return {
    ok: true,
    pull: {
      pr,
      ...(headSha !== undefined ? { headSha } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(author !== undefined ? { author } : {}),
    },
  };
}

async function downloadTarballBuffer(
  url: string,
  pr: number,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  onProgress?: (progress: PrPreviewProgress) => void,
): Promise<
  | { ok: true; buffer: Buffer }
  | { ok: false; status?: number; error?: string }
> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  if (!response.ok) {
    return { ok: false, status: response.status };
  }

  const contentLengthHeader = response.headers.get('content-length');
  const parsedLength = contentLengthHeader !== null ? Number(contentLengthHeader) : Number.NaN;
  const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : undefined;

  if (response.body === null) {
    const arrayBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    onProgress?.({ pr, phase: 'downloading', downloadedBytes: buffer.length, totalBytes: buffer.length });
    return { ok: true, buffer };
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let downloadedBytes = 0;
  let lastEmitAt = 0;

  onProgress?.({
    pr,
    phase: 'downloading',
    downloadedBytes: 0,
    ...(totalBytes !== undefined ? { totalBytes } : {}),
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value !== undefined) {
      const chunk = Buffer.from(value);
      chunks.push(chunk);
      downloadedBytes += chunk.length;
      const now = Date.now();
      if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
        lastEmitAt = now;
        onProgress?.({
          pr,
          phase: 'downloading',
          downloadedBytes,
          ...(totalBytes !== undefined ? { totalBytes } : {}),
        });
      }
    }
  }

  onProgress?.({
    pr,
    phase: 'downloading',
    downloadedBytes,
    ...(totalBytes !== undefined ? { totalBytes } : {}),
  });

  return { ok: true, buffer: Buffer.concat(chunks, downloadedBytes) };
}

interface UnpackedBundleSuccess {
  ok: true;
  bundleDir: string;
  manifest: PrPreviewManifest;
}

interface UnpackedBundleFailure {
  ok: false;
  result: PrPreviewStartResult;
}

async function unpackAndStageDownloadedBundle(options: {
  buffer: Buffer;
  pr: number;
  expectedCommitSha?: string;
  userDataDir: string;
  hostCompat: HostCompatFingerprint;
  platform: NodeJS.Platform;
  arch: string;
  emitProgress?: (progress: PrPreviewProgress) => void;
}): Promise<UnpackedBundleSuccess | UnpackedBundleFailure> {
  const { buffer, pr, expectedCommitSha, userDataDir, hostCompat, platform, arch, emitProgress } = options;
  emitProgress?.({ pr, phase: 'extracting' });
  const stageDir = `${prPreviewStagingDir(userDataDir)}/${randomUUID()}`;
  try {
    await extractNpmTarballToDirectory(buffer, stageDir);
    emitProgress?.({ pr, phase: 'verifying' });
    const manifest = readBundleManifestSync(stageDir);
    if (manifest === null) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: 'corrupt-bundle',
          message: 'Downloaded preview package does not contain a valid manifest.json',
        },
      };
    }
    if (manifest.pr !== pr) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: 'corrupt-bundle',
          message: `Bundle PR mismatch (expected #${pr}, got #${manifest.pr})`,
        },
      };
    }
    if (expectedCommitSha !== undefined && manifest.commitSha !== expectedCommitSha) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: 'corrupt-bundle',
          message: `Bundle commit SHA mismatch (expected ${expectedCommitSha.slice(0, 7)}, got ${manifest.commitSha.slice(0, 7)})`,
        },
      };
    }
    const compat = checkBundleCompatibility(stageDir, manifest, hostCompat, platform, arch);
    if (!compat.ok) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: compat.code,
          message: compat.message,
          ...(compat.detail !== undefined ? { detail: compat.detail } : {}),
        },
      };
    }

    await mkdir(prPreviewBundlesDir(userDataDir), { recursive: true });
    const destDir = prPreviewBundleDir(userDataDir, manifest.commitSha);
    await rm(destDir, { recursive: true, force: true });
    await rename(stageDir, destDir);
    return { ok: true, bundleDir: destDir, manifest };
  } catch (error) {
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'corrupt-bundle',
        message: 'Failed to unpack PR preview bundle',
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function probePkgPrNewHead(
  ref: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<
  | { status: 'ready'; commitSha: string | null }
  | { status: 'not-found' }
  | { status: 'unavailable' }
> {
  try {
    const response = await fetchImpl(pkgPrNewTarballUrl(ref), { method: 'HEAD', signal });
    if (response.status === 404) return { status: 'not-found' };
    if (!response.ok) return { status: 'unavailable' };
    return {
      status: 'ready',
      commitSha: parsePkgPrNewCommitKey(response.headers.get('x-commit-key')),
    };
  } catch {
    return { status: 'unavailable' };
  }
}

function readCompatibleCachedBundleBySha(
  userDataDir: string,
  pr: number,
  commitSha: string,
  hostCompat: HostCompatFingerprint,
  platform: NodeJS.Platform,
  arch: string,
): string | null {
  const cachedDir = prPreviewBundleDir(userDataDir, commitSha);
  const cachedManifest = readBundleManifestSync(cachedDir);
  if (cachedManifest === null || cachedManifest.pr !== pr) return null;
  const cachedCompat = checkBundleCompatibility(cachedDir, cachedManifest, hostCompat, platform, arch);
  return cachedCompat.ok ? cachedDir : null;
}

export async function startPrPreview(
  rawInput: string,
  deps: PrPreviewServiceDeps = {},
): Promise<PrPreviewStartResult> {
  if (!isPreviewFeatureAvailable(deps)) {
    return { status: 'unavailable' };
  }

  const pr = parsePrNumberInput(rawInput);
  if (pr === null) {
    return {
      status: 'error',
      code: 'invalid-pr',
      message: 'Enter a valid PR number or MoonshotAI/kimi-code pull request URL',
    };
  }

  cancelPrPreviewDownload();
  const controller = new AbortController();
  activeAbortController = controller;
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const fetchImpl = deps.fetchImpl ?? fetch;
  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const hostCompat = deps.hostCompat ?? getEffectiveHostCompat();
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const emitProgress = deps.onProgress;

  try {
    emitProgress?.({ pr, phase: 'resolving' });
    const resolved = await resolvePullRequestMetadata(pr, fetchImpl, controller.signal);
    if (!resolved.ok) {
      return resolved.result;
    }

    const { pull } = resolved;
    let finalBundleDir: string | null = null;

    if (pull.headSha !== undefined) {
      finalBundleDir = readCompatibleCachedBundleBySha(
        userDataDir,
        pr,
        pull.headSha,
        hostCompat,
        platform,
        arch,
      );
    }

    if (finalBundleDir === null) {
      const ref = pull.headSha ?? String(pr);
      const download = await downloadTarballBuffer(
        pkgPrNewTarballUrl(ref),
        pr,
        fetchImpl,
        controller.signal,
        emitProgress,
      );

      if (controller.signal.aborted) {
        return { status: 'cancelled' };
      }

      if (download.ok) {
        const unpacked = await unpackAndStageDownloadedBundle({
          buffer: download.buffer,
          pr,
          ...(pull.headSha !== undefined ? { expectedCommitSha: pull.headSha } : {}),
          userDataDir,
          hostCompat,
          platform,
          arch,
          ...(emitProgress !== undefined ? { emitProgress } : {}),
        });
        if (!unpacked.ok) {
          return unpacked.result;
        }
        finalBundleDir = unpacked.bundleDir;
      } else if (download.status === 404 && pull.headSha !== undefined) {
        const cachedForPr = findLatestCompatibleCachedBundleForPrSync(
          userDataDir,
          pr,
          hostCompat,
          platform,
          arch,
        );
        let cursorNotFound = false;
        let expectedCursorSha: string | undefined;

        if (cachedForPr !== null) {
          const probe = await probePkgPrNewHead(String(pr), fetchImpl, controller.signal);
          if (controller.signal.aborted) {
            return { status: 'cancelled' };
          }
          if (probe.status === 'not-found') {
            cursorNotFound = true;
            finalBundleDir = cachedForPr.bundleDir;
          } else if (probe.status === 'ready' && probe.commitSha !== null) {
            expectedCursorSha = probe.commitSha;
            finalBundleDir = readCompatibleCachedBundleBySha(
              userDataDir,
              pr,
              probe.commitSha,
              hostCompat,
              platform,
              arch,
            );
          }
        }

        if (finalBundleDir === null && !cursorNotFound) {
          const fallbackDownload = await downloadTarballBuffer(
            pkgPrNewTarballUrl(String(pr)),
            pr,
            fetchImpl,
            controller.signal,
            emitProgress,
          );
          if (controller.signal.aborted) {
            return { status: 'cancelled' };
          }
          if (fallbackDownload.ok) {
            const unpacked = await unpackAndStageDownloadedBundle({
              buffer: fallbackDownload.buffer,
              pr,
              ...(expectedCursorSha !== undefined ? { expectedCommitSha: expectedCursorSha } : {}),
              userDataDir,
              hostCompat,
              platform,
              arch,
              ...(emitProgress !== undefined ? { emitProgress } : {}),
            });
            if (!unpacked.ok) {
              return unpacked.result;
            }
            finalBundleDir = unpacked.bundleDir;
          } else if (cachedForPr !== null) {
            finalBundleDir = cachedForPr.bundleDir;
          } else if (fallbackDownload.status === 404) {
            return {
              status: 'error',
              code: 'artifact-not-ready',
              message: `Preview bundle for PR #${pr} is not ready yet`,
              detail: pull.headSha.slice(0, 7),
            };
          } else {
            return {
              status: 'error',
              code: 'network-error',
              message: fallbackDownload.status !== undefined
                ? `Failed to download preview bundle (HTTP ${fallbackDownload.status})`
                : 'Failed to download preview bundle',
              ...(fallbackDownload.error !== undefined ? { detail: fallbackDownload.error } : {}),
            };
          }
        }
      } else if (download.status === 404) {
        const cachedForPr = findLatestCompatibleCachedBundleForPrSync(
          userDataDir,
          pr,
          hostCompat,
          platform,
          arch,
        );
        if (cachedForPr !== null) {
          finalBundleDir = cachedForPr.bundleDir;
        } else {
          return {
            status: 'error',
            code: 'artifact-not-ready',
            message: `Preview bundle for PR #${pr} is not ready yet`,
          };
        }
      } else {
        return {
          status: 'error',
          code: 'network-error',
          message: download.status !== undefined
            ? `Failed to download preview bundle (HTTP ${download.status})`
            : 'Failed to download preview bundle',
          ...(download.error !== undefined ? { detail: download.error } : {}),
        };
      }
    }

    if (finalBundleDir === null) {
      return {
        status: 'error',
        code: 'artifact-not-ready',
        message: `Preview bundle for PR #${pr} is not ready yet`,
        ...(pull.headSha !== undefined ? { detail: pull.headSha.slice(0, 7) } : {}),
      };
    }

    const finalManifest = readBundleManifestSync(finalBundleDir);
    if (finalManifest === null) {
      return {
        status: 'error',
        code: 'corrupt-bundle',
        message: 'Verified preview bundle manifest disappeared unexpectedly',
      };
    }
    const finalCompat = checkBundleCompatibility(finalBundleDir, finalManifest, hostCompat, platform, arch);
    if (!finalCompat.ok) {
      return {
        status: 'error',
        code: finalCompat.code,
        message: finalCompat.message,
        ...(finalCompat.detail !== undefined ? { detail: finalCompat.detail } : {}),
      };
    }

    const isOutdated = pull.headSha !== undefined && finalManifest.commitSha !== pull.headSha;
    const initialUpdate: PrPreviewUpdateInfo | null = isOutdated
      ? {
          pr: finalManifest.pr,
          currentCommitSha: finalManifest.commitSha,
          latestCommitSha: pull.headSha!,
          latestShortSha: pull.headSha!.slice(0, 7),
          phase: 'pending',
          checkedAt: new Date().toISOString(),
        }
      : null;

    const currentRuntimeActive = getPrPreviewRuntimeContext()?.active;
    if (
      isOutdated &&
      currentRuntimeActive !== undefined &&
      currentRuntimeActive.pr === finalManifest.pr &&
      currentRuntimeActive.commitSha === finalManifest.commitSha
    ) {
      const persisted = readPersistedPrPreviewState(userDataDir);
      writePersistedPrPreviewState(userDataDir, {
        ...persisted,
        update: initialUpdate,
      });
      emitStateChanged(getPrPreviewState(deps), deps.onStateChanged);
      return {
        status: 'error',
        code: 'artifact-not-ready',
        message: `Preview bundle for PR #${pr} is not ready yet`,
        detail: pull.headSha!.slice(0, 7),
      };
    }

    if (deps.shouldBlockRelaunch !== undefined && (await deps.shouldBlockRelaunch())) {
      return { status: 'cancelled' };
    }

    const activeInfo: PrPreviewActiveInfo = {
      pr: finalManifest.pr,
      commitSha: finalManifest.commitSha,
      shortSha: finalManifest.commitSha.slice(0, 7),
      branch: pull.branch ?? finalManifest.branch,
      ...((pull.title ?? finalManifest.title) !== undefined ? { title: pull.title ?? finalManifest.title } : {}),
      ...(pull.author !== undefined ? { author: pull.author } : {}),
      builtAt: finalManifest.builtAt,
      activatedAt: new Date().toISOString(),
      nativeIncluded: finalCompat.nativeIncluded,
      nativeFallback: finalCompat.nativeFallback,
    };

    writePersistedPrPreviewState(userDataDir, {
      schemaVersion: 1,
      active: activeInfo,
      bootFailures: 0,
      lastRollback: null,
      ...(initialUpdate !== null ? { update: initialUpdate } : {}),
    });

    pruneCachedBundlesSync(userDataDir, new Set([activeInfo.commitSha]));
    emitStateChanged(getPrPreviewState(deps), deps.onStateChanged);
    emitProgress?.({ pr, phase: 'ready' });
    (deps.triggerRelaunch ?? scheduleDesktopRelaunch)();
    return { status: 'relaunching', info: activeInfo };
  } catch (error) {
    if (controller.signal.aborted) {
      return { status: 'cancelled' };
    }
    log.error('[kimi-desktop] failed to start PR preview', error);
    return {
      status: 'error',
      code: 'network-error',
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}

function arePrPreviewUpdatesEquivalent(
  a: PrPreviewUpdateInfo | null,
  b: PrPreviewUpdateInfo | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.pr === b.pr &&
    a.currentCommitSha === b.currentCommitSha &&
    a.latestCommitSha === b.latestCommitSha &&
    a.phase === b.phase
  );
}

async function resolvePullHeadShaWithEtag(
  userDataDir: string,
  pr: number,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ status: 'ok'; headSha?: string } | { status: 'fork' } | { status: 'unavailable' }> {
  const cacheKey = `${userDataDir}:${pr}`;
  const cached = pullEtagCache.get(cacheKey);
  const headers = githubHeaders();
  if (cached !== undefined) {
    headers['if-none-match'] = cached.etag;
  }

  let response: Response;
  try {
    response = await fetchImpl(`${GITHUB_API_BASE}/repos/${PR_PREVIEW_REPO_FULL_NAME}/pulls/${pr}`, {
      headers,
      signal,
    });
  } catch {
    return { status: 'unavailable' };
  }

  if (response.status === 304 && cached !== undefined) {
    if (!cached.isFirstParty) return { status: 'fork' };
    return { status: 'ok', ...(cached.headSha !== undefined ? { headSha: cached.headSha } : {}) };
  }

  if (!response.ok) {
    return { status: 'unavailable' };
  }

  let data: Record<string, unknown>;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    return { status: 'unavailable' };
  }

  const head = data['head'] as Record<string, unknown> | undefined;
  const headRepo = head?.['repo'] as Record<string, unknown> | null | undefined;
  const headFullName = typeof headRepo?.['full_name'] === 'string' ? headRepo['full_name'] : '';
  const isFirstParty = headFullName.toLowerCase() === PR_PREVIEW_REPO_FULL_NAME.toLowerCase();
  const headSha =
    typeof head?.['sha'] === 'string' && /^[0-9a-f]{40}$/i.test(head['sha'])
      ? head['sha'].toLowerCase()
      : undefined;

  const etag = response.headers.get('etag');
  if (etag !== null && etag.trim() !== '') {
    pullEtagCache.set(cacheKey, {
      etag: etag.trim(),
      ...(headSha !== undefined ? { headSha } : {}),
      isFirstParty,
    });
  }

  if (!isFirstParty) return { status: 'fork' };
  return { status: 'ok', ...(headSha !== undefined ? { headSha } : {}) };
}

function hasCachedManifestForPrAndSha(userDataDir: string, pr: number, commitSha: string): boolean {
  try {
    const manifest = readBundleManifestSync(prPreviewBundleDir(userDataDir, commitSha));
    return manifest !== null && manifest.pr === pr && manifest.commitSha === commitSha;
  } catch {
    return false;
  }
}

export async function checkPrPreviewUpdate(deps: PrPreviewServiceDeps = {}): Promise<PrPreviewState> {
  const initialState = getPrPreviewState(deps);
  const active = initialState.active;
  if (!initialState.available || active === null) {
    return initialState;
  }

  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const inflightKey = `${userDataDir}:${active.pr}:${active.commitSha}`;
  const existing = inFlightUpdateChecks.get(inflightKey);
  if (existing !== undefined) {
    return existing;
  }

  const task = (async (): Promise<PrPreviewState> => {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
    timer.unref?.();

    try {
      const persisted = readPersistedPrPreviewState(userDataDir);
      const previousUpdate = normalizeActivePrPreviewUpdate(active, persisted.update);
      const pullCheck = await resolvePullHeadShaWithEtag(
        userDataDir,
        active.pr,
        fetchImpl,
        controller.signal,
      );

      let nextUpdate: PrPreviewUpdateInfo | null = previousUpdate;
      const nowIso = new Date().toISOString();

      if (pullCheck.status === 'fork') {
        nextUpdate = null;
      } else if (pullCheck.status === 'ok' && pullCheck.headSha !== undefined) {
        const latestSha = pullCheck.headSha;
        if (latestSha === active.commitSha) {
          nextUpdate = null;
        } else {
          let phase: PrPreviewUpdatePhase = 'pending';
          if (
            (previousUpdate?.latestCommitSha === latestSha && previousUpdate.phase === 'ready') ||
            hasCachedManifestForPrAndSha(userDataDir, active.pr, latestSha)
          ) {
            phase = 'ready';
          } else {
            const headProbe = await probePkgPrNewHead(latestSha, fetchImpl, controller.signal);
            if (headProbe.status === 'ready') {
              phase = 'ready';
            }
          }
          nextUpdate = {
            pr: active.pr,
            currentCommitSha: active.commitSha,
            latestCommitSha: latestSha,
            latestShortSha: latestSha.slice(0, 7),
            phase,
            checkedAt: nowIso,
          };
        }
      } else {
        if (previousUpdate !== null && previousUpdate.phase === 'pending') {
          const headProbe = await probePkgPrNewHead(
            previousUpdate.latestCommitSha,
            fetchImpl,
            controller.signal,
          );
          if (headProbe.status === 'ready') {
            nextUpdate = {
              ...previousUpdate,
              phase: 'ready',
              checkedAt: nowIso,
            };
          }
        } else {
          const cursorProbe = await probePkgPrNewHead(
            String(active.pr),
            fetchImpl,
            controller.signal,
          );
          if (
            cursorProbe.status === 'ready' &&
            cursorProbe.commitSha !== null &&
            cursorProbe.commitSha !== active.commitSha
          ) {
            nextUpdate = {
              pr: active.pr,
              currentCommitSha: active.commitSha,
              latestCommitSha: cursorProbe.commitSha,
              latestShortSha: cursorProbe.commitSha.slice(0, 7),
              phase: 'ready',
              checkedAt: nowIso,
            };
          }
        }
      }

      const latestPersisted = readPersistedPrPreviewState(userDataDir);
      const currentActive = getPrPreviewRuntimeContext()?.active ?? latestPersisted.active;
      if (
        currentActive !== null &&
        currentActive.pr === active.pr &&
        currentActive.commitSha === active.commitSha &&
        !arePrPreviewUpdatesEquivalent(
          normalizeActivePrPreviewUpdate(currentActive, latestPersisted.update),
          nextUpdate,
        )
      ) {
        const nextPersisted = { ...latestPersisted };
        if (nextUpdate === null) {
          delete nextPersisted.update;
        } else {
          nextPersisted.update = nextUpdate;
        }
        writePersistedPrPreviewState(userDataDir, nextPersisted);
        const updatedState = getPrPreviewState(deps);
        emitStateChanged(updatedState, deps.onStateChanged);
        return updatedState;
      }

      return getPrPreviewState(deps);
    } finally {
      clearTimeout(timer);
    }
  })();

  inFlightUpdateChecks.set(inflightKey, task);
  try {
    return await task;
  } finally {
    if (inFlightUpdateChecks.get(inflightKey) === task) {
      inFlightUpdateChecks.delete(inflightKey);
    }
  }
}

export function stopPrPreviewUpdateMonitor(): void {
  stopActiveUpdateMonitor?.();
  stopActiveUpdateMonitor = null;
}

export function startPrPreviewUpdateMonitor(options: PrPreviewUpdateMonitorOptions = {}): () => void {
  stopPrPreviewUpdateMonitor();
  const initial = getPrPreviewState(options);
  if (!initial.available || initial.active === null) {
    return () => {};
  }

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const initialDelay = options.initialDelayMs ?? INITIAL_UPDATE_CHECK_DELAY_MS;
  const pendingInterval = options.pendingIntervalMs ?? PENDING_UPDATE_POLL_MS;
  const idleInterval = options.idleIntervalMs ?? IDLE_UPDATE_POLL_MS;

  const scheduleNext = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void (async () => {
        if (stopped) return;
        let state: PrPreviewState;
        try {
          state = await checkPrPreviewUpdate(options);
        } catch {
          state = getPrPreviewState(options);
        }
        if (stopped || !state.available || state.active === null) return;
        const nextDelay = state.update?.phase === 'pending' ? pendingInterval : idleInterval;
        scheduleNext(nextDelay);
      })();
    }, delayMs);
    timer.unref?.();
  };

  scheduleNext(initialDelay);

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  stopActiveUpdateMonitor = stop;
  return stop;
}

export async function exitPrPreview(deps: PrPreviewServiceDeps = {}): Promise<PrPreviewExitResult> {
  if (!isPreviewFeatureAvailable(deps)) {
    return { status: 'unavailable' };
  }
  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const runtime = getPrPreviewRuntimeContext();
  const persisted = readPersistedPrPreviewState(userDataDir);
  if (runtime === null && persisted.active === null) {
    return { status: 'noop' };
  }
  if (deps.shouldBlockRelaunch !== undefined && (await deps.shouldBlockRelaunch())) {
    return { status: 'cancelled' };
  }
  stopPrPreviewUpdateMonitor();
  try {
    writePersistedPrPreviewState(userDataDir, {
      schemaVersion: 1,
      active: null,
      bootFailures: 0,
      lastRollback: null,
    });
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
  (deps.triggerRelaunch ?? scheduleDesktopRelaunch)();
  return { status: 'relaunching' };
}
