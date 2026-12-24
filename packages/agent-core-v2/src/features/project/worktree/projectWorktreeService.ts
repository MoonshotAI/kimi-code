import { statfs } from 'node:fs/promises';

import { join, normalize } from 'pathe';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ISessionPresence } from '#/app/sessionPresence/sessionPresence';
import { Error2, ErrorCodes, NotImplementedError } from '#/errors';
import { IWorktreeService } from '#/features/worktree/app/worktree';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { IProjectStoreService } from '../projectStore';
import type { KimiProjectMeta } from '../projectTypes';
import type {
  AcquireWorktreeInput,
  AcquireWorktreeOptions,
  AcquireWorktreeResult,
  IProjectWorktreeService,
  ProjectFreeSpacePlan,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectRepoInfo,
  ProjectScriptKind,
  ProjectScriptState,
  ProjectWorktreeCapability,
  ProjectWorktreeRecord,
  ProjectWorktreeRemoval,
  WorktreeLossCheck,
  WorktreeRemovalAllowance,
} from '../projectWorktrees';
import { ISessionThreadsService } from '../sessionThreads';
import { checkLoss, toWorktreeLossCheck, type LossReport } from './lossCheck';
import { ProjectWorktreeOwners } from './ownership';
import { ProjectGit } from './projectGit';
import { readRepoInfo } from './repoInfo';
import {
  claimRecord,
  endOperation,
  operationAlive,
  settingsOf,
  startOperation,
  updateClaimed,
  worktreeNotFound,
  type WorktreeHost,
} from './worktreeHost';
import { containsPath, pathKey, resolveExisting } from './worktreePaths';
import {
  createWorktree,
  newStartPoint,
  reopenWorktree,
  workspaceOf,
  type Placement,
  type PlacementContext,
} from './worktreePlacement';
import { WorktreeRecords } from './worktreeRecords';
import { recoverWorktrees } from './worktreeRecovery';
import { removeWorktree } from './worktreeRemoval';
import { settle } from './worktreeSettle';
import { exists } from './worktreeSubmodules';

const PROJECTS_DIR = 'projects';

export class ProjectWorktreeService extends Disposable implements IProjectWorktreeService, WorktreeHost {
  declare readonly _serviceBrand: undefined;

  readonly git: ProjectGit;
  readonly records: WorktreeRecords;
  private readonly changed = this._register(new Emitter<{ projectId: string }>());
  readonly onDidChange: Event<{ projectId: string }> = this.changed.event;
  private readonly startedAt = Date.now();
  private readonly acquiring = new Map<string, Promise<AcquireWorktreeResult>>();

  constructor(
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IWorktreeService readonly worktrees: IWorktreeService,
    @IEnvironmentService environments: IEnvironmentService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ISessionPresence private readonly presence: ISessionPresence,
    @ILogService private readonly log: ILogService,
    @ref(ISessionManager) private readonly sessions: LiveRef<ISessionManager>,
  ) {
    super();
    this.git = new ProjectGit(environments);
    this.records = new WorktreeRecords(join(normalize(bootstrap.homeDir), PROJECTS_DIR), (projectId) => {
      this.changed.fire({ projectId });
    });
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
    this.changed.fire({ projectId });
  }

  async report(
    record: ProjectWorktreeRecord,
    options: { readonly ignoreDeletions?: boolean } = {},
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
    const acquired = this.place(input, opts).finally(() => this.acquiring.delete(key));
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
    const attached = await this.attachedTo(input);
    if (attached !== undefined) return { kind: 'ready', workspace: workspaceOf(attached), notes: [] };

    const previous = input.reopenOf?.kind === 'worktree' ? input.reopenOf : undefined;
    const settings = settingsOf(meta);
    const wanted =
      !input.readOnly && (settings.mode === 'always' || (settings.mode === 'coordinator' && input.request === true));
    if (previous === undefined && !wanted) return inMain();

    const info = await readRepoInfo(this.git, this.worktrees, mainPath);
    if (info.unavailableReason !== undefined || info.repoRoot === undefined) {
      return inMain([UNAVAILABLE_NOTES[info.unavailableReason ?? 'not_a_repo']]);
    }
    const context: PlacementContext = {
      input,
      mainPath,
      repoRoot: info.repoRoot,
      ...(info.headBranch === undefined ? {} : { headBranch: info.headBranch }),
      headCommit: (await this.git.commitOf('HEAD', mainPath))!,
      dirtyFiles: info.dirtyFiles,
      dir: settings.dir ?? this.worktrees.worktreesDir(info.repoRoot),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }),
    };
    const placement = await this.findPlace(context, previous);
    return { kind: 'ready', workspace: workspaceOf(placement.record), notes: placement.notes };
  }

  private async findPlace(
    context: PlacementContext,
    previous: Parameters<typeof reopenWorktree>[2] | undefined,
  ): Promise<Placement> {
    if (previous !== undefined) return reopenWorktree(this, context, previous);
    return createWorktree(this, context, await newStartPoint(this, context));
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
    return this.releaseRecord(projectId, record.id);
  }

  async releaseRecord(projectId: string, worktreeId: string): Promise<ProjectWorktreeRecord> {
    const operation = startOperation('release');
    try {
      const claimed = await claimRecord(this, projectId, worktreeId, operation, () => ({}));
      const settled = await settle(this, claimed, await this.report(claimed));
      return await updateClaimed(this, projectId, claimed, settled);
    } finally {
      endOperation(operation);
    }
  }

  async list(projectId: string): Promise<readonly ProjectWorktreeRecord[]> {
    await this.requireProject(projectId);
    const records = await this.records.read(projectId);
    return Promise.all(
      records.map(async (record): Promise<ProjectWorktreeRecord> => {
        if (record.state === 'preparing' || record.state === 'removing' || record.state === 'attention') return record;
        const present = await exists(record.path).catch(() => true);
        return present ? record : { ...record, state: 'attention', attention: 'missing' };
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

  async recover(projectId: string): Promise<void> {
    await this.requireProject(projectId);
    await recoverWorktrees(this, projectId, (record) => this.isOrphan(record));
  }

  private async isOrphan(record: ProjectWorktreeRecord): Promise<boolean> {
    const { sessionId, threadId } = record;
    if (sessionId === undefined || threadId === undefined || record.updatedAt >= this.startedAt) return false;
    const session = this.sessions.current?.get(sessionId);
    if (session === undefined) return false;
    return (await session.accessor.get(ISessionThreadsService).get(threadId)) === undefined;
  }

  async usersOfMainFolder(
    sessionId: string,
  ): Promise<readonly { readonly threadId: string; readonly title: string }[]> {
    const session = this.sessions.current?.get(sessionId);
    if (session === undefined) return [];
    const threads = await session.accessor.get(ISessionThreadsService).list();
    return threads
      .filter(
        (thread) => thread.readOnly !== true && thread.status !== 'done' && thread.workspace?.kind !== 'worktree',
      )
      .map((thread) => ({ threadId: thread.id, title: thread.title }));
  }

  capabilities(): readonly ProjectWorktreeCapability[] {
    return [];
  }

  async leaveOnBranch(_projectId: string, _worktreeIds: readonly string[]): Promise<void> {
    throw new NotImplementedError('IProjectWorktreeService.leaveOnBranch');
  }

  async mergePreview(_projectId: string): Promise<ProjectMergePreview> {
    throw new NotImplementedError('IProjectWorktreeService.mergePreview');
  }

  async merge(_projectId: string, _threadIds: readonly string[]): Promise<readonly ProjectMergeResult[]> {
    throw new NotImplementedError('IProjectWorktreeService.merge');
  }

  async freeSpacePlan(_projectId: string): Promise<ProjectFreeSpacePlan> {
    throw new NotImplementedError('IProjectWorktreeService.freeSpacePlan');
  }

  async scripts(_projectId: string): Promise<readonly ProjectScriptState[]> {
    throw new NotImplementedError('IProjectWorktreeService.scripts');
  }

  async writeScript(
    _projectId: string,
    _kind: ProjectScriptKind,
    _content: string,
  ): Promise<ProjectScriptState> {
    throw new NotImplementedError('IProjectWorktreeService.writeScript');
  }

  async approveScript(
    _projectId: string,
    _kind: ProjectScriptKind,
    _sha256: string,
  ): Promise<ProjectScriptState> {
    throw new NotImplementedError('IProjectWorktreeService.approveScript');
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
