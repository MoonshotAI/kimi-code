export const PR_PREVIEW_REPO_FULL_NAME = 'MoonshotAI/kimi-code';
export const PR_PREVIEW_PACKAGE_NAME = '@moonshot-ai/kimi-code-desktop-preview';

export interface HostCompatFingerprint {
  desktopVersion: string;
  electronVersion: string;
  electronMajor: number;
  nodePtyVersion: string;
  nativeSourceHash: string;
  windowsBashLockHash: string;
}

export interface PrPreviewManifest {
  schemaVersion: 1;
  repo: string;
  headRepo: string;
  pr: number;
  commitSha: string;
  branch: string;
  title?: string;
  builtAt: string;
  desktopVersion: string;
  electronVersion: string;
  electronMajor: number;
  nodePtyVersion: string;
  nativeSourceHash: string;
  nativePlatforms: string[];
  windowsBashLockHash: string;
}

export interface PrPreviewActiveInfo {
  pr: number;
  commitSha: string;
  shortSha: string;
  branch: string;
  title?: string;
  author?: string;
  builtAt: string;
  activatedAt: string;
  nativeIncluded: boolean;
  nativeFallback: boolean;
}

export type PrPreviewRollbackReason =
  | 'crash-loop'
  | 'boot-error'
  | 'incompatible-host'
  | 'missing-bundle'
  | 'disabled-by-flag';

export interface PrPreviewRollbackNotice {
  pr: number;
  commitSha: string;
  shortSha: string;
  branch: string;
  title?: string;
  reason: PrPreviewRollbackReason;
  detail?: string;
  rolledBackAt: string;
}

export type PrPreviewUpdatePhase = 'pending' | 'ready';

export interface PrPreviewUpdateInfo {
  latestCommitSha: string;
  latestShortSha: string;
  phase: PrPreviewUpdatePhase;
}

export interface PrPreviewState {
  available: boolean;
  hostVersion: string;
  active: PrPreviewActiveInfo | null;
  lastRollback: PrPreviewRollbackNotice | null;
  update?: PrPreviewUpdateInfo | null;
  extraWindow?: boolean;
}

export type PrPreviewProgressPhase = 'resolving' | 'downloading' | 'extracting' | 'verifying' | 'ready';

export interface PrPreviewProgress {
  pr: number;
  phase: PrPreviewProgressPhase;
  downloadedBytes?: number;
  totalBytes?: number;
}

export type PrPreviewStartFailureCode =
  | 'invalid-pr'
  | 'not-found'
  | 'fork-not-allowed'
  | 'artifact-not-ready'
  | 'incompatible-abi'
  | 'corrupt-bundle'
  | 'network-error'
  | 'cancelled'
  | 'unavailable';

export type PrPreviewFailureResult =
  | { status: 'cancelled' }
  | { status: 'unavailable' }
  | { status: 'error'; code: PrPreviewStartFailureCode; message: string; detail?: string };

export type PrPreviewStartResult =
  | { status: 'relaunching'; info: PrPreviewActiveInfo }
  | PrPreviewFailureResult;

export type PrPreviewOpenWindowResult =
  | { status: 'opened'; info: PrPreviewActiveInfo }
  | PrPreviewFailureResult;

export type PrPreviewExitResult = {
  status: 'relaunching' | 'noop' | 'cancelled' | 'unavailable' | 'error';
  error?: string;
};

export interface PrPreviewBridge {
  getPrPreviewState: () => Promise<PrPreviewState>;
  checkPrPreviewUpdate?: () => Promise<PrPreviewState>;
  startPrPreview: (input: string) => Promise<PrPreviewStartResult>;
  openPrPreviewWindow: (input: string) => Promise<PrPreviewOpenWindowResult>;
  cancelPrPreviewDownload: () => Promise<void>;
  exitPrPreview: () => Promise<PrPreviewExitResult>;
  dismissPrPreviewRollback: () => Promise<void>;
  onPrPreviewProgress: (cb: (progress: PrPreviewProgress) => void) => () => void;
  onPrPreviewState?: (cb: (state: PrPreviewState) => void) => () => void;
}

const ROLLBACK_REASONS = new Set<string>(['crash-loop', 'boot-error', 'incompatible-host', 'missing-bundle', 'disabled-by-flag']);
const PROGRESS_PHASES = new Set<string>(['resolving', 'downloading', 'extracting', 'verifying', 'ready']);
const UPDATE_PHASES = new Set<string>(['pending', 'ready']);
const START_FAILURE_CODES = new Set<string>(['invalid-pr', 'not-found', 'fork-not-allowed', 'artifact-not-ready', 'incompatible-abi', 'corrupt-bundle', 'network-error', 'cancelled', 'unavailable']);
const EXIT_STATUSES = new Set<string>(['relaunching', 'noop', 'cancelled', 'unavailable', 'error']);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isNonNegNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === 'string';
const isCommitSha = (v: unknown): v is string => isStr(v) && /^[0-9a-f]{40}$/i.test(v);

export function parsePrNumberInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const direct = /^(?:pr\s*)?#?(\d+)$/i.exec(trimmed);
  if (direct !== null) {
    const parsed = Number(direct[1]);
    return isPosInt(parsed) ? parsed : null;
  }
  try {
    const url = new URL(trimmed);
    if (url.hostname.toLowerCase() !== 'github.com') return null;
    const match = /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/i.exec(url.pathname);
    if (match === null || match[1]!.toLowerCase() !== PR_PREVIEW_REPO_FULL_NAME.toLowerCase()) return null;
    const parsed = Number(match[2]);
    return isPosInt(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function asPrPreviewManifest(v: unknown): PrPreviewManifest | null {
  if (!isRecord(v)) return null;
  if (
    v['schemaVersion'] !== 1 || !isStr(v['repo']) || !isStr(v['headRepo']) || !isPosInt(v['pr']) ||
    !isCommitSha(v['commitSha']) || !isStr(v['branch']) || v['branch'].trim() === '' ||
    !isStr(v['builtAt']) || !isStr(v['desktopVersion']) || !isStr(v['electronVersion']) || !isPosInt(v['electronMajor']) ||
    !isStr(v['nodePtyVersion']) || !isStr(v['nativeSourceHash']) || !Array.isArray(v['nativePlatforms']) ||
    !v['nativePlatforms'].every(isStr) || !isStr(v['windowsBashLockHash'])
  ) return null;
  return {
    schemaVersion: 1,
    repo: v['repo'],
    headRepo: v['headRepo'],
    pr: v['pr'],
    commitSha: v['commitSha'].toLowerCase(),
    branch: v['branch'],
    ...(isStr(v['title']) && v['title'].trim() !== '' ? { title: v['title'] } : {}),
    builtAt: v['builtAt'],
    desktopVersion: v['desktopVersion'],
    electronVersion: v['electronVersion'],
    electronMajor: v['electronMajor'],
    nodePtyVersion: v['nodePtyVersion'],
    nativeSourceHash: v['nativeSourceHash'],
    nativePlatforms: [...v['nativePlatforms']],
    windowsBashLockHash: v['windowsBashLockHash'],
  };
}

function parsePrIdentityFields(
  v: Record<string, unknown>,
): { pr: number; commitSha: string; shortSha: string; branch: string; title?: string } | null {
  if (!isPosInt(v['pr']) || !isCommitSha(v['commitSha']) || !isStr(v['shortSha']) || !isStr(v['branch'])) {
    return null;
  }
  return {
    pr: v['pr'],
    commitSha: v['commitSha'].toLowerCase(),
    shortSha: v['shortSha'],
    branch: v['branch'],
    ...(isStr(v['title']) ? { title: v['title'] } : {}),
  };
}

export function asPrPreviewActiveInfo(v: unknown): PrPreviewActiveInfo | null {
  if (!isRecord(v) || !isStr(v['builtAt']) || !isStr(v['activatedAt']) || typeof v['nativeIncluded'] !== 'boolean' || typeof v['nativeFallback'] !== 'boolean') return null;
  const base = parsePrIdentityFields(v);
  if (base === null) return null;
  return {
    ...base,
    ...(isStr(v['author']) ? { author: v['author'] } : {}),
    builtAt: v['builtAt'],
    activatedAt: v['activatedAt'],
    nativeIncluded: v['nativeIncluded'],
    nativeFallback: v['nativeFallback'],
  };
}

export function asPrPreviewRollbackNotice(v: unknown): PrPreviewRollbackNotice | null {
  if (!isRecord(v) || !isStr(v['reason']) || !ROLLBACK_REASONS.has(v['reason']) || !isStr(v['rolledBackAt'])) return null;
  const base = parsePrIdentityFields(v);
  if (base === null) return null;
  return {
    ...base,
    reason: v['reason'] as PrPreviewRollbackReason,
    ...(isStr(v['detail']) ? { detail: v['detail'] } : {}),
    rolledBackAt: v['rolledBackAt'],
  };
}

export function asPrPreviewUpdateInfo(v: unknown): PrPreviewUpdateInfo | null {
  if (!isRecord(v) || !isCommitSha(v['latestCommitSha']) || !isStr(v['latestShortSha']) || !isStr(v['phase']) || !UPDATE_PHASES.has(v['phase'])) {
    return null;
  }
  return {
    latestCommitSha: v['latestCommitSha'].toLowerCase(),
    latestShortSha: v['latestShortSha'],
    phase: v['phase'] as PrPreviewUpdatePhase,
  };
}

export function normalizeActivePrPreviewUpdate(
  active: PrPreviewActiveInfo | null,
  update: PrPreviewUpdateInfo | null | undefined,
): PrPreviewUpdateInfo | null {
  if (active === null || update === null || update === undefined) return null;
  return update.latestCommitSha === active.commitSha ? null : update;
}

export function asPrPreviewState(v: unknown): PrPreviewState | null {
  if (!isRecord(v) || typeof v['available'] !== 'boolean' || !isStr(v['hostVersion'])) return null;
  const active = v['active'] === null ? null : asPrPreviewActiveInfo(v['active']);
  if (v['active'] !== null && active === null) return null;
  const lastRollback = v['lastRollback'] === null ? null : asPrPreviewRollbackNotice(v['lastRollback']);
  if (v['lastRollback'] !== null && lastRollback === null) return null;
  const rawUpdate = v['update'];
  const parsedUpdate = rawUpdate === undefined || rawUpdate === null ? null : asPrPreviewUpdateInfo(rawUpdate);
  if (rawUpdate !== undefined && rawUpdate !== null && parsedUpdate === null) return null;
  return {
    available: v['available'],
    hostVersion: v['hostVersion'],
    active,
    lastRollback,
    update: normalizeActivePrPreviewUpdate(active, parsedUpdate),
    ...(v['extraWindow'] === true ? { extraWindow: true } : {}),
  };
}

export function asPrPreviewProgress(v: unknown): PrPreviewProgress | null {
  if (!isRecord(v) || !isPosInt(v['pr']) || !isStr(v['phase']) || !PROGRESS_PHASES.has(v['phase'])) return null;
  return {
    pr: v['pr'],
    phase: v['phase'] as PrPreviewProgressPhase,
    ...(isNonNegNum(v['downloadedBytes']) ? { downloadedBytes: v['downloadedBytes'] } : {}),
    ...(isNonNegNum(v['totalBytes']) ? { totalBytes: v['totalBytes'] } : {}),
  };
}

function asPrPreviewFailureResult(v: unknown): PrPreviewFailureResult | null {
  if (!isRecord(v)) return null;
  if (v['status'] === 'cancelled' || v['status'] === 'unavailable') return { status: v['status'] };
  if (v['status'] === 'error' && isStr(v['code']) && START_FAILURE_CODES.has(v['code']) && isStr(v['message'])) {
    return { status: 'error', code: v['code'] as PrPreviewStartFailureCode, message: v['message'], ...(isStr(v['detail']) ? { detail: v['detail'] } : {}) };
  }
  return null;
}

export function asPrPreviewStartResult(v: unknown): PrPreviewStartResult | null {
  if (!isRecord(v)) return null;
  if (v['status'] === 'relaunching') {
    const info = asPrPreviewActiveInfo(v['info']);
    return info === null ? null : { status: 'relaunching', info };
  }
  return asPrPreviewFailureResult(v);
}

export function asPrPreviewOpenWindowResult(v: unknown): PrPreviewOpenWindowResult | null {
  if (!isRecord(v)) return null;
  if (v['status'] === 'opened') {
    const info = asPrPreviewActiveInfo(v['info']);
    return info === null ? null : { status: 'opened', info };
  }
  return asPrPreviewFailureResult(v);
}

export function asPrPreviewExitResult(v: unknown): PrPreviewExitResult | null {
  if (!isRecord(v) || !isStr(v['status']) || !EXIT_STATUSES.has(v['status'])) return null;
  return { status: v['status'] as PrPreviewExitResult['status'], ...(isStr(v['error']) ? { error: v['error'] } : {}) };
}
