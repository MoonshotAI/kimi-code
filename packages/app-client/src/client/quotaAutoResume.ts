import { isDaemonApiError, type ManagedQuotaResult, type QuotaEntry } from '@moonshot-ai/app-core/api';
import type { ConversationError } from '@moonshot-ai/app-core/conversation';
import { STORAGE_KEYS, quotaUsageRows, safeGetJson, safeGetString, safeRemove, safeSetJson } from '@moonshot-ai/app-core/lib';
import { newPromptId, stablePromptId } from './promptId';

export const QUOTA_AUTO_RESUME_MAX_WAIT_MS = 24 * 60 * 60 * 1000;
export const QUOTA_AUTO_RESUME_GRACE_MS = 30 * 60 * 1000;
export const QUOTA_AUTO_RESUME_TICK_MS = 60 * 1000;
export const QUOTA_AUTO_RESUME_MIN_JITTER_MS = 5_000;
export const QUOTA_AUTO_RESUME_JITTER_SPAN_MS = 10_000;
export const QUOTA_AUTO_RESUME_MAX_POLL_MS = 15 * 60 * 1000;
export const QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS = 60 * 60 * 1000;
export const QUOTA_AUTO_RESUME_RETRY_DELAYS_MS = [30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000] as const;
export const QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS = [60 * 1000, 5 * 60 * 1000, QUOTA_AUTO_RESUME_MAX_POLL_MS] as const;

const SAME_WINDOW_TOLERANCE_MS = 60 * 1000;
const SCHEDULER_LOCK_NAME = 'kimi-web.quota-auto-resume.fire';
const PROMPT_ID_CONFLICT_CODE = 40927;
const MAX_CANCEL_ENTRIES = 64;
const MAX_TURN_CANCEL_SNAPSHOTS = 128;
const MAX_OBSERVED_TURNS_PER_SESSION = 8;
const CANCEL_EXPLICIT_TURNS_MARKER = '|c:';
const CANCEL_SESSION_KEY_PREFIX = `${STORAGE_KEYS.quotaAutoResumeCancel}.s.`;
const OBSERVED_SESSION_KEY_PREFIX = `${STORAGE_KEYS.quotaAutoResumeCancel}.t.`;
const CANCEL_EVICT_STORAGE_KEY = `${STORAGE_KEYS.quotaAutoResumeCancel}.evict`;
const OBSERVED_EVICT_STORAGE_KEY = `${STORAGE_KEYS.quotaAutoResumeCancel}.evict-t`;
const MANAGED_QUOTA_MESSAGE_PATTERN = /usage limit|quota|5-hour|7-day|weekly|monthly|billing cycle/i;

let cancelWriteSeq = 0;

export interface QuotaAutoResumeHost {
  enabled: () => boolean;
  isManagedKimiSession: (sessionId: string) => boolean | Promise<boolean>;
  getUsage: (sessionId: string) => Promise<ManagedQuotaResult>;
  checkSessionReady: (sessionId: string, failedTurnId: string, promptId: string) => Promise<boolean>;
  confirmSessionResumed?: (sessionId: string, failedTurnId: string, promptId: string) => Promise<boolean>;
  submitResume: (
    sessionId: string,
    input: { turnId: string; resetAt: string | null; promptId: string },
    options?: { isCancelled?: () => boolean; recheckReady?: () => Promise<boolean>; onBeforeSubmit?: () => void },
  ) => Promise<boolean>;
  onGiveUp?: (sessionId: string, error: unknown) => void;
  captureIdentity?: (sessionId: string, failedTurnId: string) => Promise<string | undefined>;
  validateRestoredIdentity?: (
    sessionId: string,
    failedTurnId: string,
    identity: string | undefined,
  ) => boolean | Promise<boolean>;
  onAdmissionSettled?: (sessionId: string, failedTurnId: string, admitted: boolean) => void;
  onAdmissionChecking?: (sessionId: string, failedTurnId: string, checking: boolean) => void;
  cleanupResume?: (
    sessionId: string,
    input: { turnId: string; resetAt: string | null; promptId: string },
    options?: { mayBeInFlight?: boolean },
  ) => Promise<boolean>;
  withLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  now?: () => number;
  random?: () => number;
}

export interface QuotaAutoResumePendingRecord {
  readonly sessionId: string;
  readonly failedTurnId: string;
  readonly resetAt: string | null;
  readonly updatedAt: number;
  readonly failedAt?: number;
  readonly identity?: string;
  readonly promptId?: string;
  readonly recoveredAt?: string;
  readonly consumedAt?: string;
  readonly dispatchedAt?: string;
}

interface CancelSnapshot {
  readonly capturedAt: number;
  readonly globalToken: string | null;
  readonly evictToken: string | null;
  readonly observedEvictToken: string | null;
  readonly sessionToken: string | null;
  readonly sessionCancelledTurns: readonly string[];
  readonly sessionFenceGen: string | null;
  readonly sessionSeenTurns: readonly string[];
  readonly turnOrdinal: number | undefined;
  readonly localGlobalSeq: number;
  readonly localSessionSeq: number;
}

interface ObservedTurnEntry {
  readonly turnId: string;
  readonly ordinal: number | undefined;
}

interface RunningTurnObservation {
  readonly sessionId: string;
  readonly turnId: string;
  turnOrdinal: number | undefined;
  readonly baseSnapshot: CancelSnapshot;
  snapshot: CancelSnapshot;
  fenceReady: Promise<void> | undefined;
  cleared: boolean;
}

interface ParsedExplicitCancelRecord {
  readonly explicitToken: string | null;
  readonly updatedAt: number;
  readonly seq: number;
  readonly cancelledTurns: readonly string[];
}

interface ParsedObservedSessionRecord {
  readonly fenceGen: string | null;
  readonly createdEvictToken: string | null;
  readonly updatedAt: number;
  readonly seq: number;
  readonly maxOrdinal: number | undefined;
  readonly seenTurns: readonly ObservedTurnEntry[];
}

interface LocalObservedTurns {
  readonly globalToken: string | null;
  readonly explicitToken: string | null;
  readonly evictToken: string | null;
  readonly observedEvictToken: string | null;
  readonly maxOrdinal: number | undefined;
  readonly seenTurns: readonly ObservedTurnEntry[];
}

interface StoredCancelSessionEntry {
  readonly key: string;
  readonly sessionId: string;
  readonly at: number;
  readonly seq: number;
  readonly raw: string;
}

interface PendingResume {
  readonly sessionId: string;
  readonly failedTurnId: string;
  promptId: string;
  readonly failedAt: number;
  identity: string | undefined;
  resetAt: string | null;
  resetAtMs: number | null;
  recoveredAtMs: number | undefined;
  dispatchedAtMs: number | undefined;
  consumedAtMs: number | undefined;
  dueAtMs: number | null;
  pollDueAtMs: number | null;
  pollAttempt: number;
  retryAttempt: number;
  refreshing: boolean;
  cleaningUp: boolean;
  cancelled: boolean;
  readonly restored: boolean;
  fromStoredDispatch: boolean;
  hasStoredReservation: boolean;
  consumptionSettled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface ManagedQuotaErrorLike {
  readonly name?: string;
  readonly code?: string;
  readonly message?: string;
  readonly status_code?: number;
  readonly statusCode?: number;
}

export function isManagedQuotaError(error: ManagedQuotaErrorLike | null | undefined): boolean {
  if (error === undefined || error === null) return false;
  if (error.name === 'APIProviderQuotaExhaustedError' || error.code === 'quota_exhausted') return true;
  const status = error.status_code ?? error.statusCode;
  return status === 403 && error.message !== undefined && MANAGED_QUOTA_MESSAGE_PATTERN.test(error.message);
}

function knownWindows(usage: ManagedQuotaResult): readonly QuotaEntry[] | null {
  if (usage.kind !== 'ok') return null;
  return quotaUsageRows(usage.quota).map((row) => row.entry);
}

function parseResetMs(resetAt: string | undefined): number | null {
  if (resetAt === undefined) return null;
  const ms = Date.parse(resetAt);
  return Number.isFinite(ms) ? ms : null;
}

function isPromptIdConflict(error: unknown): boolean {
  return isDaemonApiError(error) && error.code === PROMPT_ID_CONFLICT_CODE;
}

export class QuotaAutoResumeTerminalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaAutoResumeTerminalError';
  }
}

class QuotaAutoResumeUnsentDispatchError extends Error {}

class QuotaAutoResumeLockUnavailableError extends Error {}

export function supportsQuotaAutoResumeLock(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
}

async function withSchedulerLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (typeof locks?.request !== 'function') {
    throw new QuotaAutoResumeLockUnavailableError('Web Locks API is unavailable');
  }
  return locks.request(SCHEDULER_LOCK_NAME, { mode: 'exclusive' }, () => fn());
}

export function createQuotaAutoResume(host: QuotaAutoResumeHost) {
  const now = host.now ?? Date.now;
  const random = host.random ?? Math.random;
  const withLock = host.withLock ?? withSchedulerLock;
  const hasLock = (): boolean => host.withLock !== undefined || supportsQuotaAutoResumeLock();
  const isEnabled = (): boolean => host.enabled() && hasLock();
  let pending: PendingResume | undefined;
  let running: PendingResume | undefined;
  const unverifiedConsumptions = new Set<PendingResume>();
  let unsettledDispatch: PendingResume | undefined;
  const checkingSessions = new Map<string, { readonly token: number; readonly failedTurnId: string; readonly promptId: string }>();
  const runningTurnCancelSnaps = new Map<string, RunningTurnObservation>();
  const localObservedTurns = new Map<string, LocalObservedTurns>();
  const localSessionCancelSeq = new Map<string, number>();
  const localSessionCancelAt = new Map<string, number>();
  let localGlobalCancelSeq = 0;
  let localGlobalCancelAt: number | undefined;
  let restoringDispatched = false;
  let checkSeq = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let consumedResetAtMs: number[] = [];
  let lastNullResetAtMs: number | undefined;
  let cancelPruneScheduled = false;
  let cancelPruneNeededAgain = false;

  function cancelSessionStorageKey(sessionId: string): string {
    return `${CANCEL_SESSION_KEY_PREFIX}${encodeURIComponent(sessionId)}`;
  }

  function observedSessionStorageKey(sessionId: string): string {
    return `${OBSERVED_SESSION_KEY_PREFIX}${encodeURIComponent(sessionId)}`;
  }

  function randomCancelToken(): string {
    try {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return Math.random().toString(36).slice(2);
    }
  }

  function makeCancelRecord(currentNow: number): string {
    cancelWriteSeq += 1;
    return `${Math.trunc(currentNow)}:${cancelWriteSeq}:${randomCancelToken()}`;
  }

  function parseCancelRecordOrder(raw: string): { readonly at: number; readonly seq: number } {
    const first = raw.indexOf(':');
    if (first <= 0) return { at: -Infinity, seq: -Infinity };
    const at = Number(raw.slice(0, first));
    if (!Number.isFinite(at)) return { at: -Infinity, seq: -Infinity };
    const second = raw.indexOf(':', first + 1);
    const seq = second > first + 1 ? Number(raw.slice(first + 1, second)) : 0;
    return { at, seq: Number.isFinite(seq) ? seq : 0 };
  }

  function normalizeTurnOrdinal(ordinal: number | undefined): number | undefined {
    return ordinal !== undefined && Number.isInteger(ordinal) && ordinal >= 0 ? ordinal : undefined;
  }

  function parseEncodedTurnList(turnsRaw: string): string[] {
    const turns: string[] = [];
    if (turnsRaw === '') return turns;
    for (const part of turnsRaw.split(',')) {
      if (part === '') continue;
      try {
        const decoded = decodeURIComponent(part);
        if (decoded !== '' && !turns.includes(decoded)) turns.push(decoded);
      } catch {
        continue;
      }
    }
    return turns;
  }

  function encodeTurnList(turns: readonly string[]): string {
    return turns
      .slice(-MAX_OBSERVED_TURNS_PER_SESSION)
      .map((id) => encodeURIComponent(id))
      .join(',');
  }

  function parseObservedTurnList(turnsRaw: string): ObservedTurnEntry[] {
    const turns: ObservedTurnEntry[] = [];
    if (turnsRaw === '') return turns;
    for (const part of turnsRaw.split(',')) {
      if (part === '') continue;
      const sep = part.indexOf('@');
      const encodedTurnId = sep === -1 ? part : part.slice(0, sep);
      const ordinalRaw = sep === -1 ? '' : part.slice(sep + 1);
      if (encodedTurnId === '') continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(encodedTurnId);
      } catch {
        continue;
      }
      if (decoded === '') continue;
      const parsedOrdinal = ordinalRaw === '' ? NaN : Number(ordinalRaw);
      const ordinal = normalizeTurnOrdinal(parsedOrdinal);
      const existingIdx = turns.findIndex((entry) => entry.turnId === decoded);
      if (existingIdx === -1) {
        turns.push({ turnId: decoded, ordinal });
      } else if (turns[existingIdx]?.ordinal === undefined && ordinal !== undefined) {
        turns[existingIdx] = { turnId: decoded, ordinal };
      }
    }
    return turns;
  }

  function encodeObservedTurnList(turns: readonly ObservedTurnEntry[]): string {
    return turns
      .slice(-MAX_OBSERVED_TURNS_PER_SESSION)
      .map((entry) =>
        entry.ordinal === undefined
          ? encodeURIComponent(entry.turnId)
          : `${encodeURIComponent(entry.turnId)}@${entry.ordinal}`,
      )
      .join(',');
  }

  function upsertObservedTurn(
    turns: readonly ObservedTurnEntry[],
    turnId: string,
    ordinal: number | undefined,
  ): ObservedTurnEntry[] {
    const next = [...turns];
    const existingIdx = next.findIndex((entry) => entry.turnId === turnId);
    if (existingIdx === -1) {
      next.push({ turnId, ordinal });
      if (next.length > MAX_OBSERVED_TURNS_PER_SESSION) {
        next.splice(0, next.length - MAX_OBSERVED_TURNS_PER_SESSION);
      }
    } else if (next[existingIdx]?.ordinal === undefined && ordinal !== undefined) {
      next[existingIdx] = { turnId, ordinal };
    }
    return next;
  }

  function hasObservedTurn(
    turns: readonly ObservedTurnEntry[],
    turnId: string,
    ordinal: number | undefined,
  ): boolean {
    return turns.some((entry) => entry.turnId === turnId && (ordinal === undefined || entry.ordinal === ordinal));
  }

  function resolveTurnOrdinal(
    turnId: string,
    explicitOrdinal: number | undefined,
    localTurns: readonly ObservedTurnEntry[],
    storedTurns: readonly ObservedTurnEntry[],
  ): number | undefined {
    const normalized = normalizeTurnOrdinal(explicitOrdinal);
    if (normalized !== undefined) return normalized;
    const fromLocal = localTurns.find((entry) => entry.turnId === turnId)?.ordinal;
    if (fromLocal !== undefined) return fromLocal;
    return storedTurns.find((entry) => entry.turnId === turnId)?.ordinal;
  }

  function parseExplicitCancelRecord(raw: string | null): ParsedExplicitCancelRecord {
    if (raw === null || raw === '') {
      return {
        explicitToken: null,
        updatedAt: -Infinity,
        seq: -Infinity,
        cancelledTurns: [],
      };
    }
    const markerIndex = raw.indexOf(CANCEL_EXPLICIT_TURNS_MARKER);
    const explicitPart = markerIndex === -1 ? raw : raw.slice(0, markerIndex);
    const explicitToken = explicitPart === '' ? null : explicitPart;
    const explicitOrder =
      explicitToken === null ? { at: -Infinity, seq: -Infinity } : parseCancelRecordOrder(explicitToken);
    const cancelledTurns =
      markerIndex === -1 ? [] : parseEncodedTurnList(raw.slice(markerIndex + CANCEL_EXPLICIT_TURNS_MARKER.length));
    return {
      explicitToken,
      updatedAt: explicitOrder.at,
      seq: explicitOrder.seq,
      cancelledTurns,
    };
  }

  function formatExplicitCancelRecord(explicitToken: string, cancelledTurns: readonly string[]): string {
    if (cancelledTurns.length === 0) return explicitToken;
    return `${explicitToken}${CANCEL_EXPLICIT_TURNS_MARKER}${encodeTurnList(cancelledTurns)}`;
  }

  function parseObservedSessionRecord(raw: string | null): ParsedObservedSessionRecord {
    const empty: ParsedObservedSessionRecord = {
      fenceGen: null,
      createdEvictToken: null,
      updatedAt: -Infinity,
      seq: -Infinity,
      maxOrdinal: undefined,
      seenTurns: [],
    };
    if (raw === null || raw === '') return empty;
    const parts = raw.split(':');
    if (parts.length !== 6) return empty;
    const turnAt = Number(parts[0]);
    const seq = Number(parts[1]);
    const fenceGen = parts[2] ?? '';
    const createdEvictRaw = parts[3] ?? '';
    const ordinalRaw = parts[4] ?? '';
    const turnsRaw = parts[5] ?? '';
    if (!Number.isFinite(turnAt) || !Number.isFinite(seq) || fenceGen === '') return empty;
    let createdEvictToken: string | null = null;
    if (createdEvictRaw !== '') {
      try {
        createdEvictToken = decodeURIComponent(createdEvictRaw);
      } catch {
        return empty;
      }
    }
    const parsedOrdinal = ordinalRaw === '' ? NaN : Number(ordinalRaw);
    const maxOrdinal = normalizeTurnOrdinal(parsedOrdinal);
    return {
      fenceGen,
      createdEvictToken,
      updatedAt: turnAt,
      seq,
      maxOrdinal,
      seenTurns: parseObservedTurnList(turnsRaw),
    };
  }

  function formatObservedSessionRecord(
    turnAt: number,
    seq: number,
    fenceGen: string,
    createdEvictToken: string | null,
    maxOrdinal: number | undefined,
    seenTurns: readonly ObservedTurnEntry[],
  ): string {
    const createdEvictPart = createdEvictToken === null ? '' : encodeURIComponent(createdEvictToken);
    const ordinalPart = maxOrdinal === undefined ? '' : String(maxOrdinal);
    return `${Math.trunc(turnAt)}:${Math.trunc(seq)}:${fenceGen}:${createdEvictPart}:${ordinalPart}:${encodeObservedTurnList(seenTurns)}`;
  }

  function readCancelToken(key: string): string | null {
    const raw = safeGetString(key);
    return raw === null || raw === '' ? null : raw;
  }

  function writeCancelMarker(key: string, value: string): boolean {
    const prev = safeGetString(key);
    try {
      globalThis.localStorage.setItem(key, value);
    } catch {
      return false;
    }
    const current = safeGetString(key);
    return current !== null && current !== prev;
  }

  function listStoredSessionEntries(
    prefix: string,
    parseOrder: (raw: string) => { readonly at: number; readonly seq: number },
  ): StoredCancelSessionEntry[] {
    const entries: StoredCancelSessionEntry[] = [];
    try {
      const storage = globalThis.localStorage;
      if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return entries;
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key === null || !key.startsWith(prefix)) continue;
        const raw = storage.getItem(key);
        if (raw === null || raw === '') continue;
        let sessionId: string;
        try {
          sessionId = decodeURIComponent(key.slice(prefix.length));
        } catch {
          continue;
        }
        if (sessionId === '') continue;
        const order = parseOrder(raw);
        entries.push({ key, sessionId, at: order.at, seq: order.seq, raw });
      }
    } catch {
      return entries;
    }
    return entries;
  }

  function listStoredCancelSessions(): StoredCancelSessionEntry[] {
    return listStoredSessionEntries(CANCEL_SESSION_KEY_PREFIX, (raw) => {
      const parsed = parseExplicitCancelRecord(raw);
      return { at: parsed.updatedAt, seq: parsed.seq };
    });
  }

  function listStoredObservedSessions(): StoredCancelSessionEntry[] {
    return listStoredSessionEntries(OBSERVED_SESSION_KEY_PREFIX, (raw) => {
      const parsed = parseObservedSessionRecord(raw);
      return { at: parsed.updatedAt, seq: parsed.seq };
    });
  }

  function hasEntriesToPrune(entries: readonly StoredCancelSessionEntry[], currentNow: number): boolean {
    if (entries.length > MAX_CANCEL_ENTRIES) return true;
    return entries.some((entry) => currentNow - entry.at > QUOTA_AUTO_RESUME_MAX_WAIT_MS);
  }

  function hasCancelKeysToPrune(currentNow: number): boolean {
    return (
      hasEntriesToPrune(listStoredCancelSessions(), currentNow) ||
      hasEntriesToPrune(listStoredObservedSessions(), currentNow)
    );
  }

  function bumpEvictFence(evictKey: string, evictAt: number, fallbackNow: number): boolean {
    return (
      writeCancelMarker(evictKey, makeCancelRecord(evictAt)) ||
      writeCancelMarker(STORAGE_KEYS.quotaAutoResumeCancel, makeCancelRecord(fallbackNow))
    );
  }

  function pruneStoredSessionEntries(
    entries: readonly StoredCancelSessionEntry[],
    evictKey: string,
    currentNow: number,
  ): void {
    if (entries.length === 0) return;
    const expired: StoredCancelSessionEntry[] = [];
    const fresh: StoredCancelSessionEntry[] = [];
    for (const entry of entries) {
      if (currentNow - entry.at > QUOTA_AUTO_RESUME_MAX_WAIT_MS) {
        expired.push(entry);
      } else {
        fresh.push(entry);
      }
    }
    const toRemove = [...expired];
    if (fresh.length > MAX_CANCEL_ENTRIES) {
      fresh.sort((a, b) => b.at - a.at || b.seq - a.seq);
      toRemove.push(...fresh.slice(MAX_CANCEL_ENTRIES));
    }
    if (toRemove.length === 0) return;
    const prevEvictRaw = readCancelToken(evictKey);
    const prevEvictAt = prevEvictRaw === null ? -Infinity : parseCancelRecordOrder(prevEvictRaw).at;
    let evictAt = Number.isFinite(prevEvictAt) ? prevEvictAt : -Infinity;
    for (const entry of toRemove) {
      const entryAt = Number.isFinite(entry.at) ? entry.at : currentNow;
      if (entryAt > evictAt) evictAt = entryAt;
    }
    if (!Number.isFinite(evictAt)) evictAt = currentNow;
    if (!bumpEvictFence(evictKey, evictAt, currentNow)) return;
    let removedAny = false;
    for (const entry of toRemove) {
      if (safeGetString(entry.key) !== entry.raw) continue;
      safeRemove(entry.key);
      removedAny = true;
    }
    if (removedAny) {
      bumpEvictFence(evictKey, evictAt, now());
    }
  }

  function pruneStoredCancelSessions(): void {
    const currentNow = now();
    pruneStoredSessionEntries(listStoredCancelSessions(), CANCEL_EVICT_STORAGE_KEY, currentNow);
    pruneStoredSessionEntries(listStoredObservedSessions(), OBSERVED_EVICT_STORAGE_KEY, currentNow);
  }

  function scheduleCancelPrune(): void {
    if (!hasLock()) return;
    if (cancelPruneScheduled) {
      cancelPruneNeededAgain = true;
      return;
    }
    cancelPruneScheduled = true;
    const runPrune = (): void => {
      void withLock(async () => {
        pruneStoredCancelSessions();
      })
        .catch(() => undefined)
        .finally(() => {
          if (cancelPruneNeededAgain && hasCancelKeysToPrune(now())) {
            cancelPruneNeededAgain = false;
            runPrune();
          } else {
            cancelPruneNeededAgain = false;
            cancelPruneScheduled = false;
          }
        });
    };
    runPrune();
  }

  function turnCancelKey(sessionId: string, turnId: string): string {
    return JSON.stringify([sessionId, turnId]);
  }

  function readLocalObservedTurns(
    sessionId: string,
    storedObservedRaw: string | null,
    explicitRaw?: string | null,
    parsedExplicit?: ParsedExplicitCancelRecord,
  ): LocalObservedTurns | undefined {
    if (sessionId === '') return undefined;
    const local = localObservedTurns.get(sessionId);
    if (local === undefined) return undefined;
    const resolvedExplicitRaw =
      explicitRaw !== undefined ? explicitRaw : readCancelToken(cancelSessionStorageKey(sessionId));
    const resolvedExplicit =
      parsedExplicit !== undefined ? parsedExplicit : parseExplicitCancelRecord(resolvedExplicitRaw);
    if (
      local.globalToken !== readCancelToken(STORAGE_KEYS.quotaAutoResumeCancel) ||
      local.explicitToken !== resolvedExplicit.explicitToken ||
      (resolvedExplicitRaw === null && local.evictToken !== readCancelToken(CANCEL_EVICT_STORAGE_KEY)) ||
      (storedObservedRaw === null && local.observedEvictToken !== readCancelToken(OBSERVED_EVICT_STORAGE_KEY))
    ) {
      localObservedTurns.delete(sessionId);
      return undefined;
    }
    return local;
  }

  function snapshotCancelState(sessionId: string, turnOrdinal?: number): CancelSnapshot {
    const explicitRaw = sessionId === '' ? null : readCancelToken(cancelSessionStorageKey(sessionId));
    const parsedExplicit = parseExplicitCancelRecord(explicitRaw);
    const observedRaw = sessionId === '' ? null : readCancelToken(observedSessionStorageKey(sessionId));
    const parsedObserved = parseObservedSessionRecord(observedRaw);
    const localTurns = readLocalObservedTurns(sessionId, observedRaw, explicitRaw, parsedExplicit)?.seenTurns ?? [];
    const sessionSeenTurns = [
      ...new Set([
        ...parsedObserved.seenTurns.map((entry) => entry.turnId),
        ...localTurns.map((entry) => entry.turnId),
      ]),
    ];
    return {
      capturedAt: now(),
      globalToken: readCancelToken(STORAGE_KEYS.quotaAutoResumeCancel),
      evictToken: readCancelToken(CANCEL_EVICT_STORAGE_KEY),
      observedEvictToken: readCancelToken(OBSERVED_EVICT_STORAGE_KEY),
      sessionToken: parsedExplicit.explicitToken,
      sessionCancelledTurns: parsedExplicit.cancelledTurns,
      sessionFenceGen: parsedObserved.fenceGen,
      sessionSeenTurns,
      turnOrdinal: normalizeTurnOrdinal(turnOrdinal),
      localGlobalSeq: localGlobalCancelSeq,
      localSessionSeq: sessionId === '' ? 0 : (localSessionCancelSeq.get(sessionId) ?? 0),
    };
  }

  function isExplicitCancelChanged(sessionId: string, snapshot: CancelSnapshot): boolean {
    if (localGlobalCancelSeq !== snapshot.localGlobalSeq) return true;
    if (sessionId !== '' && (localSessionCancelSeq.get(sessionId) ?? 0) !== snapshot.localSessionSeq) return true;
    if (readCancelToken(STORAGE_KEYS.quotaAutoResumeCancel) !== snapshot.globalToken) return true;
    const explicitRaw = sessionId === '' ? null : readCancelToken(cancelSessionStorageKey(sessionId));
    const currentExplicit = parseExplicitCancelRecord(explicitRaw);
    if (explicitRaw === null) {
      return (
        (snapshot.sessionToken !== null && readCancelToken(CANCEL_EVICT_STORAGE_KEY) === snapshot.evictToken) ||
        hasEvictionAtOrAfter(CANCEL_EVICT_STORAGE_KEY, snapshot.evictToken, snapshot.capturedAt)
      );
    }
    return currentExplicit.explicitToken !== snapshot.sessionToken;
  }

  function writeObservedSessionRecordLocked(
    storageKey: string,
    sessionId: string,
    stored: ParsedObservedSessionRecord,
    observedAt: number,
    maxOrdinal: number | undefined,
    seenTurns: readonly ObservedTurnEntry[],
    cancelSnap: CancelSnapshot,
  ): string | null {
    const currentNow = now();
    const recordAt = Number.isFinite(stored.updatedAt) ? Math.max(stored.updatedAt, observedAt) : observedAt;
    const seq = (cancelWriteSeq += 1);
    const fenceGen = stored.fenceGen ?? `${seq}-${randomCancelToken()}`;
    const createdEvictToken =
      stored.fenceGen === null ? readCancelToken(OBSERVED_EVICT_STORAGE_KEY) : stored.createdEvictToken;
    const nextValue = formatObservedSessionRecord(
      recordAt,
      seq,
      fenceGen,
      createdEvictToken,
      maxOrdinal,
      seenTurns,
    );
    const wrote = writeCancelMarker(storageKey, nextValue);
    if (isExplicitCancelChanged(sessionId, cancelSnap)) {
      if (wrote && safeGetString(storageKey) === nextValue) {
        safeRemove(storageKey);
      }
      return null;
    }
    if (wrote && hasCancelKeysToPrune(currentNow)) {
      scheduleCancelPrune();
    }
    return wrote ? fenceGen : stored.fenceGen;
  }

  function ensureObservedSessionFenceLocked(
    sessionId: string,
    observedAt: number,
    baseSnapshot: CancelSnapshot,
    turnId: string,
    turnOrdinal?: number,
  ): string | null {
    if (sessionId === '') return null;
    if (isAdmissionCancelled(sessionId, baseSnapshot, turnId, turnOrdinal)) return null;
    const storageKey = observedSessionStorageKey(sessionId);
    const stored = parseObservedSessionRecord(readCancelToken(storageKey));
    const fenceGen = writeObservedSessionRecordLocked(
      storageKey,
      sessionId,
      stored,
      observedAt,
      stored.maxOrdinal,
      stored.seenTurns,
      baseSnapshot,
    );
    if (fenceGen === null) return null;
    if (isAdmissionCancelled(sessionId, baseSnapshot, turnId, turnOrdinal)) return null;
    return fenceGen;
  }

  function observeTurnRunning(sessionId: string, turnId: string, ordinal?: number): void {
    if (sessionId === '' || turnId === '') return;
    const validOrdinal = normalizeTurnOrdinal(ordinal);
    const key = turnCancelKey(sessionId, turnId);
    const existing = runningTurnCancelSnaps.get(key);
    if (existing !== undefined) {
      if (existing.turnOrdinal === undefined && validOrdinal !== undefined) {
        existing.turnOrdinal = validOrdinal;
        if (existing.snapshot.turnOrdinal === undefined) {
          existing.snapshot = {
            ...existing.snapshot,
            turnOrdinal: validOrdinal,
          };
        }
      }
      return;
    }
    const observedAt = now();
    const baseSnapshot = snapshotCancelState(sessionId, validOrdinal);
    const entry: RunningTurnObservation = {
      sessionId,
      turnId,
      turnOrdinal: validOrdinal,
      baseSnapshot,
      snapshot: baseSnapshot,
      fenceReady: undefined,
      cleared: false,
    };
    runningTurnCancelSnaps.set(key, entry);
    while (runningTurnCancelSnaps.size > MAX_TURN_CANCEL_SNAPSHOTS) {
      const oldest = runningTurnCancelSnaps.keys().next().value;
      if (oldest === undefined) break;
      const evicted = runningTurnCancelSnaps.get(oldest);
      if (evicted !== undefined) evicted.cleared = true;
      runningTurnCancelSnaps.delete(oldest);
    }
    if (hasLock()) {
      entry.fenceReady = withLock(async () => {
        if (entry.cleared) return;
        const fenceGen = ensureObservedSessionFenceLocked(
          sessionId,
          observedAt,
          entry.baseSnapshot,
          turnId,
          entry.turnOrdinal,
        );
        if (fenceGen === null || entry.cleared) return;
        entry.snapshot = {
          ...entry.baseSnapshot,
          sessionFenceGen: fenceGen,
          turnOrdinal: entry.turnOrdinal ?? entry.baseSnapshot.turnOrdinal,
        };
      }).catch(() => undefined);
    }
  }

  function clearTurnObservation(sessionId: string, turnId?: string): void {
    if (turnId !== undefined) {
      const key = turnCancelKey(sessionId, turnId);
      const entry = runningTurnCancelSnaps.get(key);
      if (entry !== undefined) {
        entry.cleared = true;
        runningTurnCancelSnaps.delete(key);
      }
      return;
    }
    for (const [key, entry] of runningTurnCancelSnaps.entries()) {
      if (entry.sessionId === sessionId) {
        entry.cleared = true;
        runningTurnCancelSnaps.delete(key);
      }
    }
  }

  function consumeTurnCancelSnapshot(sessionId: string, turnId: string): RunningTurnObservation | undefined {
    const key = turnCancelKey(sessionId, turnId);
    const entry = runningTurnCancelSnaps.get(key);
    if (entry === undefined) return undefined;
    runningTurnCancelSnaps.delete(key);
    return entry;
  }

  function hasEvictionAtOrAfter(
    evictKey: string,
    snapshotEvictToken: string | null,
    snapshotAt: number,
  ): boolean {
    const currentEvictToken = readCancelToken(evictKey);
    if (currentEvictToken === snapshotEvictToken) return false;
    if (currentEvictToken === null) return true;
    const evictedAt = parseCancelRecordOrder(currentEvictToken).at;
    return !Number.isFinite(evictedAt) || evictedAt >= snapshotAt;
  }

  function isAdmissionCancelled(
    sessionId: string,
    snapshot: CancelSnapshot,
    failedTurnId?: string,
    failedOrdinal?: number,
  ): boolean {
    if (isExplicitCancelChanged(sessionId, snapshot)) return true;
    const explicitRaw = sessionId === '' ? null : readCancelToken(cancelSessionStorageKey(sessionId));
    const currentExplicit = parseExplicitCancelRecord(explicitRaw);
    if (failedTurnId !== undefined && snapshot.sessionCancelledTurns.includes(failedTurnId)) return true;
    if (explicitRaw !== null && failedTurnId !== undefined && currentExplicit.cancelledTurns.includes(failedTurnId)) {
      return true;
    }

    const observedRaw = sessionId === '' ? null : readCancelToken(observedSessionStorageKey(sessionId));
    const currentObserved = parseObservedSessionRecord(observedRaw);
    if (observedRaw === null) {
      if (
        snapshot.sessionFenceGen !== null ||
        hasEvictionAtOrAfter(OBSERVED_EVICT_STORAGE_KEY, snapshot.observedEvictToken, snapshot.capturedAt)
      ) {
        return true;
      }
    } else if (snapshot.sessionFenceGen !== null) {
      if (currentObserved.fenceGen !== snapshot.sessionFenceGen) return true;
    } else if (hasEvictionAtOrAfter(OBSERVED_EVICT_STORAGE_KEY, snapshot.observedEvictToken, snapshot.capturedAt)) {
      if (currentObserved.fenceGen === null || currentObserved.createdEvictToken !== snapshot.observedEvictToken) {
        return true;
      }
    }
    if (failedTurnId !== undefined) {
      const localTurns = readLocalObservedTurns(sessionId, observedRaw, explicitRaw, currentExplicit)?.seenTurns ?? [];
      const resolvedOrdinal = resolveTurnOrdinal(
        failedTurnId,
        failedOrdinal ?? snapshot.turnOrdinal,
        localTurns,
        currentObserved.seenTurns,
      );
      const isCancellingTurn = (entry: ObservedTurnEntry): boolean => {
        if (entry.turnId === failedTurnId) return false;
        if (snapshot.sessionSeenTurns.includes(entry.turnId)) return false;
        if (resolvedOrdinal !== undefined && entry.ordinal !== undefined && entry.ordinal < resolvedOrdinal) {
          return false;
        }
        return true;
      };
      if (currentObserved.seenTurns.some(isCancellingTurn) || localTurns.some(isCancellingTurn)) {
        return true;
      }
    }
    return false;
  }

  function isCancelledAfter(sessionId: string, snapshot: CancelSnapshot, failedAt: number): boolean {
    if (localGlobalCancelAt !== undefined && localGlobalCancelAt > failedAt) return true;
    const localSessionAt = localSessionCancelAt.get(sessionId);
    if (localSessionAt !== undefined && localSessionAt > failedAt) return true;
    if (snapshot.globalToken !== null && parseCancelRecordOrder(snapshot.globalToken).at > failedAt) return true;
    if (snapshot.sessionToken !== null && parseCancelRecordOrder(snapshot.sessionToken).at > failedAt) return true;
    return false;
  }

  function collectKnownTurnsForSession(sessionId: string): string[] {
    const turns: string[] = [];
    const addTurn = (turnId: string | undefined): void => {
      if (turnId !== undefined && turnId !== '' && !turns.includes(turnId)) turns.push(turnId);
    };
    const explicitRaw = readCancelToken(cancelSessionStorageKey(sessionId));
    const existingExplicit = parseExplicitCancelRecord(explicitRaw);
    for (const turnId of existingExplicit.cancelledTurns) addTurn(turnId);
    const observedRaw = readCancelToken(observedSessionStorageKey(sessionId));
    const storedObserved = parseObservedSessionRecord(observedRaw);
    for (const entry of storedObserved.seenTurns) addTurn(entry.turnId);
    const local = readLocalObservedTurns(sessionId, observedRaw, explicitRaw, existingExplicit);
    if (local !== undefined) {
      for (const entry of local.seenTurns) addTurn(entry.turnId);
    }
    for (const entry of runningTurnCancelSnaps.values()) {
      if (entry.sessionId === sessionId) addTurn(entry.turnId);
    }
    return turns.slice(-MAX_OBSERVED_TURNS_PER_SESSION);
  }

  function recordCancellation(opts: {
    global?: boolean;
    sessionIds?: readonly string[];
    knownTurnsBySession?: ReadonlyMap<string, readonly string[]>;
  }): boolean {
    const currentNow = now();
    if (opts.global === true) {
      localGlobalCancelSeq += 1;
      localGlobalCancelAt =
        localGlobalCancelAt === undefined ? currentNow : Math.max(localGlobalCancelAt, currentNow);
      return writeCancelMarker(STORAGE_KEYS.quotaAutoResumeCancel, makeCancelRecord(currentNow));
    }
    const sessionIds = [...new Set((opts.sessionIds ?? []).filter((sid) => sid !== ''))];
    if (sessionIds.length === 0) return true;
    let allPersisted = true;
    let wrotePerSession = false;
    for (const sid of sessionIds) {
      localSessionCancelSeq.set(sid, (localSessionCancelSeq.get(sid) ?? 0) + 1);
      const prevAt = localSessionCancelAt.get(sid);
      localSessionCancelAt.set(sid, prevAt === undefined ? currentNow : Math.max(prevAt, currentNow));
      if (localSessionCancelSeq.size > MAX_TURN_CANCEL_SNAPSHOTS) {
        const oldest = localSessionCancelSeq.keys().next().value;
        if (oldest !== undefined && oldest !== sid) {
          localSessionCancelSeq.delete(oldest);
          localSessionCancelAt.delete(oldest);
        }
      }
      const mergedTurns = [...(opts.knownTurnsBySession?.get(sid) ?? [])];
      for (const turnId of collectKnownTurnsForSession(sid)) {
        if (!mergedTurns.includes(turnId)) mergedTurns.push(turnId);
      }
      const nextValue = formatExplicitCancelRecord(
        makeCancelRecord(currentNow),
        mergedTurns.slice(-MAX_OBSERVED_TURNS_PER_SESSION),
      );
      if (writeCancelMarker(cancelSessionStorageKey(sid), nextValue)) {
        wrotePerSession = true;
        safeRemove(observedSessionStorageKey(sid));
      } else {
        allPersisted = false;
        break;
      }
    }
    if (wrotePerSession && hasCancelKeysToPrune(currentNow)) {
      scheduleCancelPrune();
    }
    if (allPersisted) return true;
    return writeCancelMarker(STORAGE_KEYS.quotaAutoResumeCancel, makeCancelRecord(currentNow));
  }

  function collectSessionIdsFor(predicate: (sessionId: string) => boolean): string[] {
    const ids = new Set<string>();
    for (const sid of checkingSessions.keys()) {
      if (predicate(sid)) ids.add(sid);
    }
    for (const entry of runningTurnCancelSnaps.values()) {
      if (predicate(entry.sessionId)) ids.add(entry.sessionId);
    }
    for (const sid of localObservedTurns.keys()) {
      if (predicate(sid)) ids.add(sid);
    }
    if (pending !== undefined && predicate(pending.sessionId)) ids.add(pending.sessionId);
    if (running !== undefined && predicate(running.sessionId)) ids.add(running.sessionId);
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored !== null && stored.consumedAt === undefined && predicate(stored.sessionId)) ids.add(stored.sessionId);
    for (const entry of listStoredCancelSessions()) {
      if (predicate(entry.sessionId)) ids.add(entry.sessionId);
    }
    for (const entry of listStoredObservedSessions()) {
      if (predicate(entry.sessionId)) ids.add(entry.sessionId);
    }
    return [...ids];
  }

  function isSameReservation(record: QuotaAutoResumePendingRecord, sessionId: string, failedTurnId: string): boolean {
    return record.sessionId === sessionId && record.failedTurnId === failedTurnId;
  }

  function isSameDispatch(record: QuotaAutoResumePendingRecord, task: PendingResume): boolean {
    return (
      isSameReservation(record, task.sessionId, task.failedTurnId) &&
      (record.promptId === undefined || record.promptId === task.promptId)
    );
  }

  function isExpiredConsumedTimestamps(
    resetAtMs: number | null,
    consumedAtMs: number | null,
    currentNow: number,
  ): boolean {
    if (consumedAtMs === null) return true;
    if (resetAtMs !== null) {
      return (
        currentNow - resetAtMs > QUOTA_AUTO_RESUME_MAX_WAIT_MS &&
        currentNow - consumedAtMs > QUOTA_AUTO_RESUME_MAX_WAIT_MS
      );
    }
    return currentNow - consumedAtMs > QUOTA_AUTO_RESUME_MAX_WAIT_MS;
  }

  function isExpiredConsumptionTask(task: PendingResume, currentNow: number): boolean {
    return isExpiredConsumedTimestamps(task.resetAtMs, task.consumedAtMs ?? null, currentNow);
  }

  function isExpiredReservation(record: QuotaAutoResumePendingRecord, currentNow: number): boolean {
    if (record.consumedAt !== undefined) {
      const consumedAtMs = parseResetMs(record.consumedAt);
      if (record.resetAt !== null) {
        const resetAtMs = parseResetMs(record.resetAt);
        if (resetAtMs === null) return true;
        return isExpiredConsumedTimestamps(resetAtMs, consumedAtMs, currentNow);
      }
      return isExpiredConsumedTimestamps(null, consumedAtMs, currentNow);
    }
    const failedAt = record.failedAt ?? record.updatedAt;
    if (record.dispatchedAt !== undefined) {
      const dispatchedAtMs = parseResetMs(record.dispatchedAt);
      if (dispatchedAtMs === null || currentNow - dispatchedAtMs > QUOTA_AUTO_RESUME_GRACE_MS) {
        return true;
      }
      const anchorRaw = record.resetAt ?? record.recoveredAt;
      if (anchorRaw === null || anchorRaw === undefined) {
        return dispatchedAtMs - failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS;
      }
      const anchorMs = parseResetMs(anchorRaw);
      return anchorMs === null || anchorMs - failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS;
    }
    if (record.resetAt !== null) {
      const resetAtMs = parseResetMs(record.resetAt);
      if (resetAtMs === null || resetAtMs - failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS) return true;
      const recoveredAtMs = record.recoveredAt === undefined ? null : parseResetMs(record.recoveredAt);
      if (recoveredAtMs !== null) {
        return (
          recoveredAtMs - resetAtMs > QUOTA_AUTO_RESUME_GRACE_MS ||
          currentNow - recoveredAtMs > QUOTA_AUTO_RESUME_GRACE_MS
        );
      }
      return currentNow - resetAtMs > QUOTA_AUTO_RESUME_GRACE_MS;
    }
    if (record.recoveredAt !== undefined) {
      const recoveredAtMs = parseResetMs(record.recoveredAt);
      return (
        recoveredAtMs === null ||
        recoveredAtMs - failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS ||
        currentNow - recoveredAtMs > QUOTA_AUTO_RESUME_GRACE_MS
      );
    }
    return (
      currentNow - failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS ||
      currentNow - record.updatedAt > 2 * QUOTA_AUTO_RESUME_MAX_POLL_MS
    );
  }

  function isExpiredNullResetLease(record: QuotaAutoResumePendingRecord, currentNow: number): boolean {
    const failedAt = record.failedAt ?? record.updatedAt;
    return (
      record.resetAt === null &&
      record.consumedAt === undefined &&
      record.dispatchedAt === undefined &&
      record.recoveredAt === undefined &&
      currentNow - failedAt <= QUOTA_AUTO_RESUME_MAX_WAIT_MS &&
      currentNow - record.updatedAt > 2 * QUOTA_AUTO_RESUME_MAX_POLL_MS
    );
  }

  function parseStoredReservation(raw: string | null): QuotaAutoResumePendingRecord | null {
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (parsed === null || typeof parsed !== 'object') return null;
    const record = parsed as Partial<QuotaAutoResumePendingRecord>;
    if (
      typeof record.sessionId !== 'string' ||
      record.sessionId === '' ||
      typeof record.failedTurnId !== 'string' ||
      record.failedTurnId === '' ||
      (record.resetAt !== null && typeof record.resetAt !== 'string') ||
      typeof record.updatedAt !== 'number' ||
      !Number.isFinite(record.updatedAt) ||
      (record.failedAt !== undefined && (typeof record.failedAt !== 'number' || !Number.isFinite(record.failedAt))) ||
      (record.identity !== undefined && typeof record.identity !== 'string') ||
      (record.promptId !== undefined && (typeof record.promptId !== 'string' || record.promptId === '')) ||
      (record.recoveredAt !== undefined && typeof record.recoveredAt !== 'string') ||
      (record.consumedAt !== undefined && typeof record.consumedAt !== 'string') ||
      (record.dispatchedAt !== undefined && typeof record.dispatchedAt !== 'string')
    ) {
      return null;
    }
    return {
      sessionId: record.sessionId,
      failedTurnId: record.failedTurnId,
      resetAt: record.resetAt ?? null,
      updatedAt: record.updatedAt,
      ...(typeof record.failedAt === 'number' ? { failedAt: record.failedAt } : {}),
      ...(typeof record.identity === 'string' ? { identity: record.identity } : {}),
      ...(typeof record.promptId === 'string' ? { promptId: record.promptId } : {}),
      ...(typeof record.recoveredAt === 'string' ? { recoveredAt: record.recoveredAt } : {}),
      ...(typeof record.consumedAt === 'string' ? { consumedAt: record.consumedAt } : {}),
      ...(typeof record.dispatchedAt === 'string' ? { dispatchedAt: record.dispatchedAt } : {}),
    };
  }

  function readActiveReservation(): QuotaAutoResumePendingRecord | null {
    const raw = safeGetString(STORAGE_KEYS.quotaAutoResumePending);
    const record = parseStoredReservation(raw);
    if (record !== null && isExpiredReservation(record, now())) {
      if (safeGetString(STORAGE_KEYS.quotaAutoResumePending) === raw) {
        safeRemove(STORAGE_KEYS.quotaAutoResumePending);
      }
      return null;
    }
    return record;
  }

  function taskFromRecord(
    record: QuotaAutoResumePendingRecord,
    opts?: { fromStoredDispatch?: boolean },
  ): PendingResume {
    const resetAtMs = record.resetAt === null ? null : parseResetMs(record.resetAt);
    return {
      sessionId: record.sessionId,
      failedTurnId: record.failedTurnId,
      promptId: record.promptId ?? stablePromptId(`kimi-quota-auto-resume:${record.sessionId}:${record.failedTurnId}`),
      failedAt: record.failedAt ?? record.updatedAt,
      identity: record.identity,
      resetAt: record.resetAt,
      resetAtMs,
      recoveredAtMs: record.recoveredAt === undefined ? undefined : (parseResetMs(record.recoveredAt) ?? undefined),
      dispatchedAtMs: record.dispatchedAt === undefined ? undefined : (parseResetMs(record.dispatchedAt) ?? undefined),
      consumedAtMs: undefined,
      dueAtMs: null,
      pollDueAtMs: null,
      pollAttempt: 0,
      retryAttempt: 0,
      refreshing: false,
      cleaningUp: false,
      cancelled: false,
      restored: true,
      fromStoredDispatch: opts?.fromStoredDispatch === true,
      hasStoredReservation: true,
      consumptionSettled: false,
      timer: undefined,
    };
  }

  function restoreDispatchedAfterLock(): void {
    if (restoringDispatched || !hasLock() || host.cleanupResume === undefined) return;
    restoringDispatched = true;
    let shouldRestoreAfterLock = false;
    let attemptedTask: PendingResume | undefined;
    void withLock(async () => {
      if (pending !== undefined || running !== undefined || unsettledDispatch !== undefined) return;
      const latest = readActiveReservation();
      if (latest === null || latest.consumedAt !== undefined) return;
      if (latest.dispatchedAt === undefined) {
        shouldRestoreAfterLock = true;
        return;
      }
      if (keepsUnverifiedReservation(latest, now())) return;
      const latestTask = taskFromRecord(latest, { fromStoredDispatch: true });
      if (expiryDeadlineMs(latestTask) - now() <= 1) return;
      attemptedTask = latestTask;
      unsettledDispatch = latestTask;
      startWatchdog();
      await settleUnsettledDispatch(latestTask, { lockHeld: true });
    })
      .catch(() => undefined)
      .finally(() => {
        restoringDispatched = false;
        if (pending === undefined && running === undefined && unsettledDispatch === undefined) {
          if (shouldRestoreAfterLock) {
            restore();
          } else {
            adoptStoredUnsettledDispatch(attemptedTask);
          }
        }
        maybeStopWatchdog();
      });
  }

  function restore(): void {
    if (!hasLock()) return;
    const record = readActiveReservation();
    if (
      pending !== undefined ||
      running !== undefined ||
      unsettledDispatch !== undefined ||
      record === null ||
      record.consumedAt !== undefined
    ) {
      return;
    }
    const task = taskFromRecord(record);
    const { resetAtMs } = task;
    if (record.dispatchedAt !== undefined && host.cleanupResume !== undefined) {
      if (!isEnabled()) {
        task.fromStoredDispatch = true;
        task.cancelled = true;
        unsettledDispatch = task;
        startWatchdog();
        void settleUnsettledDispatch(task);
        return;
      }
      restoreDispatchedAfterLock();
      return;
    }
    if (!isEnabled()) {
      releaseStoredReservation(task);
      return;
    }
    if (resetAtMs !== null && isConsumedWindow(resetAtMs)) {
      safeRemove(STORAGE_KEYS.quotaAutoResumePending);
      return;
    }
    if (resetAtMs === null && record.recoveredAt !== undefined && isNullResetCoolingDown(now(), task.failedAt)) {
      safeRemove(STORAGE_KEYS.quotaAutoResumePending);
      return;
    }
    pending = task;
    startWatchdog();
    void (async () => {
      let identityValid = true;
      if (host.validateRestoredIdentity !== undefined) {
        try {
          identityValid = await host.validateRestoredIdentity(task.sessionId, task.failedTurnId, task.identity);
        } catch {
          identityValid = false;
        }
      }
      if (!identityValid) {
        if (isCurrent(task)) dropPending(task);
        else releaseStoredReservation(task);
        return;
      }
      if (!isCurrent(task)) return;
      if (resetAtMs !== null) {
        if (!adoptStoredSchedule(task)) dropPending(task);
        return;
      }
      await refreshSchedule(task);
    })();
  }

  if (hasLock()) readActiveReservation();

  function writeStoredReservation(task: PendingResume, opts: { clearDispatch?: boolean } = {}): boolean {
    const existing = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (
      existing !== null &&
      isSameReservation(existing, task.sessionId, task.failedTurnId) &&
      existing.consumedAt !== undefined
    ) {
      return true;
    }
    const sameReservation =
      existing !== null && isSameReservation(existing, task.sessionId, task.failedTurnId);
    if (
      sameReservation &&
      opts.clearDispatch !== true &&
      ((existing.dispatchedAt !== undefined &&
        (task.dispatchedAtMs === undefined ||
          existing.dispatchedAt !== new Date(task.dispatchedAtMs).toISOString())) ||
        (existing.promptId !== undefined && existing.promptId !== task.promptId))
    ) {
      return false;
    }
    const currentNow = now();
    const existingResetMs =
      sameReservation && existing.resetAt !== null ? parseResetMs(existing.resetAt) : null;
    const taskResetMs = task.resetAt === null ? null : parseResetMs(task.resetAt);
    const keepKnownReset =
      sameReservation &&
      existing.resetAt !== null &&
      existingResetMs !== null &&
      !isExpiredReservation(existing, currentNow) &&
      (existingResetMs > currentNow || task.recoveredAtMs === undefined) &&
      (task.resetAt === null || (taskResetMs !== null && existingResetMs > taskResetMs));
    const preservedIdentity = sameReservation ? (existing.identity ?? task.identity) : task.identity;
    const dispatchedAt =
      task.dispatchedAtMs !== undefined
        ? new Date(task.dispatchedAtMs).toISOString()
        : sameReservation && opts.clearDispatch !== true
          ? existing.dispatchedAt
          : undefined;
    const clearExistingDispatch = opts.clearDispatch === true && dispatchedAt === undefined;
    const record: QuotaAutoResumePendingRecord = keepKnownReset
      ? {
          ...existing,
          failedAt: existing.failedAt ?? task.failedAt,
          promptId: task.promptId,
          ...(preservedIdentity !== undefined ? { identity: preservedIdentity } : {}),
          ...(dispatchedAt !== undefined ? { dispatchedAt } : {}),
          ...(clearExistingDispatch ? { dispatchedAt: undefined } : {}),
        }
      : {
          sessionId: task.sessionId,
          failedTurnId: task.failedTurnId,
          failedAt: sameReservation ? (existing.failedAt ?? task.failedAt) : task.failedAt,
          resetAt: task.resetAt,
          updatedAt: currentNow,
          promptId: task.promptId,
          ...(preservedIdentity !== undefined ? { identity: preservedIdentity } : {}),
          ...(task.recoveredAtMs !== undefined ? { recoveredAt: new Date(task.recoveredAtMs).toISOString() } : {}),
          ...(dispatchedAt !== undefined ? { dispatchedAt } : {}),
        };
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, record);
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    return (
      stored !== null &&
      isSameReservation(stored, task.sessionId, task.failedTurnId) &&
      (stored.consumedAt !== undefined ||
        (stored.promptId === record.promptId &&
          stored.resetAt === record.resetAt &&
          stored.recoveredAt === record.recoveredAt &&
          stored.updatedAt === record.updatedAt &&
          stored.failedAt === record.failedAt &&
          stored.dispatchedAt === record.dispatchedAt))
    );
  }

  function refreshStoredReservation(task: PendingResume): boolean {
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored !== null && isSameReservation(stored, task.sessionId, task.failedTurnId)) {
      return writeStoredReservation(task);
    }
    return false;
  }

  function persistRefreshedSchedule(task: PendingResume): boolean {
    if (!task.hasStoredReservation || refreshStoredReservation(task)) return true;
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    const superseded =
      stored === null ||
      !isSameReservation(stored, task.sessionId, task.failedTurnId) ||
      stored.consumedAt !== undefined ||
      (stored.promptId !== undefined && stored.promptId !== task.promptId) ||
      (stored.dispatchedAt !== undefined && task.dispatchedAtMs === undefined);
    dropPending(task, { release: false });
    if (!superseded) {
      releaseStoredReservation(task);
      host.onGiveUp?.(task.sessionId, new Error('Failed to persist quota auto-resume schedule'));
    }
    return false;
  }

  function syncStoredPromptId(task: PendingResume, stored: QuotaAutoResumePendingRecord): void {
    if (stored.consumedAt === undefined && stored.promptId !== undefined) {
      task.promptId = stored.promptId;
    }
  }

  function rotatePromptId(task: PendingResume): boolean {
    task.promptId = newPromptId();
    if (!task.hasStoredReservation) return true;
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null || !isSameReservation(stored, task.sessionId, task.failedTurnId)) return false;
    return writeStoredReservation(task, { clearDispatch: true });
  }

  function retainedConsumptionTasks(): PendingResume[] {
    return unsettledDispatch === undefined
      ? [...unverifiedConsumptions]
      : [...unverifiedConsumptions, unsettledDispatch];
  }

  function keepsUnverifiedReservation(record: QuotaAutoResumePendingRecord, currentNow: number): boolean {
    return retainedConsumptionTasks().some(
      (retained) =>
        !(retained.consumptionSettled ? isExpiredConsumptionTask(retained, currentNow) : isExpired(retained, currentNow)) &&
        isSameDispatch(record, retained),
    );
  }

  function retainsDispatchedCleanup(record: QuotaAutoResumePendingRecord, currentNow: number): boolean {
    if (
      record.consumedAt !== undefined ||
      record.dispatchedAt === undefined ||
      host.cleanupResume === undefined ||
      isExpiredReservation(record, currentNow)
    ) {
      return false;
    }
    if (running !== undefined && isSameReservation(record, running.sessionId, running.failedTurnId)) {
      if (running.dispatchedAtMs !== undefined) return true;
      running.dispatchedAtMs = parseResetMs(record.dispatchedAt) ?? undefined;
      syncStoredPromptId(running, record);
      if (running.dispatchedAtMs !== undefined) return true;
    }
    if (unsettledDispatch !== undefined && !unsettledDispatch.cleaningUp && isExpired(unsettledDispatch, currentNow)) {
      stopUnsettledCleanup(unsettledDispatch);
    }
    if (unsettledDispatch !== undefined) {
      return true;
    }
    if (pending !== undefined && isSameReservation(record, pending.sessionId, pending.failedTurnId)) {
      const current = pending;
      syncStoredPromptId(current, record);
      handOffDispatchedReservation(current, record, { cancelled: true });
      return unsettledDispatch === current;
    }
    const task = taskFromRecord(record, { fromStoredDispatch: true });
    task.cancelled = true;
    unsettledDispatch = task;
    startWatchdog();
    void settleUnsettledDispatch(task);
    return true;
  }

  function releaseMatchingStoredReservation(
    matches: (record: QuotaAutoResumePendingRecord) => boolean,
  ): void {
    const currentNow = now();
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null || !matches(stored)) return;
    if (stored.consumedAt !== undefined && !isExpiredReservation(stored, currentNow)) return;
    if (keepsUnverifiedReservation(stored, currentNow)) return;
    if (retainsDispatchedCleanup(stored, currentNow)) return;
    if (host.cleanupResume !== undefined) {
      const fresh = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
      if (fresh === null || !matches(fresh)) return;
      if (fresh.consumedAt !== undefined && !isExpiredReservation(fresh, currentNow)) return;
      if (retainsDispatchedCleanup(fresh, now())) return;
    }
    safeRemove(STORAGE_KEYS.quotaAutoResumePending);
  }

  function releaseStoredReservation(task: PendingResume): void {
    releaseMatchingStoredReservation((record) => isSameReservation(record, task.sessionId, task.failedTurnId));
  }

  function isWriteSuperseded(task: PendingResume, allowMissing = false): boolean {
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null) return allowMissing;
    return (
      !isSameReservation(stored, task.sessionId, task.failedTurnId) ||
      stored.consumedAt !== undefined ||
      (stored.dispatchedAt !== undefined && task.dispatchedAtMs === undefined) ||
      (stored.promptId !== undefined && stored.promptId !== task.promptId)
    );
  }

  function handOffDispatchedReservation(
    task: PendingResume,
    stored: QuotaAutoResumePendingRecord,
    opts?: { cancelled?: boolean },
  ): void {
    task.dispatchedAtMs = parseResetMs(stored.dispatchedAt) ?? undefined;
    task.fromStoredDispatch = true;
    if (opts?.cancelled === true) task.cancelled = true;
    if (pending === task) pending = undefined;
    clearTaskTimer(task);
    retainUnsettledDispatch(task);
    maybeStopWatchdog();
  }

  async function claimReservation(
    task: PendingResume,
    cancelSnap: CancelSnapshot,
  ): Promise<'claimed' | 'rejected' | 'storage_failed'> {
    if (!isEnabled()) return 'rejected';
    try {
      return await withLock(async () => {
        if (!isCurrent(task)) return 'rejected';
        if (isAdmissionCancelled(task.sessionId, cancelSnap, task.failedTurnId)) return 'rejected';
        const active = readActiveReservation();
        if (active !== null) {
          if (active.consumedAt !== undefined) {
            if (isSameReservation(active, task.sessionId, task.failedTurnId)) return 'rejected';
            if (!promoteConsumedFallback(active)) return 'rejected';
            safeRemove(STORAGE_KEYS.quotaAutoResumePending);
          } else {
            if (!isSameReservation(active, task.sessionId, task.failedTurnId)) return 'rejected';
            if (active.dispatchedAt !== undefined) return 'rejected';
            if (
              active.identity !== undefined &&
              task.identity !== undefined &&
              active.identity !== task.identity
            ) {
              return 'rejected';
            }
            syncStoredPromptId(task, active);
          }
        }
        if (!writeStoredReservation(task)) {
          return isWriteSuperseded(task) ? 'rejected' : 'storage_failed';
        }
        if (isAdmissionCancelled(task.sessionId, cancelSnap, task.failedTurnId)) {
          releaseStoredReservation(task);
          return 'rejected';
        }
        task.hasStoredReservation = true;
        return 'claimed';
      });
    } catch (err) {
      if (err instanceof QuotaAutoResumeLockUnavailableError) return 'rejected';
      throw err;
    }
  }

  function reservationRevoked(task: PendingResume): boolean {
    if (!task.hasStoredReservation) return true;
    const active = readActiveReservation();
    return active === null || !isSameReservation(active, task.sessionId, task.failedTurnId);
  }

  function dropExpiredPending(task: PendingResume): void {
    if (!task.hasStoredReservation || pending !== task) {
      dropPending(task, { release: false });
      return;
    }
    if (adoptStoredSchedule(task)) return;
    const stored = readActiveReservation();
    if (stored === null || !isSameReservation(stored, task.sessionId, task.failedTurnId)) {
      dropPending(task);
      return;
    }
    if (stored.consumedAt !== undefined) {
      dropPending(task, { release: false });
      return;
    }
    syncStoredPromptId(task, stored);
    if (stored.dispatchedAt !== undefined) {
      handOffDispatchedReservation(task, stored);
      return;
    }
    task.resetAt = null;
    task.resetAtMs = null;
    task.recoveredAtMs =
      stored.recoveredAt === undefined ? undefined : (parseResetMs(stored.recoveredAt) ?? undefined);
    if (task.recoveredAtMs !== undefined) {
      scheduleAt(task, null, null, now() + jitterMs());
      return;
    }
    dropPending(task, { release: false });
  }

  function pruneStalePending(): void {
    const task = pending;
    if (task === undefined || !task.hasStoredReservation) return;
    if (isExpired(task, now())) {
      dropExpiredPending(task);
    } else if (reservationRevoked(task)) {
      dropPending(task, { release: false });
    }
  }

  async function reclaimStoredReservation(task: PendingResume): Promise<boolean> {
    if (!task.hasStoredReservation || !isCurrent(task)) return isCurrent(task);
    const currentNow = now();
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null || !isSameReservation(stored, task.sessionId, task.failedTurnId)) {
      dropPending(task, { release: false });
      return false;
    }
    if (!isExpiredReservation(stored, currentNow)) {
      if (stored.consumedAt !== undefined) {
        dropPending(task, { release: false });
        return false;
      }
      syncStoredPromptId(task, stored);
      if (stored.dispatchedAt !== undefined) {
        handOffDispatchedReservation(task, stored);
        return false;
      }
      return true;
    }
    if (!isExpiredNullResetLease(stored, currentNow)) {
      dropPending(task, { release: false });
      return false;
    }
    let outcome: 'claimed' | 'rejected' | 'handed_off' | 'storage_failed';
    try {
      outcome = await withLock(async () => {
        if (!isCurrent(task)) return 'rejected' as const;
        const current = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
        if (current === null || !isSameReservation(current, task.sessionId, task.failedTurnId)) {
          return 'rejected' as const;
        }
        const lockNow = now();
        if (!isExpiredReservation(current, lockNow)) {
          if (current.consumedAt !== undefined) return 'rejected' as const;
          syncStoredPromptId(task, current);
          if (current.dispatchedAt !== undefined) {
            handOffDispatchedReservation(task, current);
            return 'handed_off' as const;
          }
          return 'claimed' as const;
        }
        if (!isExpiredNullResetLease(current, lockNow)) return 'rejected' as const;
        syncStoredPromptId(task, current);
        if (!writeStoredReservation(task)) {
          return isWriteSuperseded(task, true) ? ('rejected' as const) : ('storage_failed' as const);
        }
        task.hasStoredReservation = true;
        return 'claimed' as const;
      });
    } catch (err) {
      if (err instanceof QuotaAutoResumeLockUnavailableError) {
        outcome = 'rejected';
      } else {
        throw err;
      }
    }
    if (outcome !== 'claimed') {
      if (outcome !== 'handed_off' && isCurrent(task)) {
        dropPending(task, { release: false });
        if (outcome === 'storage_failed') {
          host.onGiveUp?.(task.sessionId, new Error('Failed to persist quota auto-resume reservation'));
        }
      }
      return false;
    }
    return isCurrent(task);
  }

  function jitterMs(): number {
    return QUOTA_AUTO_RESUME_MIN_JITTER_MS + Math.floor(random() * QUOTA_AUTO_RESUME_JITTER_SPAN_MS);
  }

  function readSharedConsumedResetAtMs(currentNow: number): number[] {
    const stored = safeGetJson<unknown>(STORAGE_KEYS.quotaAutoResumeConsumed);
    if (!Array.isArray(stored)) return [];
    return stored.filter(
      (ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && currentNow - ms <= QUOTA_AUTO_RESUME_MAX_WAIT_MS,
    );
  }

  function consumedWindows(currentNow: number): number[] {
    const merged = new Set([...consumedResetAtMs, ...readSharedConsumedResetAtMs(currentNow)]);
    return [...merged].filter((ms) => currentNow - ms <= QUOTA_AUTO_RESUME_MAX_WAIT_MS);
  }

  function readNullResetTimestamps(currentNow: number): number[] {
    const timestamps = new Set<number>();
    if (
      lastNullResetAtMs !== undefined &&
      currentNow - lastNullResetAtMs >= 0 &&
      currentNow - lastNullResetAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
    ) {
      timestamps.add(lastNullResetAtMs);
    }
    const stored = safeGetJson<unknown>(STORAGE_KEYS.quotaAutoResumeNullResetAt);
    if (
      typeof stored === 'number' &&
      Number.isFinite(stored) &&
      currentNow - stored >= 0 &&
      currentNow - stored <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
    ) {
      timestamps.add(stored);
    }
    return [...timestamps];
  }

  function knownResetBlocksNullReset(consumedResetMs: number, currentNow: number, failedAt?: number): boolean {
    if (
      currentNow - consumedResetMs >= -SAME_WINDOW_TOLERANCE_MS &&
      currentNow - consumedResetMs < QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS
    ) {
      return true;
    }
    return (
      failedAt !== undefined &&
      consumedResetMs <= currentNow + SAME_WINDOW_TOLERANCE_MS &&
      failedAt <= consumedResetMs + SAME_WINDOW_TOLERANCE_MS
    );
  }

  function nullResetBlocksNullReset(nullResetAtMs: number, currentNow: number, failedAt?: number): boolean {
    if (currentNow - nullResetAtMs >= 0 && currentNow - nullResetAtMs < QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS) {
      return true;
    }
    return (
      failedAt !== undefined &&
      nullResetAtMs <= currentNow &&
      failedAt <= nullResetAtMs + SAME_WINDOW_TOLERANCE_MS
    );
  }

  function nullResetBlocksKnownReset(nullResetAtMs: number, resetAtMs: number): boolean {
    return (
      nullResetAtMs - resetAtMs >= -SAME_WINDOW_TOLERANCE_MS &&
      nullResetAtMs - resetAtMs <= QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS
    );
  }

  function consumptionEntryBlocks(
    entryResetMs: number | null,
    entryAtMs: number | null,
    resetAtMs: number | null,
    currentNow: number,
    failedAt?: number,
  ): boolean {
    if (resetAtMs === null) {
      return (
        (entryResetMs !== null && knownResetBlocksNullReset(entryResetMs, currentNow, failedAt)) ||
        (entryAtMs !== null && nullResetBlocksNullReset(entryAtMs, currentNow, failedAt))
      );
    }
    if (entryResetMs !== null && Math.abs(entryResetMs - resetAtMs) <= SAME_WINDOW_TOLERANCE_MS) {
      return true;
    }
    return entryAtMs !== null && nullResetBlocksKnownReset(entryAtMs, resetAtMs);
  }

  function storedConsumptionBlocks(resetAtMs: number | null, currentNow: number, failedAt?: number): boolean {
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored?.consumedAt === undefined || isExpiredReservation(stored, currentNow)) return false;
    const parsedResetMs = stored.resetAt === null ? null : parseResetMs(stored.resetAt);
    const storedResetMs =
      parsedResetMs !== null && currentNow - parsedResetMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS ? parsedResetMs : null;
    const parsedConsumedAtMs = parseResetMs(stored.consumedAt);
    const storedConsumedAtMs =
      parsedConsumedAtMs !== null &&
      currentNow - parsedConsumedAtMs >= 0 &&
      currentNow - parsedConsumedAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
        ? parsedConsumedAtMs
        : null;
    return consumptionEntryBlocks(storedResetMs, storedConsumedAtMs, resetAtMs, currentNow, failedAt);
  }

  function unverifiedConsumptionBlocks(resetAtMs: number | null, currentNow: number, failedAt?: number): boolean {
    return retainedConsumptionTasks().some((task) => {
      if (task.consumptionSettled ? isExpiredConsumptionTask(task, currentNow) : isExpired(task, currentNow)) {
        return false;
      }
      const entryResetMs =
        task.resetAtMs !== null && currentNow - task.resetAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
          ? task.resetAtMs
          : null;
      const rawEntryAtMs =
        task.consumedAtMs ?? task.dispatchedAtMs ?? task.recoveredAtMs ?? (task.resetAtMs === null ? currentNow : null);
      const entryAtMs =
        rawEntryAtMs !== null &&
        currentNow - rawEntryAtMs >= 0 &&
        currentNow - rawEntryAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
          ? rawEntryAtMs
          : null;
      return consumptionEntryBlocks(entryResetMs, entryAtMs, resetAtMs, currentNow, failedAt);
    });
  }

  function isConsumedWindow(resetAtMs: number): boolean {
    const currentNow = now();
    return (
      unverifiedConsumptionBlocks(resetAtMs, currentNow) ||
      consumedWindows(currentNow).some((ms) => Math.abs(ms - resetAtMs) <= SAME_WINDOW_TOLERANCE_MS) ||
      readNullResetTimestamps(currentNow).some((atMs) => nullResetBlocksKnownReset(atMs, resetAtMs)) ||
      storedConsumptionBlocks(resetAtMs, currentNow)
    );
  }

  function recordConsumedWindow(resetAtMs: number): boolean {
    const next = [...consumedWindows(now()), resetAtMs];
    safeSetJson(STORAGE_KEYS.quotaAutoResumeConsumed, next);
    const verified = readSharedConsumedResetAtMs(now());
    if (!verified.some((ms) => Math.abs(ms - resetAtMs) <= SAME_WINDOW_TOLERANCE_MS)) {
      return false;
    }
    consumedResetAtMs = [...new Set([...verified, resetAtMs])];
    return true;
  }

  function isNullResetCoolingDown(currentNow: number, failedAt?: number): boolean {
    return (
      readNullResetTimestamps(currentNow).some((atMs) => nullResetBlocksNullReset(atMs, currentNow, failedAt)) ||
      consumedWindows(currentNow).some((ms) => knownResetBlocksNullReset(ms, currentNow, failedAt)) ||
      unverifiedConsumptionBlocks(null, currentNow, failedAt) ||
      storedConsumptionBlocks(null, currentNow, failedAt)
    );
  }

  function recordNullResetCooldown(atMs: number): boolean {
    const currentNow = now();
    const stored = safeGetJson<unknown>(STORAGE_KEYS.quotaAutoResumeNullResetAt);
    if (
      typeof stored === 'number' &&
      Number.isFinite(stored) &&
      stored >= atMs &&
      currentNow - stored >= 0 &&
      currentNow - stored <= QUOTA_AUTO_RESUME_MAX_WAIT_MS
    ) {
      lastNullResetAtMs = Math.max(lastNullResetAtMs ?? stored, stored);
      return true;
    }
    safeSetJson(STORAGE_KEYS.quotaAutoResumeNullResetAt, atMs);
    if (safeGetJson<unknown>(STORAGE_KEYS.quotaAutoResumeNullResetAt) !== atMs) return false;
    lastNullResetAtMs = Math.max(lastNullResetAtMs ?? atMs, atMs);
    return true;
  }

  function promoteConsumedFallback(record: QuotaAutoResumePendingRecord): boolean {
    if (record.consumedAt === undefined) return false;
    const currentNow = now();
    const consumedAtMs = parseResetMs(record.consumedAt);
    if (consumedAtMs === null) return false;
    if (record.resetAt !== null) {
      const resetAtMs = parseResetMs(record.resetAt);
      if (resetAtMs === null) return false;
      if (currentNow - resetAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS && !recordConsumedWindow(resetAtMs)) {
        return false;
      }
    }
    if (currentNow - consumedAtMs <= QUOTA_AUTO_RESUME_MAX_WAIT_MS && !recordNullResetCooldown(consumedAtMs)) {
      return false;
    }
    return true;
  }

  function recordConsumption(task: PendingResume): boolean {
    const consumedAtMs = task.consumedAtMs ?? now();
    if (task.resetAtMs !== null) {
      const recorded = recordConsumedWindow(task.resetAtMs);
      if (recorded) recordNullResetCooldown(consumedAtMs);
      return recorded;
    }
    return recordNullResetCooldown(consumedAtMs);
  }

  function persistConsumption(task: PendingResume): boolean {
    if (recordConsumption(task)) {
      const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
      if (stored !== null && isSameDispatch(stored, task)) {
        safeRemove(STORAGE_KEYS.quotaAutoResumePending);
      }
      return true;
    }
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null || !isSameDispatch(stored, task)) return false;
    if (stored.consumedAt !== undefined) return true;
    if (!task.hasStoredReservation) return false;
    const consumedAt = new Date(task.consumedAtMs ?? now()).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, { ...stored, consumedAt });
    const verified = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    return (
      verified !== null &&
      isSameDispatch(verified, task) &&
      verified.consumedAt !== undefined
    );
  }

  function finishVerifiedConsumption(task: PendingResume): void {
    if (unverifiedConsumptions.delete(task)) {
      adoptStoredUnsettledDispatch();
      maybeStopWatchdog();
    }
  }

  function flushConsumption(task: PendingResume): void {
    if (!unverifiedConsumptions.has(task)) return;
    void withLock(async () => {
      if (!unverifiedConsumptions.has(task)) return;
      if (isExpiredConsumptionTask(task, now()) || persistConsumption(task)) {
        finishVerifiedConsumption(task);
      }
    }).catch(() => {});
  }

  function settleConsumption(task: PendingResume, opts?: { lockHeld?: boolean }): void {
    task.consumptionSettled = true;
    task.consumedAtMs ??= now();
    if (unsettledDispatch === task) {
      unsettledDispatch = undefined;
      task.dueAtMs = null;
      clearTaskTimer(task);
    }
    if (opts?.lockHeld === true) {
      if (isExpiredConsumptionTask(task, now()) || persistConsumption(task)) {
        unverifiedConsumptions.delete(task);
        maybeStopWatchdog();
        return;
      }
      if (!unverifiedConsumptions.has(task)) {
        unverifiedConsumptions.add(task);
        startWatchdog();
      }
      return;
    }
    if (unverifiedConsumptions.has(task)) return;
    unverifiedConsumptions.add(task);
    startWatchdog();
    flushConsumption(task);
  }

  function isExpired(task: PendingResume, atMs: number): boolean {
    const resetAnchorMs = task.resetAtMs ?? task.recoveredAtMs;
    if (resetAnchorMs !== undefined && resetAnchorMs - task.failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS) {
      return true;
    }
    if (task.dispatchedAtMs !== undefined) {
      return (
        (resetAnchorMs === undefined && task.dispatchedAtMs - task.failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS) ||
        atMs - task.dispatchedAtMs > QUOTA_AUTO_RESUME_GRACE_MS
      );
    }
    const graceAnchorMs = task.recoveredAtMs ?? task.resetAtMs ?? undefined;
    if (graceAnchorMs !== undefined) {
      return atMs - graceAnchorMs > QUOTA_AUTO_RESUME_GRACE_MS;
    }
    return atMs - task.failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS;
  }

  function clearTaskTimer(task: PendingResume): void {
    if (task.timer !== undefined) clearTimeout(task.timer);
    task.timer = undefined;
  }

  function stopWatchdog(): void {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', checkOverdue);
  }

  function maybeStopWatchdog(): void {
    if (
      pending === undefined &&
      running === undefined &&
      unverifiedConsumptions.size === 0 &&
      unsettledDispatch === undefined
    ) {
      stopWatchdog();
    }
  }

  function startWatchdog(): void {
    if (ticker === undefined) ticker = setInterval(checkOverdue, QUOTA_AUTO_RESUME_TICK_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', checkOverdue);
  }

  function isCurrent(task: PendingResume): boolean {
    return !task.cancelled && pending === task && isEnabled();
  }

  function dropPending(task: PendingResume, opts: { release?: boolean } = {}): void {
    task.cancelled = true;
    clearTaskTimer(task);
    if (pending === task) pending = undefined;
    if (opts.release !== false) releaseStoredReservation(task);
    maybeStopWatchdog();
  }

  function retainUnsettledDispatch(task: PendingResume): void {
    if (host.cleanupResume === undefined || task.consumptionSettled || unsettledDispatch === task) return;
    task.dispatchedAtMs ??= now();
    unsettledDispatch = task;
    if (task.hasStoredReservation) {
      const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
      if (stored !== null && isSameDispatch(stored, task) && stored.consumedAt === undefined) {
        if (stored.dispatchedAt !== undefined) {
          task.dispatchedAtMs = parseResetMs(stored.dispatchedAt) ?? task.dispatchedAtMs;
        }
      }
      if (
        (stored === null || isSameDispatch(stored, task)) &&
        !writeStoredReservation(task) &&
        !writeStoredReservation(task)
      ) {
        const stale = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
        if (stale !== null && isSameDispatch(stale, task) && stale.consumedAt === undefined) {
          safeRemove(STORAGE_KEYS.quotaAutoResumePending);
        }
      }
    }
    startWatchdog();
    scheduleUnsettledCleanup(task);
  }

  function stopUnsettledCleanup(task: PendingResume): void {
    if (unsettledDispatch === task) unsettledDispatch = undefined;
    task.dueAtMs = null;
    clearTaskTimer(task);
    adoptStoredUnsettledDispatch(task);
    maybeStopWatchdog();
  }

  function finishCleanedUpDispatch(task: PendingResume): void {
    if (unsettledDispatch === task) {
      unsettledDispatch = undefined;
      task.dueAtMs = null;
      clearTaskTimer(task);
    }
    task.dispatchedAtMs = undefined;
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored !== null && isSameDispatch(stored, task) && stored.consumedAt === undefined) {
      safeRemove(STORAGE_KEYS.quotaAutoResumePending);
    }
    adoptStoredUnsettledDispatch(task);
  }

  function adoptStoredUnsettledDispatch(exclude?: PendingResume): void {
    if (unsettledDispatch !== undefined || host.cleanupResume === undefined) return;
    const record = readActiveReservation();
    if (record === null || record.consumedAt !== undefined || record.dispatchedAt === undefined) return;
    if (exclude !== undefined && isSameDispatch(record, exclude)) return;
    if (keepsUnverifiedReservation(record, now())) return;
    if (
      (running !== undefined && isSameReservation(record, running.sessionId, running.failedTurnId)) ||
      (pending !== undefined && isSameReservation(record, pending.sessionId, pending.failedTurnId))
    ) {
      return;
    }
    const next = taskFromRecord(record, { fromStoredDispatch: true });
    if (expiryDeadlineMs(next) - now() <= 1) return;
    if (isEnabled() && hasLock()) {
      restoreDispatchedAfterLock();
      return;
    }
    next.cancelled = true;
    unsettledDispatch = next;
    startWatchdog();
    void settleUnsettledDispatch(next);
  }

  function persistAmbiguousDispatch(task: PendingResume): boolean {
    if (host.cleanupResume === undefined || task.consumptionSettled) return true;
    task.dispatchedAtMs ??= now();
    if (!task.hasStoredReservation) return true;
    if (writeStoredReservation(task) || writeStoredReservation(task)) return true;
    retainUnsettledDispatch(task);
    return false;
  }

  function clearDispatchIntent(task: PendingResume): void {
    if (task.dispatchedAtMs === undefined) return;
    task.dispatchedAtMs = undefined;
    if (!task.hasStoredReservation) return;
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored !== null && isSameDispatch(stored, task)) {
      writeStoredReservation(task, { clearDispatch: true });
    }
  }

  function expiryDeadlineMs(task: PendingResume): number {
    if (task.dispatchedAtMs !== undefined) return task.dispatchedAtMs + QUOTA_AUTO_RESUME_GRACE_MS;
    const graceAnchorMs = task.recoveredAtMs ?? task.resetAtMs ?? undefined;
    return (
      (graceAnchorMs ?? task.failedAt) +
      (graceAnchorMs !== undefined ? QUOTA_AUTO_RESUME_GRACE_MS : QUOTA_AUTO_RESUME_MAX_WAIT_MS)
    );
  }

  function scheduleUnsettledCleanup(task: PendingResume): void {
    const currentNow = now();
    if (isExpired(task, currentNow)) {
      stopUnsettledCleanup(task);
      return;
    }
    const delays = QUOTA_AUTO_RESUME_RETRY_DELAYS_MS;
    const backoff = delays[Math.min(task.retryAttempt, delays.length - 1)]!;
    const remainingMs = expiryDeadlineMs(task) - currentNow;
    if (remainingMs <= 1) {
      stopUnsettledCleanup(task);
      return;
    }
    const delay = Math.min(backoff, remainingMs > 1_000 ? remainingMs - 1_000 : remainingMs - 1);
    task.retryAttempt += 1;
    const dueAtMs = currentNow + delay;
    task.dueAtMs = dueAtMs;
    clearTaskTimer(task);
    task.timer = setTimeout(() => {
      task.timer = undefined;
      void settleUnsettledDispatch(task);
    }, delay);
  }

  async function runUnsettledCleanup(task: PendingResume, lockHeld: boolean): Promise<void> {
    if (unsettledDispatch !== task || host.cleanupResume === undefined) return;
    const currentNow = now();
    if (isExpired(task, currentNow)) {
      stopUnsettledCleanup(task);
      return;
    }
    const launched = await host.cleanupResume(
      task.sessionId,
      {
        turnId: task.failedTurnId,
        resetAt: task.resetAt,
        promptId: task.promptId,
      },
      { mayBeInFlight: true },
    );
    if (unsettledDispatch !== task) return;
    unsettledDispatch = undefined;
    task.dueAtMs = null;
    if (launched) {
      settleConsumption(task, { lockHeld });
    } else {
      const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
      if (stored !== null && isSameDispatch(stored, task)) {
        safeRemove(STORAGE_KEYS.quotaAutoResumePending);
      }
    }
  }

  async function settleUnsettledDispatch(task: PendingResume, opts?: { lockHeld?: boolean }): Promise<void> {
    if (unsettledDispatch !== task || task.cleaningUp || host.cleanupResume === undefined) return;
    const currentNow = now();
    if (isExpired(task, currentNow)) {
      stopUnsettledCleanup(task);
      return;
    }
    if (task.dueAtMs !== null && currentNow < task.dueAtMs) return;
    const shouldGuardWithLock =
      opts?.lockHeld !== true && task.fromStoredDispatch && !task.cancelled && isEnabled() && hasLock();
    task.cleaningUp = true;
    let shouldRestoreAfterLock = false;
    try {
      if (shouldGuardWithLock) {
        await withLock(async () => {
          if (unsettledDispatch !== task) return;
          const latest = readActiveReservation();
          if (
            latest === null ||
            latest.consumedAt !== undefined ||
            latest.dispatchedAt === undefined ||
            !isSameDispatch(latest, task)
          ) {
            unsettledDispatch = undefined;
            task.dueAtMs = null;
            clearTaskTimer(task);
            shouldRestoreAfterLock =
              latest !== null && latest.consumedAt === undefined && latest.dispatchedAt === undefined;
            return;
          }
          await runUnsettledCleanup(task, true);
        });
      } else {
        await runUnsettledCleanup(task, opts?.lockHeld === true);
      }
    } catch {
      if (unsettledDispatch === task) scheduleUnsettledCleanup(task);
    } finally {
      task.cleaningUp = false;
      if (opts?.lockHeld !== true) {
        if (shouldRestoreAfterLock) {
          restore();
        } else if (unsettledDispatch === undefined) {
          adoptStoredUnsettledDispatch(task);
        }
      }
      maybeStopWatchdog();
    }
  }

  function adoptStoredSchedule(task: PendingResume): boolean {
    const stored = readActiveReservation();
    if (stored === null || !isSameReservation(stored, task.sessionId, task.failedTurnId) || stored.resetAt === null) {
      return false;
    }
    if (stored.consumedAt !== undefined) {
      dropPending(task, { release: false });
      return true;
    }
    syncStoredPromptId(task, stored);
    if (stored.dispatchedAt !== undefined) {
      handOffDispatchedReservation(task, stored);
      return true;
    }
    const resetAtMs = parseResetMs(stored.resetAt);
    if (resetAtMs === null || isConsumedWindow(resetAtMs)) {
      dropPending(task);
      return true;
    }
    task.resetAt = stored.resetAt;
    task.resetAtMs = resetAtMs;
    task.recoveredAtMs = stored.recoveredAt === undefined ? undefined : (parseResetMs(stored.recoveredAt) ?? undefined);
    const currentNow = now();
    if (currentNow >= resetAtMs && task.recoveredAtMs === undefined) {
      task.recoveredAtMs = currentNow;
    }
    if (isExpired(task, currentNow)) {
      dropPending(task);
      return true;
    }
    scheduleAt(task, stored.resetAt, resetAtMs, Math.max(currentNow, resetAtMs) + jitterMs());
    return true;
  }

  function scheduleFallbackPoll(task: PendingResume): void {
    if (adoptStoredSchedule(task)) return;
    if (now() - task.failedAt >= QUOTA_AUTO_RESUME_MAX_WAIT_MS) {
      dropPending(task);
      return;
    }
    const delays = QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS;
    const delay = delays[Math.min(task.pollAttempt, delays.length - 1)] ?? QUOTA_AUTO_RESUME_MAX_POLL_MS;
    task.pollAttempt += 1;
    task.dueAtMs = null;
    task.pollDueAtMs = now() + delay;
    if (!persistRefreshedSchedule(task)) return;
    clearTaskTimer(task);
    task.timer = setTimeout(() => {
      task.timer = undefined;
      if (isCurrent(task)) void refreshSchedule(task);
    }, delay);
  }

  function scheduleAt(task: PendingResume, resetAt: string | null, resetAtMs: number | null, dueAtMs: number): void {
    task.resetAt = resetAt;
    task.resetAtMs = resetAtMs;
    if (resetAtMs !== null && resetAtMs > now()) {
      task.recoveredAtMs = undefined;
    }
    task.dueAtMs = dueAtMs;
    task.pollDueAtMs = null;
    if (!persistRefreshedSchedule(task)) return;
    clearTaskTimer(task);
    task.timer = setTimeout(() => {
      task.timer = undefined;
      if (isCurrent(task)) void fire(task);
    }, Math.max(0, dueAtMs - now()));
  }

  async function refreshSchedule(task: PendingResume, opts: { managedVerified?: boolean } = {}): Promise<void> {
    if (!isCurrent(task) || task.refreshing) return;
    task.refreshing = true;
    try {
      if (opts.managedVerified !== true && !(await host.isManagedKimiSession(task.sessionId))) {
        dropPending(task);
        return;
      }
      if (!isCurrent(task)) return;
      const usage = await host.getUsage(task.sessionId);
      if (!isCurrent(task)) return;
      if (!(await reclaimStoredReservation(task))) return;
      const known = knownWindows(usage);
      if (known === null || known.length === 0) {
        scheduleFallbackPoll(task);
        return;
      }
      const exhausted = known.filter((entry) => entry.usedRatio >= 1);
      const currentNow = now();
      if (exhausted.length === 0) {
        if (isNullResetCoolingDown(currentNow, task.failedAt) || currentNow - task.failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS) {
          dropPending(task);
          return;
        }
        if (adoptStoredSchedule(task)) return;
        task.recoveredAtMs = currentNow;
        scheduleAt(task, null, null, currentNow + jitterMs());
        return;
      }
      const resetTimes = exhausted
        .map((entry) => parseResetMs(entry.resetAt))
        .filter((ms): ms is number => ms !== null);
      if (resetTimes.length < exhausted.length) {
        scheduleFallbackPoll(task);
        return;
      }
      const resetAtMs = Math.max(...resetTimes);
      if (
        resetAtMs - task.failedAt > QUOTA_AUTO_RESUME_MAX_WAIT_MS ||
        currentNow - resetAtMs > QUOTA_AUTO_RESUME_GRACE_MS ||
        isConsumedWindow(resetAtMs)
      ) {
        dropPending(task);
        return;
      }
      if (currentNow >= resetAtMs && task.recoveredAtMs === undefined) {
        task.recoveredAtMs = currentNow;
      }
      const dueAtMs = Math.max(currentNow, resetAtMs) + jitterMs();
      scheduleAt(task, new Date(resetAtMs).toISOString(), resetAtMs, dueAtMs);
    } catch {
      try {
        if (isCurrent(task) && (await reclaimStoredReservation(task))) scheduleFallbackPoll(task);
      } catch {
        if (isCurrent(task)) scheduleFallbackPoll(task);
      }
    } finally {
      task.refreshing = false;
    }
  }

  function retryOrGiveUp(task: PendingResume, error: unknown): void {
    if (running === task) running = undefined;
    const currentNow = now();
    const backoff = QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[task.retryAttempt];
    if (backoff === undefined || isExpired(task, currentNow)) {
      task.cancelled = true;
      releaseStoredReservation(task);
      host.onGiveUp?.(task.sessionId, error);
      return;
    }
    const remainingMs = expiryDeadlineMs(task) - currentNow;
    if (remainingMs <= 1) {
      task.cancelled = true;
      releaseStoredReservation(task);
      host.onGiveUp?.(task.sessionId, error);
      return;
    }
    const delay = Math.min(backoff, remainingMs > 1_000 ? remainingMs - 1_000 : remainingMs - 1);
    task.retryAttempt += 1;
    pending = task;
    startWatchdog();
    scheduleAt(task, task.resetAt, task.resetAtMs, currentNow + delay);
  }

  function reschedulePending(
    task: PendingResume,
    resetAt: string | null,
    resetAtMs: number | null,
    dueAtMs: number,
    recoveredAtMs: number | undefined,
  ): 'rescheduled' | 'stop' {
    task.resetAt = resetAt;
    task.resetAtMs = resetAtMs;
    task.recoveredAtMs = recoveredAtMs;
    if (isExpired(task, now())) {
      releaseStoredReservation(task);
      return 'stop';
    }
    pending = task;
    if (running === task) running = undefined;
    startWatchdog();
    scheduleAt(task, resetAt, resetAtMs, dueAtMs);
    return 'rescheduled';
  }

  function reconcileStoredScheduleBeforeFire(task: PendingResume): 'fire' | 'stop' | 'rescheduled' {
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (stored === null || !isSameReservation(stored, task.sessionId, task.failedTurnId)) return 'stop';
    if (stored.consumedAt !== undefined) return 'stop';
    syncStoredPromptId(task, stored);
    if (stored.dispatchedAt !== undefined) {
      if (task.dispatchedAtMs !== undefined) return 'fire';
      task.dispatchedAtMs = parseResetMs(stored.dispatchedAt) ?? undefined;
      retainUnsettledDispatch(task);
      return 'stop';
    }
    const storedResetAtMs = stored.resetAt === null ? null : parseResetMs(stored.resetAt);
    const storedRecoveredAtMs =
      stored.recoveredAt === undefined ? undefined : (parseResetMs(stored.recoveredAt) ?? undefined);
    const currentNow = now();
    if (storedResetAtMs === null && storedRecoveredAtMs === undefined) {
      if (task.resetAtMs !== null && isConsumedWindow(task.resetAtMs)) return 'stop';
      if (task.resetAtMs === null && isNullResetCoolingDown(currentNow, task.failedAt)) return 'stop';
      return 'fire';
    }
    if (storedResetAtMs !== null && isConsumedWindow(storedResetAtMs)) return 'stop';
    if (storedResetAtMs === null && isNullResetCoolingDown(currentNow, task.failedAt)) return 'stop';
    if (storedResetAtMs === task.resetAtMs) {
      if (storedRecoveredAtMs !== undefined) task.recoveredAtMs = storedRecoveredAtMs;
      if (isExpired(task, currentNow)) return 'stop';
      if (task.resetAtMs !== null && currentNow < task.resetAtMs) {
        return reschedulePending(task, task.resetAt, task.resetAtMs, task.resetAtMs + jitterMs(), task.recoveredAtMs);
      }
      return 'fire';
    }
    const recoveredAtMs =
      storedRecoveredAtMs ?? (storedResetAtMs !== null && currentNow >= storedResetAtMs ? currentNow : undefined);
    return reschedulePending(
      task,
      stored.resetAt,
      storedResetAtMs,
      Math.max(currentNow, storedResetAtMs ?? currentNow) + jitterMs(),
      recoveredAtMs,
    );
  }

  async function fire(task: PendingResume): Promise<void> {
    if (!isCurrent(task) || task.dueAtMs === null) return;
    const currentNow = now();
    if (currentNow < task.dueAtMs) {
      scheduleAt(task, task.resetAt, task.resetAtMs, task.dueAtMs);
      return;
    }
    if (isExpired(task, currentNow)) {
      dropExpiredPending(task);
      return;
    }
    clearTaskTimer(task);
    pending = undefined;
    running = task;
    maybeStopWatchdog();
    let failure: { error: unknown; giveUp?: boolean } | undefined;
    const releaseAndStop = (): void => releaseStoredReservation(task);
    const stillEligible = (): boolean =>
      !task.cancelled &&
      isEnabled() &&
      !isExpired(task, now()) &&
      !reservationRevoked(task) &&
      !(task.resetAtMs !== null && isConsumedWindow(task.resetAtMs)) &&
      !(task.resetAtMs === null && isNullResetCoolingDown(now(), task.failedAt));
    const persistPreSubmitDispatch = (): 'ok' | 'ineligible' | 'storage_failed' => {
      if (!stillEligible()) return 'ineligible';
      if (host.cleanupResume === undefined || task.consumptionSettled || !task.hasStoredReservation) return 'ok';
      task.dispatchedAtMs ??= now();
      if (refreshStoredReservation(task) || refreshStoredReservation(task)) return 'ok';
      if (reservationRevoked(task)) {
        task.dispatchedAtMs = undefined;
        return 'ineligible';
      }
      retainUnsettledDispatch(task);
      return 'storage_failed';
    };
    try {
      await withLock(async () => {
        if (task.cancelled || !isEnabled() || reservationRevoked(task)) return;
        if (reconcileStoredScheduleBeforeFire(task) !== 'fire') {
          if (pending !== task) releaseAndStop();
          return;
        }
        if (task.dispatchedAtMs !== undefined && host.cleanupResume !== undefined) {
          task.cleaningUp = true;
          let launched = false;
          try {
            launched = await host.cleanupResume(
              task.sessionId,
              {
                turnId: task.failedTurnId,
                resetAt: task.resetAt,
                promptId: task.promptId,
              },
              { mayBeInFlight: true },
            );
          } finally {
            task.cleaningUp = false;
          }
          if (launched) {
            settleConsumption(task, { lockHeld: true });
            return;
          }
          if (!stillEligible() || unsettledDispatch === task) {
            finishCleanedUpDispatch(task);
            return;
          }
          task.dispatchedAtMs = undefined;
          if (!rotatePromptId(task)) {
            releaseAndStop();
            return;
          }
          if (!stillEligible()) {
            releaseAndStop();
            return;
          }
        }
        if (!(await host.isManagedKimiSession(task.sessionId))) {
          releaseAndStop();
          return;
        }
        if (task.cancelled || !isEnabled()) return;
        const ready = await host.checkSessionReady(task.sessionId, task.failedTurnId, task.promptId);
        if (task.cancelled || !isEnabled()) return;
        if (!ready) {
          if (
            (task.retryAttempt > 0 || task.restored) &&
            host.confirmSessionResumed !== undefined &&
            stillEligible() &&
            (await host.confirmSessionResumed(task.sessionId, task.failedTurnId, task.promptId))
          ) {
            if (stillEligible()) settleConsumption(task, { lockHeld: true });
            return;
          }
          releaseAndStop();
          return;
        }
        if (reservationRevoked(task)) return;
        if (reconcileStoredScheduleBeforeFire(task) !== 'fire') {
          if (pending !== task) releaseAndStop();
          return;
        }
        let resumed = false;
        let dispatchHookCompleted = false;
        const submitRetryAttempt = task.retryAttempt;
        try {
          resumed = await host.submitResume(
            task.sessionId,
            {
              turnId: task.failedTurnId,
              resetAt: task.resetAt,
              promptId: task.promptId,
            },
            {
              isCancelled: () => !stillEligible(),
              recheckReady: async () => {
                if (!stillEligible()) return false;
                if (!(await host.checkSessionReady(task.sessionId, task.failedTurnId, task.promptId))) return false;
                return stillEligible();
              },
              onBeforeSubmit: () => {
                const persisted = persistPreSubmitDispatch();
                if (persisted === 'ineligible') {
                  throw new QuotaAutoResumeTerminalError('Quota auto-resume is no longer eligible');
                }
                if (persisted === 'storage_failed') {
                  throw new QuotaAutoResumeUnsentDispatchError('Failed to persist quota auto-resume dispatch intent');
                }
                dispatchHookCompleted = true;
              },
            },
          );
        } catch (err) {
          if (err instanceof QuotaAutoResumeUnsentDispatchError) {
            stopUnsettledCleanup(task);
            task.dispatchedAtMs = undefined;
            task.retryAttempt = submitRetryAttempt;
            if (task.cancelled || !isEnabled()) {
              releaseAndStop();
              return;
            }
            const restoredReservation = writeStoredReservation(task, { clearDispatch: true });
            if (!restoredReservation) releaseStoredReservation(task);
            failure = { error: err, giveUp: !restoredReservation };
            return;
          }
          if (err instanceof QuotaAutoResumeTerminalError) {
            if (unsettledDispatch === task) return;
            clearDispatchIntent(task);
            if (!stillEligible()) return;
            const rotated = rotatePromptId(task);
            failure = { error: err, giveUp: !rotated };
            return;
          }
          if (!dispatchHookCompleted) {
            if (!stillEligible()) {
              releaseAndStop();
              return;
            }
            failure = { error: err };
            return;
          }
          if (host.confirmSessionResumed === undefined) {
            if (!stillEligible()) return;
            failure = { error: err };
            return;
          }
          if (!isPromptIdConflict(err) && !persistAmbiguousDispatch(task)) {
            return;
          }
          let confirmed = false;
          try {
            confirmed = await host.confirmSessionResumed(task.sessionId, task.failedTurnId, task.promptId);
          } catch (confirmErr) {
            if (!stillEligible()) {
              retainUnsettledDispatch(task);
              return;
            }
            failure = { error: confirmErr };
            return;
          }
          if (confirmed) {
            resumed = true;
          } else {
            if (!stillEligible()) {
              retainUnsettledDispatch(task);
              return;
            }
            if (isPromptIdConflict(err) && host.cleanupResume !== undefined) {
              if (!persistAmbiguousDispatch(task)) return;
              let conflictingLaunched = false;
              task.cleaningUp = true;
              try {
                conflictingLaunched = await host.cleanupResume(task.sessionId, {
                  turnId: task.failedTurnId,
                  resetAt: task.resetAt,
                  promptId: task.promptId,
                });
              } catch (cleanupErr) {
                if (!stillEligible()) {
                  retainUnsettledDispatch(task);
                  return;
                }
                failure = { error: cleanupErr };
                return;
              } finally {
                task.cleaningUp = false;
              }
              if (conflictingLaunched) {
                settleConsumption(task, { lockHeld: true });
                return;
              }
              if (!stillEligible() || unsettledDispatch === task) {
                finishCleanedUpDispatch(task);
                return;
              }
              clearDispatchIntent(task);
            }
            const rotated = !isPromptIdConflict(err) || rotatePromptId(task);
            failure = { error: err, giveUp: !rotated };
            return;
          }
        }
        if (resumed || task.consumptionSettled) {
          settleConsumption(task, { lockHeld: true });
          return;
        }
        if (unsettledDispatch === task) {
          unsettledDispatch = undefined;
          task.dueAtMs = null;
          clearTaskTimer(task);
        }
        clearDispatchIntent(task);
        releaseAndStop();
      });
      if (failure !== undefined && !task.cancelled && isEnabled()) {
        if (failure.giveUp === true) {
          task.cancelled = true;
          releaseStoredReservation(task);
          host.onGiveUp?.(task.sessionId, failure.error);
          maybeStopWatchdog();
        } else {
          retryOrGiveUp(task, failure.error);
        }
      }
    } catch (err) {
      if (!task.cancelled && isEnabled()) {
        retryOrGiveUp(task, err);
      } else if (task.dispatchedAtMs !== undefined) {
        retainUnsettledDispatch(task);
      }
    } finally {
      if (running === task) {
        running = undefined;
        if ((task.cancelled || !isEnabled()) && task.dispatchedAtMs !== undefined && !task.consumptionSettled) {
          retainUnsettledDispatch(task);
        }
      }
      maybeStopWatchdog();
    }
  }

  function checkOverdue(): void {
    const currentNow = now();
    for (const task of unverifiedConsumptions) {
      if (isExpiredConsumptionTask(task, currentNow)) {
        finishVerifiedConsumption(task);
      } else {
        flushConsumption(task);
      }
    }
    const cleanup = unsettledDispatch;
    if (cleanup !== undefined && !cleanup.cleaningUp) {
      if (isExpired(cleanup, currentNow)) {
        stopUnsettledCleanup(cleanup);
      } else if (cleanup.dueAtMs !== null && currentNow >= cleanup.dueAtMs) {
        clearTaskTimer(cleanup);
        void settleUnsettledDispatch(cleanup);
      }
    }
    const task = pending;
    if (task === undefined) return;
    if (!isEnabled()) {
      clearAll();
      return;
    }
    if (isExpired(task, currentNow)) {
      dropExpiredPending(task);
      return;
    }
    if (task.dueAtMs !== null && currentNow >= task.dueAtMs) {
      clearTaskTimer(task);
      void fire(task);
    } else if (task.pollDueAtMs !== null && currentNow >= task.pollDueAtMs && !task.refreshing) {
      clearTaskTimer(task);
      void refreshSchedule(task);
    }
  }

  function handleTurnFailed(
    sessionId: string,
    failedTurnId: string,
    error: ConversationError | undefined,
    endedAt?: string,
    ordinal?: number,
  ): boolean {
    const turnObservation = consumeTurnCancelSnapshot(sessionId, failedTurnId);
    if (!isEnabled()) {
      if (turnObservation !== undefined) turnObservation.cleared = true;
      return false;
    }
    pruneStalePending();
    if (pending !== undefined || running !== undefined) {
      if (turnObservation !== undefined) turnObservation.cleared = true;
      return false;
    }
    if (!isManagedQuotaError(error)) {
      if (turnObservation !== undefined) turnObservation.cleared = true;
      return false;
    }
    const validOrdinal = normalizeTurnOrdinal(ordinal);
    if (turnObservation !== undefined && validOrdinal !== undefined && turnObservation.turnOrdinal === undefined) {
      turnObservation.turnOrdinal = validOrdinal;
    }
    const failedOrdinal = validOrdinal ?? turnObservation?.turnOrdinal;
    const currentNow = now();
    const parsedEndedAt = endedAt === undefined ? NaN : Date.parse(endedAt);
    const failedAt = Number.isFinite(parsedEndedAt) ? Math.min(parsedEndedAt, currentNow) : currentNow;
    const baseSnapRaw = turnObservation?.snapshot ?? snapshotCancelState(sessionId, failedOrdinal);
    const baseSnap =
      failedOrdinal !== undefined && baseSnapRaw.turnOrdinal === undefined
        ? { ...baseSnapRaw, turnOrdinal: failedOrdinal }
        : baseSnapRaw;
    if (
      (turnObservation !== undefined && isAdmissionCancelled(sessionId, baseSnap, failedTurnId, failedOrdinal)) ||
      (turnObservation === undefined &&
        (isAdmissionCancelled(sessionId, baseSnap, failedTurnId, failedOrdinal) ||
          (Number.isFinite(parsedEndedAt) && isCancelledAfter(sessionId, baseSnap, failedAt))))
    ) {
      if (turnObservation !== undefined) turnObservation.cleared = true;
      return false;
    }
    const promptId = stablePromptId(`kimi-quota-auto-resume:${sessionId}:${failedTurnId}`);
    const token = (checkSeq += 1);
    checkingSessions.set(sessionId, { token, failedTurnId, promptId });
    host.onAdmissionChecking?.(sessionId, failedTurnId, true);
    const directFenceReady =
      turnObservation !== undefined
        ? undefined
        : withLock(async () => {
            if (checkingSessions.get(sessionId)?.token !== token) return baseSnap;
            const fenceGen = ensureObservedSessionFenceLocked(
              sessionId,
              currentNow,
              baseSnap,
              failedTurnId,
              failedOrdinal,
            );
            if (fenceGen === null || checkingSessions.get(sessionId)?.token !== token) return baseSnap;
            return {
              ...baseSnap,
              sessionFenceGen: fenceGen,
            };
          }).catch(() => baseSnap);
    const settleAdmission = (admitted: boolean): void => {
      host.onAdmissionChecking?.(sessionId, failedTurnId, false);
      host.onAdmissionSettled?.(sessionId, failedTurnId, admitted);
    };
    void (async () => {
      let managed = false;
      let lookupFailed = false;
      try {
        managed = await host.isManagedKimiSession(sessionId);
      } catch {
        lookupFailed = true;
      }
      let identity: string | undefined;
      let identityCaptureFailed = false;
      if (host.captureIdentity !== undefined) {
        try {
          identity = await host.captureIdentity(sessionId, failedTurnId);
          identityCaptureFailed = identity === undefined;
        } catch {
          identity = undefined;
          identityCaptureFailed = true;
        }
      }
      let cancelSnap = baseSnap;
      if (turnObservation !== undefined) {
        if (turnObservation.fenceReady !== undefined) {
          await turnObservation.fenceReady;
        }
        cancelSnap = turnObservation.snapshot;
      } else if (directFenceReady !== undefined) {
        cancelSnap = await directFenceReady;
      }
      const finalOrdinal = failedOrdinal ?? turnObservation?.turnOrdinal ?? cancelSnap.turnOrdinal;
      if (finalOrdinal !== undefined && cancelSnap.turnOrdinal === undefined) {
        cancelSnap = { ...cancelSnap, turnOrdinal: finalOrdinal };
      }
      if (checkingSessions.get(sessionId)?.token !== token) {
        settleAdmission(false);
        return;
      }
      checkingSessions.delete(sessionId);
      if (isAdmissionCancelled(sessionId, cancelSnap, failedTurnId, finalOrdinal)) {
        settleAdmission(false);
        return;
      }
      if (!isEnabled() || (!managed && !lookupFailed)) {
        settleAdmission(false);
        return;
      }
      pruneStalePending();
      if (pending !== undefined || running !== undefined) {
        settleAdmission(false);
        return;
      }
      if (identityCaptureFailed) {
        settleAdmission(false);
        host.onGiveUp?.(sessionId, new Error('Failed to capture account identity for quota auto-resume'));
        return;
      }
      const task: PendingResume = {
        sessionId,
        failedTurnId,
        promptId,
        failedAt,
        identity,
        resetAt: null,
        resetAtMs: null,
        recoveredAtMs: undefined,
        dispatchedAtMs: undefined,
        consumedAtMs: undefined,
        dueAtMs: null,
        pollDueAtMs: null,
        pollAttempt: 0,
        retryAttempt: 0,
        refreshing: false,
        cleaningUp: false,
        cancelled: false,
        restored: false,
        fromStoredDispatch: false,
        hasStoredReservation: false,
        consumptionSettled: false,
        timer: undefined,
      };
      pending = task;
      startWatchdog();
      const claim = await claimReservation(task, cancelSnap);
      if (claim !== 'claimed' || !isCurrent(task)) {
        const storageFailed = claim === 'storage_failed' && isCurrent(task);
        if (isCurrent(task)) dropPending(task, { release: false });
        settleAdmission(false);
        if (storageFailed) {
          host.onGiveUp?.(sessionId, new Error('Failed to persist quota auto-resume reservation'));
        }
        return;
      }
      settleAdmission(true);
      if (lookupFailed) {
        scheduleFallbackPoll(task);
        return;
      }
      await refreshSchedule(task, { managedVerified: true });
    })();
    return true;
  }

  function markTurnStarted(sessionId: string, promptId?: string): void {
    const matches = (task: PendingResume | undefined): boolean =>
      task?.sessionId === sessionId && (promptId === undefined || task.promptId === promptId);
    const task = matches(running) ? running : matches(unsettledDispatch) ? unsettledDispatch : undefined;
    if (task === undefined || task.cleaningUp) return;
    if (running === task) running = undefined;
    if (unsettledDispatch === task) {
      unsettledDispatch = undefined;
      task.dueAtMs = null;
      clearTaskTimer(task);
    }
    settleConsumption(task);
    maybeStopWatchdog();
  }

  function cancelRunning(task: PendingResume): void {
    task.cancelled = true;
    if (task.dispatchedAtMs === undefined || task.consumptionSettled || host.cleanupResume === undefined) {
      releaseStoredReservation(task);
      return;
    }
    if (running === task) running = undefined;
    retainUnsettledDispatch(task);
  }

  function cancelOtherTurns(sessionId: string, activeTurnId: string, ordinal?: number): void {
    if (sessionId === '' || activeTurnId === '') return;
    const observedAt = now();
    const validOrdinal = normalizeTurnOrdinal(ordinal);
    if (validOrdinal !== undefined) {
      const runningEntry = runningTurnCancelSnaps.get(turnCancelKey(sessionId, activeTurnId));
      if (runningEntry !== undefined && runningEntry.turnOrdinal === undefined) {
        runningEntry.turnOrdinal = validOrdinal;
        if (runningEntry.snapshot.turnOrdinal === undefined) {
          runningEntry.snapshot = {
            ...runningEntry.snapshot,
            turnOrdinal: validOrdinal,
          };
        }
      }
    }
    const storageKey = observedSessionStorageKey(sessionId);
    const storedRaw = readCancelToken(storageKey);
    const stored = parseObservedSessionRecord(storedRaw);
    const explicitRaw = readCancelToken(cancelSessionStorageKey(sessionId));
    const explicit = parseExplicitCancelRecord(explicitRaw);
    const local = readLocalObservedTurns(sessionId, storedRaw, explicitRaw, explicit);
    const currentMaxOrdinal =
      stored.maxOrdinal !== undefined && local?.maxOrdinal !== undefined
        ? Math.max(stored.maxOrdinal, local.maxOrdinal)
        : (stored.maxOrdinal ?? local?.maxOrdinal);
    if (validOrdinal !== undefined && currentMaxOrdinal !== undefined && validOrdinal < currentMaxOrdinal) {
      return;
    }

    const checking = checkingSessions.get(sessionId);
    if (checking !== undefined && checking.failedTurnId !== activeTurnId) {
      checkingSessions.delete(sessionId);
    }
    if (pending?.sessionId === sessionId && pending.failedTurnId !== activeTurnId) {
      dropPending(pending);
    }
    if (running?.sessionId === sessionId && running.failedTurnId !== activeTurnId) {
      cancelRunning(running);
    }
    if (unsettledDispatch?.sessionId === sessionId && unsettledDispatch.failedTurnId !== activeTurnId) {
      unsettledDispatch.cancelled = true;
    }
    releaseMatchingStoredReservation(
      (record) => record.sessionId === sessionId && record.failedTurnId !== activeTurnId,
    );

    const nextMaxOrdinal =
      validOrdinal === undefined
        ? currentMaxOrdinal
        : currentMaxOrdinal === undefined
          ? validOrdinal
          : Math.max(currentMaxOrdinal, validOrdinal);

    const nextLocalTurns = upsertObservedTurn(local?.seenTurns ?? [], activeTurnId, validOrdinal);
    localObservedTurns.set(sessionId, {
      globalToken: readCancelToken(STORAGE_KEYS.quotaAutoResumeCancel),
      explicitToken: explicit.explicitToken,
      evictToken: readCancelToken(CANCEL_EVICT_STORAGE_KEY),
      observedEvictToken: readCancelToken(OBSERVED_EVICT_STORAGE_KEY),
      maxOrdinal: nextMaxOrdinal,
      seenTurns: nextLocalTurns,
    });
    while (localObservedTurns.size > MAX_TURN_CANCEL_SNAPSHOTS) {
      const oldest = localObservedTurns.keys().next().value;
      if (oldest === undefined || oldest === sessionId) break;
      localObservedTurns.delete(oldest);
    }

    const alreadyStored =
      hasObservedTurn(stored.seenTurns, activeTurnId, validOrdinal) &&
      (nextMaxOrdinal === undefined || stored.maxOrdinal === nextMaxOrdinal);
    if (alreadyStored || !hasLock()) return;

    const cancelSnap = snapshotCancelState(sessionId);
    void withLock(async () => {
      if (isExplicitCancelChanged(sessionId, cancelSnap)) return;
      const freshObservedRaw = readCancelToken(storageKey);
      const freshStored = parseObservedSessionRecord(freshObservedRaw);
      const freshExplicitRaw = readCancelToken(cancelSessionStorageKey(sessionId));
      const freshExplicit = parseExplicitCancelRecord(freshExplicitRaw);
      const freshLocal = readLocalObservedTurns(sessionId, freshObservedRaw, freshExplicitRaw, freshExplicit);
      const freshMaxOrdinal =
        freshStored.maxOrdinal !== undefined && freshLocal?.maxOrdinal !== undefined
          ? Math.max(freshStored.maxOrdinal, freshLocal.maxOrdinal)
          : (freshStored.maxOrdinal ?? freshLocal?.maxOrdinal);
      if (validOrdinal !== undefined && freshMaxOrdinal !== undefined && validOrdinal < freshMaxOrdinal) {
        return;
      }
      const mergedMaxOrdinal =
        validOrdinal === undefined
          ? freshStored.maxOrdinal
          : freshStored.maxOrdinal === undefined
            ? validOrdinal
            : Math.max(freshStored.maxOrdinal, validOrdinal);
      const alreadyPersisted =
        hasObservedTurn(freshStored.seenTurns, activeTurnId, validOrdinal) &&
        (mergedMaxOrdinal === undefined || freshStored.maxOrdinal === mergedMaxOrdinal);
      if (alreadyPersisted) return;
      const nextStoredTurns = upsertObservedTurn(freshStored.seenTurns, activeTurnId, validOrdinal);
      writeObservedSessionRecordLocked(
        storageKey,
        sessionId,
        freshStored,
        observedAt,
        mergedMaxOrdinal,
        nextStoredTurns,
        cancelSnap,
      );
    }).catch(() => undefined);
  }

  function cancelSession(sessionId: string): void {
    const knownTurnsBySession = new Map<string, readonly string[]>([
      [sessionId, collectKnownTurnsForSession(sessionId)],
    ]);
    const cancelOpts = { sessionIds: [sessionId], knownTurnsBySession };
    const persisted = recordCancellation(cancelOpts);
    localObservedTurns.delete(sessionId);
    checkingSessions.delete(sessionId);
    if (pending?.sessionId === sessionId) dropPending(pending);
    if (running?.sessionId === sessionId) cancelRunning(running);
    if (unsettledDispatch?.sessionId === sessionId) unsettledDispatch.cancelled = true;
    releaseMatchingStoredReservation((record) => record.sessionId === sessionId);
    if (!persisted) recordCancellation(cancelOpts);
  }

  function clearAll(shouldClear?: (sessionId: string) => boolean): void {
    const isGlobal = shouldClear === undefined;
    const predicate = shouldClear ?? (() => true);
    const sessionIds = isGlobal ? [] : collectSessionIdsFor(predicate);
    const knownTurnsBySession = new Map<string, readonly string[]>();
    for (const sid of sessionIds) {
      knownTurnsBySession.set(sid, collectKnownTurnsForSession(sid));
    }
    const cancelOpts = isGlobal ? { global: true } : { sessionIds, knownTurnsBySession };
    const shouldRecord = isGlobal || sessionIds.length > 0;
    const persisted = shouldRecord ? recordCancellation(cancelOpts) : true;
    if (isGlobal) {
      localObservedTurns.clear();
    } else {
      for (const sid of localObservedTurns.keys()) {
        if (predicate(sid)) localObservedTurns.delete(sid);
      }
    }
    for (const sessionId of checkingSessions.keys()) {
      if (predicate(sessionId)) checkingSessions.delete(sessionId);
    }
    if (pending !== undefined && predicate(pending.sessionId)) dropPending(pending);
    if (running !== undefined && predicate(running.sessionId)) cancelRunning(running);
    if (unsettledDispatch !== undefined && predicate(unsettledDispatch.sessionId)) unsettledDispatch.cancelled = true;
    releaseMatchingStoredReservation((record) => predicate(record.sessionId));
    if (shouldRecord && !persisted) recordCancellation(cancelOpts);
    maybeStopWatchdog();
  }

  function pendingReservationForSession(
    sessionId: string,
  ): { readonly failedTurnId: string; readonly promptId: string } | undefined {
    const task =
      pending?.sessionId === sessionId ? pending : running?.sessionId === sessionId ? running : undefined;
    if (task !== undefined) {
      return task.dispatchedAtMs === undefined
        ? { failedTurnId: task.failedTurnId, promptId: task.promptId }
        : undefined;
    }
    const checking = checkingSessions.get(sessionId);
    if (checking !== undefined) {
      return { failedTurnId: checking.failedTurnId, promptId: checking.promptId };
    }
    const stored = parseStoredReservation(safeGetString(STORAGE_KEYS.quotaAutoResumePending));
    if (
      stored === null ||
      stored.sessionId !== sessionId ||
      stored.consumedAt !== undefined ||
      stored.dispatchedAt !== undefined
    ) {
      return undefined;
    }
    return {
      failedTurnId: stored.failedTurnId,
      promptId: stored.promptId ?? stablePromptId(`kimi-quota-auto-resume:${stored.sessionId}:${stored.failedTurnId}`),
    };
  }

  return {
    observeTurnRunning,
    clearTurnObservation,
    handleTurnFailed,
    markTurnStarted,
    cancelOtherTurns,
    cancelSession,
    clearAll,
    restore,
    pendingReservationForSession,
    hasPending: () => pending !== undefined || running !== undefined,
  };
}
