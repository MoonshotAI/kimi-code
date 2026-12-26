import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { normalizeSessionDirs, sessionWorkDir } from '#/session/workspaceContext/workspaceRoots';
import { lostProjectId, parseClientKind, parseVisibility, visibilityMask, type ClientKind, type VisibilityClientKind } from '#/app/clientKind/clientKind';

import { CHILD_SESSION_KIND, CHILD_SESSION_KIND_KEY, type SessionSummary } from './sessionIndex';
import { SESSION_INDEX_DIRTY_DIR } from './sessionIndexDirtyJournal';

const META_SCOPE = 'session-meta';
const META_KEY = 'state.json';

export const SESSION_INDEX_SCAN_CACHE_DIR = '.index-cache';

const SCAN_CACHE_KEY = 'scan.json';
const SCAN_CACHE_VERSION = 4;

export interface SessionScanCacheEntry {
  readonly projectId: string;
  readonly meta: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly primaryDir?: string;
  readonly summary: SessionSummary;
}

interface SessionScanCacheFile {
  readonly version: number;
  readonly sessions: Record<string, SessionScanCacheEntry>;
}

export interface SessionStateFileStat {
  readonly meta: string;
  readonly mtimeMs: number;
  readonly size: number;
}

function scanCacheScope(sessionsScope: string): string {
  return `${sessionsScope}/${SESSION_INDEX_SCAN_CACHE_DIR}`;
}

function isScanCacheEntryShape(value: unknown): value is SessionScanCacheEntry {
  if (value === null || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  const summary = entry['summary'];
  return (
    typeof entry['projectId'] === 'string' &&
    typeof entry['meta'] === 'string' &&
    typeof entry['mtimeMs'] === 'number' &&
    Number.isFinite(entry['mtimeMs']) &&
    typeof entry['size'] === 'number' &&
    Number.isFinite(entry['size']) &&
    (entry['primaryDir'] === undefined || typeof entry['primaryDir'] === 'string') &&
    summary !== null &&
    typeof summary === 'object' &&
    typeof (summary as Record<string, unknown>)['id'] === 'string' &&
    typeof (summary as Record<string, unknown>)['projectId'] === 'string' &&
    typeof (summary as Record<string, unknown>)['createdAt'] === 'number' &&
    typeof (summary as Record<string, unknown>)['updatedAt'] === 'number' &&
    typeof (summary as Record<string, unknown>)['archived'] === 'boolean'
  );
}

export async function readSessionScanCache(
  storage: IFileSystemStorageService,
  sessionsScope: string,
): Promise<Map<string, SessionScanCacheEntry>> {
  const out = new Map<string, SessionScanCacheEntry>();
  try {
    const bytes = await storage.read(scanCacheScope(sessionsScope), SCAN_CACHE_KEY);
    if (bytes === undefined) return out;
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as SessionScanCacheFile;
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      parsed.version !== SCAN_CACHE_VERSION ||
      parsed.sessions === null ||
      typeof parsed.sessions !== 'object'
    ) {
      return out;
    }
    for (const [id, entry] of Object.entries(parsed.sessions)) {
      if (isScanCacheEntryShape(entry)) out.set(id, entry);
    }
  } catch {
    out.clear();
  }
  return out;
}

export async function writeSessionScanCache(
  storage: IFileSystemStorageService,
  sessionsScope: string,
  entries: ReadonlyMap<string, SessionScanCacheEntry>,
): Promise<void> {
  const file: SessionScanCacheFile = {
    version: SCAN_CACHE_VERSION,
    sessions: Object.fromEntries(entries),
  };
  await storage.write(
    scanCacheScope(sessionsScope),
    SCAN_CACHE_KEY,
    new TextEncoder().encode(JSON.stringify(file)),
  );
}

export async function statSessionStateFile(
  storage: IFileSystemStorageService,
  sessionsScope: string,
  projectId: string,
  sessionId: string,
): Promise<SessionStateFileStat | undefined> {
  for (const meta of [META_KEY, `${META_SCOPE}/${META_KEY}`]) {
    const scope =
      meta === META_KEY
        ? `${sessionsScope}/${projectId}/${sessionId}`
        : `${sessionsScope}/${projectId}/${sessionId}/${META_SCOPE}`;
    try {
      const [mtimeMs, size] = await Promise.all([
        storage.mtime(scope, META_KEY),
        storage.size(scope, META_KEY),
      ]);
      if (mtimeMs === undefined || size === undefined) continue;
      return { meta, mtimeMs, size };
    } catch {
      continue;
    }
  }
  return undefined;
}

export function parseTime(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

export function parseTurnOutcome(value: unknown): 'completed' | 'cancelled' | 'failed' | undefined {
  return value === 'completed' || value === 'cancelled' || value === 'failed' ? value : undefined;
}

export function recoverCwd(meta: Record<string, unknown>): string | undefined {
  if (typeof meta['cwd'] === 'string' && meta['cwd'].length > 0) return meta['cwd'];
  if (typeof meta['workDir'] === 'string' && meta['workDir'].length > 0) {
    return meta['workDir'];
  }
  const custom = meta['custom'];
  if (custom !== null && typeof custom === 'object' && !Array.isArray(custom)) {
    const fromCustom = (custom as Record<string, unknown>)['cwd'];
    if (typeof fromCustom === 'string' && fromCustom.length > 0) return fromCustom;
  }
  return undefined;
}

export function parseAdditionalDirs(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const dirs = value.filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
  return dirs.length === 0 ? undefined : dirs;
}

export function buildSessionSummary(fields: {
  id: string;
  projectId: string;
  cwd?: string;
  environmentId?: string;
  environmentCwd?: string;
  additionalDirs?: readonly string[];
  title?: string;
  lastPrompt?: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  archivedAt?: number;
  custom?: Record<string, unknown>;
  lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  clientKind?: ClientKind;
  visibility?: readonly VisibilityClientKind[];
  kimiProjectId?: string;
}): SessionSummary {
  return {
    id: fields.id,
    projectId: fields.projectId,
    cwd: fields.cwd,
    environmentId: fields.environmentId,
    environmentCwd: fields.environmentCwd,
    additionalDirs: fields.additionalDirs,
    title: fields.title,
    lastPrompt: fields.lastPrompt,
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    archived: fields.archived,
    archivedAt: fields.archivedAt,
    custom: fields.custom,
    lastTurnReason: fields.lastTurnReason,
    clientKind: fields.clientKind,
    visibility: fields.visibility,
    ...(fields.kimiProjectId === undefined ? {} : { kimiProjectId: fields.kimiProjectId }),
  };
}

export function summaryMatchesChildOf(
  summary: SessionSummary,
  parentId: string | undefined,
): boolean {
  if (parentId === undefined) return true;
  const custom = summary.custom;
  return (
    custom?.['parent_session_id'] === parentId &&
    custom?.[CHILD_SESSION_KIND_KEY] === CHILD_SESSION_KIND
  );
}

export function summaryEquals(a: SessionSummary, b: SessionSummary): boolean {
  return (
    a.id === b.id &&
    a.projectId === b.projectId &&
    a.cwd === b.cwd &&
    a.environmentId === b.environmentId &&
    a.environmentCwd === b.environmentCwd &&
    JSON.stringify(a.additionalDirs) === JSON.stringify(b.additionalDirs) &&
    a.title === b.title &&
    a.lastPrompt === b.lastPrompt &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.archived === b.archived &&
    a.archivedAt === b.archivedAt &&
    a.lastTurnReason === b.lastTurnReason &&
    a.clientKind === b.clientKind &&
    a.kimiProjectId === b.kimiProjectId &&
    visibilityEquals(a.visibility, b.visibility) &&
    JSON.stringify(a.custom) === JSON.stringify(b.custom)
  );
}

function visibilityEquals(
  a: readonly VisibilityClientKind[] | undefined,
  b: readonly VisibilityClientKind[] | undefined,
): boolean {
  return visibilityMask(a) === visibilityMask(b);
}

export async function listProjectIds(
  storage: IFileSystemStorageService,
  sessionsScope: string,
): Promise<readonly string[]> {
  try {
    return (await storage.list(sessionsScope)).filter(
      (entry) => entry !== SESSION_INDEX_DIRTY_DIR && entry !== SESSION_INDEX_SCAN_CACHE_DIR,
    );
  } catch {
    return [];
  }
}

export async function listSessionIds(
  storage: IFileSystemStorageService,
  sessionsScope: string,
  projectId: string,
): Promise<readonly string[]> {
  try {
    return await storage.list(`${sessionsScope}/${projectId}`);
  } catch {
    return [];
  }
}

export async function readSessionSummary(
  docs: IAtomicDocumentStore,
  sessionsScope: string,
  projectId: string,
  sessionId: string,
  primaryDir?: string,
): Promise<SessionSummary | undefined> {
  const base = `${sessionsScope}/${projectId}/${sessionId}`;
  const meta = (await readMeta(docs, base)) ?? (await readMeta(docs, `${base}/${META_SCOPE}`));
  if (meta === undefined) return undefined;
  const rawCustom = meta['custom'];
  const custom =
    rawCustom !== null && typeof rawCustom === 'object' && !Array.isArray(rawCustom)
      ? (rawCustom as Record<string, unknown>)
      : undefined;
  const environmentId = typeof meta['environmentId'] === 'string' ? meta['environmentId'] : undefined;
  const placement = normalizeSessionDirs({
    cwd: recoverCwd(meta),
    environmentId,
    environmentCwd: typeof meta['environmentCwd'] === 'string' ? meta['environmentCwd'] : undefined,
  });
  return buildSessionSummary({
    id: sessionId,
    projectId,
    cwd: sessionWorkDir(placement, primaryDir),
    environmentId,
    environmentCwd: placement.environmentCwd,
    additionalDirs: parseAdditionalDirs(meta['additionalDirs']),
    title: typeof meta['title'] === 'string' ? meta['title'] : undefined,
    lastPrompt: typeof meta['lastPrompt'] === 'string' ? meta['lastPrompt'] : undefined,
    createdAt: parseTime(meta['createdAt']),
    updatedAt: parseTime(meta['updatedAt']),
    archived: meta['archived'] === true,
    archivedAt: meta['archivedAt'] === undefined ? undefined : parseTime(meta['archivedAt']),
    custom,
    lastTurnReason: parseTurnOutcome(meta['lastTurnReason']),
    clientKind: parseClientKind(meta['clientKind']),
    visibility: parseVisibility(meta['visibility']),
    kimiProjectId: typeof meta['kimiProjectId'] === 'string' && meta['kimiProjectId'].length > 0 ? meta['kimiProjectId'] : undefined,
  });
}

async function readMeta(
  docs: IAtomicDocumentStore,
  scope: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await docs.get<Record<string, unknown>>(scope, META_KEY);
  } catch {
    return undefined;
  }
}

export async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R | undefined>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      const value = await fn(item);
      if (value !== undefined) out.push(value);
    }
  });
  await Promise.all(workers);
  return out;
}

export class SessionScanCache {
  private readonly entries = new Map<string, SessionScanCacheEntry>();
  private readonly inflight = new Map<string, Promise<SessionSummary | undefined>>();
  private warmPromise: Promise<void> | undefined;

  constructor(
    private readonly storage: IFileSystemStorageService,
    private readonly docs: IAtomicDocumentStore,
    private readonly sessionsScope: string,
  ) {}

  invalidate(sessionId?: string): void {
    if (sessionId === undefined) {
      this.entries.clear();
      this.inflight.clear();
      return;
    }
    this.entries.delete(sessionId);
    this.inflight.delete(sessionId);
  }

  async resolve(
    projectId: string,
    sessionId: string,
    primaryDir: string | undefined,
  ): Promise<SessionSummary | undefined> {
    this.warmPromise ??= readSessionScanCache(this.storage, this.sessionsScope).then((persisted) => {
      for (const [id, entry] of persisted) {
        if (!this.entries.has(id)) this.entries.set(id, entry);
      }
    });
    await this.warmPromise;
    const stat = await statSessionStateFile(this.storage, this.sessionsScope, projectId, sessionId);
    if (stat === undefined) {
      this.entries.delete(sessionId);
      return undefined;
    }
    const cached = this.entries.get(sessionId);
    if (
      cached !== undefined &&
      cached.projectId === projectId &&
      cached.meta === stat.meta &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      cached.primaryDir === primaryDir &&
      !lostProjectId(cached.summary)
    ) {
      return normalizeSessionDirs(cached.summary);
    }
    const pending = this.inflight.get(sessionId);
    if (pending !== undefined) return pending;
    const read = readSessionSummary(
      this.docs,
      this.sessionsScope,
      projectId,
      sessionId,
      primaryDir,
    )
      .then((summary) => {
        if (summary === undefined) {
          this.entries.delete(sessionId);
          return undefined;
        }
        this.entries.set(sessionId, {
          projectId,
          meta: stat.meta,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          primaryDir,
          summary,
        });
        return summary;
      })
      .finally(() => {
        this.inflight.delete(sessionId);
      });
    this.inflight.set(sessionId, read);
    return read;
  }

  prune(validIds: ReadonlySet<string>): void {
    for (const id of this.entries.keys()) {
      if (!validIds.has(id)) this.entries.delete(id);
    }
  }

  persist(): Promise<void> {
    return writeSessionScanCache(this.storage, this.sessionsScope, this.entries);
  }
}
