import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import {
  ErrorCodes,
  IAgentLifecycleService,
  IAgentLoopService,
  ISessionActivityView,
  ISessionAdmission,
  ISessionIndex,
  IProjectService,
  IProjectStoreService,
  ITelemetryService,
  IWorktreeService,
  getLiveSessionById,
  isError2,
  unpushedCommitsBucket,
  type Scope,
  type VisibilityClientKind,
  type WorktreeRemoveFinishedEvent,
  type WorktreeRemovalCheck,
} from '@moonshot-ai/agent-core-v2';
import type { Project } from '@moonshot-ai/agent-core-v2/app/project/project';

import { ErrorCode } from '../../protocol/error-codes';
import type {
  DeleteSessionWorktreeOutcome,
  InspectWorktreesResponse,
  ListWorktreesResponse,
  RemoveWorktreeResponse,
  WorktreeRemoveFailedDetails,
} from '../../protocol/rest-worktree';
import type { Worktree, WorktreeSessionRef } from '../../protocol/worktree';
import { runCommand } from './command';
import { headBranch } from './gitRefs';
import { ProjectWorktreeOwners } from './projectWorktreeOwners';
import { publishSessionUpdated } from './sessionUpdates';
import { forgetWorktreeFacts, storedSessionWorktree } from './sessionWorktreeState';
import { WorktreeError } from './worktreeError';

export interface WorktreeVisibilityFilter {
  readonly clientKind?: VisibilityClientKind;
  readonly visibleWorkspaceIds?: ReadonlySet<string>;
}

interface KnownWorktree {
  readonly path: string;
  readonly key: string;
  readonly repoRoot: string;
  readonly repoKey: string;
  readonly branch?: string;
  readonly origin: Worktree['origin'];
  readonly exists: boolean;
}

interface SessionDirectoryEntry {
  readonly key: string;
  readonly workspaceId: string;
  readonly archived: boolean;
  readonly ref: WorktreeSessionRef;
}

interface SessionsByDirectory {
  under(directory: string): WorktreeSessionRef[];
  entriesUnder(directory: string): readonly SessionDirectoryEntry[];
}

function resolveSessionProject(
  entries: readonly SessionDirectoryEntry[],
  projectById: ReadonlyMap<string, Project>,
): Project | undefined {
  let archivedManaged: Project | undefined;
  let activeImplicit: Project | undefined;
  let archivedImplicit: Project | undefined;
  for (const entry of entries) {
    const project = projectById.get(entry.workspaceId);
    if (project === undefined) continue;
    if (project.kind === 'managed') {
      if (!entry.archived) return project;
      archivedManaged ??= project;
    } else if (entry.archived) {
      archivedImplicit ??= project;
    } else {
      activeImplicit ??= project;
    }
  }
  return archivedManaged ?? activeImplicit ?? archivedImplicit;
}

const IN_USE_OUTPUT = /resource busy|being used by another process|permission denied|directory not empty/i;
const DU_TIMEOUT_MS = 10 * 60_000;

function sessionActive(core: Scope, sessionId: string): boolean {
  const live = getLiveSessionById(core.accessor, sessionId);
  if (live === undefined) return false;
  const activity = live.accessor.get(ISessionActivityView).state();
  if (activity.busy || activity.mainTurnActive) return true;
  const agents = live.accessor.get(IAgentLifecycleService);
  return agents.list().some(({ agentId }) => {
    const loop = agents.handleOf(agentId)?.accessor.get(IAgentLoopService).snapshot();
    return loop !== undefined && (loop.state === 'running' || loop.queue.length > 0 || loop.notificationCount > 0);
  });
}

export async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
}

async function walkSize(directory: string): Promise<number> {
  let total = 0;
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      total += await walkSize(path);
      continue;
    }
    const info = await lstat(path).catch(() => undefined);
    if (info !== undefined) total += info.blocks > 0 ? info.blocks * 512 : info.size;
  }
  return total;
}

async function directorySize(directory: string): Promise<number> {
  if (process.platform !== 'win32') {
    const du = await runCommand('du', ['-sk', directory], { cwd: directory, timeoutMs: DU_TIMEOUT_MS });
    const kilobytes = Number.parseInt(du.stdout, 10);
    if (Number.isFinite(kilobytes)) return kilobytes * 1024;
  }
  return walkSize(directory);
}

export class WorktreeInventory {
  private readonly sizes = new Map<string, number>();
  private readonly sizing = new Map<string, Promise<void>>();
  private readonly removing = new Set<string>();

  constructor(
    private readonly core: Scope,
    private readonly settingUp: (key: string) => Promise<boolean>,
  ) {}

  async isRemoving(path: string): Promise<boolean> {
    return this.removing.has(await canonical(path));
  }

  private async known(filter?: WorktreeVisibilityFilter): Promise<readonly KnownWorktree[]> {
    const projects = await this.core.accessor.get(IProjectService).list();
    const roots = new Set<string>();
    for (const project of projects) {
      if (filter?.visibleWorkspaceIds !== undefined && !filter.visibleWorkspaceIds.has(project.id)) continue;
      roots.add(await canonical(project.root));
    }
    const service = this.core.accessor.get(IWorktreeService);
    const listings = await Promise.all(
      [...roots].map((root) => service.list(root).catch(() => undefined)),
    );
    const found = new Map<string, KnownWorktree>();
    const scanned = new Set<string>();
    for (const listing of listings) {
      if (listing === undefined || scanned.has(listing.repoRoot)) continue;
      scanned.add(listing.repoRoot);
      const repoKey = await canonical(listing.repoRoot);
      for (const worktree of listing.worktrees) {
        const key = await canonical(worktree.path);
        found.set(key, {
          path: worktree.path,
          key,
          repoRoot: listing.repoRoot,
          repoKey,
          branch: worktree.branch,
          origin: worktree.managed ? 'product' : 'external',
          exists: !worktree.missing,
        });
      }
    }
    return [...found.values()];
  }

  private owners(): Promise<ProjectWorktreeOwners> {
    return ProjectWorktreeOwners.load(this.core.accessor.get(IProjectStoreService).projectsDir);
  }

  private async find(path: string): Promise<KnownWorktree> {
    const key = await canonical(path);
    const found = (await this.known()).find((worktree) => worktree.key === key);
    if (found === undefined) {
      throw new WorktreeError(ErrorCode.WORKTREE_NOT_FOUND, `${path} is not a known worktree`);
    }
    return found;
  }

  private async sessionsByDirectory(filter?: WorktreeVisibilityFilter): Promise<SessionsByDirectory> {
    const page = await this.core.accessor.get(ISessionIndex).listRecent({
      includeArchived: true,
      projectIds: filter?.visibleWorkspaceIds === undefined ? undefined : [...filter.visibleWorkspaceIds],
      visibility: filter?.clientKind,
    });
    const entries: SessionDirectoryEntry[] = [];
    const canonicalByCwd = new Map<string, string>();
    for (const summary of page.items) {
      if (summary.cwd === undefined) continue;
      let key = canonicalByCwd.get(summary.cwd);
      if (key === undefined) {
        key = await canonical(summary.cwd);
        canonicalByCwd.set(summary.cwd, key);
      }
      entries.push({
        key,
        workspaceId: summary.projectId,
        archived: summary.archived,
        ref: {
          id: summary.id,
          title: summary.title ?? '',
          archived: summary.archived,
          busy:
            sessionActive(this.core, summary.id) ||
            storedSessionWorktree(summary.custom)?.setup.status === 'running',
        },
      });
    }
    const entriesUnder = (directory: string): readonly SessionDirectoryEntry[] => {
      const prefix = directory.endsWith(sep) ? directory : `${directory}${sep}`;
      return entries.filter(({ key }) => key === directory || key.startsWith(prefix));
    };
    return {
      under: (directory) => entriesUnder(directory).map(({ ref }) => ref),
      entriesUnder,
    };
  }

  private measure(worktree: KnownWorktree): Promise<void> {
    let pending = this.sizing.get(worktree.key);
    if (pending === undefined) {
      pending = directorySize(worktree.path)
        .then((bytes) => {
          this.sizes.set(worktree.key, bytes);
        })
        .catch(() => undefined)
        .finally(() => this.sizing.delete(worktree.key));
      this.sizing.set(worktree.key, pending);
    }
    return pending;
  }

  async list(refreshSizes: boolean, filter?: WorktreeVisibilityFilter): Promise<ListWorktreesResponse> {
    const [known, sessions, projects] = await Promise.all([
      this.known(filter),
      this.sessionsByDirectory(filter),
      this.core.accessor.get(IProjectService).list(),
    ]);
    const visibleProjects = projects.filter(
      (project) => filter?.visibleWorkspaceIds === undefined || filter.visibleWorkspaceIds.has(project.id),
    );
    const projectById = new Map(visibleProjects.map((project) => [project.id, project]));
    const projectKeys = await Promise.all(visibleProjects.map((project) => canonical(project.root)));
    const fallbackByRoot = new Map<string, Project>();
    for (const [index, key] of projectKeys.entries()) {
      const project = visibleProjects[index]!;
      const existing = fallbackByRoot.get(key);
      if (existing === undefined || (existing.kind !== 'implicit' && project.kind === 'implicit')) {
        fallbackByRoot.set(key, project);
      }
    }
    const present = known.filter((worktree) => worktree.exists);
    if (refreshSizes) {
      await Promise.all(present.map((worktree) => this.measure(worktree)));
    } else {
      for (const worktree of present) {
        if (!this.sizes.has(worktree.key)) void this.measure(worktree);
      }
    }
    const owners = await this.owners();
    const ownerByKey = new Map(
      await Promise.all(present.map(async (worktree) => [worktree.key, await owners.projectOf(worktree)] as const)),
    );
    const items: Worktree[] = present
      .map((worktree) => {
        const workspace =
          resolveSessionProject(sessions.entriesUnder(worktree.key), projectById) ??
          fallbackByRoot.get(worktree.repoKey);
        return {
          path: worktree.path,
          name: basename(worktree.path),
          repo_root: worktree.repoRoot,
          workspace_id: workspace?.id,
          workspace_name: workspace?.name,
          branch: worktree.branch,
          origin: worktree.origin,
          size_bytes: this.sizes.get(worktree.key),
          sessions: sessions.under(worktree.key),
          project: ownerByKey.get(worktree.key),
        };
      })
      .toSorted((a, b) => a.path.localeCompare(b.path));
    const sized = items.every((item) => item.size_bytes !== undefined);
    return {
      items,
      total_size_bytes: sized
        ? items.reduce((total, item) => total + (item.size_bytes ?? 0), 0)
        : undefined,
    };
  }

  async inspect(paths: readonly string[], filter?: WorktreeVisibilityFilter): Promise<InspectWorktreesResponse> {
    const [known, sessions] = await Promise.all([this.known(), this.sessionsByDirectory(filter)]);
    const items: InspectWorktreesResponse['items'] = [];
    const errors: InspectWorktreesResponse['errors'] = {};
    const requested: { path: string; worktree: (typeof known)[number] }[] = [];
    const owners = await this.owners();
    for (const path of new Set(paths)) {
      const key = await canonical(path);
      const worktree = known.find((candidate) => candidate.key === key);
      if (worktree === undefined || !worktree.exists) {
        errors[path] = {
          code: ErrorCode.WORKTREE_NOT_FOUND,
          msg:
            worktree === undefined
              ? `${path} is not a known worktree`
              : `worktree directory ${path} does not exist`,
        };
        continue;
      }
      const owner = await owners.liveOwnerOf(worktree);
      if (owner !== undefined) {
        errors[path] = { code: ErrorCode.PROJECT_WORKTREE_OWNED, msg: ownedMessage(path, owner.name) };
        continue;
      }
      requested.push({ path, worktree });
    }
    for (const { path, worktree } of requested) {
      const refs = sessions.under(worktree.key);
      try {
        const check = await this.core.accessor.get(IWorktreeService).inspectRemoval({
          repoRoot: worktree.repoRoot,
          path: worktree.path,
          deleteBranch: true,
          excludeSessionIds: refs.map((ref) => ref.id),
          removedTogether: requested
            .filter((other) => other.worktree !== worktree && other.worktree.repoRoot === worktree.repoRoot)
            .map((other) => other.worktree.path),
        });
        const openElsewhere = new Set(check.openSessionIds);
        items.push({
          path,
          branch: check.branch,
          uncommitted_files: check.uncommittedFiles,
          unpushed_commits: check.uniqueCommits,
          sessions: refs.map((ref) => (openElsewhere.has(ref.id) ? { ...ref, busy: true } : ref)),
        });
      } catch (error) {
        errors[path] = { code: ErrorCode.FS_GIT_UNAVAILABLE, msg: errorMessage(error) };
      }
    }
    return { items, errors };
  }

  async remove(path: string, deleteBranch: boolean, batchCount = 1): Promise<RemoveWorktreeResponse> {
    const startedAt = Date.now();
    const worktree = await this.find(path);
    await this.refuseOwned(worktree);
    if (this.removing.has(worktree.key)) {
      throw removeFailed(path, 'session_busy', 'this worktree is already being removed');
    }
    this.removing.add(worktree.key);
    try {
      if (await this.settingUp(worktree.key)) {
        throw removeFailed(path, 'session_busy', 'a session is still setting up this worktree');
      }
      const sessions = (await this.sessionsByDirectory()).under(worktree.key);
      const sessionIds = sessions.map((session) => session.id);
      const suspension = this.core.accessor
        .get(ISessionAdmission)
        .suspend(sessionIds, `the worktree at ${worktree.path} is being removed`);
      try {
        if (sessions.some((session) => session.busy || sessionActive(this.core, session.id))) {
          throw removeFailed(path, 'session_busy', 'a session that uses this worktree is running');
        }
        await this.refuseOwned(worktree);
        const removed = await this.discard(worktree, deleteBranch, sessionIds);
        this.trackRemoveFinished({
          trigger: 'manage_panel',
          outcome: 'removed',
          batch_count: batchCount,
          delete_branch: deleteBranch,
          duration_ms: Date.now() - startedAt,
          worktree,
          check: removed.check,
        });
        for (const session of sessions) publishSessionUpdated(this.core, session.id);
        return { removed: true, branch_deleted: removed.branchDeleted };
      } finally {
        suspension.dispose();
      }
    } catch (error) {
      const reason =
        error instanceof WorktreeError
          ? (error.details as WorktreeRemoveFailedDetails | undefined)?.reason ?? 'unknown'
          : 'unknown';
      this.trackRemoveFinished({
        trigger: 'manage_panel',
        outcome: 'failed',
        batch_count: batchCount,
        delete_branch: deleteBranch,
        duration_ms: Date.now() - startedAt,
        worktree,
        failureReason: reason,
        errorCode: error instanceof WorktreeError ? error.code : undefined,
      });
      throw error;
    } finally {
      this.removing.delete(worktree.key);
    }
  }

  private async refuseOwned(worktree: KnownWorktree): Promise<void> {
    const owner = await (await this.owners()).liveOwnerOf(worktree);
    if (owner === undefined) return;
    throw new WorktreeError(ErrorCode.PROJECT_WORKTREE_OWNED, ownedMessage(worktree.path, owner.name));
  }

  private trackRemoveFinished(input: {
    readonly trigger: 'manage_panel' | 'delete_session';
    readonly outcome: 'removed' | 'kept_in_use' | 'failed';
    readonly batch_count: number;
    readonly delete_branch: boolean;
    readonly duration_ms: number;
    readonly worktree: KnownWorktree;
    readonly check?: WorktreeRemovalCheck;
    readonly failureReason?: 'in_use' | 'session_busy' | 'unknown';
    readonly errorCode?: number;
  }): void {
    const props: WorktreeRemoveFinishedEvent = {
      trigger: input.trigger,
      outcome: input.outcome,
      batch_count: input.batch_count,
      delete_branch: input.delete_branch,
      duration_ms: input.duration_ms,
      worktree_origin: input.worktree.origin,
      ...(input.check !== undefined
        ? {
            has_uncommitted: input.check.uncommittedFiles > 0,
            unpushed_commits_bucket: unpushedCommitsBucket(input.check.uniqueCommits),
          }
        : {}),
      ...(input.failureReason !== undefined ? { failure_reason: input.failureReason } : {}),
      ...(input.errorCode !== undefined ? { error_code: input.errorCode } : {}),
    };
    this.core.accessor.get(ITelemetryService).track2('worktree_remove_finished', props);
  }

  private async discard(
    worktree: KnownWorktree,
    deleteBranch: boolean,
    sessionIds: readonly string[],
  ): Promise<{ readonly branchDeleted: boolean; readonly check: WorktreeRemovalCheck }> {
    const check = await this.core.accessor
      .get(IWorktreeService)
      .remove({
        repoRoot: worktree.repoRoot,
        path: worktree.path,
        deleteBranch,
        discard: 'all',
        force: true,
        excludeSessionIds: sessionIds,
      })
      .catch((error: unknown) => {
        throw removalError(worktree.path, error);
      });
    this.sizes.delete(worktree.key);
    forgetWorktreeFacts({ repo_root: worktree.repoRoot, path: worktree.path, branch: worktree.branch });
    return { branchDeleted: deleteBranch && worktree.branch !== undefined, check };
  }

  async removeAfterSessionDeletion(
    directory: string,
    deleteBranch: boolean,
  ): Promise<DeleteSessionWorktreeOutcome | undefined> {
    const startedAt = Date.now();
    const key = await canonical(directory);
    const worktree = (await this.known()).find((candidate) => candidate.key === key);
    if (worktree === undefined) return undefined;
    let others = (await this.sessionsByDirectory()).under(key).length;
    if (others === 0 && (await this.settingUp(key))) others = 1;
    if (others === 0 && (await (await this.owners()).liveOwnerOf(worktree)) !== undefined) others = 1;
    if (others > 0) {
      this.trackRemoveFinished({
        trigger: 'delete_session',
        outcome: 'kept_in_use',
        batch_count: 1,
        delete_branch: deleteBranch,
        duration_ms: 0,
        worktree,
        failureReason: 'in_use',
      });
      return { outcome: 'kept_in_use', other_sessions: others };
    }
    try {
      const removed = await this.discard(worktree, deleteBranch, []);
      this.trackRemoveFinished({
        trigger: 'delete_session',
        outcome: 'removed',
        batch_count: 1,
        delete_branch: deleteBranch,
        duration_ms: Date.now() - startedAt,
        worktree,
        check: removed.check,
      });
      return { outcome: worktree.exists ? 'removed' : 'missing', branch_deleted: removed.branchDeleted };
    } catch (error) {
      const details = error instanceof WorktreeError ? (error.details as WorktreeRemoveFailedDetails) : undefined;
      const reason = details?.reason ?? 'unknown';
      this.trackRemoveFinished({
        trigger: 'delete_session',
        outcome: 'failed',
        batch_count: 1,
        delete_branch: deleteBranch,
        duration_ms: Date.now() - startedAt,
        worktree,
        failureReason: reason,
        errorCode: error instanceof WorktreeError ? error.code : undefined,
      });
      return {
        outcome: 'failed',
        reason,
        output: details?.output ?? (error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async lookup(path: string): Promise<
    | {
        readonly repoRoot: string;
        readonly branch?: string;
        readonly workspace?: Project;
        readonly sessionCount: number;
      }
    | undefined
  > {
    if (!(await isDirectory(path))) return undefined;
    const checkout = await this.core.accessor.get(IWorktreeService).resolveCheckout(path);
    if (checkout === undefined || checkout.relativePath !== '' || checkout.kind === 'main') return undefined;
    const key = await canonical(path);
    const repoRoot = await canonical(checkout.repoRoot);
    const workspaces = await this.core.accessor.get(IProjectService).list();
    let workspace: Project | undefined;
    for (const candidate of workspaces) {
      if ((await canonical(candidate.root)) === repoRoot) {
        workspace = candidate;
        break;
      }
    }
    return {
      repoRoot,
      branch: await headBranch(path),
      workspace,
      sessionCount: (await this.sessionsByDirectory()).under(key).length,
    };
  }

  async enclosingRepoRoot(path: string): Promise<string | undefined> {
    if (!(await isDirectory(path))) return undefined;
    const checkout = await this.core.accessor.get(IWorktreeService).resolveCheckout(path);
    if (checkout === undefined || checkout.relativePath === '') return undefined;
    return canonical(checkout.checkoutRoot);
  }
}

function ownedMessage(path: string, project: string): string {
  return `worktree ${path} belongs to the project "${project}"; manage it in that project's settings`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function removalError(path: string, error: unknown): WorktreeError {
  if (!isError2(error)) return removeFailed(path, 'unknown', errorMessage(error));
  if (error.code === ErrorCodes.WORKTREE_IN_USE) {
    return removeFailed(path, 'session_busy', 'a session that uses this worktree is open in another window or in the CLI');
  }
  if (error.code === ErrorCodes.WORKTREE_NOT_FOUND) {
    return new WorktreeError(ErrorCode.WORKTREE_NOT_FOUND, error.message);
  }
  if (error.code === ErrorCodes.PROJECT_WORKTREE_OWNED) {
    return new WorktreeError(ErrorCode.PROJECT_WORKTREE_OWNED, error.message);
  }
  const stderr = error.details?.['stderr'];
  const output = typeof stderr === 'string' && stderr.length > 0 ? stderr : error.message;
  return removeFailed(path, IN_USE_OUTPUT.test(output) ? 'in_use' : 'unknown', output);
}

function removeFailed(
  path: string,
  reason: WorktreeRemoveFailedDetails['reason'],
  output: string,
): WorktreeError {
  const details: WorktreeRemoveFailedDetails = { reason, output };
  return new WorktreeError(
    ErrorCode.WORKTREE_REMOVE_FAILED,
    `worktree ${path} could not be removed: ${reason === 'session_busy' ? output : reason}`,
    details,
  );
}
