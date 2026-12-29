import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import {
  ErrorCodes,
  IAgentLifecycleService,
  IAgentLoopService,
  IEventService,
  IHostFileSystem,
  ISessionActivityView,
  ISessionAdmission,
  ISessionIndex,
  IProjectService,
  IProjectStoreService,
  ITelemetryService,
  IWorktreeService,
  ProjectCreated,
  ProjectDeleted,
  ProjectUpdated,
  SessionArchived,
  SessionCreated,
  SessionDeleted,
  SessionRestored,
  getLiveSessionById,
  isError2,
  unpushedCommitsBucket,
  type IDisposable,
  type Scope,
  type VisibilityClientKind,
  type WorktreeRemoveFinishedEvent,
  type WorktreeRemovalCheck,
  type WorktreeListing,
} from '@moonshot-ai/agent-core-v2';
import { sameDir, toAbsoluteDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { findGitWorkTree, locateCheckout } from '@moonshot-ai/agent-core-v2/app/git/workTree';
import type { Project } from '@moonshot-ai/agent-core-v2/app/project/project';
import { SessionMetaUpdated } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/sessionMetaEvents';

import { ErrorCode } from '../../protocol/error-codes';
import type {
  DeleteSessionWorktreeOutcome,
  InspectWorktreesResponse,
  ListWorktreesResponse,
  RemoveWorktreeResponse,
  WorktreeRemoveFailedDetails,
} from '../../protocol/rest-worktree';
import type { Worktree, WorktreeSessionRef, WorktreeSizeStatus } from '../../protocol/worktree';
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

interface VisibleProjects {
  readonly list: readonly Project[];
  readonly projectById: ReadonlyMap<string, Project>;
  readonly fallbackByRoot: ReadonlyMap<string, Project>;
}

interface KnownSnapshot {
  readonly worktrees: readonly KnownWorktree[];
  readonly projects: VisibleProjects;
}

interface RepoTarget {
  readonly key: string;
  readonly listDir: string;
  readonly controlDir: string;
}

interface SizeRecord {
  readonly status: 'ready' | 'failed';
  readonly bytes?: number;
}

interface IndexedSession {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly settingUp: boolean;
}

interface SessionIndexSnapshot {
  readonly byDir: ReadonlyMap<string, readonly IndexedSession[]>;
}

interface SessionsByDirectory {
  under(directory: string): WorktreeSessionRef[];
  entriesUnder(directory: string): readonly IndexedSession[];
}

interface CacheEntry<T> {
  readonly expiresAt: number;
  readonly value: Promise<T>;
}

function resolveSessionProject(
  entries: readonly IndexedSession[],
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
const INVENTORY_CACHE_TTL_MS = 2_000;
const REALPATH_CONCURRENCY = 16;
const WALK_YIELD_INTERVAL = 256;

export const WORKTREE_SIZE_CONCURRENCY = 3;

const SESSION_SNAPSHOT_EVENT_TYPES: ReadonlySet<string> = new Set([
  SessionCreated.type,
  SessionArchived.type,
  SessionRestored.type,
  SessionDeleted.type,
  SessionMetaUpdated.type,
]);

const PROJECT_SNAPSHOT_EVENT_TYPES: ReadonlySet<string> = new Set([
  ProjectCreated.type,
  ProjectUpdated.type,
  ProjectDeleted.type,
]);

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

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function isGoneError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function statStamp(path: string): Promise<string> {
  const info = await lstat(path).catch(() => undefined);
  return info === undefined ? '-' : `${info.ino}:${info.mtimeMs}:${info.size}`;
}

function workspaceFilterKey(filter?: WorktreeVisibilityFilter): string {
  if (filter?.visibleWorkspaceIds === undefined) return '*';
  return [...filter.visibleWorkspaceIds].toSorted().join('\0');
}

function sessionFilterKey(filter?: WorktreeVisibilityFilter): string {
  return `${filter?.clientKind ?? ''}|${workspaceFilterKey(filter)}`;
}

async function walkSize(directory: string, signal: AbortSignal): Promise<number> {
  let total = 0;
  let visited = 0;
  async function walk(dir: string): Promise<void> {
    if (signal.aborted) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
      if (!isGoneError(error)) throw error;
      return [];
    });
    for (const entry of entries) {
      if (signal.aborted) return;
      visited += 1;
      if (visited % WALK_YIELD_INTERVAL === 0) await yieldToEventLoop();
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const info = await lstat(path).catch((error: unknown) => {
        if (!isGoneError(error)) throw error;
        return undefined;
      });
      if (info !== undefined) total += info.blocks > 0 ? info.blocks * 512 : info.size;
    }
  }
  await walk(directory);
  return total;
}

async function directorySize(directory: string, signal: AbortSignal): Promise<number> {
  if (process.platform !== 'win32') {
    const du = await runCommand('du', ['-sk', directory], { cwd: directory, timeoutMs: DU_TIMEOUT_MS, signal });
    if (du.spawnError !== undefined) return walkSize(directory, signal);
    if (du.exitCode !== 0) throw new Error(du.output.trim() || `du exited with ${String(du.exitCode)}`);
    const kilobytes = Number.parseInt(du.stdout, 10);
    if (!Number.isFinite(kilobytes)) throw new Error(`unexpected du output: ${du.stdout}`);
    return kilobytes * 1024;
  }
  return walkSize(directory, signal);
}

export class WorktreeInventory {
  private readonly sizes = new Map<string, SizeRecord>();
  private readonly sizing = new Map<string, Promise<void>>();
  private readonly sizingActive = new Set<Promise<void>>();
  private readonly sizeAborts = new Map<string, AbortController>();
  private readonly queued = new Set<string>();
  private sizeQueue: { path: string; key: string }[] = [];
  private activeSizeWorkers = 0;
  private readonly sizeAbort = new AbortController();
  private closed = false;
  private readonly removing = new Set<string>();
  private readonly repoListings = new Map<string, { readonly stamp: string; readonly listing: WorktreeListing }>();
  private readonly repoFlights = new Map<string, Promise<WorktreeListing | undefined>>();
  private readonly knownCaches = new Map<string, CacheEntry<KnownSnapshot>>();
  private readonly sessionCaches = new Map<string, CacheEntry<SessionIndexSnapshot>>();
  private readonly subscription: IDisposable;

  constructor(
    private readonly core: Scope,
    private readonly settingUp: (key: string) => Promise<boolean>,
  ) {
    this.subscription = core.accessor.get(IEventService).subscribe((event) => {
      if (SESSION_SNAPSHOT_EVENT_TYPES.has(event.type)) this.invalidateSessions();
      if (PROJECT_SNAPSHOT_EVENT_TYPES.has(event.type)) this.invalidate();
    });
  }

  private get fs(): IHostFileSystem {
    return this.core.accessor.get(IHostFileSystem);
  }

  invalidateSessions(): void {
    this.sessionCaches.clear();
  }

  invalidate(): void {
    this.knownCaches.clear();
    this.repoListings.clear();
    this.invalidateSessions();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.subscription.dispose();
    this.sizeQueue.length = 0;
    this.queued.clear();
    this.sizeAbort.abort();
    await Promise.allSettled(this.sizingActive);
  }

  async isRemoving(path: string): Promise<boolean> {
    return this.removing.has(await canonical(path));
  }

  private cached<T>(caches: Map<string, CacheEntry<T>>, key: string, force: boolean, build: () => Promise<T>): Promise<T> {
    const hit = caches.get(key);
    if (!force && hit !== undefined && hit.expiresAt > Date.now()) return hit.value;
    const entry: CacheEntry<T> = { expiresAt: Date.now() + INVENTORY_CACHE_TTL_MS, value: build() };
    caches.set(key, entry);
    void entry.value.catch(() => {
      if (caches.get(key) === entry) caches.delete(key);
    });
    return entry.value;
  }

  private async visibleProjects(filter?: WorktreeVisibilityFilter): Promise<VisibleProjects> {
    const projects = await this.core.accessor.get(IProjectService).list();
    const list = projects.filter(
      (project) => filter?.visibleWorkspaceIds === undefined || filter.visibleWorkspaceIds.has(project.id),
    );
    const projectById = new Map(list.map((project) => [project.id, project]));
    const roots = await mapConcurrent(list, REALPATH_CONCURRENCY, (project) => canonical(project.root));
    const fallbackByRoot = new Map<string, Project>();
    for (const [index, key] of roots.entries()) {
      const project = list[index]!;
      const existing = fallbackByRoot.get(key);
      if (existing === undefined || (existing.kind !== 'implicit' && project.kind === 'implicit')) {
        fallbackByRoot.set(key, project);
      }
    }
    return { list, projectById, fallbackByRoot };
  }

  private async resolveRepo(root: string): Promise<RepoTarget | undefined> {
    const absolute = toAbsoluteDir(root);
    if (absolute === undefined) return undefined;
    const located = await locateCheckout(this.fs, absolute).catch(() => undefined);
    if (located?.kind !== 'grouped') return undefined;
    const git = await findGitWorkTree(this.fs, located.mainDir).catch(() => null);
    const controlDir = git !== null && sameDir(git.root, located.mainDir) ? git.controlDirPath : located.mainDir;
    return { key: located.canonicalMainDir, listDir: located.checkoutRoot, controlDir };
  }

  private async repoStamp(controlDir: string): Promise<string> {
    const worktreesDir = join(controlDir, 'worktrees');
    const [head, refs, packed, names] = await Promise.all([
      statStamp(join(controlDir, 'HEAD')),
      statStamp(join(controlDir, 'refs', 'heads')),
      statStamp(join(controlDir, 'packed-refs')),
      readdir(worktreesDir).catch(() => [] as string[]),
    ]);
    const entries = await mapConcurrent(names.toSorted(), REALPATH_CONCURRENCY, async (name) => {
      const dir = join(worktreesDir, name);
      const [entryHead, gitdir] = await Promise.all([statStamp(join(dir, 'HEAD')), statStamp(join(dir, 'gitdir'))]);
      return `${name}:${entryHead}:${gitdir}`;
    });
    return [head, refs, packed, ...entries].join('|');
  }

  private async repoListing(target: RepoTarget): Promise<WorktreeListing | undefined> {
    const stamp = await this.repoStamp(target.controlDir);
    const cached = this.repoListings.get(target.key);
    if (cached !== undefined && cached.stamp === stamp) return cached.listing;
    const inFlight = this.repoFlights.get(target.key);
    if (inFlight !== undefined) return inFlight;
    const flight = this.core.accessor
      .get(IWorktreeService)
      .list(target.listDir)
      .then((listing) => {
        this.repoListings.set(target.key, { stamp, listing });
        return listing;
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.repoFlights.get(target.key) === flight) this.repoFlights.delete(target.key);
      });
    this.repoFlights.set(target.key, flight);
    return flight;
  }

  private known(force: boolean, filter?: WorktreeVisibilityFilter): Promise<KnownSnapshot> {
    return this.cached(this.knownCaches, workspaceFilterKey(filter), force, () => this.scanKnown(filter));
  }

  private async scanKnown(filter?: WorktreeVisibilityFilter): Promise<KnownSnapshot> {
    const projects = await this.visibleProjects(filter);
    const roots = await mapConcurrent(projects.list, REALPATH_CONCURRENCY, (project) => canonical(project.root));
    const resolved = await mapConcurrent(roots, REALPATH_CONCURRENCY, (root) => this.resolveRepo(root));
    const targets = new Map<string, RepoTarget>();
    for (const target of resolved) {
      if (target !== undefined && !targets.has(target.key)) targets.set(target.key, target);
    }
    const listings = await Promise.all([...targets.values()].map((target) => this.repoListing(target)));
    const found = new Map<string, KnownWorktree>();
    for (const listing of listings) {
      if (listing === undefined) continue;
      const repoKey = await canonical(listing.repoRoot);
      const keys = await mapConcurrent(listing.worktrees, REALPATH_CONCURRENCY, (worktree) => canonical(worktree.path));
      for (const [index, worktree] of listing.worktrees.entries()) {
        const key = keys[index]!;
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
    return { worktrees: [...found.values()], projects };
  }

  private owners(): Promise<ProjectWorktreeOwners> {
    return ProjectWorktreeOwners.load(this.core.accessor.get(IProjectStoreService).projectsDir);
  }

  private async find(path: string): Promise<KnownWorktree> {
    const key = await canonical(path);
    const found = (await this.known(true)).worktrees.find((worktree) => worktree.key === key);
    if (found === undefined) {
      throw new WorktreeError(ErrorCode.WORKTREE_NOT_FOUND, `${path} is not a known worktree`);
    }
    return found;
  }

  private sessionSnapshot(force: boolean, filter?: WorktreeVisibilityFilter): Promise<SessionIndexSnapshot> {
    return this.cached(this.sessionCaches, sessionFilterKey(filter), force, () => this.buildSessionSnapshot(filter));
  }

  private async buildSessionSnapshot(filter?: WorktreeVisibilityFilter): Promise<SessionIndexSnapshot> {
    const page = await this.core.accessor.get(ISessionIndex).listRecent({
      includeArchived: true,
      projectIds: filter?.visibleWorkspaceIds === undefined ? undefined : [...filter.visibleWorkspaceIds],
      visibility: filter?.clientKind,
    });
    const summaries = page.items.filter((summary) => summary.cwd !== undefined);
    const cwds = [...new Set(summaries.map((summary) => summary.cwd!))];
    const resolved = await mapConcurrent(cwds, REALPATH_CONCURRENCY, (cwd) => canonical(cwd));
    const canonicalByCwd = new Map(cwds.map((cwd, index) => [cwd, resolved[index]!]));
    const byDir = new Map<string, IndexedSession[]>();
    for (const summary of summaries) {
      const entry: IndexedSession = {
        id: summary.id,
        workspaceId: summary.projectId,
        title: summary.title ?? '',
        archived: summary.archived,
        settingUp: storedSessionWorktree(summary.custom)?.setup.status === 'running',
      };
      for (let dir = canonicalByCwd.get(summary.cwd!)!; ; dir = dirname(dir)) {
        const bucket = byDir.get(dir);
        if (bucket === undefined) byDir.set(dir, [entry]);
        else bucket.push(entry);
        if (dirname(dir) === dir) break;
      }
    }
    return { byDir };
  }

  private async sessionsByDirectory(force: boolean, filter?: WorktreeVisibilityFilter): Promise<SessionsByDirectory> {
    const snapshot = await this.sessionSnapshot(force, filter);
    return {
      under: (directory) =>
        (snapshot.byDir.get(directory) ?? []).map((entry) => ({
          id: entry.id,
          title: entry.title,
          archived: entry.archived,
          busy: entry.settingUp || sessionActive(this.core, entry.id),
        })),
      entriesUnder: (directory) => snapshot.byDir.get(directory) ?? [],
    };
  }

  private enqueueSize(path: string, key: string, force: boolean): void {
    if (this.closed || this.queued.has(key) || this.sizing.has(key)) return;
    const settled = this.sizes.get(key)?.status;
    if (!force && (settled === 'ready' || settled === 'failed')) return;
    this.queued.add(key);
    this.sizeQueue.push({ path, key });
    this.pumpSizes();
  }

  private measureLegacy(path: string, key: string, force: boolean): void {
    if (this.closed || this.sizing.has(key)) return;
    if (!force && this.sizes.get(key)?.status === 'ready') return;
    if (this.queued.delete(key)) {
      this.sizeQueue = this.sizeQueue.filter((entry) => entry.key !== key);
    }
    void this.runSizeMeasurement(path, key);
  }

  private dropSize(key: string): void {
    this.sizes.delete(key);
    if (this.queued.delete(key)) {
      this.sizeQueue = this.sizeQueue.filter((entry) => entry.key !== key);
    }
    this.sizeAborts.get(key)?.abort();
  }

  private runSizeMeasurement(path: string, key: string): Promise<void> {
    const controller = new AbortController();
    const signal = AbortSignal.any([this.sizeAbort.signal, controller.signal]);
    this.sizeAborts.set(key, controller);
    const run: Promise<void> = directorySize(path, signal)
      .then((bytes) => {
        if (!signal.aborted) this.sizes.set(key, { status: 'ready', bytes });
      })
      .catch(() => {
        if (!signal.aborted) this.sizes.set(key, { status: 'failed' });
      })
      .finally(() => {
        this.sizingActive.delete(run);
        if (this.sizing.get(key) === run) {
          this.sizing.delete(key);
          this.sizeAborts.delete(key);
        }
      });
    this.sizingActive.add(run);
    this.sizing.set(key, run);
    return run;
  }

  private pumpSizes(): void {
    while (!this.closed && this.activeSizeWorkers < WORKTREE_SIZE_CONCURRENCY && this.sizeQueue.length > 0) {
      const next = this.sizeQueue.shift()!;
      if (!this.queued.delete(next.key) || this.sizing.has(next.key)) continue;
      this.activeSizeWorkers += 1;
      void this.runSizeMeasurement(next.path, next.key).finally(() => {
        this.activeSizeWorkers -= 1;
        this.pumpSizes();
      });
    }
  }

  private sizeStatusOf(key: string): WorktreeSizeStatus {
    if (this.sizing.has(key)) return 'measuring';
    if (this.queued.has(key)) return 'pending';
    return this.sizes.get(key)?.status ?? 'pending';
  }

  private async waitForSizes(keys: readonly string[]): Promise<void> {
    const runs = keys.map((key) => this.sizing.get(key)).filter((run) => run !== undefined);
    await Promise.all(runs);
  }

  async list(
    refreshSizes: boolean,
    filter?: WorktreeVisibilityFilter,
    sizeStatus = false,
  ): Promise<ListWorktreesResponse> {
    const [snapshot, sessions] = await Promise.all([
      this.known(refreshSizes, filter),
      this.sessionsByDirectory(refreshSizes, filter),
    ]);
    const present = snapshot.worktrees.filter((worktree) => worktree.exists);
    const legacyWarmRead = !sizeStatus && !refreshSizes;
    for (const worktree of present) {
      if (sizeStatus) this.enqueueSize(worktree.path, worktree.key, refreshSizes);
      else this.measureLegacy(worktree.path, worktree.key, refreshSizes);
    }
    if (!sizeStatus && refreshSizes) {
      await this.waitForSizes(present.map((worktree) => worktree.key));
    }
    const owners = await this.owners();
    const ownerByKey = new Map(
      await Promise.all(present.map(async (worktree) => [worktree.key, await owners.projectOf(worktree)] as const)),
    );
    const items: Worktree[] = present
      .map((worktree) => {
        const workspace =
          resolveSessionProject(sessions.entriesUnder(worktree.key), snapshot.projects.projectById) ??
          snapshot.projects.fallbackByRoot.get(worktree.repoKey);
        const status = this.sizeStatusOf(worktree.key);
        const record = this.sizes.get(worktree.key);
        const warmed = record?.status === 'ready' ? record.bytes : undefined;
        return {
          path: worktree.path,
          name: basename(worktree.path),
          repo_root: worktree.repoRoot,
          workspace_id: workspace?.id,
          workspace_name: workspace?.name,
          branch: worktree.branch,
          origin: worktree.origin,
          size_bytes: status === 'ready' ? record?.bytes : legacyWarmRead ? warmed : undefined,
          size_status: sizeStatus ? status : undefined,
          sessions: sessions.under(worktree.key),
          project: ownerByKey.get(worktree.key),
        };
      })
      .toSorted((a, b) => a.path.localeCompare(b.path));
    const exact = legacyWarmRead
      ? items.every((item) => item.size_bytes !== undefined)
      : present.every(
          (worktree) => this.sizeStatusOf(worktree.key) === 'ready' && this.sizes.get(worktree.key)?.bytes !== undefined,
        );
    return {
      items,
      total_size_bytes: exact ? items.reduce((total, item) => total + (item.size_bytes ?? 0), 0) : undefined,
    };
  }

  async inspect(paths: readonly string[], filter?: WorktreeVisibilityFilter): Promise<InspectWorktreesResponse> {
    const [known, sessions] = await Promise.all([this.known(true, filter), this.sessionsByDirectory(true, filter)]);
    const byKey = new Map(known.worktrees.map((worktree) => [worktree.key, worktree]));
    const items: InspectWorktreesResponse['items'] = [];
    const errors: InspectWorktreesResponse['errors'] = {};
    const requested: { path: string; worktree: KnownWorktree }[] = [];
    const owners = await this.owners();
    const unique = [...new Set(paths)];
    const keys = await mapConcurrent(unique, REALPATH_CONCURRENCY, (path) => canonical(path));
    for (const [index, path] of unique.entries()) {
      const worktree = byKey.get(keys[index]!);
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
      const sessions = (await this.sessionsByDirectory(true)).under(worktree.key);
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
    this.dropSize(worktree.key);
    this.invalidate();
    forgetWorktreeFacts({ repo_root: worktree.repoRoot, path: worktree.path, branch: worktree.branch });
    return { branchDeleted: deleteBranch && worktree.branch !== undefined, check };
  }

  async removeAfterSessionDeletion(
    directory: string,
    deleteBranch: boolean,
  ): Promise<DeleteSessionWorktreeOutcome | undefined> {
    const startedAt = Date.now();
    const key = await canonical(directory);
    const worktree = (await this.known(true)).worktrees.find((candidate) => candidate.key === key);
    if (worktree === undefined) return undefined;
    let others = (await this.sessionsByDirectory(true)).under(key).length;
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
    const roots = await mapConcurrent(workspaces, REALPATH_CONCURRENCY, (candidate) => canonical(candidate.root));
    let workspace: Project | undefined;
    for (const [index, candidate] of workspaces.entries()) {
      if (roots[index] === repoRoot) {
        workspace = candidate;
        break;
      }
    }
    return {
      repoRoot,
      branch: await headBranch(path),
      workspace,
      sessionCount: (await this.sessionsByDirectory(true)).under(key).length,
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
