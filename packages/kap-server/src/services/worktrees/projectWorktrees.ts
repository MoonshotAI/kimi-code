import { stat, statfs } from 'node:fs/promises';

import {
  Error2,
  ErrorCodes,
  IProjectStoreService,
  IProjectWorktreeService,
  ISessionThreadsService,
  IWorktreeService,
  getLiveSessionById,
  type KimiProjectMeta,
  type ProjectFreeSpacePlan as CoreFreeSpacePlan,
  type ProjectMergePreview as CoreMergePreview,
  type ProjectMergeResult as CoreMergeResult,
  type ProjectRepoInfo as CoreRepoInfo,
  type ProjectScriptState as CoreScriptState,
  type ProjectThreadRecord,
  type ProjectWorktreeRecord,
  type ProjectWorktreeSettings as CoreWorktreeSettings,
  type Scope,
  type WorktreeLossCheck as CoreLossCheck,
} from '@moonshot-ai/agent-core-v2';

import type { ProjectWorktreeSettings } from '../../protocol/rest-project';
import type {
  ProjectFreeSpacePlan,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectRepoInfo,
  ProjectScriptKind,
  ProjectScriptState,
  ProjectWorktree,
  ProjectWorktreeForgotten,
  ProjectWorktreeRemoval,
  ProjectWorktreesResponse,
  RemoveProjectWorktreesRequest,
  WorktreeLossCheck,
} from '../../protocol/rest-project-worktree';

const LOW_DISK_BYTES = 2 * 1024 ** 3;

const DEFAULT_SETTINGS: CoreWorktreeSettings = {
  mode: 'coordinator',
  reuse: true,
  maxSpares: 5,
  spareTtlDays: 7,
};

export class ProjectWorktrees {
  constructor(private readonly core: Scope) {}

  private get engine(): IProjectWorktreeService {
    return this.core.accessor.get(IProjectWorktreeService);
  }

  private async project(projectId: string): Promise<KimiProjectMeta> {
    const project = await this.core.accessor.get(IProjectStoreService).get(projectId);
    if (project === undefined) {
      throw new Error2(ErrorCodes.PROJECT_NOT_FOUND, `Project "${projectId}" not found`);
    }
    return project;
  }

  private async liveThreads(project: KimiProjectMeta): Promise<readonly ProjectThreadRecord[]> {
    if (project.coordinatorSessionId === undefined) return [];
    const session = getLiveSessionById(this.core.accessor, project.coordinatorSessionId);
    return (await session?.accessor.get(ISessionThreadsService).list()) ?? [];
  }

  private async toWire(
    project: KimiProjectMeta,
    records: readonly ProjectWorktreeRecord[],
  ): Promise<ProjectWorktree[]> {
    if (records.length === 0) return [];
    const threads = await this.liveThreads(project);
    const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
    return records.map((record) => toWireWorktree(record, titles));
  }

  async overview(projectId: string): Promise<ProjectWorktreesResponse> {
    const project = await this.project(projectId);
    const { engine } = this;
    const capabilities = [...engine.capabilities()];
    const [repo, records, threads, space, preview] = await Promise.all([
      engine.repoInfo(projectId),
      engine.list(projectId),
      this.liveThreads(project),
      capabilities.includes('space') ? engine.freeSpacePlan(projectId) : diskSpace(project.workspacePath),
      capabilities.includes('merge') ? engine.mergePreview(projectId) : undefined,
    ]);
    const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
    return {
      repo: toWireRepo(repo),
      settings: toWireSettings(project.worktree),
      default_dir:
        repo.repoRoot === undefined
          ? undefined
          : this.core.accessor.get(IWorktreeService).worktreesDir(repo.repoRoot),
      items: records.map((record) => toWireWorktree(record, titles)),
      free_bytes: space?.freeBytes,
      low_disk: space?.low ?? false,
      waiting_threads: threads.filter(
        ({ waitReason }) => waitReason?.kind === 'disk' || waitReason?.kind === 'worktree',
      ).length,
      ready_to_merge: preview?.items.filter((item) => item.ready).length ?? 0,
      capabilities,
    };
  }

  async inspect(projectId: string, worktreeIds: readonly string[]): Promise<WorktreeLossCheck[]> {
    await this.project(projectId);
    const ids = [...new Set(worktreeIds)];
    const checks = new Map((await this.engine.inspect(projectId, ids)).map((check) => [check.worktreeId, check]));
    return ids.map((id) => toWireLoss(checks.get(id) ?? uncheckedLoss(id, unknownWorktree(id))));
  }

  async remove(projectId: string, request: RemoveProjectWorktreesRequest): Promise<ProjectWorktreeRemoval[]> {
    await this.project(projectId);
    const ids = [...new Set(request.worktree_ids)];
    const removals = await this.engine.remove(projectId, ids, {
      allow: request.allow,
      saveCopies: request.save_copies,
    });
    const byId = new Map(removals.map((removal) => [removal.worktreeId, removal]));
    return ids.map((id) => {
      const removal = byId.get(id);
      if (removal === undefined) return { worktree_id: id, removed: false, error: unknownWorktree(id) };
      return { worktree_id: id, removed: removal.removed, saved_to: removal.savedTo, error: removal.error };
    });
  }

  async forget(projectId: string, worktreeIds: readonly string[]): Promise<ProjectWorktreeForgotten[]> {
    await this.project(projectId);
    const results = await this.engine.forget(projectId, [...new Set(worktreeIds)]);
    return results.map(({ worktreeId, forgotten, path, error }) => ({
      worktree_id: worktreeId,
      forgotten,
      path,
      error,
    }));
  }

  async leaveOnBranch(projectId: string, worktreeIds: readonly string[]): Promise<ProjectWorktree[]> {
    const project = await this.project(projectId);
    const ids = new Set(worktreeIds);
    const known = new Set((await this.engine.list(projectId)).map((record) => record.id));
    for (const id of ids) {
      if (!known.has(id)) throw new Error2(ErrorCodes.PROJECT_WORKTREE_NOT_FOUND, unknownWorktree(id));
    }
    await this.engine.leaveOnBranch(projectId, [...ids]);
    return this.toWire(project, (await this.engine.list(projectId)).filter((record) => ids.has(record.id)));
  }

  async mergePreview(projectId: string, threadIds?: readonly string[]): Promise<ProjectMergePreview> {
    await this.project(projectId);
    return toWireMergePreview(await this.engine.mergePreview(projectId, threadIds));
  }

  async merge(projectId: string, threadIds: readonly string[]): Promise<ProjectMergeResult[]> {
    await this.project(projectId);
    return (await this.engine.merge(projectId, [...new Set(threadIds)])).map(toWireMergeResult);
  }

  async initRepo(projectId: string): Promise<ProjectRepoInfo> {
    await this.project(projectId);
    await this.engine.initRepo(projectId);
    return toWireRepo(await this.engine.repoInfo(projectId));
  }

  async freeSpace(projectId: string): Promise<ProjectFreeSpacePlan> {
    await this.project(projectId);
    return toWireSpacePlan(await this.engine.freeSpacePlan(projectId));
  }

  async scripts(projectId: string): Promise<ProjectScriptState[]> {
    await this.project(projectId);
    return Promise.all((await this.engine.scripts(projectId)).map(toWireScript));
  }

  async writeScript(projectId: string, kind: ProjectScriptKind, content: string): Promise<ProjectScriptState> {
    await this.project(projectId);
    return toWireScript(await this.engine.writeScript(projectId, kind, content));
  }

  async approveScript(projectId: string, kind: ProjectScriptKind, sha256: string): Promise<ProjectScriptState> {
    await this.project(projectId);
    return toWireScript(await this.engine.approveScript(projectId, kind, sha256));
  }
}

async function diskSpace(
  path: string | undefined,
): Promise<Pick<CoreFreeSpacePlan, 'freeBytes' | 'low'> | undefined> {
  if (path === undefined) return undefined;
  const stats = await statfs(path).catch(() => undefined);
  if (stats === undefined) return undefined;
  const freeBytes = stats.bavail * stats.bsize;
  return { freeBytes, low: freeBytes < LOW_DISK_BYTES };
}

function unknownWorktree(id: string): string {
  return `worktree ${id} does not belong to this project`;
}

function uncheckedLoss(worktreeId: string, error: string): CoreLossCheck {
  return {
    worktreeId,
    checked: false,
    error,
    uncommittedFiles: [],
    unmergedCommits: 0,
    mergeInProgress: false,
    submoduleWork: false,
    inUse: false,
  };
}

function iso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

function toWireRepo(repo: CoreRepoInfo): ProjectRepoInfo {
  return {
    is_repo: repo.isRepo,
    repo_root: repo.repoRoot,
    head_branch: repo.headBranch,
    dirty_files: repo.dirtyFiles,
    unavailable_reason: repo.unavailableReason,
  };
}

function toWireSettings(settings: CoreWorktreeSettings = DEFAULT_SETTINGS): ProjectWorktreeSettings {
  return {
    mode: settings.mode,
    dir: settings.dir,
    reuse: settings.reuse,
    max_spares: settings.maxSpares,
    spare_ttl_days: settings.spareTtlDays,
  };
}

function toWireWorktree(record: ProjectWorktreeRecord, titles: ReadonlyMap<string, string>): ProjectWorktree {
  const threadId = record.threadId ?? record.lastThreadId;
  return {
    id: record.id,
    project_id: record.projectId,
    path: record.path,
    repo_root: record.repoRoot,
    name: record.name,
    branch: record.branch,
    branch_created_by_app: record.branchCreatedByApp,
    base_ref: record.baseRef,
    base_commit: record.baseCommit,
    target_branch: record.targetBranch,
    state: record.state,
    session_id: record.sessionId,
    thread_id: record.threadId,
    thread_title: (threadId === undefined ? undefined : titles.get(threadId)) ?? record.lastThreadTitle,
    last_thread_id: record.lastThreadId,
    last_thread_title: record.lastThreadTitle,
    kept_reason: record.keptReason,
    left_on_branch: record.leftOnBranch,
    attention: record.attention,
    cleanup:
      record.cleanup === undefined || record.cleanup.status === 'skipped'
        ? undefined
        : {
            status: record.cleanup.status,
            exit_code: record.cleanup.exitCode,
            output_tail: record.cleanup.outputTail,
            at: iso(record.cleanup.at),
          },
    setup:
      record.setup === undefined
        ? undefined
        : {
            status: record.setup.status,
            script_sha256: record.setup.scriptSha256,
            exit_code: record.setup.exitCode,
            output_tail: record.setup.outputTail,
            at: iso(record.setup.at),
          },
    included_files: record.includedFiles?.map(({ path, sha256 }) => ({ path, sha256 })),
    size_bytes: record.sizeBytes,
    created_at: iso(record.createdAt),
    released_at: record.releasedAt === undefined ? undefined : iso(record.releasedAt),
    updated_at: iso(record.updatedAt),
  };
}

function toWireLoss(check: CoreLossCheck): WorktreeLossCheck {
  return {
    worktree_id: check.worktreeId,
    checked: check.checked,
    error: check.error,
    uncommitted_files: [...check.uncommittedFiles],
    unmerged_commits: check.unmergedCommits,
    merge_in_progress: check.mergeInProgress,
    submodule_work: check.submoduleWork,
    in_use: check.inUse,
  };
}

function toWireMergePreview(preview: CoreMergePreview): ProjectMergePreview {
  return {
    target_branch: preview.targetBranch,
    main_folder_dirty_files: [...preview.mainFolderDirtyFiles],
    skipped_hooks: preview.skippedHooks === undefined ? undefined : [...preview.skippedHooks],
    items: preview.items.map((item) => ({
      thread_id: item.threadId,
      title: item.title,
      worktree_id: item.worktreeId,
      branch: item.branch,
      commits: item.commits,
      files_changed: item.filesChanged,
      ready: item.ready,
      blocked_by: item.blockedBy,
      conflict_files: item.conflictFiles === undefined ? undefined : [...item.conflictFiles],
      finished: item.finished,
      pull_request: item.pullRequest,
      finishing: item.finishing,
      log: item.log?.map(({ sha, subject }) => ({ sha, subject })),
    })),
  };
}

function toWireMergeResult(result: CoreMergeResult): ProjectMergeResult {
  return {
    thread_id: result.threadId,
    status: result.status,
    conflict_files: result.conflictFiles === undefined ? undefined : [...result.conflictFiles],
    blocked_by: result.blockedBy,
    error: result.error,
    branch_deleted: result.branchDeleted,
  };
}

function toWireSpacePlan(plan: CoreFreeSpacePlan): ProjectFreeSpacePlan {
  return {
    free_bytes: plan.freeBytes,
    low: plan.low,
    groups: plan.groups.map(({ kind, worktreeIds, bytes }) => ({ kind, worktree_ids: [...worktreeIds], bytes })),
  };
}

async function toWireScript(script: CoreScriptState): Promise<ProjectScriptState> {
  const file = await stat(script.path).catch(() => undefined);
  return {
    kind: script.kind,
    content: script.content,
    sha256: script.sha256,
    approved_sha256: script.approvedSha256,
    approved_at: script.approvedAt === undefined ? undefined : iso(script.approvedAt),
    approved_content: script.approvedContent,
    status: script.status,
    path: script.path,
    changed_at: file === undefined ? undefined : iso(file.mtimeMs),
    changed_by:
      script.changedBy === undefined
        ? undefined
        : { thread_id: script.changedBy.threadId, title: script.changedBy.title },
  };
}
