import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { app } from 'electron';
import {
  parsePrNumberInput,
  PR_PREVIEW_PACKAGE_NAME,
  PR_PREVIEW_REPO_FULL_NAME,
  type HostCompatFingerprint,
  type PrPreviewActiveInfo,
  type PrPreviewExitResult,
  type PrPreviewProgress,
  type PrPreviewStartResult,
  type PrPreviewState,
} from '../../shared/pr-preview';
import { log } from '../diagnostics/log';
import { runBeforeRestart, scheduleDesktopRelaunch } from '../app/relaunch';
import { isCanaryChannelEnabled } from './release-channel';
import type { RestartDecision } from './updater';
import { extractNpmTarballToDirectory } from './pr-preview-tgz';
import { getEffectiveHostCompat, getPrPreviewRuntimeContext } from './pr-preview-runtime';
import {
  checkBundleCompatibility,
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
  confirmRestart?: () => Promise<RestartDecision>;
  prepareSessionContinue?: (sessionIds: readonly string[]) => void;
  beforeRestart?: () => Promise<void>;
  triggerRelaunch?: () => void;
}

let activeAbortController: AbortController | null = null;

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
    };
  }
  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const persisted = readPersistedPrPreviewState(userDataDir);
  return {
    available: true,
    hostVersion,
    active: runtime?.active ?? persisted.active,
    lastRollback: persisted.lastRollback,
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

async function confirmPrPreviewRelaunch(deps: PrPreviewServiceDeps): Promise<RestartDecision> {
  if (deps.confirmRestart === undefined) return { proceed: true, continueSessionIds: [] };
  try {
    return await deps.confirmRestart();
  } catch (error) {
    log.warn(
      `[kimi-desktop] PR preview restart confirmation skipped: check failed (${error instanceof Error ? error.message : String(error)})`,
    );
    return { proceed: true, continueSessionIds: [] };
  }
}

async function finalizePrPreviewRelaunch(
  deps: PrPreviewServiceDeps,
  continueSessionIds: readonly string[],
): Promise<void> {
  try {
    deps.prepareSessionContinue?.(continueSessionIds);
  } catch (error) {
    log.warn(
      `[kimi-desktop] sessions will not continue after the PR preview restart (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  await runBeforeRestart(deps.beforeRestart, 'PR preview pre-restart');
  (deps.triggerRelaunch ?? scheduleDesktopRelaunch)();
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
      const cachedDir = prPreviewBundleDir(userDataDir, pull.headSha);
      const cachedManifest = readBundleManifestSync(cachedDir);
      if (cachedManifest !== null && cachedManifest.pr === pr) {
        const cachedCompat = checkBundleCompatibility(cachedDir, cachedManifest, hostCompat, platform, arch);
        if (cachedCompat.ok) {
          finalBundleDir = cachedDir;
        }
      }
    }

    if (finalBundleDir === null) {
      const ref = pull.headSha ?? String(pr);
      const tarballUrl = `${PKG_PR_NEW_BASE}/${PR_PREVIEW_REPO_FULL_NAME}/${PR_PREVIEW_PACKAGE_NAME}@${ref}`;
      const download = await downloadTarballBuffer(tarballUrl, pr, fetchImpl, controller.signal, emitProgress);

      if (controller.signal.aborted) {
        return { status: 'cancelled' };
      }

      if (!download.ok) {
        if (download.status === 404) {
          return {
            status: 'error',
            code: 'artifact-not-ready',
            message: `Preview bundle for PR #${pr} is not ready yet`,
            ...(pull.headSha !== undefined ? { detail: pull.headSha.slice(0, 7) } : {}),
          };
        }
        return {
          status: 'error',
          code: 'network-error',
          message: download.status !== undefined
            ? `Failed to download preview bundle (HTTP ${download.status})`
            : 'Failed to download preview bundle',
          ...(download.error !== undefined ? { detail: download.error } : {}),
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
            status: 'error',
            code: 'corrupt-bundle',
            message: 'Downloaded preview package does not contain a valid manifest.json',
          };
        }
        if (manifest.pr !== pr) {
          return {
            status: 'error',
            code: 'corrupt-bundle',
            message: `Bundle PR mismatch (expected #${pr}, got #${manifest.pr})`,
          };
        }
        if (pull.headSha !== undefined && manifest.commitSha !== pull.headSha) {
          return {
            status: 'error',
            code: 'corrupt-bundle',
            message: `Bundle commit SHA mismatch (expected ${pull.headSha.slice(0, 7)}, got ${manifest.commitSha.slice(0, 7)})`,
          };
        }
        const compat = checkBundleCompatibility(stageDir, manifest, hostCompat, platform, arch);
        if (!compat.ok) {
          return {
            status: 'error',
            code: compat.code,
            message: compat.message,
            ...(compat.detail !== undefined ? { detail: compat.detail } : {}),
          };
        }

        await mkdir(prPreviewBundlesDir(userDataDir), { recursive: true });
        const destDir = prPreviewBundleDir(userDataDir, manifest.commitSha);
        await rm(destDir, { recursive: true, force: true });
        await rename(stageDir, destDir);
        finalBundleDir = destDir;
      } catch (error) {
        return {
          status: 'error',
          code: 'corrupt-bundle',
          message: 'Failed to unpack PR preview bundle',
          detail: error instanceof Error ? error.message : String(error),
        };
      } finally {
        await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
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

    const decision = await confirmPrPreviewRelaunch(deps);
    if (!decision.proceed) {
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
    });

    pruneCachedBundlesSync(userDataDir, new Set([activeInfo.commitSha]));
    emitProgress?.({ pr, phase: 'ready' });
    await finalizePrPreviewRelaunch(deps, decision.continueSessionIds);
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
  const decision = await confirmPrPreviewRelaunch(deps);
  if (!decision.proceed) {
    return { status: 'cancelled' };
  }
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
  await finalizePrPreviewRelaunch(deps, decision.continueSessionIds);
  return { status: 'relaunching' };
}
