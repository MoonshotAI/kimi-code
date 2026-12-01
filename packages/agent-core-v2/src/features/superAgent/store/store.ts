import { randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { HealthEntry } from '../core/model';

import {
  appendJournalEvent,
  journalFileSize,
  listJournalArchives,
  readJournal,
  readJournalChain,
  rotateJournal,
  truncateJournal,
  type JournalEvent,
  type JournalReplay,
} from './journal';
import {
  acquireSuperAgentLock,
  SuperAgentLockError,
  type HeldSuperAgentLock,
  type SuperAgentLockOptions,
} from './lock';
import {
  createInitialState,
  parseState,
  SUPERAGENT_SCHEMA_VERSION,
  SuperAgentStateError,
  type SuperAgentState,
} from './state';

export const SUPERAGENT_STATE_FILE = 'state.json';
export const SUPERAGENT_JOURNAL_FILE = 'events.jsonl';
export const SUPERAGENT_LOCK_FILE = 'lock';
export const SUPERAGENT_CORRUPT_HEALTH_KEY = 'store:corrupt';
export const SUPERAGENT_CORRUPT_STATE_PREFIX = 'state.corrupt-';
export const SUPERAGENT_DEFAULT_JOURNAL_MAX_BYTES = 8 * 1024 * 1024;
export const SUPERAGENT_DEFAULT_JOURNAL_MAX_FILES = 8;

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST']);

export type SuperAgentStoreErrorCode =
  | 'superagent.locked'
  | 'superagent.corrupt_state'
  | 'superagent.schema'
  | 'superagent.closed'
  | 'superagent.io';

export class SuperAgentStoreError extends Error {
  readonly code: SuperAgentStoreErrorCode;

  constructor(code: SuperAgentStoreErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'SuperAgentStoreError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

export interface SuperAgentCorruptState {
  readonly path: string | undefined;
  readonly detail: string;
  readonly replayed: number;
}

export interface SuperAgentLoadResult {
  readonly state: SuperAgentState;
  readonly replayed: readonly JournalEvent[];
  readonly tornTail: boolean;
  readonly journalError?: string;
  readonly corrupt?: SuperAgentCorruptState;
}

export interface SuperAgentStoreOptions {
  readonly dir: string;
  readonly now?: () => number;
  readonly lock?: SuperAgentLockOptions;
  readonly renameAttempts?: number;
  readonly renameRetryDelayMs?: number;
  readonly journalMaxBytes?: number;
  readonly journalMaxFiles?: number;
}

export interface SuperAgentStore {
  readonly dir: string;
  load(): Promise<SuperAgentLoadResult>;
  save(state: SuperAgentState): Promise<void>;
  appendEvent(type: string, payload?: Readonly<Record<string, unknown>>): Promise<JournalEvent>;
  close(): Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function corruptStateOf(
  detail: string,
  preservedPath: string | undefined,
  replayed: number,
  now: number,
): SuperAgentState {
  const preserved =
    preservedPath === undefined
      ? 'the corrupt file could not be preserved'
      : `preserved as ${preservedPath}`;
  const rebuilt =
    replayed === 0
      ? 'the journal is empty, so the state starts empty'
      : `rebuilt from ${String(replayed)} journal event(s)`;
  const entry: HealthEntry = {
    key: SUPERAGENT_CORRUPT_HEALTH_KEY,
    state: 'error',
    detail: `${detail}; ${preserved}; ${rebuilt}`,
    at: now,
  };
  return { ...createInitialState(), health: { [entry.key]: entry } };
}

export class FileSuperAgentStore implements SuperAgentStore {
  readonly dir: string;
  readonly statePath: string;
  readonly journalPath: string;
  readonly lockPath: string;

  private readonly now: () => number;
  private readonly lockOptions: SuperAgentLockOptions | undefined;
  private readonly renameAttempts: number;
  private readonly renameRetryDelayMs: number;
  private readonly journalMaxBytes: number;
  private readonly journalMaxFiles: number;
  private lock: HeldSuperAgentLock | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private lastSeq = 0;
  private savedSeq = 0;
  private journalError: string | undefined;
  private tornBytes: number | undefined;
  private loaded = false;
  private closed = false;

  constructor(options: SuperAgentStoreOptions) {
    if (options.dir.trim().length === 0)
      throw new TypeError('superagent store dir must not be empty');
    this.dir = options.dir;
    this.statePath = join(options.dir, SUPERAGENT_STATE_FILE);
    this.journalPath = join(options.dir, SUPERAGENT_JOURNAL_FILE);
    this.lockPath = join(options.dir, SUPERAGENT_LOCK_FILE);
    this.now = options.now ?? Date.now;
    this.lockOptions = options.lock;
    this.renameAttempts = Math.max(1, options.renameAttempts ?? 10);
    this.renameRetryDelayMs = Math.max(0, options.renameRetryDelayMs ?? 20);
    this.journalMaxBytes = Math.max(1, options.journalMaxBytes ?? SUPERAGENT_DEFAULT_JOURNAL_MAX_BYTES);
    this.journalMaxFiles = Math.max(0, options.journalMaxFiles ?? SUPERAGENT_DEFAULT_JOURNAL_MAX_FILES);
  }

  load(): Promise<SuperAgentLoadResult> {
    return this.enqueue(() => {
      this.ensureOpen();
      return this.loadUnlocked();
    });
  }

  save(state: SuperAgentState): Promise<void> {
    return this.enqueue(async () => {
      this.ensureOpen();
      this.assertWritable(state);
      await this.acquireWriteLock();
      await this.assertLockHeld();
      await this.ensureLoaded();
      await this.healTail();
      await this.writeState(state);
      this.lastSeq = Math.max(this.lastSeq, state.lastEventSeq);
      this.savedSeq = Math.max(this.savedSeq, state.lastEventSeq);
      await this.pruneArchives();
    });
  }

  appendEvent(
    type: string,
    payload: Readonly<Record<string, unknown>> = {},
  ): Promise<JournalEvent> {
    return this.enqueue(async () => {
      this.ensureOpen();
      if (type.trim().length === 0) {
        throw new SuperAgentStoreError(
          'superagent.io',
          'a superagent event needs a non-empty type',
        );
      }
      await this.acquireWriteLock();
      await this.assertLockHeld();
      await this.ensureLoaded();
      await this.healTail();
      await this.rotateIfNeeded();
      const seq = this.lastSeq + 1;
      this.lastSeq = seq;
      const event: JournalEvent = { seq, at: this.now(), type, payload };
      try {
        await appendJournalEvent(this.journalPath, event);
      } catch (error) {
        const repair = await this.scanAndRepairTail();
        const detail =
          repair === undefined ? '' : `; repairing the journal tail also failed: ${repair}`;
        throw new SuperAgentStoreError(
          'superagent.io',
          `failed to append the ${type} event to ${this.journalPath}: ${messageOf(error)}${detail}`,
          error,
        );
      }
      return event;
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.tail;
    const lock = this.lock;
    this.lock = undefined;
    if (lock === undefined) return;
    try {
      await lock.release();
    } catch (error) {
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to release the superagent lock ${this.lockPath}: ${messageOf(error)}`,
        error,
      );
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation, operation);
    this.tail = run.catch(() => null);
    return run;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new SuperAgentStoreError(
        'superagent.closed',
        `the superagent store ${this.dir} is closed`,
      );
    }
  }

  private assertWritable(state: SuperAgentState): void {
    if (state.schemaVersion !== SUPERAGENT_SCHEMA_VERSION) {
      throw new SuperAgentStoreError(
        'superagent.schema',
        `cannot persist schemaVersion ${String(state.schemaVersion)}; this store writes ${String(SUPERAGENT_SCHEMA_VERSION)}`,
      );
    }
    if (!Number.isSafeInteger(state.lastEventSeq) || state.lastEventSeq < 0) {
      throw new SuperAgentStoreError(
        'superagent.corrupt_state',
        `lastEventSeq must be a non-negative integer, got ${String(state.lastEventSeq)}`,
      );
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    await this.loadUnlocked();
  }

  private async loadUnlocked(): Promise<SuperAgentLoadResult> {
    const raw = await this.readStateText();
    let state: SuperAgentState | undefined;
    let corrupt: SuperAgentCorruptState | undefined;
    let replay: JournalReplay | undefined;
    if (raw !== undefined) {
      try {
        state = this.parseStateText(raw);
      } catch (error) {
        const failure =
          error instanceof SuperAgentStoreError && error.code === 'superagent.corrupt_state'
            ? error
            : undefined;
        if (failure === undefined) throw error;
        const preserved = await this.preserveCorruptState();
        replay = await readJournalChain(await this.journalSegments(), 0);
        state = corruptStateOf(failure.message, preserved, replay.events.length, this.now());
        corrupt = { path: preserved, detail: failure.message, replayed: replay.events.length };
      }
    }
    const journal =
      replay ??
      (await readJournalChain(await this.journalSegments(), state?.lastEventSeq ?? 0));
    const resolved = state ?? createInitialState();
    this.lastSeq = Math.max(this.lastSeq, resolved.lastEventSeq, journal.tailSeq);
    this.savedSeq = Math.max(this.savedSeq, resolved.lastEventSeq);
    this.tornBytes = journal.tornTail ? journal.validBytes : undefined;
    this.loaded = true;
    const journalError = this.journalError;
    this.journalError = undefined;
    return {
      state: resolved,
      replayed: journal.events,
      tornTail: journal.tornTail,
      ...(journalError === undefined ? {} : { journalError }),
      ...(corrupt === undefined ? {} : { corrupt }),
    };
  }

  private async journalSegments(): Promise<readonly string[]> {
    const archives = await listJournalArchives(this.journalPath);
    return [...archives.map((archive) => archive.path), this.journalPath];
  }

  private async rotateIfNeeded(): Promise<void> {
    const size = await journalFileSize(this.journalPath);
    if (size < this.journalMaxBytes) return;
    try {
      await rotateJournal(this.journalPath);
    } catch (error) {
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to rotate the journal ${this.journalPath} at ${String(size)} bytes: ${messageOf(error)}`,
        error,
      );
    }
    await this.pruneArchives();
  }

  private async pruneArchives(): Promise<void> {
    try {
      const archives = await listJournalArchives(this.journalPath);
      const excess = archives.length - this.journalMaxFiles;
      if (excess <= 0) return;
      for (const archive of archives.slice(0, excess)) {
        const replay = await readJournal(archive.path, 0);
        if (replay.tailSeq > this.savedSeq) return;
        await rm(archive.path, { force: true });
      }
    } catch (error) {
      this.journalError = messageOf(error);
    }
  }

  private async preserveCorruptState(): Promise<string | undefined> {
    const stamp = new Date(this.now()).toISOString().replaceAll(':', '-').replaceAll('.', '-');
    for (let index = 0; index < 50; index += 1) {
      const name =
        index === 0
          ? `${SUPERAGENT_CORRUPT_STATE_PREFIX}${stamp}.json`
          : `${SUPERAGENT_CORRUPT_STATE_PREFIX}${stamp}-${String(index)}.json`;
      const target = join(this.dir, name);
      const taken = await access(target).then(
        () => true,
        () => false,
      );
      if (taken) continue;
      try {
        await rename(this.statePath, target);
        return target;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return undefined;
        if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
          return undefined;
        }
        try {
          await copyFile(this.statePath, target);
          return target;
        } catch (copyError) {
          const copyCode = (copyError as NodeJS.ErrnoException).code;
          if (copyCode === 'ENOENT') return undefined;
          if (copyCode === 'EEXIST') continue;
          return undefined;
        }
      }
    }
    return undefined;
  }

  private async readStateText(): Promise<string | undefined> {
    try {
      return await readFile(this.statePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to read ${this.statePath}: ${messageOf(error)}`,
        error,
      );
    }
  }

  private parseStateText(raw: string): SuperAgentState {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new SuperAgentStoreError(
        'superagent.corrupt_state',
        `${this.statePath} is not valid JSON: ${messageOf(error)}`,
        error,
      );
    }
    try {
      return parseState(parsed);
    } catch (error) {
      if (error instanceof SuperAgentStateError) {
        throw new SuperAgentStoreError(
          error.code === 'incompatible' ? 'superagent.schema' : 'superagent.corrupt_state',
          `${this.statePath}: ${error.message}`,
          error,
        );
      }
      throw error;
    }
  }

  private async acquireWriteLock(): Promise<void> {
    if (this.lock !== undefined) return;
    try {
      this.lock = await acquireSuperAgentLock(this.lockPath, this.lockOptions ?? {});
    } catch (error) {
      if (error instanceof SuperAgentLockError) {
        throw new SuperAgentStoreError('superagent.locked', error.message, error);
      }
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to acquire the superagent lock ${this.lockPath}: ${messageOf(error)}`,
        error,
      );
    }
  }

  private async assertLockHeld(): Promise<void> {
    const lock = this.lock;
    if (lock === undefined) {
      throw new SuperAgentStoreError(
        'superagent.locked',
        `the superagent store ${this.dir} does not hold its writer lock`,
      );
    }
    try {
      await lock.assertHeld();
    } catch (error) {
      if (error instanceof SuperAgentLockError) {
        throw new SuperAgentStoreError('superagent.locked', error.message, error);
      }
      throw error;
    }
  }

  private async healTail(): Promise<void> {
    const validBytes = this.tornBytes;
    if (validBytes === undefined) return;
    try {
      await truncateJournal(this.journalPath, validBytes);
      this.tornBytes = undefined;
    } catch (error) {
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to truncate the torn journal tail at ${String(validBytes)} bytes in ${this.journalPath}: ${messageOf(error)}`,
        error,
      );
    }
  }

  private async scanAndRepairTail(): Promise<string | undefined> {
    try {
      const replay = await readJournal(this.journalPath, 0);
      this.lastSeq = Math.max(this.lastSeq, replay.tailSeq);
      if (!replay.tornTail) return undefined;
      await truncateJournal(this.journalPath, replay.validBytes);
      this.tornBytes = undefined;
      return undefined;
    } catch (error) {
      return messageOf(error);
    }
  }

  private async writeState(state: SuperAgentState): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const payload = `${JSON.stringify(state, null, 2)}\n`;
    const temp = `${this.statePath}.tmp-${String(process.pid)}-${randomUUID()}`;
    try {
      const handle = await open(temp, 'w');
      try {
        await handle.writeFile(payload, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      const cleanup = await this.removeTemp(temp);
      throw new SuperAgentStoreError(
        'superagent.io',
        `failed to write ${temp}: ${messageOf(error)}${cleanup}`,
        error,
      );
    }
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.renameAttempts; attempt += 1) {
      try {
        await rename(temp, this.statePath);
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code === undefined || !RENAME_RETRY_CODES.has(code)) break;
        if (attempt === this.renameAttempts) break;
        await sleep(this.renameRetryDelayMs);
      }
    }
    const cleanup = await this.removeTemp(temp);
    throw new SuperAgentStoreError(
      'superagent.io',
      `failed to replace ${this.statePath}: ${messageOf(lastError)}${cleanup}`,
      lastError,
    );
  }

  private async removeTemp(temp: string): Promise<string> {
    try {
      await rm(temp, { force: true });
      return '';
    } catch (error) {
      return `; removing ${temp} also failed: ${messageOf(error)}`;
    }
  }
}

export function createSuperAgentStore(options: SuperAgentStoreOptions): SuperAgentStore {
  return new FileSuperAgentStore(options);
}
