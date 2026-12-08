import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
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
} from '@moonshot-ai/agent-core-v2';
import { sameDir, toAbsoluteDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { findGitWorkTree, findNearestGitMarker, locateCheckout } from '@moonshot-ai/agent-core-v2/app/git/workTree';
import type { Project } from '@moonshot-ai/agent-core-v2/app/project/project';
import type { KimiWorktree, WorktreeListing } from '@moonshot-ai/agent-core-v2/features/worktree/app/worktree';
import { canonicalPath } from '@moonshot-ai/agent-core-v2/features/worktree/app/worktreeCheckout';
import { isHostFsNotDirectory, isHostFsNotFound } from '@moonshot-ai/agent-core-v2/os/interface/hostFsErrors';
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
  readonly branch?: string;
  readonly origin: Worktree['origin'];
  readonly workspace?: Project;
  readonly exists: boolean;
}

interface SessionsByDirectory {
  under(directory: string): WorktreeSessionRef[];
}

interface RepoRef {
  readonly key: string;
  readonly listDir: string;
  readonly controlDir: string;
  readonly linkedMainDir?: string;
  readonly sourceStamp: string;
}

interface RepoResolution {
  readonly ref?: RepoRef;
  readonly incomplete: boolean;
}

interface CachedRepo {
  readonly stamp: string;
  readonly mainHeadStamp: string;
  readonly worktreesStamp: string;
  readonly managedParentStamp: string;
  readonly listing: WorktreeListing;
  readonly gitStamps: ReadonlyMap<string, string>;
  readonly rootTrackedPaths: ReadonlySet<string>;
}

interface SnapshotRepo {
  readonly ref: RepoRef;
  readonly listing: WorktreeListing;
  readonly cached?: CachedRepo;
}

interface KnownSnapshot {
  readonly value: readonly KnownWorktree[];
  readonly repos: readonly SnapshotRepo[];
  readonly watchedRoots: ReadonlyMap<string, string>;
  readonly resolvedRepoKeys: ReadonlyMap<string, string | undefined>;
  readonly registryStamp: string;
  readonly incomplete: boolean;
  readonly scanSeq: number;
  readonly scannedWorkspaceIds: ReadonlySet<string>;
}

interface KnownFlight {
  readonly roots: Promise<ReadonlyMap<string, Project>>;
  readonly snapshot: Promise<KnownSnapshot>;
  readonly value: Promise<KnownSnapshot>;
}

interface ReconciledScan {
  readonly scanSeq: number;
  readonly live: ReadonlySet<string>;
  readonly scannedWorkspaceIds: ReadonlySet<string>;
  readonly registeredWorkspaceIds: ReadonlySet<string>;
}

interface SizeRecord {
  readonly status: 'ready' | 'failed';
  readonly bytes?: number;
}

interface IndexedSession {
  readonly id: string;
  readonly title: string;
  readonly archived: boolean;
  readonly settingUp: boolean;
}

interface SessionIndexSnapshot {
  readonly byDir: ReadonlyMap<string, readonly IndexedSession[]>;
  readonly canonicalByCwd: ReadonlyMap<string, string>;
  readonly primaryStamp: string;
}

const IN_USE_OUTPUT = /resource busy|being used by another process|permission denied|directory not empty/i;
const DU_TIMEOUT_MS = 10 * 60_000;
const INVENTORY_CACHE_TTL_MS = 2_000;
const MAX_VISIBILITY_CACHES = 8;
const REALPATH_CONCURRENCY = 16;
const WALK_YIELD_INTERVAL = 256;
const LISTING_MARKER_ATTEMPTS = 3;
const MAX_SYMREF_DEPTH = 16;
const GIT_POINTER_STAMP_BYTES = 64 * 1024;
const GIT_CONFIG_STAMP_BYTES = 1024 * 1024;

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

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function stableBatchUnchanged(
  expected: readonly string[],
  sample: () => Promise<readonly string[]>,
): Promise<boolean> {
  if (expected.length === 0) return true;
  const matches = (current: readonly string[]): boolean =>
    current.length === expected.length && current.every((value, index) => value === expected[index]);
  if (!matches(await sample())) return false;
  return matches(await sample());
}

function parseSymbolicRefTarget(bytes: Uint8Array): string | undefined {
  const text = Buffer.from(bytes).toString('utf8');
  if (!text.startsWith('ref:')) return undefined;
  const lineEnd = text.search(/[\r\n]/);
  const raw = (lineEnd === -1 ? text.slice(4) : text.slice(4, lineEnd)).trim();
  return raw.length > 0 ? raw : undefined;
}

function isPerWorktreeRef(refName: string): boolean {
  return (
    !refName.includes('/') ||
    refName.startsWith('refs/bisect/') ||
    refName.startsWith('refs/worktree/') ||
    refName.startsWith('refs/rewritten/')
  );
}

function safeRefSegments(refName: string): readonly string[] | undefined {
  if (refName.length === 0 || refName.startsWith('/') || refName.includes('\\') || refName.includes('\0')) {
    return undefined;
  }
  const parts = refName.split('/');
  return parts.some((part) => part.length === 0 || part === '.' || part === '..') ? undefined : parts;
}

function resolveRefTarget(
  controlDir: string,
  gitDir: string,
  refName: string,
): { readonly path: string; readonly gitDir: string } | undefined {
  const parts = safeRefSegments(refName);
  if (parts === undefined) return undefined;
  if (parts[0] === 'main-worktree' && parts.length >= 2) {
    return { path: join(controlDir, ...parts.slice(1)), gitDir: controlDir };
  }
  if (parts[0] === 'worktrees' && parts.length >= 3) {
    const targetGitDir = join(controlDir, 'worktrees', parts[1]!);
    const rest = parts.slice(2);
    const restName = rest.join('/');
    return {
      path: join(isPerWorktreeRef(restName) ? targetGitDir : controlDir, ...rest),
      gitDir: targetGitDir,
    };
  }
  const baseDir = isPerWorktreeRef(refName) ? gitDir : controlDir;
  return { path: join(baseDir, ...parts), gitDir };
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

function isProbeFailure(error: unknown): boolean {
  return !isHostFsNotFound(error) && !isHostFsNotDirectory(error);
}

async function probeStat(path: string, matches: (info: Stats) => boolean): Promise<boolean | undefined> {
  try {
    return matches(await stat(path));
  } catch (error) {
    return isProbeFailure(error) ? undefined : false;
  }
}

async function probeDirectory(path: string): Promise<boolean | undefined> {
  return probeStat(path, (info) => info.isDirectory());
}

function trackProbeErrors(fs: IHostFileSystem, onFailure: () => void): IHostFileSystem {
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (isProbeFailure(error)) onFailure();
      throw error;
    }
  };
  return {
    _serviceBrand: undefined,
    readText: (path, options) => run(() => fs.readText(path, options)),
    writeText: fs.writeText.bind(fs),
    appendText: fs.appendText.bind(fs),
    readBytes: fs.readBytes.bind(fs),
    readFileHead: fs.readFileHead.bind(fs),
    writeBytes: fs.writeBytes.bind(fs),
    readLines: fs.readLines.bind(fs),
    createExclusive: fs.createExclusive.bind(fs),
    stat: (path) => run(() => fs.stat(path)),
    lstat: (path) => run(() => fs.lstat(path)),
    readdir: fs.readdir.bind(fs),
    walk: fs.walk.bind(fs),
    mkdir: fs.mkdir.bind(fs),
    remove: fs.remove.bind(fs),
    rename: fs.rename?.bind(fs),
    realpath: (path) => run(() => fs.realpath(path)),
  };
}

function projectRegistryStamp(roots: ReadonlyMap<string, Project>): string {
  const entries = [...roots].map(([root, project]) => [project.id, project.name, root] as const);
  return JSON.stringify(entries.toSorted((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2])));
}

function workspaceFilterKey(filter?: WorktreeVisibilityFilter): string {
  const ids = filter?.visibleWorkspaceIds;
  return ids === undefined ? '*' : [...ids].toSorted().join('\0');
}

function sessionFilterKey(filter?: WorktreeVisibilityFilter): string {
  if (filter === undefined) return '*';
  return `${filter.clientKind ?? '*'}:${workspaceFilterKey(filter)}`;
}

function pruneVisibilityCaches<T extends { readonly expiresAt: number }>(
  caches: Map<string, T>,
  now: number,
): void {
  for (const [key, entry] of caches) {
    if (entry.expiresAt <= now || caches.size >= MAX_VISIBILITY_CACHES) caches.delete(key);
  }
}

async function walkSize(directory: string, signal?: AbortSignal): Promise<number> {
  const isAborted = (): boolean => signal?.aborted === true;
  let total = 0;
  let visited = 0;
  async function walk(dir: string): Promise<void> {
    if (isAborted()) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
      if (isProbeFailure(error)) throw error;
      return [];
    });
    for (const entry of entries) {
      if (isAborted()) return;
      visited += 1;
      if (visited % WALK_YIELD_INTERVAL === 0) await yieldToEventLoop();
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const info = await lstat(path).catch((error: unknown) => {
        if (isProbeFailure(error)) throw error;
        return undefined;
      });
      if (info !== undefined) total += info.blocks > 0 ? info.blocks * 512 : info.size;
    }
  }
  await walk(directory);
  return total;
}

async function directorySize(directory: string, signal?: AbortSignal): Promise<number> {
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
  private readonly sizeJobs = new Map<string, { readonly workspaceId?: string; readonly scanSeq: number }>();
  private scanSeq = 0;
  private unstableRegistrySeq = 0;
  private reconciledScan?: ReconciledScan;
  private closed = false;
  private readonly removing = new Set<string>();
  private readonly repoListings = new Map<string, CachedRepo>();
  private readonly repoSourceRoots = new Map<string, ReadonlySet<string>>();
  private readonly knownCaches = new Map<string, KnownSnapshot & { readonly expiresAt: number }>();
  private readonly knownFlights = new Map<string, KnownFlight>();
  private readonly sessionCaches = new Map<
    string,
    { readonly expiresAt: number; readonly value: SessionIndexSnapshot }
  >();
  private readonly sessionFlights = new Map<string, Promise<SessionIndexSnapshot>>();
  private readonly sessionSubscription: IDisposable;
  private registryEpoch = 0;
  private sessionEpoch = 0;

  constructor(
    private readonly core: Scope,
    private readonly settingUp: (key: string) => Promise<boolean>,
  ) {
    this.sessionSubscription = core.accessor.get(IEventService).subscribe((event) => {
      if (SESSION_SNAPSHOT_EVENT_TYPES.has(event.type)) this.invalidateSessions();
      if (PROJECT_SNAPSHOT_EVENT_TYPES.has(event.type)) {
        this.registryEpoch += 1;
        this.invalidateSessions();
      }
    });
  }

  private get fs(): IHostFileSystem {
    return this.core.accessor.get(IHostFileSystem);
  }

  invalidateSessions(): void {
    this.sessionEpoch += 1;
    this.sessionCaches.clear();
    this.sessionFlights.clear();
  }

  invalidate(): void {
    this.knownCaches.clear();
    this.knownFlights.clear();
    this.repoListings.clear();
    this.repoSourceRoots.clear();
    this.invalidateSessions();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.sessionSubscription.dispose();
    this.sizeQueue.length = 0;
    this.queued.clear();
    this.sizeJobs.clear();
    this.sizeAbort.abort();
    await Promise.allSettled(this.sizingActive);
  }

  async isRemoving(path: string): Promise<boolean> {
    return this.removing.has(await canonical(path));
  }

  private async resolveRepo(root: string): Promise<RepoResolution> {
    const absolute = toAbsoluteDir(root);
    if (absolute === undefined) return { incomplete: false };
    let incomplete = false;
    const fs = trackProbeErrors(this.fs, () => {
      incomplete = true;
    });
    const located = await locateCheckout(fs, absolute).catch(() => {
      incomplete = true;
      return undefined;
    });
    if (located?.kind !== 'grouped') return { incomplete };
    const git = await findGitWorkTree(fs, located.mainDir).catch(() => {
      incomplete = true;
      return null;
    });
    const controlDir =
      git !== null && sameDir(git.root, located.mainDir)
        ? git.controlDirPath
        : (await this.statStamp(join(located.mainDir, 'HEAD'))) !== '-'
          ? located.mainDir
          : undefined;
    if (controlDir === undefined) return { incomplete: true };
    const linkedMainDir = sameDir(located.checkoutRoot, located.mainDir) ? undefined : located.mainDir;
    const sourceStamp = await this.sourceMarkerStamp(located.checkoutRoot, controlDir, linkedMainDir);
    return {
      ref: {
        key: located.canonicalMainDir,
        listDir: located.checkoutRoot,
        controlDir,
        ...(linkedMainDir === undefined ? {} : { linkedMainDir }),
        sourceStamp,
      },
      incomplete,
    };
  }

  private async sourceMarkerStamp(
    checkoutRoot: string,
    controlDir?: string,
    linkedMainDir?: string,
  ): Promise<string> {
    const ownFlight = this.watchedRootStamp(checkoutRoot);
    if (controlDir === undefined || linkedMainDir === undefined) return ownFlight;
    const [own, config, worktreeConfig, main] = await Promise.all([
      ownFlight,
      this.headStamp(join(controlDir, 'config'), GIT_CONFIG_STAMP_BYTES),
      this.headStamp(join(controlDir, 'config.worktree'), GIT_CONFIG_STAMP_BYTES),
      sameDir(linkedMainDir, controlDir) ? Promise.resolve('-') : this.watchedRootStamp(linkedMainDir),
    ]);
    return [own, config, worktreeConfig, main].join(':');
  }

  private async statStamp(path: string): Promise<string> {
    const info = await this.fs.lstat(path).catch(() => undefined);
    return info === undefined ? '-' : `${info.ino ?? 0}:${info.mtimeMs ?? 0}:${info.size}`;
  }

  private async pointerStamp(path: string, maxBytes = 4096): Promise<string> {
    const limit =
      maxBytes <= 4096
        ? maxBytes
        : await this.fs.lstat(path).then(
            (info) => (info.isFile ? Math.min(maxBytes, info.size) : undefined),
            () => undefined,
          );
    if (limit === undefined) return '-';
    const bytes = await this.fs.readBytes(path, limit).catch(() => undefined);
    return bytes === undefined ? '-' : createHash('sha256').update(bytes).digest('base64');
  }

  private async headStamp(path: string, maxBytes = 4096): Promise<string> {
    const [meta, pointer] = await Promise.all([this.statStamp(path), this.pointerStamp(path, maxBytes)]);
    return `${meta}:${pointer}`;
  }

  private async refFileSample(
    path: string,
    maxBytes = 4096,
  ): Promise<{ readonly stamp: string; readonly symref?: string }> {
    const info = await this.fs.lstat(path).catch(() => undefined);
    if (info === undefined) return { stamp: '-:-' };
    const meta = `${info.ino ?? 0}:${info.mtimeMs ?? 0}:${info.size}`;
    const resolvedLink = info.isSymbolicLink === true ? await this.fs.realpath(path).catch(() => '-') : '';
    const limit =
      maxBytes <= 4096
        ? maxBytes
        : info.isFile || info.isSymbolicLink === true
          ? Math.min(maxBytes, info.size)
          : undefined;
    const bytes = limit === undefined ? undefined : await this.fs.readBytes(path, limit).catch(() => undefined);
    const hash = bytes === undefined ? '-' : createHash('sha256').update(bytes).digest('base64');
    const symref = bytes === undefined ? undefined : parseSymbolicRefTarget(bytes);
    const stamp = resolvedLink.length > 0 ? `${meta}:${resolvedLink}:${hash}` : `${meta}:${hash}`;
    return { stamp, symref };
  }

  private async resolvedHeadStamp(headPath: string, controlDir: string, gitDir: string): Promise<string> {
    const first = await this.refFileSample(headPath);
    if (first.symref === undefined) return first.stamp;
    const parts = [first.stamp];
    const visited = new Set<string>([resolve(headPath)]);
    let nextRef: string | undefined = first.symref;
    let currentGitDir = gitDir;
    for (let depth = 0; depth < MAX_SYMREF_DEPTH && nextRef !== undefined; depth += 1) {
      const resolved = resolveRefTarget(controlDir, currentGitDir, nextRef);
      if (resolved === undefined) {
        parts.push(`invalid:${nextRef}`);
        nextRef = undefined;
        break;
      }
      const key = resolve(resolved.path);
      if (visited.has(key)) {
        parts.push(`cycle:${nextRef}`);
        nextRef = undefined;
        break;
      }
      visited.add(key);
      const sample = await this.refFileSample(resolved.path);
      parts.push(`${nextRef}=${sample.stamp}`);
      if (sample.symref === undefined) {
        nextRef = undefined;
        break;
      }
      nextRef = sample.symref;
      currentGitDir = resolved.gitDir;
    }
    if (nextRef !== undefined) parts.push(`depth:${nextRef}`);
    return parts.join('>');
  }

  private async worktreeValidationStamp(gitDir: string, controlDir?: string): Promise<string> {
    const effectiveControlDir =
      controlDir ??
      (await this.fs
        .readBytes(join(gitDir, 'commondir'), GIT_POINTER_STAMP_BYTES)
        .then((bytes) => {
          const text = Buffer.from(bytes).toString('utf8').trim();
          return text.length > 0 ? resolve(gitDir, text) : gitDir;
        })
        .catch(() => gitDir));
    const [self, gitdir, commondir, head, reftable] = await Promise.all([
      this.statStamp(gitDir),
      this.pointerStamp(join(gitDir, 'gitdir'), GIT_POINTER_STAMP_BYTES),
      this.pointerStamp(join(gitDir, 'commondir'), GIT_POINTER_STAMP_BYTES),
      this.resolvedHeadStamp(join(gitDir, 'HEAD'), effectiveControlDir, gitDir),
      this.headStamp(join(gitDir, 'reftable', 'tables.list')),
    ]);
    return [self, gitdir, commondir, head, reftable].join(':');
  }

  private async worktreeEntryStamp(controlDir: string, worktreesDir: string, name: string): Promise<string> {
    const dir = join(worktreesDir, name);
    const [validation, locked] = await Promise.all([
      this.worktreeValidationStamp(dir, controlDir),
      this.statStamp(join(dir, 'locked')),
    ]);
    return `${validation}:${locked}`;
  }

  private async worktreeRegistrySample(controlDir: string, worktreesDir: string): Promise<string> {
    const [dirStamp, entries] = await Promise.all([
      this.statStamp(worktreesDir),
      this.fs.readdir(worktreesDir).catch(() => []),
    ]);
    const names = entries.map((entry) => entry.name).toSorted();
    const stamps = await mapConcurrent(names, REALPATH_CONCURRENCY, (name) =>
      this.worktreeEntryStamp(controlDir, worktreesDir, name),
    );
    return `${dirStamp}:${names.map((name, index) => `${name}=${stamps[index]}`).join(',')}`;
  }

  private async worktreeRegistryStamp(controlDir: string): Promise<string> {
    const worktreesDir = join(controlDir, 'worktrees');
    for (let attempt = 0; ; attempt += 1) {
      const before = await this.worktreeRegistrySample(controlDir, worktreesDir);
      const after = await this.worktreeRegistrySample(controlDir, worktreesDir);
      if (before === after) return after;
      if (attempt + 1 >= LISTING_MARKER_ATTEMPTS) {
        return `unstable:${++this.unstableRegistrySeq}:${after}`;
      }
    }
  }

  private async repoStamp(controlDir: string): Promise<string> {
    const [self, head, refs, packed, reftable, worktrees] = await Promise.all([
      this.statStamp(controlDir),
      this.resolvedHeadStamp(join(controlDir, 'HEAD'), controlDir, controlDir),
      this.statStamp(join(controlDir, 'refs', 'heads')),
      this.statStamp(join(controlDir, 'packed-refs')),
      this.headStamp(join(controlDir, 'reftable', 'tables.list')),
      this.worktreeRegistryStamp(controlDir),
    ]);
    return [controlDir, self, head, refs, packed, reftable, worktrees].join('|');
  }

  private async worktreeMarkerStamp(path: string, trackRootWithoutGit = false): Promise<string> {
    const [root, git] = await Promise.all([
      this.fs.lstat(path).catch(() => undefined),
      this.fs.lstat(join(path, '.git')).catch(() => undefined),
    ]);
    if (git === undefined && !trackRootWithoutGit) {
      return `${root?.isSymbolicLink === true ? 'link' : '-'}:-:-`;
    }
    const gitStamp =
      git === undefined
        ? '-'
        : git.isDirectory && git.isSymbolicLink !== true
          ? `dir:${git.ino ?? 0}`
          : `${git.ino ?? 0}:${git.mtimeMs ?? 0}:${git.size}`;
    const rootKind =
      root === undefined ? 'missing' : root.isSymbolicLink === true ? 'link' : root.isDirectory ? 'dir' : 'file';
    const resolved = root === undefined ? '-' : await this.fs.realpath(path).catch(() => '-');
    return `${rootKind}:${gitStamp}:${resolved}`;
  }

  private async markerStamps(
    paths: readonly string[],
    trackRoot?: (path: string) => boolean,
  ): Promise<ReadonlyMap<string, string>> {
    const unique = [...new Set(paths)];
    const stamps = await mapConcurrent(unique, REALPATH_CONCURRENCY, (path) =>
      this.worktreeMarkerStamp(path, trackRoot?.(path) ?? false),
    );
    return new Map(unique.map((path, index) => [path, stamps[index]!]));
  }

  private async worktreeGitStamps(
    listing: WorktreeListing,
    rootTrackedPaths: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, string>> {
    return this.markerStamps(
      listing.worktrees.map((worktree) => worktree.path),
      (path) => rootTrackedPaths.has(path),
    );
  }

  private async registeredWorktreeMarkers(
    controlDir: string,
  ): Promise<{ readonly stamps: ReadonlyMap<string, string>; readonly lockedPaths: ReadonlySet<string> }> {
    const worktreesDir = join(controlDir, 'worktrees');
    const entries = await this.fs.readdir(worktreesDir).catch(() => []);
    const names = entries.map((entry) => entry.name).toSorted();
    const registered = await mapConcurrent(names, REALPATH_CONCURRENCY, async (name) => {
      const dir = join(worktreesDir, name);
      const [bytes, locked] = await Promise.all([
        this.fs.readBytes(join(dir, 'gitdir'), GIT_POINTER_STAMP_BYTES).catch(() => undefined),
        this.statStamp(join(dir, 'locked')),
      ]);
      if (bytes === undefined) return undefined;
      const dotGit = resolve(dir, Buffer.from(bytes).toString('utf8').trim());
      return basename(dotGit) === '.git' ? { path: dirname(dotGit), locked: locked !== '-' } : undefined;
    });
    const present = registered.filter((item) => item !== undefined);
    const lockedPaths = new Set(present.filter((item) => item.locked).map((item) => item.path));
    const stamps = await this.markerStamps(
      present.map((item) => item.path),
      (path) => lockedPaths.has(path),
    );
    return { stamps, lockedPaths };
  }

  private async worktreeMarkersStamp(cached: CachedRepo): Promise<string | undefined> {
    const paths = [...cached.gitStamps.keys()];
    const expected = [...cached.gitStamps.values()];
    const unchanged = await stableBatchUnchanged(expected, () =>
      mapConcurrent(paths, REALPATH_CONCURRENCY, (path) =>
        this.worktreeMarkerStamp(path, cached.rootTrackedPaths.has(path)),
      ),
    );
    return unchanged ? JSON.stringify(expected) : undefined;
  }

  private async worktreeMarkersChanged(cached: CachedRepo): Promise<boolean> {
    return (await this.worktreeMarkersStamp(cached)) === undefined;
  }

  private async managedParentStamp(repoRoot: string): Promise<string> {
    const raw = resolve(this.core.accessor.get(IWorktreeService).worktreesDir(repoRoot));
    const target = await canonicalPath(this.fs, raw);
    return `${raw}:${target}`;
  }

  private async revalidatedRepoCache(ref: RepoRef, cached: CachedRepo): Promise<CachedRepo | undefined> {
    const [stamp, sourceStamp, managedParent] = await Promise.all([
      this.repoStamp(ref.controlDir),
      this.sourceMarkerStamp(ref.listDir, ref.controlDir, ref.linkedMainDir),
      this.managedParentStamp(ref.key),
    ]);
    if (
      cached.stamp !== stamp ||
      ref.sourceStamp !== sourceStamp ||
      cached.managedParentStamp !== managedParent ||
      !sameDir(cached.listing.repoRoot, ref.key)
    ) {
      return undefined;
    }
    if (await this.worktreeMarkersChanged(cached)) return undefined;
    const current = this.repoListings.get(ref.key);
    if (current === undefined) return undefined;
    const [afterStamp, afterSourceStamp, afterManagedParent] = await Promise.all([
      this.repoStamp(ref.controlDir),
      this.sourceMarkerStamp(ref.listDir, ref.controlDir, ref.linkedMainDir),
      this.managedParentStamp(ref.key),
    ]);
    if (
      afterStamp !== current.stamp ||
      afterSourceStamp !== sourceStamp ||
      afterManagedParent !== managedParent
    ) {
      return undefined;
    }
    return (await this.repoCacheGenerationStable(ref, current, sourceStamp)) ? current : undefined;
  }

  private async repoCacheGenerationStable(ref: RepoRef, cached: CachedRepo, sourceStamp: string): Promise<boolean> {
    let previous: string | undefined;
    for (let attempt = 0; attempt < LISTING_MARKER_ATTEMPTS; attempt += 1) {
      const [mainHead, worktrees, source, managedParent] = await Promise.all([
        this.resolvedHeadStamp(join(ref.controlDir, 'HEAD'), ref.controlDir, ref.controlDir),
        this.worktreeRegistryStamp(ref.controlDir),
        this.sourceMarkerStamp(ref.listDir, ref.controlDir, ref.linkedMainDir),
        this.managedParentStamp(ref.key),
      ]);
      const markers = await this.worktreeMarkersStamp(cached);
      const [afterMainHead, afterSource, afterManagedParent] = await Promise.all([
        this.resolvedHeadStamp(join(ref.controlDir, 'HEAD'), ref.controlDir, ref.controlDir),
        this.sourceMarkerStamp(ref.listDir, ref.controlDir, ref.linkedMainDir),
        this.managedParentStamp(ref.key),
      ]);
      const afterWorktrees = await this.worktreeRegistryStamp(ref.controlDir);
      if (
        markers === undefined ||
        mainHead !== cached.mainHeadStamp ||
        afterMainHead !== mainHead ||
        worktrees !== cached.worktreesStamp ||
        afterWorktrees !== worktrees ||
        source !== sourceStamp ||
        afterSource !== source ||
        managedParent !== cached.managedParentStamp ||
        afterManagedParent !== managedParent ||
        this.repoListings.get(ref.key) !== cached
      ) {
        return false;
      }
      const generation = JSON.stringify([mainHead, worktrees, source, managedParent, markers]);
      if (generation === previous) return true;
      previous = generation;
    }
    return false;
  }

  private async cachedReposChanged(repos: readonly SnapshotRepo[]): Promise<boolean> {
    const changed = await mapConcurrent(repos, REALPATH_CONCURRENCY, async ({ ref, cached }) => {
      if (cached === undefined || this.repoListings.get(ref.key) !== cached) return true;
      if ((await this.revalidatedRepoCache(ref, cached)) === undefined) return true;
      return this.repoListings.get(ref.key) !== cached;
    });
    return changed.some(Boolean);
  }

  private async watchedRootStamp(root: string): Promise<string> {
    const nearest = await findNearestGitMarker(this.fs, root).catch(() => undefined);
    const absolute = nearest?.kind === 'pointer' ? toAbsoluteDir(root) : undefined;
    const [marker, head, nearestMarker, nearestHead, validation, resolution] = await Promise.all([
      this.worktreeMarkerStamp(root),
      this.headStamp(join(root, '.git', 'HEAD')),
      nearest !== undefined
        ? this.pointerStamp(nearest.dotGitPath, GIT_POINTER_STAMP_BYTES)
        : Promise.resolve('-'),
      nearest !== undefined ? this.headStamp(join(nearest.dotGitPath, 'HEAD')) : Promise.resolve('-'),
      nearest?.kind === 'pointer' ? this.worktreeValidationStamp(nearest.gitDir) : Promise.resolve('-'),
      absolute !== undefined
        ? locateCheckout(this.fs, absolute).then(
            (located) =>
              located.kind === 'grouped'
                ? `grouped:${located.checkoutRoot}:${located.mainDir}:${located.canonicalMainDir}`
                : `${located.kind}:${located.reason}:${located.checkoutRoot ?? ''}`,
            () => 'error',
          )
        : Promise.resolve('-'),
    ]);
    return [marker, head, nearestMarker, nearestHead, validation, resolution].join(':');
  }

  private async watchedRootStamps(roots: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const stamps = await mapConcurrent(roots, REALPATH_CONCURRENCY, (root) => this.watchedRootStamp(root));
    return new Map(roots.map((root, index) => [root, stamps[index]!]));
  }

  private async watchedRootsChanged(roots: ReadonlyMap<string, string>): Promise<boolean> {
    if (roots.size === 0) return false;
    const before = [...roots.values()];
    const current = await mapConcurrent([...roots.keys()], REALPATH_CONCURRENCY, (root) =>
      this.watchedRootStamp(root),
    );
    return before.some((stamp, index) => current[index] !== stamp);
  }

  private async snapshotDependenciesChanged(snapshot: KnownSnapshot): Promise<boolean> {
    if (snapshot.repos.length + snapshot.watchedRoots.size > 1) return true;
    if (snapshot.repos.length === 1) return this.cachedReposChanged(snapshot.repos);
    return this.watchedRootsChanged(snapshot.watchedRoots);
  }

  private async projectRoots(
    filter?: WorktreeVisibilityFilter,
    projects?: readonly Project[],
  ): Promise<ReadonlyMap<string, Project>> {
    const all = projects ?? (await this.core.accessor.get(IProjectService).list());
    const visibleIds = filter?.visibleWorkspaceIds;
    const visible = visibleIds === undefined ? all : all.filter((project) => visibleIds.has(project.id));
    const projectByRoot = new Map<string, Project>();
    const roots = await mapConcurrent(visible, REALPATH_CONCURRENCY, (project) => canonical(project.root));
    for (const [index, project] of visible.entries()) {
      const key = roots[index]!;
      if (!projectByRoot.has(key)) projectByRoot.set(key, project);
    }
    return projectByRoot;
  }

  private async known(force = false, filter?: WorktreeVisibilityFilter): Promise<KnownSnapshot> {
    const key = workspaceFilterKey(filter);
    const cached = this.knownCaches.get(key);
    if (!force && cached !== undefined && cached.expiresAt > Date.now()) {
      const registryEpoch = this.registryEpoch;
      const registryChanged = await this.projectRoots(filter).then(
        (roots) => projectRegistryStamp(roots) !== cached.registryStamp,
      );
      if (!registryChanged) {
        const dependenciesChanged = await this.snapshotDependenciesChanged(cached);
        if (
          !dependenciesChanged &&
          this.registryEpoch === registryEpoch &&
          this.knownCaches.get(key) === cached
        ) {
          return cached;
        }
      }
    }
    const pending = this.knownFlights.get(key);
    if (force && pending !== undefined && (await this.flightMatchesRegistry(pending, filter))) {
      await pending.value.catch(() => undefined);
    }
    const inFlight = this.knownFlights.get(key);
    if (inFlight !== undefined) {
      const snapshot = await this.reusableFlightSnapshot(inFlight, filter);
      if (snapshot !== undefined) return snapshot;
      if (this.knownFlights.get(key) === inFlight) this.knownFlights.delete(key);
    }
    const scanSeq = ++this.scanSeq;
    const projectsFlight = this.core.accessor.get(IProjectService).list();
    const rootsFlight = projectsFlight.then((projects) => this.projectRoots(filter, projects));
    const snapshotFlight = rootsFlight.then((roots) => this.scanKnown(roots, scanSeq));
    const flight = Promise.all([snapshotFlight, rootsFlight, projectsFlight])
      .then(async ([snapshot, , projects]) => {
        if (scanSeq >= (this.reconciledScan?.scanSeq ?? 0)) {
          this.reconciledScan = {
            scanSeq,
            live: new Set(snapshot.value.filter((worktree) => worktree.exists).map((worktree) => worktree.key)),
            scannedWorkspaceIds: snapshot.scannedWorkspaceIds,
            registeredWorkspaceIds: new Set(projects.map((project) => project.id)),
          };
          this.reconcileSizes(this.reconciledScan);
        }
        if (this.knownFlights.get(key)?.value === flight) {
          if (snapshot.incomplete) {
            this.knownCaches.delete(key);
            const registeredRoots = new Set((await this.projectRoots(undefined, projects)).keys());
            this.pruneRepoListings(snapshot.repos, registeredRoots, snapshot.resolvedRepoKeys);
          } else {
            const now = Date.now();
            pruneVisibilityCaches(this.knownCaches, now);
            this.knownCaches.set(key, { expiresAt: now + INVENTORY_CACHE_TTL_MS, ...snapshot });
            this.pruneRepoListings(snapshot.repos);
          }
        }
        return snapshot;
      })
      .finally(() => {
        if (this.knownFlights.get(key)?.value === flight) this.knownFlights.delete(key);
      });
    this.knownFlights.set(key, { roots: rootsFlight, snapshot: snapshotFlight, value: flight });
    return flight;
  }

  private pruneRepoListings(
    current: readonly SnapshotRepo[],
    registeredRoots?: ReadonlySet<string>,
    resolvedRepoKeys?: ReadonlyMap<string, string | undefined>,
  ): void {
    const referenced = new Set<string>(current.map(({ ref }) => ref.key));
    for (const cached of this.knownCaches.values()) {
      for (const { ref } of cached.repos) referenced.add(ref.key);
    }
    for (const key of this.repoListings.keys()) {
      if (referenced.has(key)) continue;
      const sources = this.repoSourceRoots.get(key);
      const stillRegistered =
        registeredRoots !== undefined &&
        sources !== undefined &&
        [...sources].some((root) => {
          if (!registeredRoots.has(root)) return false;
          if (resolvedRepoKeys === undefined || !resolvedRepoKeys.has(root)) return true;
          const resolvedKey = resolvedRepoKeys.get(root);
          return resolvedKey !== undefined && sameDir(resolvedKey, key);
        });
      if (!stillRegistered) {
        this.repoListings.delete(key);
        this.repoSourceRoots.delete(key);
      }
    }
    for (const key of this.repoSourceRoots.keys()) {
      if (!this.repoListings.has(key)) this.repoSourceRoots.delete(key);
    }
  }

  private reconcileSizes(scan: ReconciledScan): void {
    for (const key of [...this.queued, ...this.sizeAborts.keys()]) {
      const job = this.sizeJobs.get(key);
      if (job !== undefined && this.isObsoleteSizeJob(key, job.workspaceId, job.scanSeq, scan)) {
        this.dropSize(key);
      }
    }
  }

  private isObsoleteSizeJob(
    key: string,
    workspaceId: string | undefined,
    scanSeq: number,
    scan: ReconciledScan | undefined = this.reconciledScan,
  ): boolean {
    if (scan === undefined || scanSeq >= scan.scanSeq || workspaceId === undefined || scan.live.has(key)) return false;
    return scan.scannedWorkspaceIds.has(workspaceId) || !scan.registeredWorkspaceIds.has(workspaceId);
  }

  private async flightMatchesRegistry(
    inFlight: KnownFlight,
    filter?: WorktreeVisibilityFilter,
  ): Promise<boolean> {
    const registryEpoch = this.registryEpoch;
    const [currentRoots, flightRoots] = await Promise.all([
      this.projectRoots(filter),
      inFlight.roots.catch(() => undefined),
    ]);
    return (
      this.registryEpoch === registryEpoch &&
      flightRoots !== undefined &&
      projectRegistryStamp(currentRoots) === projectRegistryStamp(flightRoots)
    );
  }

  private async reusableFlightSnapshot(
    inFlight: KnownFlight,
    filter?: WorktreeVisibilityFilter,
  ): Promise<KnownSnapshot | undefined> {
    if (!(await this.flightMatchesRegistry(inFlight, filter))) return undefined;
    const registryEpoch = this.registryEpoch;
    const snapshot = await inFlight.snapshot.catch(() => undefined);
    if (snapshot === undefined || snapshot.incomplete) return undefined;
    if (this.registryEpoch !== registryEpoch) return undefined;
    return (await this.snapshotDependenciesChanged(snapshot)) || this.registryEpoch !== registryEpoch
      ? undefined
      : snapshot;
  }

  private async cachedRepoWorktreesChanged(ref: RepoRef, cached: CachedRepo): Promise<boolean> {
    if (this.repoListings.get(ref.key) !== cached) return true;
    const [markersChanged, repointed, managedParent] = await Promise.all([
      this.worktreeMarkersChanged(cached),
      this.checkoutRepointed(ref),
      this.managedParentStamp(ref.key),
    ]);
    if (
      markersChanged ||
      repointed ||
      managedParent !== cached.managedParentStamp ||
      this.repoListings.get(ref.key) !== cached
    ) {
      return true;
    }
    const [sourceStamp, afterManagedParent] = await Promise.all([
      this.sourceMarkerStamp(ref.listDir, ref.controlDir, ref.linkedMainDir),
      this.managedParentStamp(ref.key),
    ]);
    if (
      sourceStamp !== ref.sourceStamp ||
      afterManagedParent !== managedParent ||
      this.repoListings.get(ref.key) !== cached
    ) {
      return true;
    }
    return !(await this.repoCacheGenerationStable(ref, cached, sourceStamp));
  }

  private async checkoutRepointed(ref: RepoRef): Promise<boolean> {
    const current = await this.resolveRepo(ref.listDir);
    return (
      current.incomplete ||
      current.ref === undefined ||
      !sameDir(current.ref.key, ref.key) ||
      !sameDir(current.ref.controlDir, ref.controlDir) ||
      current.ref.sourceStamp !== ref.sourceStamp
    );
  }

  private async watchedRootRepointed(root: string, initial: RepoResolution): Promise<boolean> {
    if (initial.incomplete) return false;
    const current = await this.resolveRepo(root);
    if (current.incomplete) return true;
    if (initial.ref === undefined || current.ref === undefined) return initial.ref !== current.ref;
    return (
      !sameDir(initial.ref.key, current.ref.key) ||
      !sameDir(initial.ref.listDir, current.ref.listDir) ||
      !sameDir(initial.ref.controlDir, current.ref.controlDir) ||
      initial.ref.sourceStamp !== current.ref.sourceStamp
    );
  }

  private async scanKnown(projectByRoot: ReadonlyMap<string, Project>, scanSeq: number): Promise<KnownSnapshot> {
    for (let attempt = 0; ; attempt += 1) {
      const mayRescan = attempt + 1 < LISTING_MARKER_ATTEMPTS;
      const snapshot = await this.scanKnownPass(projectByRoot, mayRescan, scanSeq);
      if (snapshot !== undefined) return snapshot;
    }
  }

  private async scanKnownPass(
    projectByRoot: ReadonlyMap<string, Project>,
    mayRescan: boolean,
    scanSeq: number,
  ): Promise<KnownSnapshot | undefined> {
    const roots = [...projectByRoot.keys()];
    const resolved = await mapConcurrent(roots, REALPATH_CONCURRENCY, (root) => this.resolveRepo(root));
    let incomplete = false;
    const uniqueRepos = new Map<string, RepoRef[]>();
    const repoSourceRoots = new Map<string, string[]>();
    const watchedRoots: string[] = [];
    const watchedResolutions = new Map<string, RepoResolution>();
    const resolvedRepoKeys = new Map<string, string | undefined>();
    for (const [index, resolution] of resolved.entries()) {
      const { ref, incomplete: probeIncomplete } = resolution;
      const root = roots[index]!;
      if (probeIncomplete) incomplete = true;
      else resolvedRepoKeys.set(root, ref?.key);
      if (ref === undefined) {
        watchedRoots.push(root);
        watchedResolutions.set(root, resolution);
      } else {
        const candidates = uniqueRepos.get(ref.key);
        if (candidates === undefined) {
          uniqueRepos.set(ref.key, [ref]);
          if (!sameDir(root, ref.listDir)) {
            watchedRoots.push(root);
            watchedResolutions.set(root, resolution);
          }
        } else {
          if (!sameDir(root, candidates[0]!.listDir)) {
            watchedRoots.push(root);
            watchedResolutions.set(root, resolution);
          }
          if (
            !candidates.some(
              (candidate) => sameDir(candidate.listDir, ref.listDir) && candidate.sourceStamp === ref.sourceStamp,
            )
          ) {
            candidates.push(ref);
          }
        }
        const sources = repoSourceRoots.get(ref.key);
        if (sources === undefined) repoSourceRoots.set(ref.key, [root]);
        else sources.push(root);
      }
    }
    const candidateListDirs: string[] = [];
    for (const candidates of uniqueRepos.values()) {
      for (const candidate of candidates) {
        if (
          !watchedRoots.some((root) => sameDir(root, candidate.listDir)) &&
          !candidateListDirs.some((root) => sameDir(root, candidate.listDir))
        ) {
          candidateListDirs.push(candidate.listDir);
        }
      }
    }
    const service = this.core.accessor.get(IWorktreeService);
    const watchedFlight = this.watchedRootStamps(watchedRoots);
    const candidateStampsFlight = this.watchedRootStamps(candidateListDirs);
    let repoMismatch = false;
    const listings = await mapConcurrent(
      [...uniqueRepos.values()],
      REALPATH_CONCURRENCY,
      async (candidates): Promise<SnapshotRepo | undefined> => {
        const primary = candidates[0]!;
        const cached = this.repoListings.get(primary.key);
        if (cached !== undefined) {
          for (const ref of candidates) {
            const current = await this.revalidatedRepoCache(ref, cached);
            if (current !== undefined) return { ref, listing: current.listing, cached: current };
          }
        }
        for (const ref of candidates) {
          for (let attempt = 0; ; attempt += 1) {
            const [stamp, mainHeadStamp, worktreesStamp, registered, managedParentStamp] = await Promise.all([
              this.repoStamp(ref.controlDir),
              this.resolvedHeadStamp(join(ref.controlDir, 'HEAD'), ref.controlDir, ref.controlDir),
              this.worktreeRegistryStamp(ref.controlDir),
              this.registeredWorktreeMarkers(ref.controlDir),
              this.managedParentStamp(ref.key),
            ]);
            const listing = await service.list(ref.listDir).catch(() => undefined);
            if (listing === undefined) break;
            if (!sameDir(listing.repoRoot, ref.key)) {
              repoMismatch = true;
              break;
            }
            const rootTrackedPaths = new Set(registered.lockedPaths);
            for (const worktree of listing.worktrees) {
              if (!worktree.missing) rootTrackedPaths.add(worktree.path);
            }
            const gitStamps = await this.worktreeGitStamps(listing, rootTrackedPaths);
            const omitted = await this.markerStamps(
              [...registered.stamps.keys()].filter((path) => !gitStamps.has(path)),
              (path) => rootTrackedPaths.has(path),
            );
            const [afterMainHeadStamp, afterWorktreesStamp, afterManagedParentStamp] = await Promise.all([
              this.resolvedHeadStamp(join(ref.controlDir, 'HEAD'), ref.controlDir, ref.controlDir),
              this.worktreeRegistryStamp(ref.controlDir),
              this.managedParentStamp(ref.key),
            ]);
            const stable =
              afterMainHeadStamp === mainHeadStamp &&
              afterWorktreesStamp === worktreesStamp &&
              afterManagedParentStamp === managedParentStamp &&
              [...registered.stamps].every(
                ([path, marker]) => (gitStamps.get(path) ?? omitted.get(path)) === marker,
              );
            if (stable) {
              const next: CachedRepo = {
                stamp,
                mainHeadStamp,
                worktreesStamp,
                managedParentStamp,
                listing,
                gitStamps: new Map([...gitStamps, ...omitted]),
                rootTrackedPaths,
              };
              this.repoListings.set(ref.key, next);
              return { ref, listing, cached: next };
            }
            if (attempt + 1 >= LISTING_MARKER_ATTEMPTS) return { ref, listing };
          }
        }
        incomplete = true;
        return undefined;
      },
    );
    const selectedRefs: RepoRef[] = [];
    const selectedListDirs = new Set<string>();
    const stampedSelected: { readonly ref: RepoRef; readonly cached: CachedRepo }[] = [];
    for (const entry of listings) {
      if (entry === undefined) continue;
      selectedRefs.push(entry.ref);
      selectedListDirs.add(entry.ref.listDir);
      if (entry.cached !== undefined) {
        stampedSelected.push({ ref: entry.ref, cached: entry.cached });
      }
    }
    const unselectedListDirs = candidateListDirs.filter((dir) => !selectedListDirs.has(dir));
    const [watched, candidateStamps, watchedAfter, unselectedWatched, selectedRepointed, watchedRepointed] =
      await Promise.all([
        watchedFlight,
        candidateStampsFlight,
        this.watchedRootStamps(watchedRoots),
        this.watchedRootStamps(unselectedListDirs),
        mapConcurrent(selectedRefs, REALPATH_CONCURRENCY, (ref) => this.checkoutRepointed(ref)),
        mapConcurrent(watchedRoots, REALPATH_CONCURRENCY, (root) =>
          this.watchedRootRepointed(root, watchedResolutions.get(root)!),
        ),
      ]);
    const dependenciesChanged =
      repoMismatch ||
      selectedRepointed.some(Boolean) ||
      watchedRepointed.some(Boolean) ||
      watchedRoots.some((root) => watched.get(root) !== watchedAfter.get(root)) ||
      unselectedListDirs.some((dir) => candidateStamps.get(dir) !== unselectedWatched.get(dir));
    if (dependenciesChanged && mayRescan) return undefined;

    const repointedWatchedRoots = new Set(watchedRoots.filter((_, index) => watchedRepointed[index]));
    const scannedRepoKeys = new Set<string>();
    for (const [index, ref] of selectedRefs.entries()) {
      if (!selectedRepointed[index]) scannedRepoKeys.add(ref.key);
    }
    const scannedWorkspaceIds = new Set<string>();
    for (const [index, { ref, incomplete: probeIncomplete }] of resolved.entries()) {
      const root = roots[index]!;
      if (probeIncomplete || repointedWatchedRoots.has(root)) continue;
      if (ref === undefined || scannedRepoKeys.has(ref.key)) {
        const project = projectByRoot.get(root);
        if (project !== undefined) scannedWorkspaceIds.add(project.id);
      }
    }

    const flat: { listing: WorktreeListing; worktree: KimiWorktree; sourceRoots: readonly string[] }[] = [];
    const scanned = new Set<string>();
    const snapshotRepos: SnapshotRepo[] = [];
    for (const entry of listings) {
      if (entry === undefined) continue;
      const sourceRoots = repoSourceRoots.get(entry.ref.key) ?? [];
      if (this.repoListings.has(entry.ref.key)) {
        this.repoSourceRoots.set(entry.ref.key, new Set(sourceRoots));
      } else {
        this.repoSourceRoots.delete(entry.ref.key);
      }
      snapshotRepos.push(entry);
      if (scanned.has(entry.listing.repoRoot)) continue;
      scanned.add(entry.listing.repoRoot);
      for (const worktree of entry.listing.worktrees) flat.push({ listing: entry.listing, worktree, sourceRoots });
    }
    const keys = await mapConcurrent(flat, REALPATH_CONCURRENCY, ({ worktree }) => canonical(worktree.path));
    const present = await mapConcurrent(flat, REALPATH_CONCURRENCY, async ({ worktree }) => {
      const directory = await probeDirectory(worktree.path);
      if (directory !== true || !worktree.missing) return directory;
      return probeStat(join(worktree.path, '.git'), () => true);
    });
    const found = new Map<string, KnownWorktree>();
    for (const [index, { listing, worktree, sourceRoots }] of flat.entries()) {
      const key = keys[index]!;
      const exists = present[index];
      if (exists === undefined) incomplete = true;
      const workspace =
        projectByRoot.get(listing.repoRoot) ??
        sourceRoots.map((root) => projectByRoot.get(root)).find((project) => project !== undefined);
      found.set(key, {
        path: worktree.path,
        key,
        repoRoot: listing.repoRoot,
        branch: worktree.branch,
        origin: worktree.managed ? 'product' : 'external',
        workspace,
        exists: exists ?? !worktree.missing,
      });
    }
    const settledDependenciesChanged =
      dependenciesChanged ||
      (await this.settledScanDependenciesChanged(
        stampedSelected,
        watchedRoots,
        watchedAfter,
        watchedResolutions,
        unselectedListDirs,
        unselectedWatched,
      ));
    if (settledDependenciesChanged) {
      if (mayRescan) return undefined;
      incomplete = true;
    }
    return {
      value: [...found.values()],
      repos: snapshotRepos,
      watchedRoots: new Map([...watchedAfter, ...unselectedWatched]),
      resolvedRepoKeys,
      registryStamp: projectRegistryStamp(projectByRoot),
      incomplete,
      scanSeq,
      scannedWorkspaceIds,
    };
  }

  private async settledScanDependenciesChanged(
    stampedSelected: readonly { readonly ref: RepoRef; readonly cached: CachedRepo }[],
    watchedRoots: readonly string[],
    watched: ReadonlyMap<string, string>,
    watchedResolutions: ReadonlyMap<string, RepoResolution>,
    unselectedListDirs: readonly string[],
    unselectedWatched: ReadonlyMap<string, string>,
  ): Promise<boolean> {
    const samples: readonly (() => Promise<string | undefined>)[] = [
      ...stampedSelected.map(
        ({ ref, cached }) =>
          async () =>
            (await this.cachedRepoWorktreesChanged(ref, cached))
              ? undefined
              : `${cached.worktreesStamp}|${ref.sourceStamp}|${cached.managedParentStamp}`,
      ),
      ...watchedRoots.map((root) => async () => {
        const expected = watched.get(root)!;
        const [stamp, repointed] = await Promise.all([
          this.watchedRootStamp(root),
          this.watchedRootRepointed(root, watchedResolutions.get(root)!),
        ]);
        return repointed || stamp !== expected ? undefined : stamp;
      }),
      ...unselectedListDirs.map((dir) => async () => {
        const expected = unselectedWatched.get(dir)!;
        const stamp = await this.watchedRootStamp(dir);
        return stamp === expected ? stamp : undefined;
      }),
    ];
    if (samples.length === 0) return false;
    if (samples.length === 1) return (await samples[0]!()) === undefined;
    let previous: readonly (string | undefined)[] | undefined;
    for (let attempt = 0; attempt < LISTING_MARKER_ATTEMPTS; attempt += 1) {
      const current = await Promise.all(samples.map((sample) => sample()));
      if (current.some((stamp) => stamp === undefined)) return true;
      const prior = previous;
      if (prior !== undefined && current.every((stamp, index) => stamp === prior[index])) return false;
      previous = current;
    }
    return true;
  }

  private async find(path: string): Promise<KnownWorktree> {
    const key = await canonical(path);
    const cached = await this.known();
    const found =
      cached.value.find((worktree) => worktree.key === key) ??
      (await this.known(true)).value.find((worktree) => worktree.key === key);
    if (found === undefined) {
      throw new WorktreeError(ErrorCode.WORKTREE_NOT_FOUND, `${path} is not a known worktree`);
    }
    return found;
  }

  private async primaryRootsStamp(filter?: WorktreeVisibilityFilter): Promise<string> {
    const all = await this.core.accessor.get(IProjectService).list();
    const visibleIds = filter?.visibleWorkspaceIds;
    const visible = visibleIds === undefined ? all : all.filter((project) => visibleIds.has(project.id));
    return JSON.stringify(
      visible.map((project) => [project.id, project.root] as const).toSorted(([a], [b]) => a.localeCompare(b)),
    );
  }

  private async sessionSnapshot(force = false, filter?: WorktreeVisibilityFilter): Promise<SessionIndexSnapshot> {
    const key = sessionFilterKey(filter);
    for (let attempt = 0; ; attempt += 1) {
      const cached = this.sessionCaches.get(key);
      if (!force && cached !== undefined && cached.expiresAt > Date.now()) {
        const epoch = this.sessionEpoch;
        const [aliasesChanged, primaryStamp] = await Promise.all([
          this.sessionAliasesChanged(cached.value),
          this.primaryRootsStamp(filter),
        ]);
        if (
          !aliasesChanged &&
          primaryStamp === cached.value.primaryStamp &&
          this.sessionEpoch === epoch &&
          this.sessionCaches.get(key) === cached
        ) {
          return cached.value;
        }
      }
      const pending = this.sessionFlights.get(key);
      if (force && pending !== undefined) {
        await pending.catch(() => undefined);
      }
      const inFlight = this.sessionFlights.get(key);
      if (inFlight !== undefined) {
        const epoch = this.sessionEpoch;
        const snapshot = await inFlight;
        if (attempt + 1 < LISTING_MARKER_ATTEMPTS) {
          const [aliasesChanged, primaryStamp] = await Promise.all([
            this.sessionAliasesChanged(snapshot),
            this.primaryRootsStamp(filter),
          ]);
          if (this.sessionEpoch !== epoch || aliasesChanged || primaryStamp !== snapshot.primaryStamp) {
            if (this.sessionFlights.get(key) === inFlight) this.sessionFlights.delete(key);
            if (this.sessionCaches.get(key)?.value === snapshot) this.sessionCaches.delete(key);
            continue;
          }
        }
        return snapshot;
      }
      const epoch = this.sessionEpoch;
      const flight = this.buildSessionSnapshot(filter)
        .then(async (value) => {
          const primaryStamp = await this.primaryRootsStamp(filter);
          if (
            this.sessionEpoch === epoch &&
            this.sessionFlights.get(key) === flight &&
            primaryStamp === value.primaryStamp
          ) {
            const finishedAt = Date.now();
            pruneVisibilityCaches(this.sessionCaches, finishedAt);
            this.sessionCaches.set(key, { expiresAt: finishedAt + INVENTORY_CACHE_TTL_MS, value });
          }
          return value;
        })
        .finally(() => {
          if (this.sessionFlights.get(key) === flight) this.sessionFlights.delete(key);
        });
      this.sessionFlights.set(key, flight);
      return flight;
    }
  }

  private async buildSessionSnapshot(filter?: WorktreeVisibilityFilter): Promise<SessionIndexSnapshot> {
    const primaryStamp = await this.primaryRootsStamp(filter);
    const page = await this.core.accessor.get(ISessionIndex).listRecent({
      includeArchived: true,
      workspaceIds: filter?.visibleWorkspaceIds === undefined ? undefined : [...filter.visibleWorkspaceIds],
      visibility: filter?.clientKind,
    });
    const summaries = page.items.filter((summary) => summary.cwd !== undefined);
    const uniqueCwds = [...new Set(summaries.map((summary) => summary.cwd!))];
    const resolved = await mapConcurrent(uniqueCwds, REALPATH_CONCURRENCY, (cwd) => canonical(cwd));
    const canonicalByCwd = new Map(uniqueCwds.map((cwd, index) => [cwd, resolved[index]!]));
    const byDir = new Map<string, IndexedSession[]>();
    for (const summary of summaries) {
      const key = canonicalByCwd.get(summary.cwd!)!;
      const entry: IndexedSession = {
        id: summary.id,
        title: summary.title ?? '',
        archived: summary.archived,
        settingUp: storedSessionWorktree(summary.custom)?.setup.status === 'running',
      };
      for (let dir = key; ; dir = dirname(dir)) {
        const bucket = byDir.get(dir);
        if (bucket === undefined) byDir.set(dir, [entry]);
        else bucket.push(entry);
        if (dirname(dir) === dir) break;
      }
    }
    return { byDir, canonicalByCwd, primaryStamp };
  }

  private async sessionAliasesChanged(snapshot: SessionIndexSnapshot): Promise<boolean> {
    const cwds = [...snapshot.canonicalByCwd.keys()];
    const expected = [...snapshot.canonicalByCwd.values()];
    return !(await stableBatchUnchanged(expected, () =>
      mapConcurrent(cwds, REALPATH_CONCURRENCY, (cwd) => canonical(cwd)),
    ));
  }

  private async sessionsByDirectory(force = false, filter?: WorktreeVisibilityFilter): Promise<SessionsByDirectory> {
    const snapshot = await this.sessionSnapshot(force, filter);
    return {
      under: (directory) =>
        (snapshot.byDir.get(directory) ?? []).map((entry) => ({
          id: entry.id,
          title: entry.title,
          archived: entry.archived,
          busy: entry.settingUp || sessionActive(this.core, entry.id),
        })),
    };
  }

  private enqueueSize(path: string, key: string, force: boolean, workspaceId: string | undefined, scanSeq: number): void {
    if (this.closed || this.queued.has(key) || this.sizing.has(key)) return;
    const settled = this.sizes.get(key)?.status;
    if (!force && (settled === 'ready' || settled === 'failed')) return;
    if (this.isObsoleteSizeJob(key, workspaceId, scanSeq)) {
      this.dropSize(key);
      return;
    }
    this.sizeJobs.set(key, { workspaceId, scanSeq });
    this.queued.add(key);
    this.sizeQueue.push({ path, key });
    this.pumpSizes();
  }

  private prioritizeSizes(keys: readonly string[]): void {
    if (this.sizeQueue.length < 2) return;
    const wanted = new Set(keys);
    const first: { path: string; key: string }[] = [];
    const rest: { path: string; key: string }[] = [];
    for (const entry of this.sizeQueue) {
      (wanted.has(entry.key) ? first : rest).push(entry);
    }
    this.sizeQueue = [...first, ...rest];
  }

  private dropSize(key: string): void {
    this.sizeJobs.delete(key);
    this.sizes.delete(key);
    if (this.queued.delete(key)) {
      this.sizeQueue = this.sizeQueue.filter((entry) => entry.key !== key);
    }
    const abort = this.sizeAborts.get(key);
    if (abort !== undefined) {
      abort.abort();
      this.sizeAborts.delete(key);
      this.sizing.delete(key);
    }
  }

  private runSizeMeasurement(path: string, key: string): Promise<void> {
    const controller = new AbortController();
    const signal = AbortSignal.any([this.sizeAbort.signal, controller.signal]);
    this.sizeAborts.set(key, controller);
    const run: Promise<void> = directorySize(path, signal)
      .then(async (bytes) => {
        if (signal.aborted) return;
        const present = await probeDirectory(path);
        if (signal.aborted) return;
        if (present !== true) throw new Error(`worktree directory check failed after sizing: ${path}`);
        this.sizes.set(key, { status: 'ready', bytes });
      })
      .catch(() => {
        if (!signal.aborted) this.sizes.set(key, { status: 'failed' });
      })
      .finally(() => {
        this.sizingActive.delete(run);
        if (this.sizing.get(key) === run) {
          this.sizing.delete(key);
          this.sizeAborts.delete(key);
          this.sizeJobs.delete(key);
        }
      });
    this.sizingActive.add(run);
    this.sizing.set(key, run);
    return run;
  }

  private measureLegacy(path: string, key: string, force: boolean, workspaceId: string | undefined, scanSeq: number): void {
    if (this.closed || this.sizing.has(key) || (!force && this.sizes.get(key)?.status === 'ready')) return;
    if (this.isObsoleteSizeJob(key, workspaceId, scanSeq)) {
      if (this.queued.has(key)) this.dropSize(key);
      return;
    }
    if (this.queued.delete(key)) {
      this.sizeQueue = this.sizeQueue.filter((entry) => entry.key !== key);
    }
    this.sizeJobs.set(key, { workspaceId, scanSeq });
    void this.runSizeMeasurement(path, key);
  }

  private pumpSizes(): void {
    while (!this.closed && this.activeSizeWorkers < WORKTREE_SIZE_CONCURRENCY && this.sizeQueue.length > 0) {
      const next = this.sizeQueue.shift()!;
      if (!this.queued.delete(next.key)) continue;
      if (this.sizing.has(next.key)) continue;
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
    while (!this.closed) {
      const pending = keys.filter((key) => this.queued.has(key) || this.sizing.has(key));
      if (pending.length === 0) return;
      const active = pending
        .map((key) => this.sizing.get(key))
        .filter((run): run is Promise<void> => run !== undefined);
      const waitingOn = active.length > 0 ? active : [...this.sizingActive];
      if (waitingOn.length === 0) {
        await yieldToEventLoop();
        continue;
      }
      await Promise.race(waitingOn);
    }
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
    const present = snapshot.value.filter((worktree) => worktree.exists);
    const legacyWarmRead = !sizeStatus && !refreshSizes;
    if (!sizeStatus) {
      for (const worktree of present) {
        this.measureLegacy(worktree.path, worktree.key, refreshSizes, worktree.workspace?.id, snapshot.scanSeq);
      }
      if (refreshSizes) {
        await this.waitForSizes(present.map((worktree) => worktree.key));
      }
    } else {
      for (const worktree of present) {
        this.enqueueSize(worktree.path, worktree.key, refreshSizes, worktree.workspace?.id, snapshot.scanSeq);
      }
      this.prioritizeSizes(present.map((worktree) => worktree.key));
    }
    const items: Worktree[] = present
      .map((worktree) => {
        const status = this.sizeStatusOf(worktree.key);
        const record = this.sizes.get(worktree.key);
        const warmedBytes = record?.status === 'ready' ? record.bytes : undefined;
        return {
          path: worktree.path,
          name: basename(worktree.path),
          repo_root: worktree.repoRoot,
          workspace_id: worktree.workspace?.id,
          workspace_name: worktree.workspace?.name,
          branch: worktree.branch,
          origin: worktree.origin,
          size_bytes: status === 'ready' ? record?.bytes : legacyWarmRead ? warmedBytes : undefined,
          size_status: sizeStatus ? status : undefined,
          sessions: sessions.under(worktree.key),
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
      total_size_bytes: exact
        ? items.reduce((total, item) => total + (item.size_bytes ?? 0), 0)
        : undefined,
    };
  }

  async inspect(paths: readonly string[], filter?: WorktreeVisibilityFilter): Promise<InspectWorktreesResponse> {
    const [known, sessions] = await Promise.all([
      this.known(true, filter),
      this.sessionsByDirectory(true, filter),
    ]);
    const byKey = new Map(known.value.map((worktree) => [worktree.key, worktree]));
    const items: InspectWorktreesResponse['items'] = [];
    const errors: InspectWorktreesResponse['errors'] = {};
    const requested: { path: string; worktree: KnownWorktree }[] = [];
    const keys = await mapConcurrent([...new Set(paths)], REALPATH_CONCURRENCY, (path) => canonical(path));
    for (const [index, path] of [...new Set(paths)].entries()) {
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
    const worktree = (await this.known(true)).value.find((candidate) => candidate.key === key);
    if (worktree === undefined) return undefined;
    let others = (await this.sessionsByDirectory(true)).under(key).length;
    if (others === 0 && (await this.settingUp(key))) others = 1;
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
