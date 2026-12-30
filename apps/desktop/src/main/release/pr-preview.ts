import type { spawn } from 'node:child_process';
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
  type PrPreviewFailureResult,
  type PrPreviewManifest,
  type PrPreviewOpenWindowResult,
  type PrPreviewProgress,
  type PrPreviewStartResult,
  type PrPreviewState,
  type PrPreviewUpdateInfo,
  type PrPreviewUpdatePhase,
} from '../../shared/pr-preview';
import { log } from '../diagnostics/log';
import { scheduleDesktopRelaunch } from '../app/relaunch';
import { markQuitting } from '../window/window-registry';
import { isPrPreviewChannelEnabled } from './release-channel';
import { liveExtraPreviewShas, openExtraPrPreviewProcess } from './pr-preview-extra-window';
import { extractNpmTarballToDirectory } from './pr-preview-tgz';
import { getEffectiveHostCompat, getPrPreviewRuntimeContext } from './pr-preview-runtime';
import {
  checkBundleCompatibility,
  findLatestCompatibleCachedBundleForPrSync,
  type ManifestCompatibilityResult,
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
  quitApp?: () => void;
  spawnImpl?: typeof spawn;
}

export interface PrPreviewUpdateMonitorOptions extends PrPreviewServiceDeps {
  initialDelayMs?: number;
  pendingIntervalMs?: number;
  idleIntervalMs?: number;
}

type PullMetadataOutcome =
  | { ok: true; pull: ResolvedGitHubPull }
  | { ok: false; result: PrPreviewFailureResult };

let activeAbortController: AbortController | null = null;
let stopActiveUpdateMonitor: (() => void) | null = null;
const pullEtagCache = new Map<string, { etag: string; outcome: PullMetadataOutcome }>();
const inFlightUpdateChecks = new Map<string, Promise<PrPreviewState>>();

function githubHeaders(ifNoneMatch?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'kimi-code-desktop-pr-preview',
  };
  const token = process.env['GITHUB_TOKEN']?.trim() || process.env['GH_TOKEN']?.trim();
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  if (ifNoneMatch !== undefined) {
    headers['if-none-match'] = ifNoneMatch;
  }
  return headers;
}

function isPreviewFeatureAvailable(deps: PrPreviewServiceDeps): boolean {
  const version = deps.hostVersion ?? getPrPreviewRuntimeContext()?.hostVersion ?? app.getVersion();
  const isPackaged = deps.isPackaged ?? app.isPackaged;
  return isPrPreviewChannelEnabled(version, isPackaged);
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
      ...(runtime?.extraWindow === true ? { extraWindow: true } : {}),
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
    ...(runtime?.extraWindow === true ? { extraWindow: true } : {}),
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
  etagKey?: string,
): Promise<PullMetadataOutcome> {
  const cached = etagKey !== undefined ? pullEtagCache.get(etagKey) : undefined;
  const url = `${GITHUB_API_BASE}/repos/${PR_PREVIEW_REPO_FULL_NAME}/pulls/${pr}`;
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: githubHeaders(cached?.etag), signal });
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

  if (response.status === 304 && cached !== undefined) {
    return cached.outcome;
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

  const cacheAndReturn = (outcome: PullMetadataOutcome): PullMetadataOutcome => {
    const etag = response.headers.get('etag')?.trim();
    if (etagKey !== undefined && etag) {
      pullEtagCache.set(etagKey, { etag, outcome });
    }
    return outcome;
  };

  if (headFullName.toLowerCase() !== PR_PREVIEW_REPO_FULL_NAME.toLowerCase()) {
    return cacheAndReturn({
      ok: false,
      result: {
        status: 'error',
        code: 'fork-not-allowed',
        message: 'External fork pull requests are blocked for security',
        detail: headFullName || 'unknown fork',
      },
    });
  }

  const headSha = typeof head?.['sha'] === 'string' && /^[0-9a-f]{40}$/i.test(head['sha'])
    ? head['sha'].toLowerCase()
    : undefined;
  const branch = typeof head?.['ref'] === 'string' ? head['ref'] : undefined;
  const title = typeof data['title'] === 'string' ? data['title'] : undefined;
  const user = data['user'] as Record<string, unknown> | undefined;
  const author = typeof user?.['login'] === 'string' ? user['login'] : undefined;

  return cacheAndReturn({
    ok: true,
    pull: {
      pr,
      ...(headSha !== undefined ? { headSha } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(author !== undefined ? { author } : {}),
    },
  });
}

async function probePkgPrNewHead(
  ref: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ status: 'ready'; commitSha: string | null } | { status: 'not-found' | 'unavailable' }> {
  try {
    const res = await fetchImpl(`${PKG_PR_NEW_BASE}/${PR_PREVIEW_REPO_FULL_NAME}/${PR_PREVIEW_PACKAGE_NAME}@${ref}`, {
      method: 'HEAD',
      signal,
    });
    if (res.status === 404) return { status: 'not-found' };
    if (!res.ok) return { status: 'unavailable' };
    const rawKey = res.headers.get('x-commit-key')?.trim() ?? '';
    const prefix = `${PR_PREVIEW_REPO_FULL_NAME.toLowerCase()}:`;
    const sha = rawKey.toLowerCase().startsWith(prefix) ? rawKey.slice(prefix.length).toLowerCase() : '';
    return { status: 'ready', commitSha: /^[0-9a-f]{40}$/.test(sha) ? sha : null };
  } catch {
    return { status: 'unavailable' };
  }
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

interface PreparedPrPreviewBundle {
  bundleDir: string;
  manifest: PrPreviewManifest;
  compat: Extract<ManifestCompatibilityResult, { ok: true }>;
  pull: ResolvedGitHubPull;
  userDataDir: string;
}

type PreparePrPreviewOutcome =
  | { ok: true; prepared: PreparedPrPreviewBundle }
  | { ok: false; result: PrPreviewFailureResult };

async function preparePrPreview(
  rawInput: string,
  deps: PrPreviewServiceDeps,
): Promise<PreparePrPreviewOutcome> {
  if (!isPreviewFeatureAvailable(deps)) {
    return { ok: false, result: { status: 'unavailable' } };
  }

  const pr = parsePrNumberInput(rawInput);
  if (pr === null) {
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'invalid-pr',
        message: 'Enter a valid PR number or MoonshotAI/kimi-code pull request URL',
      },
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
      return { ok: false, result: resolved.result };
    }

    const { pull } = resolved;
    let finalBundleDir: string | null = null;

    const cachedForSha = (sha: string): string | null => {
      const dir = prPreviewBundleDir(userDataDir, sha);
      const manifest = readBundleManifestSync(dir);
      if (manifest !== null && manifest.pr === pr && checkBundleCompatibility(dir, manifest, hostCompat, platform, arch).ok) {
        return dir;
      }
      return null;
    };

    if (pull.headSha !== undefined) {
      finalBundleDir = cachedForSha(pull.headSha);
    }

    const candidateRefs = pull.headSha !== undefined ? [pull.headSha, String(pr)] : [String(pr)];
    for (const ref of candidateRefs) {
      if (finalBundleDir !== null) break;
      const isExactHead = pull.headSha !== undefined && ref === pull.headSha;
      const tarballUrl = `${PKG_PR_NEW_BASE}/${PR_PREVIEW_REPO_FULL_NAME}/${PR_PREVIEW_PACKAGE_NAME}@${ref}`;
      const download = await downloadTarballBuffer(tarballUrl, pr, fetchImpl, controller.signal, emitProgress);

      if (controller.signal.aborted) {
        return { ok: false, result: { status: 'cancelled' } };
      }

      if (!download.ok) {
        if (download.status === 404 && isExactHead) {
          const cachedForPr = findLatestCompatibleCachedBundleForPrSync(userDataDir, pr, hostCompat, platform, arch);
          if (cachedForPr !== null) {
            const probe = await probePkgPrNewHead(String(pr), fetchImpl, controller.signal);
            if (controller.signal.aborted) return { ok: false, result: { status: 'cancelled' } };
            if (probe.status === 'not-found') {
              finalBundleDir = cachedForPr;
              break;
            }
            if (probe.status === 'ready' && probe.commitSha !== null) {
              finalBundleDir = cachedForSha(probe.commitSha);
            }
          }
          continue;
        }
        const cachedForPr = findLatestCompatibleCachedBundleForPrSync(userDataDir, pr, hostCompat, platform, arch);
        if (cachedForPr !== null && (download.status === 404 || !isExactHead)) {
          finalBundleDir = cachedForPr;
          break;
        }
        if (download.status === 404) {
          return {
            ok: false,
            result: {
              status: 'error',
              code: 'artifact-not-ready',
              message: `Preview bundle for PR #${pr} is not ready yet`,
              ...(pull.headSha !== undefined ? { detail: pull.headSha.slice(0, 7) } : {}),
            },
          };
        }
        return {
          ok: false,
          result: {
            status: 'error',
            code: 'network-error',
            message: download.status !== undefined
              ? `Failed to download preview bundle (HTTP ${download.status})`
              : 'Failed to download preview bundle',
            ...(download.error !== undefined ? { detail: download.error } : {}),
          },
        };
      }

      emitProgress?.({ pr, phase: 'extracting' });
      const stageDir = `${prPreviewStagingDir(userDataDir)}/${randomUUID()}`;
      try {
        await extractNpmTarballToDirectory(download.buffer, stageDir);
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
        if (isExactHead && pull.headSha !== undefined && manifest.commitSha !== pull.headSha) {
          return {
            ok: false,
            result: {
              status: 'error',
              code: 'corrupt-bundle',
              message: `Bundle commit SHA mismatch (expected ${pull.headSha.slice(0, 7)}, got ${manifest.commitSha.slice(0, 7)})`,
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
        finalBundleDir = destDir;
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

    const finalManifest = finalBundleDir === null ? null : readBundleManifestSync(finalBundleDir);
    if (finalBundleDir === null || finalManifest === null) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: 'corrupt-bundle',
          message: 'Verified preview bundle manifest disappeared unexpectedly',
        },
      };
    }
    const finalCompat = checkBundleCompatibility(finalBundleDir, finalManifest, hostCompat, platform, arch);
    if (!finalCompat.ok) {
      return {
        ok: false,
        result: {
          status: 'error',
          code: finalCompat.code,
          message: finalCompat.message,
          ...(finalCompat.detail !== undefined ? { detail: finalCompat.detail } : {}),
        },
      };
    }

    return {
      ok: true,
      prepared: {
        bundleDir: finalBundleDir,
        manifest: finalManifest,
        compat: finalCompat,
        pull,
        userDataDir,
      },
    };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, result: { status: 'cancelled' } };
    }
    log.error('[kimi-desktop] failed to prepare PR preview bundle', error);
    return {
      ok: false,
      result: {
        status: 'error',
        code: 'network-error',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  } finally {
    clearTimeout(timeout);
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}

function buildActivePrPreviewInfo(
  manifest: PrPreviewManifest,
  pull: ResolvedGitHubPull,
  compat: Extract<ManifestCompatibilityResult, { ok: true }>,
): PrPreviewActiveInfo {
  return {
    pr: manifest.pr,
    commitSha: manifest.commitSha,
    shortSha: manifest.commitSha.slice(0, 7),
    branch: pull.branch ?? manifest.branch,
    ...((pull.title ?? manifest.title) !== undefined ? { title: pull.title ?? manifest.title } : {}),
    ...(pull.author !== undefined ? { author: pull.author } : {}),
    builtAt: manifest.builtAt,
    activatedAt: new Date().toISOString(),
    nativeIncluded: compat.nativeIncluded,
    nativeFallback: compat.nativeFallback,
  };
}

export async function startPrPreview(
  rawInput: string,
  deps: PrPreviewServiceDeps = {},
): Promise<PrPreviewStartResult> {
  if (getPrPreviewRuntimeContext()?.extraWindow === true) return { status: 'unavailable' };
  const outcome = await preparePrPreview(rawInput, deps);
  if (!outcome.ok) return outcome.result;
  const { manifest, pull, compat, userDataDir } = outcome.prepared;
  try {
    const isOutdated = pull.headSha !== undefined && manifest.commitSha !== pull.headSha;
    const initialUpdate: PrPreviewUpdateInfo | null = isOutdated
      ? { latestCommitSha: pull.headSha!, latestShortSha: pull.headSha!.slice(0, 7), phase: 'pending' }
      : null;

    const runtimeActive = getPrPreviewRuntimeContext()?.active;
    if (isOutdated && runtimeActive?.pr === manifest.pr && runtimeActive.commitSha === manifest.commitSha) {
      const persisted = readPersistedPrPreviewState(userDataDir);
      writePersistedPrPreviewState(userDataDir, { ...persisted, update: initialUpdate });
      deps.onStateChanged?.(getPrPreviewState(deps));
      return {
        status: 'error',
        code: 'artifact-not-ready',
        message: `Preview bundle for PR #${manifest.pr} is not ready yet`,
        detail: pull.headSha!.slice(0, 7),
      };
    }

    if (deps.shouldBlockRelaunch !== undefined && (await deps.shouldBlockRelaunch())) {
      return { status: 'cancelled' };
    }

    const activeInfo = buildActivePrPreviewInfo(manifest, pull, compat);
    writePersistedPrPreviewState(userDataDir, {
      schemaVersion: 1,
      active: activeInfo,
      bootFailures: 0,
      lastRollback: null,
      ...(initialUpdate !== null ? { update: initialUpdate } : {}),
    });

    pruneCachedBundlesSync(userDataDir, new Set([activeInfo.commitSha, ...liveExtraPreviewShas()]));
    deps.onStateChanged?.(getPrPreviewState(deps));
    deps.onProgress?.({ pr: activeInfo.pr, phase: 'ready' });
    (deps.triggerRelaunch ?? scheduleDesktopRelaunch)();
    return { status: 'relaunching', info: activeInfo };
  } catch (error) {
    log.error('[kimi-desktop] failed to start PR preview', error);
    return {
      status: 'error',
      code: 'network-error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function openPrPreviewWindow(
  rawInput: string,
  deps: PrPreviewServiceDeps = {},
): Promise<PrPreviewOpenWindowResult> {
  const outcome = await preparePrPreview(rawInput, deps);
  if (!outcome.ok) return outcome.result;
  const { bundleDir, manifest, compat, pull, userDataDir } = outcome.prepared;
  const activeInfo = buildActivePrPreviewInfo(manifest, pull, compat);
  const result = openExtraPrPreviewProcess(
    { bundleDir, active: activeInfo },
    { userDataDir, isPackaged: deps.isPackaged, spawnImpl: deps.spawnImpl },
  );
  if (result.status === 'opened') {
    pruneCachedBundlesSync(userDataDir, new Set([activeInfo.commitSha, ...liveExtraPreviewShas()]));
  }
  return result;
}
export async function checkPrPreviewUpdate(deps: PrPreviewServiceDeps = {}): Promise<PrPreviewState> {
  if (getPrPreviewRuntimeContext()?.extraWindow === true) return getPrPreviewState(deps);
  const initial = getPrPreviewState(deps);
  const active = initial.active;
  if (!initial.available || active === null) return initial;

  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const inflightKey = `${userDataDir}:${active.pr}:${active.commitSha}`;
  const existing = inFlightUpdateChecks.get(inflightKey);
  if (existing !== undefined) return existing;

  const task = (async (): Promise<PrPreviewState> => {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
    timer.unref?.();

    try {
      const persisted = readPersistedPrPreviewState(userDataDir);
      const previous = normalizeActivePrPreviewUpdate(active, persisted.update);
      const resolved = await resolvePullRequestMetadata(active.pr, fetchImpl, controller.signal, `${userDataDir}:${active.pr}`);
      let next: PrPreviewUpdateInfo | null = previous;

      if (!resolved.ok) {
        if (resolved.result.status === 'error' && resolved.result.code === 'fork-not-allowed') {
          next = null;
        } else if (previous?.phase === 'pending') {
          if ((await probePkgPrNewHead(previous.latestCommitSha, fetchImpl, controller.signal)).status === 'ready') {
            next = { ...previous, phase: 'ready' };
          }
        }
      } else if (resolved.pull.headSha !== undefined) {
        const latestSha = resolved.pull.headSha;
        if (latestSha === active.commitSha) {
          next = null;
        } else {
          const cached = readBundleManifestSync(prPreviewBundleDir(userDataDir, latestSha));
          let phase: PrPreviewUpdatePhase =
            (previous?.latestCommitSha === latestSha && previous.phase === 'ready') ||
            (cached !== null && cached.pr === active.pr)
              ? 'ready'
              : 'pending';
          if (phase === 'pending' && (await probePkgPrNewHead(latestSha, fetchImpl, controller.signal)).status === 'ready') {
            phase = 'ready';
          }
          next = { latestCommitSha: latestSha, latestShortSha: latestSha.slice(0, 7), phase };
        }
      } else if (previous?.phase === 'pending') {
        if ((await probePkgPrNewHead(previous.latestCommitSha, fetchImpl, controller.signal)).status === 'ready') {
          next = { ...previous, phase: 'ready' };
        }
      } else {
        const cursor = await probePkgPrNewHead(String(active.pr), fetchImpl, controller.signal);
        if (cursor.status === 'ready' && cursor.commitSha !== null && cursor.commitSha !== active.commitSha) {
          next = { latestCommitSha: cursor.commitSha, latestShortSha: cursor.commitSha.slice(0, 7), phase: 'ready' };
        }
      }

      const latestPersisted = readPersistedPrPreviewState(userDataDir);
      const currentActive = getPrPreviewRuntimeContext()?.active ?? latestPersisted.active;
      const currentUpdate = normalizeActivePrPreviewUpdate(currentActive, latestPersisted.update);
      if (
        currentActive?.pr === active.pr &&
        currentActive.commitSha === active.commitSha &&
        (currentUpdate?.latestCommitSha !== next?.latestCommitSha || currentUpdate?.phase !== next?.phase)
      ) {
        const updatedPersisted = { ...latestPersisted };
        if (next === null) delete updatedPersisted.update;
        else updatedPersisted.update = next;
        writePersistedPrPreviewState(userDataDir, updatedPersisted);
        const updatedState = getPrPreviewState(deps);
        deps.onStateChanged?.(updatedState);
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
    if (inFlightUpdateChecks.get(inflightKey) === task) inFlightUpdateChecks.delete(inflightKey);
  }
}

export function stopPrPreviewUpdateMonitor(): void {
  stopActiveUpdateMonitor?.();
  stopActiveUpdateMonitor = null;
}

export function startPrPreviewUpdateMonitor(options: PrPreviewUpdateMonitorOptions = {}): () => void {
  if (getPrPreviewRuntimeContext()?.extraWindow === true) return () => {};
  stopPrPreviewUpdateMonitor();
  const initial = getPrPreviewState(options);
  if (!initial.available || initial.active === null) return () => {};

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void checkPrPreviewUpdate(options)
        .catch(() => getPrPreviewState(options))
        .then((state) => {
          if (stopped || !state.available || state.active === null) return;
          schedule(
            state.update?.phase === 'pending'
              ? (options.pendingIntervalMs ?? PENDING_UPDATE_POLL_MS)
              : (options.idleIntervalMs ?? IDLE_UPDATE_POLL_MS),
          );
        });
    }, delayMs);
    timer.unref?.();
  };

  schedule(options.initialDelayMs ?? INITIAL_UPDATE_CHECK_DELAY_MS);
  const stop = (): void => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
  stopActiveUpdateMonitor = stop;
  return stop;
}

export async function exitPrPreview(deps: PrPreviewServiceDeps = {}): Promise<PrPreviewExitResult> {
  if (!isPreviewFeatureAvailable(deps)) {
    return { status: 'unavailable' };
  }
  if (getPrPreviewRuntimeContext()?.extraWindow === true) {
    stopPrPreviewUpdateMonitor();
    (deps.quitApp ?? (() => {
      markQuitting();
      app.quit();
    }))();
    return { status: 'relaunching' };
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
