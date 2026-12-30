import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'pathe';

import { kebab } from './projectRoles';
import {
  type CoordinatorRecord,
  type ProjectActivity,
  type ProjectDailyUsageReport,
  type ProjectThreadCounts,
  type ProjectThreadRecord,
  type ProjectThreadStatus,
  type ProjectUsage,
  THREADS_FILE_VERSION,
  type ThreadTurnEnd,
  type ThreadUsage,
} from './projectTypes';
import { usageLimitResetOf } from './threadUsageLimit';
import {
  addDays,
  type DayTokens,
  dayNamer,
  emptyTokens,
  fitToTotal,
  sumByDay,
  toDailyUsage,
  WireUsageCache,
} from './projectDailyUsage';
import { threadAfterQuit } from './threadRest';
import { parseResting, THREADS_FILE_NAME as THREADS_FILE, type StoredThreadsFile } from './threadsFile';

const SESSION_META_FILE = 'state.json';
const READ_BATCH = 32;
const MAX_FINISHES = 20;
/**
 * A thread that has something to do or asks something is not finished, whatever its last turn did, and nobody has to
 * look at one that is marked as done.
 */
const NOTHING_TO_READ: ReadonlySet<ProjectThreadStatus> = new Set(['working', 'waiting_on_you', 'queued', 'done']);
const FINISHED: ReadonlySet<ThreadTurnEnd['outcome'] | undefined> = new Set(['completed', 'failed', 'interrupted']);

const EMPTY_USAGE: ThreadUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheCreation: 0,
  turns: 0,
  updatedAt: 0,
};

interface SessionThreads {
  readonly sessionId: string;
  readonly dir: string;
  readonly threads: readonly ProjectThreadRecord[];
  readonly coordinatorUsage?: ThreadUsage;
  readonly coordinator?: CoordinatorRecord;
  readonly activityAt?: number;
  /** Threads that had a turn open when the file was written. */
  readonly running: ReadonlySet<string>;
  /** Threads copied by a fork; what they did before is counted in the session they came from. */
  readonly inherited: ReadonlySet<string>;
  /** What deleted threads had used, by role id; '' for threads without a role. */
  readonly deletedUsage: Readonly<Record<string, ThreadUsage>>;
}

export class ProjectThreadsReader {
  private readonly sessionDirs = new Map<string, string>();
  private readonly wireUsage = new WireUsageCache();

  constructor(
    private readonly sessionsDir: string,
    private readonly startedAt: number,
  ) {}

  async counts(sessionId: string | undefined): Promise<ProjectThreadCounts> {
    return (await this.activity(sessionId)).counts;
  }

  async activity(sessionId: string | undefined): Promise<ProjectActivity> {
    const counts = { waitingOnYou: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0 };
    const session = sessionId === undefined ? undefined : await this.readSession(sessionId);
    const threads = session?.threads ?? [];
    for (const thread of threads) counts[countOf(thread.status)] += 1;
    // Files of earlier versions do not say when something last happened, but when turns ended and used tokens.
    const times = [
      session?.activityAt,
      session?.coordinatorUsage?.updatedAt,
      ...threads.flatMap(({ lastTurn, usage }) => [lastTurn?.at, usage?.updatedAt]),
    ].filter((at): at is number => typeof at === 'number' && at > 0);
    const finishes = threads
      .filter(({ status }) => !NOTHING_TO_READ.has(status))
      .flatMap(({ id, lastTurn }) => (FINISHED.has(lastTurn?.outcome) ? [{ threadId: id, at: lastTurn!.at }] : []))
      .toSorted((a, b) => b.at - a.at);
    return {
      counts,
      ...(times.length === 0 ? {} : { lastActivityAt: Math.max(...times) }),
      ...(session?.coordinator === undefined ? {} : { coordinator: session.coordinator }),
      recentFinishes: finishes.slice(0, MAX_FINISHES),
    };
  }

  /** Also a thread that asks something or has no connection in the middle of a turn is at work in its folder. */
  async isAtWork(sessionId: string | undefined): Promise<boolean> {
    const session = sessionId === undefined ? undefined : await this.readSession(sessionId);
    return (session?.threads ?? []).some(
      (thread) =>
        thread.status === 'working' ||
        (thread.updatedAt >= this.startedAt &&
          (session!.running.has(thread.id) || ['worktree', 'offline'].includes(thread.waitReason?.kind ?? ''))),
    );
  }

  async usageLimitResetsAt(sessionId: string | undefined): Promise<number | undefined> {
    const session = sessionId === undefined ? undefined : await this.readSession(sessionId);
    const times = (session?.threads ?? []).flatMap((thread) =>
      thread.status === 'queued' && thread.waitReason?.kind === 'usage_limit' ? [usageLimitResetOf(thread)] : [],
    );
    return times.length === 0 ? undefined : Math.min(...times);
  }

  async usage(
    projectId: string,
    coordinatorSessionId: string | undefined,
    filesMade: number,
  ): Promise<ProjectUsage> {
    const sessions = await this.sessionsOf(projectId, coordinatorSessionId);
    const threads = sessions.flatMap((session) =>
      session.threads.filter((thread) => !isUntouchedCopy(session, thread)).map((thread) => ({
        sessionId: session.sessionId,
        threadId: thread.id,
        title: thread.title,
        ...(thread.role === undefined ? {} : { role: thread.role }),
        ...(thread.roleName === undefined ? {} : { roleName: thread.roleName }),
        status: thread.status,
        usage: usageOf(thread.usage),
      })),
    );
    const coordinator = sum(sessions.map((session) => usageOf(session.coordinatorUsage)));
    const byRole = new Map<string | null, ThreadUsage[]>();
    for (const thread of threads) {
      const role = thread.role ?? null;
      byRole.set(role, [...(byRole.get(role) ?? []), thread.usage]);
    }
    const names = new Map(
      sessions
        .flatMap((session) => session.threads)
        .toSorted((a, b) => a.updatedAt - b.updatedAt)
        .flatMap(({ role, roleName }) => (role === undefined || roleName === undefined ? [] : [[role, roleName]])),
    );
    const threadsOfRole = new Map([...byRole].map(([role, usages]) => [role, usages.length]));
    const deleted = sessions.flatMap((session) => Object.entries(session.deletedUsage));
    for (const [role, usage] of deleted) {
      const key = role === '' ? null : role;
      byRole.set(key, [...(byRole.get(key) ?? []), usageOf(usage)]);
    }
    return {
      threadsDone: threads.filter((thread) => thread.status === 'done').length,
      filesMade,
      total: sum([coordinator, ...[...byRole.values()].flat()]),
      coordinator,
      threads,
      roles: [...byRole].map(([role, usages]) => ({
        role,
        ...(names.has(role ?? '') ? { roleName: names.get(role ?? '') } : {}),
        threads: threadsOfRole.get(role) ?? 0,
        usage: sum(usages),
      })),
    };
  }

  /**
   * Usage by local day, worked out from the usage records in the logs of each session and made to add up to what
   * `usage` counts for the session.
   */
  async dailyUsage(
    projectId: string,
    coordinatorSessionId: string | undefined,
    projectCreatedAt: number,
    timeZone: string | undefined,
  ): Promise<ProjectDailyUsageReport> {
    const namer = dayNamer(timeZone);
    const total = new Map<string, DayTokens>();
    for (const session of await this.sessionsOf(projectId, coordinatorSessionId)) {
      const counted = [
        usageOf(session.coordinatorUsage),
        ...session.threads.filter((thread) => !isUntouchedCopy(session, thread)).map((thread) => usageOf(thread.usage)),
        ...Object.values(session.deletedUsage).map(usageOf),
      ];
      const sum = counted.reduce<DayTokens>(
        (tokens, usage) => ({
          input: tokens.input + usage.input,
          output: tokens.output + usage.output,
          cacheCreation: tokens.cacheCreation + usage.cacheCreation,
          cacheRead: tokens.cacheRead + usage.cacheRead,
        }),
        emptyTokens(),
      );
      if (sum.input + sum.output + sum.cacheCreation + sum.cacheRead === 0) continue;
      const meta = await readJson(join(session.dir, SESSION_META_FILE));
      // A fork has the logs of the session it came from; what is in them was counted there.
      const forkedAt = meta?.['forkedFrom'] !== undefined && typeof meta['createdAt'] === 'number' ? meta['createdAt'] : 0;
      const quarters = await this.wireUsage.sessionQuarters(session.dir, Math.max(projectCreatedAt, forkedAt));
      const lastAt = Math.max(0, ...counted.map((usage) => usage.updatedAt));
      addDays(total, fitToTotal(sumByDay(quarters, namer.dayOf), sum, namer.dayOf(lastAt > 0 ? lastAt : Date.now())));
    }
    return { timeZone: namer.timeZone, days: toDailyUsage(total) };
  }

  private async sessionsOf(
    projectId: string,
    coordinatorSessionId: string | undefined,
  ): Promise<readonly SessionThreads[]> {
    const files: string[] = [];
    for (const workspace of await directoryNames(this.sessionsDir)) {
      const dir = join(this.sessionsDir, workspace);
      for (const session of await directoryNames(dir)) files.push(join(dir, session, THREADS_FILE));
    }
    const found: SessionThreads[] = [];
    for (let index = 0; index < files.length; index += READ_BATCH) {
      const batch = await Promise.all(
        files.slice(index, index + READ_BATCH).map(async (file) => {
          const session = await this.readThreads(file);
          if (session === undefined) return undefined;
          if (session.sessionId === coordinatorSessionId) return session;
          const meta = await readJson(join(dirname(file), SESSION_META_FILE));
          return meta?.['kimiProjectId'] === projectId ? session : undefined;
        }),
      );
      found.push(...batch.filter((session) => session !== undefined));
    }
    return found;
  }

  private async readSession(sessionId: string): Promise<SessionThreads | undefined> {
    const known = this.sessionDirs.get(sessionId);
    if (known !== undefined) {
      const session = await this.readThreads(join(known, THREADS_FILE));
      if (session !== undefined) return session;
    }
    for (const workspace of await directoryNames(this.sessionsDir)) {
      const dir = join(this.sessionsDir, workspace, sessionId);
      const session = await this.readThreads(join(dir, THREADS_FILE));
      if (session === undefined) continue;
      this.sessionDirs.set(sessionId, dir);
      return session;
    }
    return undefined;
  }

  private async readThreads(file: string): Promise<SessionThreads | undefined> {
    const parsed = (await readJson(file)) as Partial<StoredThreadsFile> | undefined;
    if (parsed === undefined || !Array.isArray(parsed.threads)) return undefined;
    const sessionId = basename(dirname(file));
    // A fork that was not opened yet: the file is still a plain copy.
    const copied = parsed.sessionId !== undefined && parsed.sessionId !== sessionId;
    const running = new Set(parsed.running ?? []);
    const left = { running, resting: parseResting(parsed.resting) };
    const roleIsName = (parsed.version ?? 1) < THREADS_FILE_VERSION;
    const threads = (parsed.threads as Partial<ProjectThreadRecord>[])
      .filter((thread) => typeof thread?.id === 'string' && typeof thread.title === 'string')
      .map((thread) => {
        const record = thread as ProjectThreadRecord;
        return {
          ...(copied || record.updatedAt < this.startedAt ? threadAfterQuit(record, left, copied) : record),
          ...(roleIsName && record.role !== undefined ? { role: kebab(record.role) || record.role } : {}),
        };
      });
    if (copied) {
      return {
        sessionId,
        dir: dirname(file),
        threads: threads.map((thread) => ({ ...thread, usage: undefined })),
        running: new Set(),
        inherited: new Set(threads.map((thread) => thread.id)),
        deletedUsage: {},
      };
    }
    return {
      sessionId,
      dir: dirname(file),
      threads,
      ...(parsed.coordinatorUsage === undefined ? {} : { coordinatorUsage: parsed.coordinatorUsage }),
      ...(typeof parsed.coordinator === 'object' && parsed.coordinator !== null ? { coordinator: parsed.coordinator } : {}),
      ...(typeof parsed.activityAt === 'number' ? { activityAt: parsed.activityAt } : {}),
      running,
      inherited: new Set(parsed.inherited ?? []),
      deletedUsage: parsed.deletedUsage ?? {},
    };
  }
}

function isUntouchedCopy(session: SessionThreads, thread: ProjectThreadRecord): boolean {
  return session.inherited.has(thread.id) && (thread.usage?.turns ?? 0) === 0;
}

function countOf(status: ProjectThreadStatus): keyof ProjectThreadCounts {
  switch (status) {
    case 'waiting_on_you':
      return 'waitingOnYou';
    case 'working':
    case 'queued':
    case 'done':
    case 'idle':
    case 'failed':
    case 'stopped':
    case 'interrupted':
      return status;
    default:
      return 'idle';
  }
}

function usageOf(usage: Partial<ThreadUsage> | undefined): ThreadUsage {
  return { ...EMPTY_USAGE, ...usage };
}

function sum(usages: readonly ThreadUsage[]): ThreadUsage {
  return usages.reduce(
    (total, usage) => ({
      input: total.input + usage.input,
      output: total.output + usage.output,
      cacheRead: total.cacheRead + usage.cacheRead,
      cacheCreation: total.cacheCreation + usage.cacheCreation,
      turns: total.turns + usage.turns,
      updatedAt: Math.max(total.updatedAt, usage.updatedAt),
    }),
    EMPTY_USAGE,
  );
}

async function directoryNames(dir: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
