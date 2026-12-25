import { stat } from 'node:fs/promises';
import { join } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IGitService } from '#/app/git/git';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { canonicalPath, isSameOrInsidePath } from './projectPaths';
import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import type { ProjectThreadRecord, ThreadMainFolderChanges } from './projectTypes';
import { shellReaches, type ShellReading } from './shellPaths';
import { changesNothing } from './threadOverview';

const MAX_REPORTED_FILES = 50;
const STAT_BATCH = 32;

/** What a tool call of a thread is about to touch: files it writes, and commands or texts that may name others. */
export interface MainFolderCall {
  readonly writes: readonly string[];
  readonly readings: readonly ShellReading[];
}

/**
 * Finds what a thread changed in the main folder although it should leave it alone. The user, merges of the app
 * and other threads change files there too, so only what changed while a call of the thread that reaches the
 * folder ran counts, and only when nothing else explains it.
 */
export interface ISessionMainFolderWatch {
  readonly _serviceBrand: undefined;

  turnStarted(thread: ProjectThreadRecord): void;
  callStarted(thread: ProjectThreadRecord, callId: string, call: MainFolderCall): Promise<void>;
  callEnded(callId: string): void;
  turnEnded(thread: ProjectThreadRecord): Promise<ThreadMainFolderChanges | undefined>;
}

export const ISessionMainFolderWatch: ServiceIdentifier<ISessionMainFolderWatch> =
  createDecorator<ISessionMainFolderWatch>('sessionMainFolderWatch');

interface RunningCall extends MainFolderCall {
  readonly threadId: string;
  readonly folder: string;
  before: Promise<Snapshot | undefined>;
  /** Someone else could write to the main folder at the same time. */
  contested: boolean;
}

interface Snapshot {
  readonly head: string | undefined;
  readonly dirty: ReadonlySet<string>;
  /** Time and size of the files that differ from the last commit. */
  readonly files: ReadonlyMap<string, string>;
}

export class SessionMainFolderWatch extends Disposable implements ISessionMainFolderWatch {
  declare readonly _serviceBrand: undefined;

  private readonly running = new Map<string, RunningCall>();
  private readonly settling = new Set<Promise<void>>();
  private readonly found = new Map<string, Set<string>>();
  private readonly mainFolderWriters = new Set<string>();

  constructor(
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IGitService private readonly git: IGitService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
  }

  turnStarted(thread: ProjectThreadRecord): void {
    this.mainFolderWriters.delete(thread.id);
    if (mustLeaveMainFolderAlone(thread)) return;
    this.mainFolderWriters.add(thread.id);
    this.found.delete(thread.id);
    for (const call of this.running.values()) call.contested = true;
  }

  async callStarted(thread: ProjectThreadRecord, callId: string, call: MainFolderCall): Promise<void> {
    if (!mustLeaveMainFolderAlone(thread)) return;
    const folder = await this.mainFolder();
    if (folder === undefined || !(await reachesMainFolder(call, folder, thread))) return;
    const others = [...this.running.values()].filter((other) => other.threadId !== thread.id);
    for (const other of others) other.contested = true;
    const before = this.snapshot(folder);
    const contested = this.mainFolderWriters.size > 0 || others.length > 0;
    this.running.set(callId, { ...call, threadId: thread.id, folder, before, contested });
    await before;
  }

  callEnded(callId: string): void {
    const call = this.running.get(callId);
    if (call === undefined) return;
    const settled = this.settle(call).finally(() => {
      this.running.delete(callId);
      this.settling.delete(settled);
    });
    this.settling.add(settled);
  }

  async turnEnded(thread: ProjectThreadRecord): Promise<ThreadMainFolderChanges | undefined> {
    this.mainFolderWriters.delete(thread.id);
    // A command in the background may still run.
    const open = [...this.running.values()].filter((call) => call.threadId === thread.id);
    await Promise.all([...this.settling, ...open.map((call) => this.settle(call))]);
    const files = [...(this.found.get(thread.id) ?? [])].toSorted();
    this.found.delete(thread.id);
    if (files.length === 0) return undefined;
    return { files: files.slice(0, MAX_REPORTED_FILES), at: Date.now() };
  }

  private async settle(call: RunningCall): Promise<void> {
    const before = await call.before;
    if (before === undefined) return;
    const after = await this.snapshot(call.folder, before.dirty);
    if (after === undefined) return;
    call.before = Promise.resolve(after);
    for (const [file, state] of after.files) {
      // A commit alone leaves the file as it was, so it is no change.
      if (before.files.get(file) === state) continue;
      const committed = !after.dirty.has(file) && after.head !== before.head;
      const unsure = call.contested || committed || call.readings.length === 0;
      if (unsure && !(await namesAsWritten(call, join(call.folder, file)))) continue;
      const found = this.found.get(call.threadId) ?? new Set();
      this.found.set(call.threadId, found.add(file));
    }
  }

  private async mainFolder(): Promise<string | undefined> {
    const { projectId } = this.sessionProject;
    if (projectId === undefined) return undefined;
    const meta = await this.store.get(projectId).catch(() => undefined);
    return meta?.workspacePath ?? this.workspaceCtx.workDir;
  }

  private async snapshot(folder: string, also: Iterable<string> = []): Promise<Snapshot | undefined> {
    try {
      if ((await this.git.findWorkTree(folder)) === null) return undefined;
      const status = await this.git.status(folder, { includeStats: false, includeFileDetails: true, scopeToCwd: true });
      const dirty = new Set(Object.keys(status.entries));
      const paths = [...new Set([...dirty, ...also])];
      const files = new Map<string, string>();
      for (let index = 0; index < paths.length; index += STAT_BATCH) {
        await Promise.all(
          paths.slice(index, index + STAT_BATCH).map(async (file) => {
            const info = await stat(join(folder, file)).catch(() => undefined);
            files.set(file, info === undefined ? 'missing' : `${String(info.mtimeMs)}:${String(info.size)}`);
          }),
        );
      }
      return { head: status.head, dirty, files };
    } catch (error) {
      this.log.debug('main folder status is unavailable', {
        folder,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}

async function reachesMainFolder(call: MainFolderCall, folder: string, thread: ProjectThreadRecord): Promise<boolean> {
  const own = thread.workspace?.kind === 'worktree' ? thread.workspace.path : undefined;
  // The worktree may be inside the main folder.
  const except = own === undefined ? [] : [own, await canonicalPath(own)];
  const root = await canonicalPath(folder);
  for (const path of await Promise.all(call.writes.map(canonicalPath))) {
    if (isSameOrInsidePath(path, root) && !except.some((kept) => isSameOrInsidePath(path, kept))) return true;
  }
  for (const reading of call.readings) {
    if (await shellReaches(reading, folder, { except })) return true;
    const text = except.reduce((rest, kept) => rest.replaceAll(kept, ''), reading.text);
    if (await shellReaches({ text, paths: [], unanchored: [] }, folder)) return true;
  }
  return false;
}

async function namesAsWritten(call: MainFolderCall, file: string): Promise<boolean> {
  const path = await canonicalPath(file);
  if ((await Promise.all(call.writes.map(canonicalPath))).includes(path)) return true;
  for (const reading of call.readings) {
    if (await shellReaches(reading, file, { writesOnly: true })) return true;
  }
  return false;
}

/** A thread in a worktree, and one whose role may change nothing, should not change the main folder. */
function mustLeaveMainFolderAlone(thread: ProjectThreadRecord): boolean {
  return thread.workspace?.kind === 'worktree' || changesNothing(thread);
}
