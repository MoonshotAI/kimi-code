import { statfs } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { join, normalize } from 'pathe';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ISessionPresence } from '#/app/sessionPresence/sessionPresence';
import { IAgentLoopService } from '#/agent/loop/loop';
import { Error2, ErrorCodes } from '#/errors';
import { IGitService } from '#/app/git/git';
import { IWorktreeService } from '#/features/worktree/app/worktree';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { IProjectStoreService } from '../projectStore';
import type { KimiProjectMeta, ProjectWorktreeSettings, ThreadWaitReason } from '../projectTypes';
import type {
  AcquireWorktreeInput,
  AcquireWorktreeOptions,
  AcquireWorktreeResult,
  ApprovedMergeTurn,
  IProjectWorktreeService,
  MainFolderUse,
  MergeOptions,
  ProjectFreeSpacePlan,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectRepoInfo,
  ProjectScriptKind,
  ProjectScriptState,
  ProjectWorktreeCapability,
  ProjectWorktreeForgotten,
  ProjectWorktreeRecord,
  ProjectWorktreeRemoval,
  WorktreeLossCheck,
  WorktreeRemovalAllowance,
} from '../projectWorktrees';
import { ISessionMessagingService, type SendProjectMessageInput } from '../sessionMessaging';
import { ISessionThreadsService } from '../sessionThreads';
import { changesNothing, mayBeChangingFiles, workIsFinished } from '../threadOverview';
import { approvalOf, changeApproval, goOnWithApprovedMerge } from './approvedMerge';
import { checkLoss, glanceAtFolder, toWorktreeLossCheck, type LossReport } from './lossCheck';
import { MERGE_NEWS } from './mergeTexts';
import { ProjectWorktreeOwners } from './ownership';
import { ProjectGit } from './projectGit';
import { PROJECT_SCRIPT_KINDS, ProjectScripts } from './projectScripts';
import { BranchPullRequests } from './pullRequests';
import { readRepoInfo } from './repoInfo';
import { forgetWorktree } from './worktreeForget';
import {
  abandonOperations,
  claimRecord,
  endOperation,
  operationAlive,
  settingsOf,
  startOperation,
  updateClaimed,
  worktreeNotFound,
  type ReportOptions,
} from './worktreeHost';
import { containsPath, pathKey, resolveExisting } from './worktreePaths';
import {
  createWorktree,
  newStartPoint,
  reopenWorktree,
  throwIfCancelled,
  workspaceOf,
  type Placement,
  type PlacementContext,
} from './worktreePlacement';
import {
  mergeCandidate,
  previewMerge,
  readMainFolder,
  threadOf,
  type MergeCandidate,
  type MergeContext,
} from './worktreeMerge';
import { WorktreeRecords } from './worktreeRecords';
import { recoverWorktrees } from './worktreeRecovery';
import { removeWorktree } from './worktreeRemoval';
import { reuseSpare, trimSpares } from './worktreeReuse';
import { settle } from './worktreeSettle';
import { isDiskFull, makeRoom, measure, planFreeSpace, type SpaceHost } from './worktreeSpace';
import { exists } from './worktreeSubmodules';

const PROJECTS_DIR = 'projects';
const BUSY_POLL_MS = 200;

export class ProjectWorktreeService extends Disposable implements IProjectWorktreeService, SpaceHost {
  declare readonly _serviceBrand: undefined;

  readonly git: ProjectGit;
  readonly records: WorktreeRecords;
  readonly scriptFiles: ProjectScripts;
  readonly operations = new Set<string>();
  private readonly changed = this._register(new Emitter<{ projectId: string }>());
  readonly onDidChange: Event<{ projectId: string }> = this.changed.event;
  private readonly startedAt = Date.now();
  private readonly shutdown = new AbortController();
  private readonly merging = new Set<string>();
  private readonly mergeQueues = new Map<string, Promise<unknown>>();
  private readonly pullRequests: BranchPullRequests;
  private readonly upkeep = new Set<Promise<void>>();
  private readonly acquiring = new Map<string, Promise<AcquireWorktreeResult>>();

  constructor(
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IWorktreeService readonly worktrees: IWorktreeService,
    @IEnvironmentService environments: IEnvironmentService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ISessionPresence private readonly presence: ISessionPresence,
    @ILogService private readonly log: ILogService,
    @IGitService gitStatus: IGitService,
    @ref(ISessionManager) private readonly sessions: LiveRef<ISessionManager>,
  ) {
    super();
    this.git = new ProjectGit(environments);
    this.records = new WorktreeRecords(join(normalize(bootstrap.homeDir), PROJECTS_DIR), (projectId) => {
      this.announce(projectId, 'worktrees');
    });
    this.pullRequests = new BranchPullRequests(gitStatus, this.git, (projectId) => {
      if (!this.isClosing()) this.announce(projectId, 'worktrees');
    });
    this.scriptFiles = new ProjectScripts(environments, normalize(bootstrap.homeDir), () => this.now());
  }

  private announce(projectId: string, area: 'worktrees' | 'scripts'): void {
    this.changed.fire({ projectId });
    this.store.notifyChange(projectId, [area]);
  }

  override dispose(): void {
    this.shutdown.abort();
    abandonOperations(this);
    super.dispose();
  }

  isClosing(): boolean {
    return this.shutdown.signal.aborted;
  }

  now(): number {
    return Date.now();
  }

  async readFreeBytes(path: string): Promise<number> {
    const stats = await statfs(path);
    return stats.bavail * stats.bsize;
  }

  warn(message: string, error: unknown): void {
    this.log.warn(`${message}: ${error instanceof Error ? error.message : String(error)}`);
  }

  async requireProject(projectId: string): Promise<KimiProjectMeta> {
    const meta = await this.store.get(projectId);
    if (meta !== undefined) return meta;
    throw new Error2(ErrorCodes.PROJECT_NOT_FOUND, `Project "${projectId}" does not exist`, {
      details: { projectId },
    });
  }

  mainFolder(meta: KimiProjectMeta, sessionId = meta.coordinatorSessionId): string | undefined {
    const session = sessionId === undefined ? undefined : this.sessions.current?.get(sessionId);
    return session?.accessor.get(ISessionContext).cwd ?? meta.workspacePath;
  }

  async repoInfo(projectId: string): Promise<ProjectRepoInfo> {
    const meta = await this.requireProject(projectId);
    return readRepoInfo(this.git, this.worktrees, this.mainFolder(meta));
  }

  async initRepo(projectId: string): Promise<void> {
    const folder = this.mainFolder(await this.requireProject(projectId));
    const info = await readRepoInfo(this.git, this.worktrees, folder);
    if (info.unavailableReason !== 'not_a_repo') {
      throw new Error2(ErrorCodes.FS_GIT_UNAVAILABLE, `Cannot create a repository in ${folder ?? 'this project'}.`, {
        details: { reason: info.unavailableReason ?? 'already_a_repo' },
      });
    }
    const created = await this.git.run(['init'], folder!);
    if (created.exitCode !== 0) {
      throw new Error2(ErrorCodes.FS_GIT_UNAVAILABLE, `git init failed in ${folder!}: ${created.stderr.trim()}`);
    }
    this.announce(projectId, 'worktrees');
  }

  async report(
    record: ProjectWorktreeRecord,
    options: ReportOptions = {},
  ): Promise<LossReport> {
    const meta = await this.store.get(record.projectId);
    const mainPath = meta === undefined ? undefined : this.mainFolder(meta);
    const homeDir = (await resolveExisting(this.bootstrap.homeDir)).path;
    return checkLoss(this.git, record, {
      homeDir,
      ...(mainPath === undefined ? {} : { mainPath }),
      ...options,
    });
  }

  async looksIntact(record: ProjectWorktreeRecord): Promise<boolean> {
    const homeDir = (await resolveExisting(this.bootstrap.homeDir)).path;
    const folder = await glanceAtFolder(this.git, record, homeDir).catch(() => undefined);
    return folder === 'ok';
  }

  async usedByOthers(record: ProjectWorktreeRecord): Promise<boolean> {
    const { openSessionIds } = await this.presence.sessionsUnder(record.path);
    if (openSessionIds.length > 0) return true;
    const key = await pathKey(record.path);
    for (const meta of await this.store.list()) {
      if (meta.workspacePath !== undefined && containsPath(key, await pathKey(meta.workspacePath))) return true;
    }
    return false;
  }

  async acquire(input: AcquireWorktreeInput, opts: AcquireWorktreeOptions = {}): Promise<AcquireWorktreeResult> {
    const key = `${input.sessionId}\0${input.threadId}`;
    const running = this.acquiring.get(key);
    if (running !== undefined) return running;
    const signals = [this.shutdown.signal, ...(opts.signal === undefined ? [] : [opts.signal])];
    const acquired = this.place(input, { ...opts, signal: AbortSignal.any(signals) }).finally(() => this.acquiring.delete(key));
    this.acquiring.set(key, acquired);
    return acquired;
  }

  private async place(input: AcquireWorktreeInput, opts: AcquireWorktreeOptions): Promise<AcquireWorktreeResult> {
    const meta = await this.requireProject(input.projectId);
    const mainPath = this.mainFolder(meta, input.sessionId);
    if (mainPath === undefined) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Project "${meta.name}" has no folder.`);
    }
    const inMain = (notes: readonly string[] = []): AcquireWorktreeResult => ({
      kind: 'ready',
      workspace: { kind: 'main', path: mainPath },
      notes,
    });
    await this.waitUntilFree(input, opts.signal);
    const attached = input.fresh === true ? undefined : await this.attachedTo(input);
    if (attached !== undefined) return { kind: 'ready', workspace: workspaceOf(attached), notes: [] };

    const previous = input.fresh !== true && input.reopenOf?.kind === 'worktree' ? input.reopenOf : undefined;
    const settings = settingsOf(meta);
    const wanted =
      input.fresh === true ||
      (!input.changesNothing && (settings.mode === 'always' || (settings.mode === 'coordinator' && input.request === true)));
    if (previous === undefined && !wanted) return inMain();

    const info = await readRepoInfo(this.git, this.worktrees, mainPath);
    if (info.unavailableReason !== undefined || info.repoRoot === undefined) {
      const note = UNAVAILABLE_NOTES[info.unavailableReason ?? 'not_a_repo'];
      if (input.fresh === true) throw new Error2(ErrorCodes.REQUEST_INVALID, note);
      return inMain([note]);
    }
    const context: PlacementContext = {
      input,
      mainPath,
      repoRoot: info.repoRoot,
      ...(info.headBranch === undefined ? {} : { headBranch: info.headBranch }),
      headCommit: (await this.git.commitOf('HEAD', mainPath))!,
      dirtyFiles: info.dirtyFiles,
      dir: this.worktreesDir(settings, info.repoRoot),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }),
    };
    try {
      const placement = await this.findPlace(context, settings, previous);
      if ('kind' in placement) return { kind: 'wait', reason: placement };
      return { kind: 'ready', workspace: workspaceOf(placement.record), notes: placement.notes };
    } catch (error) {
      if (!isDiskFull(error)) throw error;
      this.warn(`the disk is full, so thread ${input.threadId} waits`, error);
      return { kind: 'wait', reason: { kind: 'disk' } };
    }
  }

  private worktreesDir(settings: ProjectWorktreeSettings, repoRoot: string): string {
    const chosen = settings.dir?.trim();
    return chosen === undefined || chosen === '' ? this.worktrees.worktreesDir(repoRoot) : chosen;
  }

  private async findPlace(
    context: PlacementContext,
    settings: ProjectWorktreeSettings,
    previous: Parameters<typeof reopenWorktree>[2] | undefined,
  ): Promise<Placement | ThreadWaitReason> {
    const makeSpace = () => makeRoom(this, context.input.projectId, context.dir);
    if (previous !== undefined) return reopenWorktree(this, context, previous, makeSpace);
    const start = await newStartPoint(this, context);
    const spare = settings.reuse ? await reuseSpare(this, context, start) : undefined;
    if (spare !== undefined) return spare;
    return (await makeSpace()) ?? createWorktree(this, context, await newStartPoint(this, context));
  }

  private async waitUntilFree(input: AcquireWorktreeInput, signal: AbortSignal | undefined): Promise<void> {
    const worktreeId = input.reopenOf?.kind === 'worktree' ? input.reopenOf.worktreeId : undefined;
    for (;;) {
      const records = await this.records.read(input.projectId);
      const busy = records.some(
        (record) =>
          operationAlive(record.operation) &&
          (record.id === worktreeId || (record.threadId === input.threadId && record.sessionId === input.sessionId)),
      );
      if (!busy) return;
      throwIfCancelled(signal);
      await delay(BUSY_POLL_MS);
    }
  }

  private async attachedTo(input: AcquireWorktreeInput): Promise<ProjectWorktreeRecord | undefined> {
    const records = await this.records.read(input.projectId);
    const record = records.find(
      (candidate) =>
        candidate.state === 'in_use' &&
        candidate.threadId === input.threadId &&
        candidate.sessionId === input.sessionId &&
        !operationAlive(candidate.operation),
    );
    if (record === undefined || !(await exists(join(record.path, '.git')))) return undefined;
    return record;
  }

  async release(
    threadId: string,
    opts: { readonly reason: 'done' | 'deleted'; readonly sessionId?: string },
  ): Promise<ProjectWorktreeRecord | undefined> {
    const held: { readonly projectId: string; readonly record: ProjectWorktreeRecord }[] = [];
    for (const { id: projectId } of await this.store.list()) {
      for (const record of await this.records.read(projectId)) {
        if (record.threadId !== threadId) continue;
        if (opts.sessionId !== undefined && record.sessionId !== opts.sessionId) continue;
        held.push({ projectId, record });
      }
    }
    if (held.length === 0) return undefined;
    if (held.length > 1) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `More than one session has a thread "${threadId}" with a worktree; say which session.`,
      );
    }
    const { projectId, record } = held[0]!;
    const released = await this.releaseRecord(projectId, record.id);
    this.keepUp(async () => {
      if (released.state !== 'attention') await measure(this, released);
      await trimSpares(this, projectId);
    });
    return released;
  }

  private keepUp(work: () => Promise<void>): void {
    const running = work()
      .catch((error: unknown) => this.warn('could not look after the finished worktrees', error))
      .finally(() => this.upkeep.delete(running));
    this.upkeep.add(running);
  }

  async whenIdle(): Promise<void> {
    await Promise.all(this.upkeep);
  }

  async leave(projectId: string, worktreeId: string): Promise<ProjectWorktreeRecord> {
    await this.requireProject(projectId);
    return this.releaseRecord(projectId, worktreeId, { keep: true });
  }

  async uncommittedFiles(projectId: string, sessionId: string): Promise<readonly string[]> {
    const mainPath = this.mainFolder(await this.requireProject(projectId), sessionId);
    if (mainPath === undefined) return [];
    const info = await readRepoInfo(this.git, this.worktrees, mainPath);
    if (info.unavailableReason !== undefined || info.dirtyFiles === 0) return [];
    return (await readMainFolder(this.git, mainPath)).dirty;
  }

  async releaseRecord(
    projectId: string,
    worktreeId: string,
    opts: { readonly keep?: boolean } = {},
  ): Promise<ProjectWorktreeRecord> {
    const operation = startOperation(this, 'release');
    try {
      const claimed = await claimRecord(this, projectId, worktreeId, operation, () => ({}));
      const settled = await settle(this, claimed, await this.report(claimed), opts);
      return await updateClaimed(this, projectId, claimed, settled);
    } finally {
      endOperation(operation);
    }
  }

  async list(projectId: string): Promise<readonly ProjectWorktreeRecord[]> {
    await this.requireProject(projectId);
    const records = await this.records.read(projectId);
    const homeDir = (await resolveExisting(this.bootstrap.homeDir)).path;
    return Promise.all(
      records.map(async (record): Promise<ProjectWorktreeRecord> => {
        if (record.state === 'preparing' || record.state === 'removing' || record.state === 'attention') return record;
        const folder = await glanceAtFolder(this.git, record, homeDir).catch(() => 'ok' as const);
        return folder === 'ok' ? record : { ...record, state: 'attention', attention: folder };
      }),
    );
  }

  async ownerOf(
    path: string,
  ): Promise<{ projectId: string; record: ProjectWorktreeRecord; deleted?: boolean } | undefined> {
    const owned = await (await ProjectWorktreeOwners.load(this.records.projectsDir)).ownerOf(path);
    if (owned === undefined) return undefined;
    return { projectId: owned.owner.id, record: owned.record, ...(owned.deleted ? { deleted: true } : {}) };
  }

  async inspect(projectId: string, worktreeIds: readonly string[]): Promise<readonly WorktreeLossCheck[]> {
    await this.requireProject(projectId);
    const records = await this.records.read(projectId);
    return Promise.all(
      worktreeIds.map(async (worktreeId): Promise<WorktreeLossCheck> => {
        const record = records.find((candidate) => candidate.id === worktreeId);
        if (record === undefined) return unknownWorktree(worktreeId);
        const [report, used] = await Promise.all([this.report(record), this.usedByOthers(record)]);
        const held = record.state === 'in_use' || record.state === 'preparing' || operationAlive(record.operation);
        return toWorktreeLossCheck(report, record, held || used);
      }),
    );
  }

  async remove(
    projectId: string,
    worktreeIds: readonly string[],
    opts: { readonly allow: WorktreeRemovalAllowance; readonly saveCopies?: boolean },
  ): Promise<readonly ProjectWorktreeRemoval[]> {
    await this.requireProject(projectId);
    const results: ProjectWorktreeRemoval[] = [];
    for (const worktreeId of new Set(worktreeIds)) {
      results.push(
        await removeWorktree(this, {
          projectId,
          worktreeId,
          allow: opts.allow,
          saveCopies: opts.saveCopies !== false,
        }),
      );
    }
    return results;
  }

  async forget(projectId: string, worktreeIds: readonly string[]): Promise<readonly ProjectWorktreeForgotten[]> {
    await this.requireProject(projectId);
    const results: ProjectWorktreeForgotten[] = [];
    for (const worktreeId of new Set(worktreeIds)) results.push(await forgetWorktree(this, projectId, worktreeId));
    return results;
  }

  async recover(projectId: string): Promise<void> {
    await this.requireProject(projectId);
    await recoverWorktrees(this, projectId, (record) => this.isOrphan(record));
    await trimSpares(this, projectId);
  }

  private async isOrphan(record: ProjectWorktreeRecord): Promise<boolean> {
    const { sessionId, threadId } = record;
    if (sessionId === undefined || threadId === undefined || record.updatedAt >= this.startedAt) return false;
    const session = this.sessions.current?.get(sessionId);
    if (session === undefined) return false;
    return (await session.accessor.get(ISessionThreadsService).get(threadId)) === undefined;
  }

  async usersOfMainFolder(sessionId: string): Promise<MainFolderUse> {
    const session = this.sessions.current?.get(sessionId);
    if (session === undefined) return { users: [], others: 0 };
    const threads = (await session.accessor.get(ISessionThreadsService).list()).filter(
      (thread) =>
        !changesNothing(thread) &&
        thread.status !== 'done' &&
        thread.workspace?.kind !== 'worktree' &&
        thread.workspace?.kind !== 'folder' &&
        thread.waitReason?.kind !== 'worktree' &&
        thread.waitReason?.kind !== 'disk',
    );
    const users = threads.filter(mayBeChangingFiles);
    return {
      users: users.map((thread) => ({ threadId: thread.id, title: thread.title })),
      others: threads.length - users.length,
    };
  }

  capabilities(): readonly ProjectWorktreeCapability[] {
    return ['scripts', 'reuse', 'merge', 'space'];
  }

  async leaveOnBranch(projectId: string, worktreeIds: readonly string[]): Promise<void> {
    await this.requireProject(projectId);
    const records = await this.records.read(projectId);
    for (const id of worktreeIds) {
      if (!records.some((record) => record.id === id)) throw worktreeNotFound(id);
    }
    for (const id of worktreeIds) {
      const operation = startOperation(this, 'release');
      try {
        const claimed = await claimRecord(this, projectId, id, operation, () => ({}));
        const { registration, commits } = await this.report(claimed);
        const leftCommits = [registration?.head, commits.branchTip].filter((commit) => commit !== undefined);
        const left = await updateClaimed(this, projectId, claimed, { leftOnBranch: true, leftCommits, approvedMerge: undefined });
        const settled =
          left.state === 'in_use' ? { operation: undefined } : await settle(this, left, await this.report(left));
        await updateClaimed(this, projectId, claimed, settled);
      } finally {
        endOperation(operation);
      }
    }
    this.keepUp(() => trimSpares(this, projectId));
  }

  async mergePreview(
    projectId: string,
    threadIds?: readonly string[],
    opts: { readonly waitForPullRequests?: boolean } = {},
  ): Promise<ProjectMergePreview> {
    const candidates = await this.mergeCandidates(projectId, threadIds);
    const info = await this.repoInfo(projectId);
    if (candidates.size === 0 || info.unavailableReason !== undefined) {
      return { targetBranch: info.headBranch ?? '', mainFolderDirtyFiles: [], items: [] };
    }
    const context = await this.mergeContext(projectId, opts.waitForPullRequests === true);
    return previewMerge(this, context, [...candidates.values()], (record) => {
      if (record.keptReason !== 'unmerged') return;
      this.keepUp(async () => {
        await this.releaseRecord(projectId, record.id);
        await trimSpares(this, projectId);
      });
    });
  }

  async merge(
    projectId: string,
    threadIds: readonly string[],
    opts: MergeOptions = {},
  ): Promise<readonly ProjectMergeResult[]> {
    if (this.merging.has(projectId)) {
      throw new Error2(ErrorCodes.PROJECT_MERGE_BLOCKED, 'Another merge of this project is still running.');
    }
    this.merging.add(projectId);
    try {
      return await this.oneMergeAtATime(projectId, () => this.mergeAll(projectId, threadIds, opts));
    } finally {
      this.merging.delete(projectId);
    }
  }

  private async mergeAll(
    projectId: string,
    threadIds: readonly string[],
    opts: MergeOptions,
  ): Promise<readonly ProjectMergeResult[]> {
    const candidates = await this.mergeCandidates(projectId, threadIds);
    const results = new Map<string, ProjectMergeResult>();
    for (const candidate of candidates.values()) {
      const { threadId } = candidate;
      const context = await this.mergeContext(projectId, true);
      const approval = approvalOf(candidate.record);
      if (approval !== undefined && context.isWorking(threadId)) {
        results.set(threadId, { threadId, status: 'conflict', conflictFiles: approval.conflictFiles });
        continue;
      }
      const { result, message } = await mergeCandidate(this, context, candidate, opts);
      results.set(threadId, message === undefined ? result : await this.askToResolve(projectId, result, message));
    }
    this.keepUp(() => trimSpares(this, projectId));
    return threadIds.map(
      (threadId) =>
        results.get(threadId) ?? { threadId, status: 'failed', error: 'This thread has no worktree to merge.' },
    );
  }

  private oneMergeAtATime<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.mergeQueues.get(projectId) ?? Promise.resolve()).then(work, work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.mergeQueues.set(projectId, settled);
    void settled.then(() => {
      if (this.mergeQueues.get(projectId) === settled) this.mergeQueues.delete(projectId);
    });
    return next;
  }

  async finishApprovedMerge(projectId: string, turn: ApprovedMergeTurn): Promise<string | undefined> {
    const { threadId } = turn;
    const approved = async (): Promise<boolean> =>
      (await this.records.read(projectId)).some((record) => approvalOf(record)?.threadId === threadId);
    if (!(await approved())) return undefined;
    return this.oneMergeAtATime(projectId, async () => {
      const candidate = (await this.mergeCandidates(projectId, [threadId])).get(threadId);
      if (candidate === undefined || approvalOf(candidate.record) === undefined) return undefined;
      const context = await this.mergeContext(projectId, true);
      const { news, message } = await goOnWithApprovedMerge(this, context, candidate, turn);
      this.keepUp(() => trimSpares(this, projectId));
      if (message === undefined) return news;
      const { error } = await this.askToResolve(projectId, { threadId, status: 'conflict' }, message);
      return error === undefined ? undefined : MERGE_NEWS.gaveUp(candidate.record.targetBranch);
    });
  }

  /** Waits for a running merge, which would write its own approval afterwards. */
  cancelMerge(projectId: string, threadIds: readonly string[]): Promise<readonly string[]> {
    return this.oneMergeAtATime(projectId, () => this.dropApprovals(projectId, threadIds));
  }

  private async dropApprovals(projectId: string, threadIds: readonly string[]): Promise<readonly string[]> {
    const cancelled: string[] = [];
    for (const record of await this.records.read(projectId)) {
      const { approvedMerge } = record;
      if (approvedMerge === undefined || !threadIds.includes(approvedMerge.threadId)) continue;
      if (await changeApproval(this, projectId, record.id, approvedMerge, undefined)) cancelled.push(approvedMerge.threadId);
    }
    return cancelled;
  }

  private async askToResolve(
    projectId: string,
    result: ProjectMergeResult,
    message: SendProjectMessageInput,
  ): Promise<ProjectMergeResult> {
    try {
      const { coordinatorSessionId } = await this.requireProject(projectId);
      const sessions = this.sessions.current;
      const session =
        coordinatorSessionId === undefined
          ? undefined
          : (sessions?.get(coordinatorSessionId) ?? (await sessions?.resume(coordinatorSessionId)));
      if (session === undefined) throw new Error("the coordinator's session is not available");
      await session.accessor.get(ISessionMessagingService).sendMessage(message);
      return result;
    } catch (error) {
      this.warn(`could not ask thread ${result.threadId} to resolve the conflict`, error);
      await this.dropApprovals(projectId, [result.threadId]);
      const reason = error instanceof Error ? error.message : String(error);
      return { ...result, error: `The thread could not be asked to resolve the conflict: ${reason}` };
    }
  }

  private async mergeContext(projectId: string, waitForPullRequests: boolean): Promise<MergeContext> {
    const meta = await this.requireProject(projectId);
    const mainPath = this.mainFolder(meta);
    const info = await readRepoInfo(this.git, this.worktrees, mainPath);
    if (mainPath === undefined || info.repoRoot === undefined || info.unavailableReason !== undefined) {
      throw new Error2(ErrorCodes.PROJECT_MERGE_BLOCKED, 'The project folder is not a usable Git repository.', {
        details: { reason: info.unavailableReason ?? 'not_a_repo' },
      });
    }
    const agents = this.coordinatorSession(meta)?.accessor.get(IAgentLifecycleService);
    return {
      projectId,
      mainPath,
      repoRoot: info.repoRoot,
      ...(info.headBranch === undefined ? {} : { headBranch: info.headBranch }),
      headCommit: (await this.git.commitOf('HEAD', mainPath))!,
      isWorking: (threadId) => {
        if (agents === undefined) return true;
        const loop = agents.handleOf(threadId)?.accessor.get(IAgentLoopService);
        return loop?.snapshot().activeTurnId !== undefined;
      },
      pullRequestOf: (record, report) => this.pullRequests.of(record, report, waitForPullRequests),
    };
  }

  private coordinatorSession(meta: KimiProjectMeta): ISessionScopeHandle | undefined {
    return meta.coordinatorSessionId === undefined ? undefined : this.sessions.current?.get(meta.coordinatorSessionId);
  }

  private async mergeCandidates(
    projectId: string,
    threadIds: readonly string[] | undefined,
  ): Promise<ReadonlyMap<string, MergeCandidate>> {
    const meta = await this.requireProject(projectId);
    const threads = await this.coordinatorSession(meta)?.accessor.get(ISessionThreadsService).list();
    const known = new Map(threads?.map((thread) => [thread.id, thread]));
    const candidates: MergeCandidate[] = [];
    for (const record of await this.records.read(projectId)) {
      const threadId = threadOf(record);
      if (threadId === undefined || record.state === 'attention') continue;
      const thread = known.get(threadId);
      const finished = thread === undefined ? undefined : workIsFinished(thread);
      const waits = record.state === 'kept' || approvalOf(record) !== undefined || (record.state === 'in_use' && finished === true);
      if (threadIds === undefined ? !waits : !threadIds.includes(threadId)) continue;
      if (record.sessionId !== undefined && record.sessionId !== meta.coordinatorSessionId) continue;
      candidates.push({
        threadId,
        title: thread?.title ?? record.lastThreadTitle ?? threadId,
        record,
        ...(finished === undefined ? {} : { finished }),
      });
    }
    const age = ({ threadId, record }: MergeCandidate): number => known.get(threadId)?.createdAt ?? record.createdAt;
    const approved = ({ record }: MergeCandidate): number => Number(approvalOf(record) !== undefined);
    // A thread that moved on may have left a worktree with work behind; that one comes first, so it is not passed over.
    const left = ({ record }: MergeCandidate): number => Number(record.threadId === undefined);
    const sorted = candidates.toSorted((a, b) => age(a) - age(b) || left(a) - left(b) || approved(a) - approved(b));
    return new Map(sorted.map((candidate) => [candidate.threadId, candidate]));
  }

  async freeSpacePlan(projectId: string): Promise<ProjectFreeSpacePlan> {
    const meta = await this.requireProject(projectId);
    const info = await readRepoInfo(this.git, this.worktrees, this.mainFolder(meta));
    const dir = info.repoRoot === undefined ? this.bootstrap.homeDir : this.worktreesDir(settingsOf(meta), info.repoRoot);
    return planFreeSpace(this, projectId, dir);
  }

  async scripts(projectId: string): Promise<readonly ProjectScriptState[]> {
    await this.requireProject(projectId);
    return Promise.all(PROJECT_SCRIPT_KINDS.map((kind) => this.scriptState(projectId, kind)));
  }

  async writeScript(projectId: string, kind: ProjectScriptKind, content: string): Promise<ProjectScriptState> {
    await this.requireProject(projectId);
    await this.scriptFiles.write(projectId, kind, content);
    await this.store.recordScriptChange(projectId, kind, undefined);
    this.announce(projectId, 'scripts');
    return this.scriptFiles.state(projectId, kind, { content });
  }

  async approveScript(projectId: string, kind: ProjectScriptKind, sha256: string): Promise<ProjectScriptState> {
    await this.requireProject(projectId);
    await this.scriptFiles.approve(projectId, kind, sha256);
    this.announce(projectId, 'scripts');
    return this.scriptState(projectId, kind);
  }

  private async scriptState(projectId: string, kind: ProjectScriptKind): Promise<ProjectScriptState> {
    const changedBy = await this.store.scriptChangedBy(projectId);
    return this.scriptFiles.state(projectId, kind, { changedBy: changedBy[kind] });
  }
}

function unknownWorktree(worktreeId: string): WorktreeLossCheck {
  return {
    worktreeId,
    checked: false,
    error: worktreeNotFound(worktreeId).message,
    uncommittedFiles: [],
    unmergedCommits: 0,
    mergeInProgress: false,
    submoduleWork: false,
    inUse: false,
  };
}

const UNAVAILABLE_NOTES: Readonly<Record<NonNullable<ProjectRepoInfo['unavailableReason']>, string>> = {
  not_a_repo: 'The project folder is not a Git repository, so this thread works in the main folder.',
  no_commits: 'The repository has no commits yet, so this thread works in the main folder.',
  nested_in_repo:
    'The project folder is not the top folder of its repository, so this thread works in the main folder.',
  folder_missing: 'The project folder does not exist, so no worktree could be made.',
  git_missing: 'Git is not installed, so this thread works in the main folder.',
};
