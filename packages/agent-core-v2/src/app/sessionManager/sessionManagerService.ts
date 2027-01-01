
import { IEnvironmentService } from '#/app/environment/environment';
import { DisposableStore } from '#/_base/di/lifecycle';
import { IEnvironmentDeclarationService } from '#/app/environmentDeclaration/environmentDeclaration';
import { normalizeRemoteCwd } from '#/environment/environmentDefaults';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { Emitter, type Event, type IWaitUntil } from '#/_base/event';
import { type ISessionScopeHandle } from '#/_base/di/scope';
import { Error2, ErrorCodes, isError2, SessionErrors, unwrapErrorCause } from '#/errors';
import {
  ISessionIndex,
  isContainmentSafeSessionId,
  type SessionSummary,
} from '#/app/sessionIndex/sessionIndex';
import { IAgentCronService } from '#/features/cron/cronService';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionLockService, type SessionLockLease } from '#/persistence/interface/sessionLock';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { workDirToPin } from '#/session/workspaceContext/workspaceRoots';
import { locateCheckout } from '#/app/git/workTree';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { normalizeDir, sameDir, toAbsoluteDir } from '#/_base/utils/workdir-slug';
import {
  type CloseSessionOptions,
  type CreateChildSessionOptions,
  type ForkSessionOptions,
  changesOpenSession,
  createSessionId,
  type ResumeSessionOptions,
  type SessionArchivedEvent,
  type SessionClosedEvent,
  type SessionCreatedEvent,
  type SessionForkedEvent,
  type SessionWillCloseEvent,
  type SessionWillCreateEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';
import type { SessionLifecycleService } from '#/project/sessionLifecycle/sessionLifecycleService';
import { IProjectInstanceManager, type ProjectInstanceLease, type ProjectInstanceRef } from '#/project/projectInstance/projectInstanceManager';

import {
  ISessionManager,
  type CreateManagedSessionOptions,
  type MoveManagedSessionOptions,
  type UnguardedSessionLifecycle,
} from './sessionManager';
import { unlessProjectGone } from './sessionProject';

interface SessionControllerEntry {
  readonly workspaceId: string;
  readonly workspaceLease: ProjectInstanceLease;
  readonly generation: string;
  readonly controller: SessionLifecycleService;
  readonly subscriptions: DisposableStore;
  sessionCount: number;
  operationCount: number;
}

export class SessionManager implements ISessionManager {
  declare readonly _serviceBrand: undefined;
  private readonly sessions = new Map<string, ISessionScopeHandle>();
  private readonly owners = new Map<string, SessionControllerEntry>();
  private readonly pendingResumes = new Map<string, Promise<ISessionScopeHandle | undefined>>();
  private readonly resumeFailures = new Map<string, Error>();
  private readonly reclaimed = new Set<string>();
  private readonly pendingPublications = new Map<string, { saved: boolean; publish: () => void }>();
  private readonly lifecycleChains = new Map<string, Promise<void>>();
  private readonly controllers = new Map<string, SessionControllerEntry>();
  private readonly controllerEntries = new Set<SessionControllerEntry>();
  private disposed = false;
  private readonly willCreateEmitter = new Emitter<SessionWillCreateEvent>();
  readonly onWillCreateSession: Event<SessionWillCreateEvent> = this.willCreateEmitter.event;
  private readonly didCreateEmitter = new Emitter<SessionCreatedEvent & IWaitUntil>();
  readonly onDidCreateSession = this.didCreateEmitter.event;
  private readonly willCloseEmitter = new Emitter<SessionWillCloseEvent & IWaitUntil>();
  readonly onWillCloseSession = this.willCloseEmitter.event;
  private readonly didCloseEmitter = new Emitter<SessionClosedEvent>();
  readonly onDidCloseSession = this.didCloseEmitter.event;
  private readonly willDeleteEmitter = new Emitter<{ readonly sessionId: string } & IWaitUntil>();
  readonly onWillDeleteSession = this.willDeleteEmitter.event;
  private readonly didArchiveEmitter = new Emitter<SessionArchivedEvent>();
  readonly onDidArchiveSession = this.didArchiveEmitter.event;
  private readonly didForkEmitter = new Emitter<SessionForkedEvent>();
  readonly onDidForkSession = this.didForkEmitter.event;

  constructor(
    @IProjectInstanceManager private readonly projects: IProjectInstanceManager,
    @ISessionIndex private readonly index: ISessionIndex,
    @IEnvironmentDeclarationService private readonly environmentDeclarations: IEnvironmentDeclarationService,
    @IEnvironmentService private readonly environments: IEnvironmentService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {}

  async resolveCreationEnvironment(options: CreateManagedSessionOptions) {
    if (options.sessionId !== undefined && !isContainmentSafeSessionId(options.sessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.sessionId}"`);
    }
    const opened = await this.openCreation(options);
    opened.lease.dispose();
    return {
      workspaceId: opened.workspaceId,
      environmentId: opened.environmentId,
      environmentCwd: opened.environmentCwd,
    };
  }

  async create(options: CreateManagedSessionOptions): Promise<ISessionScopeHandle> {
    if (options.sessionId !== undefined && !isContainmentSafeSessionId(options.sessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.sessionId}"`);
    }
    const opened = await this.openCreation(options);
    try {
      const sessionId = options.sessionId ?? createSessionId();
      const effective = {
        ...options,
        sessionId,
        workDir: opened.workDir,
        environmentId: opened.environmentId,
        environmentCwd: opened.environmentCwd,
        ensureMainAgent: options.ensureMainAgent === true || opened.environmentRequested,
      };
      const create = async () => {
        const entry = await this.controllerForWorkspace({ workspaceId: opened.workspaceId });
        return this.runControllerOperation(entry, (controller) => controller.create(effective));
      };
      if (options.sessionId !== undefined) return await this.serializeLifecycle(sessionId, create);

      let release!: () => void;
      const published = new Promise<void>(resolve => { release = resolve; });
      const publication = {
        saved: false,
        publish() {
          this.saved = true;
          release();
        },
      };
      this.pendingPublications.set(sessionId, publication);
      try {
        return await this.serializeLifecycle(sessionId, async () => {
          const session = await create();
          publication.publish();
          return session;
        }, published);
      } finally {
        this.pendingPublications.delete(sessionId);
      }
    } finally {
      opened.lease.dispose();
    }
  }

  async move(options: MoveManagedSessionOptions): Promise<ISessionScopeHandle> {
    await this.environments.ready;
    await this.assertUsableWorkDir(options.workDir);
    return this.serializeLifecycle(options.sessionId, async () => {
      const entry = await this.controllerForSession(options.sessionId);
      if (entry === undefined) {
        throw new Error2(
          ErrorCodes.SESSION_NOT_FOUND,
          `session ${options.sessionId} does not exist`,
        );
      }
      return this.runControllerOperation(entry, async (controller) => {
        const targetLease = await this.acquireMoveTarget(entry.workspaceId, options.workDir);
        try {
          if (targetLease.instance.id !== entry.workspaceId) {
            this.telemetry
              .withContext({ session_id: options.sessionId })
              .track2('worktree_resume_relocated', { outcome: 'rejected_cross_project' });
            throw new Error2(
              ErrorCodes.REQUEST_INVALID,
              `Directory "${options.workDir}" belongs to a different project`,
              {
                details: {
                  sessionId: options.sessionId,
                  workspaceId: entry.workspaceId,
                  targetWorkspaceId: targetLease.instance.id,
                },
              },
            );
          }
          const canonicalWorkDir = normalizeDir(
            await this.hostFs.realpath(options.workDir).catch(() => options.workDir),
          );
          const environmentCwd = workDirToPin(canonicalWorkDir, targetLease.instance.root);
          return await controller.move({
            sessionId: options.sessionId,
            workDir: canonicalWorkDir,
            environmentCwd,
          });
        } finally {
          targetLease.dispose();
        }
      });
    });
  }

  private async acquireMoveTarget(workspaceId: string, workDir: string): Promise<ProjectInstanceLease> {
    const own = await this.projects.acquire({ workspaceId });
    if (await this.isCheckoutOf(own.instance.root, workDir)) return own;
    own.dispose();
    return this.projects.acquire({ cwd: workDir });
  }

  private async isCheckoutOf(root: string, workDir: string): Promise<boolean> {
    const dir = toAbsoluteDir(workDir);
    if (dir === undefined) return false;
    const location = await locateCheckout(this.hostFs, dir).catch(() => undefined);
    if (location?.kind !== 'grouped') return false;
    return [location.mainDir, location.canonicalMainDir].some((mainDir) => sameDir(mainDir, root));
  }

  private async openCreation(options: CreateManagedSessionOptions) {
    await this.environments.ready;
    const declarations = options.environmentId === LOCAL_ENVIRONMENT_ID
      ? undefined
      : await this.environmentDeclarations.declarations();
    const environmentId = options.environmentId ?? declarations?.defaultId;
    const remote = environmentId !== undefined && environmentId !== LOCAL_ENVIRONMENT_ID;
    const workDir = remote || options.workDir === undefined ? options.workDir : normalizeDir(options.workDir);
    if (workDir !== undefined && !remote) await this.assertUsableWorkDir(workDir);
    const lease = await this.projects.acquire(
      options.workspaceId === undefined ? { cwd: workDir } : { workspaceId: options.workspaceId },
      options.clientKind,
    );
    try {
      if (!remote) {
        return {
          workspaceId: lease.instance.id,
          workDir,
          environmentId,
          environmentCwd: options.environmentCwd === undefined
            ? workDirToPin(workDir, lease.instance.root)
            : normalizeDir(options.environmentCwd),
          environmentRequested: options.environmentCwd !== undefined,
          lease,
        };
      }
      const registrationError = this.environmentDeclarations.registrationError(environmentId);
      if (registrationError !== undefined) throw registrationError;
      const declared = declarations?.entries.find((entry) => entry.id === environmentId);
      if (declared === undefined && this.environments.current(environmentId) === undefined) {
        throw new Error2(
          ErrorCodes.CONFIG_INVALID,
          `environment "${environmentId}" is not declared in [environments]`,
        );
      }
      const cwd = options.environmentCwd ?? declared?.entry.defaultCwd;
      if (cwd === undefined) {
        throw new Error2(
          ErrorCodes.CONFIG_INVALID,
          declared === undefined
            ? `environment "${environmentId}" requires a cwd`
            : `environment "${environmentId}" does not set defaultCwd in [environments]`,
        );
      }
      return {
        workspaceId: lease.instance.id,
        workDir,
        environmentId,
        environmentCwd: declared === undefined ? cwd : normalizeRemoteCwd(cwd),
        environmentRequested: true,
        lease,
      };
    } catch (error) {
      lease.dispose();
      throw error;
    }
  }

  private async assertUsableWorkDir(workDir: string): Promise<void> {
    let stat;
    try {
      stat = await this.hostFs.stat(workDir);
    } catch (error) {
      const code = (unwrapErrorCause(error) as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `workspace root ${workDir} does not exist`);
      }
      throw error;
    }
    if (!stat.isDirectory) {
      try {
        stat = await this.hostFs.stat(await this.hostFs.realpath(workDir));
      } catch {
      }
    }
    if (!stat.isDirectory) {
      throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `workspace root ${workDir} is not a directory`);
    }
  }

  async resume(sessionId: string, options?: ResumeSessionOptions): Promise<ISessionScopeHandle | undefined> {
    const inflight = this.pendingResumes.get(sessionId);
    if (inflight !== undefined) {
      return changesOpenSession(options) ? inflight.then(() => this.resume(sessionId, options)) : inflight;
    }
    this.resumeFailures.delete(sessionId);
    const publication = this.pendingPublications.get(sessionId);
    const promise = this.serializeLifecycle(sessionId, async () => {
      if (publication && !publication.saved) return undefined;
      const entry = await this.controllerForSession(sessionId);
      if (entry === undefined) return undefined;
      return this.runControllerOperation(entry, (controller) => controller.resume(
        sessionId,
        options,
        this.reclaimed.has(sessionId) ? 'reclaimed' : 'resume',
      ));
    }).finally(() => this.pendingResumes.delete(sessionId));
    this.pendingResumes.set(sessionId, promise);
    void promise.catch((error: unknown) => {
      this.resumeFailures.set(sessionId, error instanceof Error ? error : new Error('session resume failed'));
    });
    return promise;
  }

  get(sessionId: string): ISessionScopeHandle | undefined {
    return this.sessions.get(sessionId);
  }

  status(sessionId: string): Promise<SessionSummary | undefined> {
    return this.index.get(sessionId);
  }

  async whenResumeSettled(sessionId: string): Promise<void> {
    await this.pendingResumes.get(sessionId);
    const failure = this.resumeFailures.get(sessionId);
    if (failure !== undefined) throw failure;
    await this.owners.get(sessionId)?.controller.whenResumeSettled(sessionId);
  }

  private serializeLifecycle<T>(sessionId: string, work: () => Promise<T>, published?: Promise<void>): Promise<T> {
    const prev = this.lifecycleChains.get(sessionId) ?? Promise.resolve();
    const run = prev.then(work, work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    const next = published === undefined ? settled : Promise.race([published, settled]);
    this.lifecycleChains.set(sessionId, next);
    void next.finally(() => {
      if (this.lifecycleChains.get(sessionId) === next) this.lifecycleChains.delete(sessionId);
    });
    return run;
  }

  private serializeLifecycleForKeys<T>(keys: readonly string[], work: () => Promise<T>): Promise<T> {
    const [first, ...rest] = keys;
    if (first === undefined) return work();
    return this.serializeLifecycle(first, () => this.serializeLifecycleForKeys(rest, work));
  }

  private lifecycleKeys(...ids: (string | undefined)[]): string[] {
    return [...new Set(ids.filter((id): id is string => id !== undefined))].toSorted();
  }

  withLifecycleSerialization<T>(
    sessionId: string,
    work: (unguarded: UnguardedSessionLifecycle) => Promise<T>,
  ): Promise<T> {
    return this.serializeLifecycle(sessionId, () =>
      work({
        archive: () => this.archiveInner(sessionId),
        restore: () => this.restoreInner(sessionId),
        closeForHandoff: () => this.closeForHandoffInner(sessionId),
      }),
    );
  }

  list(): readonly ISessionScopeHandle[] {
    return [...this.sessions.values()];
  }

  async close(sessionId: string, options?: CloseSessionOptions): Promise<void> {
    await this.serializeLifecycle(sessionId, async () => {
      const entry = this.owners.get(sessionId);
      if (entry === undefined) return;
      await this.runControllerOperation(
        this.retainController(entry),
        (controller) => controller.close(sessionId, 'exit', options),
      );
    });
  }

  async closeIfIdle(sessionId: string, idleTimeoutMs: number): Promise<boolean> {
    return this.serializeLifecycle(sessionId, async () => {
      const handle = this.sessions.get(sessionId);
      const entry = this.owners.get(sessionId);
      if (handle === undefined || entry === undefined) return false;
      return this.runControllerOperation(this.retainController(entry), async (controller) => {
        if (Date.now() - handle.accessor.get(ISessionActivityView).lastActiveAt() < idleTimeoutMs) return false;
        let lease: SessionLockLease;
        try {
          lease = this.sessionLocks.lease(sessionId);
        } catch (error) {
          if (isError2(error) && error.code === SessionErrors.codes.SESSION_OCCUPIED) return false;
          throw error;
        }
        try {
          if (await this.retained(handle)) return false;
          await controller.close(sessionId, 'reclaim');
          this.reclaimed.add(sessionId);
          return true;
        } finally {
          lease.release();
        }
      });
    });
  }

  private async retained(handle: ISessionScopeHandle): Promise<boolean> {
    const agents = handle.accessor.get(IAgentLifecycleService);
    const hasCron = agents
      .list()
      .some((agent) => (agents.handleOf(agent.agentId)?.accessor.get(IAgentCronService).list().length ?? 0) > 0);
    if (hasCron) return true;
    const activity = handle.accessor.get(ISessionActivityView).state();
    return activity.busy || activity.pendingInteraction !== 'none';
  }

  private async archiveInner(sessionId: string): Promise<void> {
    const entry = await this.controllerForSession(sessionId);
    if (entry !== undefined) {
      await this.runControllerOperation(entry, (controller) => controller.archive(sessionId));
    }
    this.reclaimed.delete(sessionId);
  }

  private async closeForHandoffInner(sessionId: string): Promise<void> {
    const entry = this.owners.get(sessionId);
    if (entry === undefined) return;
    await this.runControllerOperation(this.retainController(entry), (controller) =>
      controller.closeForHandoff(sessionId),
    );
  }

  async archive(sessionId: string): Promise<void> {
    await this.serializeLifecycle(sessionId, () => this.archiveInner(sessionId));
  }

  private async restoreInner(
    sessionId: string,
    options?: ResumeSessionOptions,
  ): Promise<ISessionScopeHandle | undefined> {
    const entry = await this.controllerForSession(sessionId);
    if (entry === undefined) return undefined;
    return this.runControllerOperation(entry, (controller) => controller.restore(sessionId, options));
  }

  async restore(sessionId: string, options?: ResumeSessionOptions): Promise<ISessionScopeHandle | undefined> {
    return this.serializeLifecycle(sessionId, () => this.restoreInner(sessionId, options));
  }

  async delete(sessionId: string): Promise<void> {
    await this.serializeLifecycle(sessionId, async () => {
      const entry = await this.controllerForSession(sessionId);
      if (entry === undefined) {
        throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
      }
      await this.runControllerOperation(entry, async (controller) => {
        await controller.close(sessionId);
        const cleanups: Promise<unknown>[] = [];
        this.willDeleteEmitter.fire({
          sessionId,
          signal: new AbortController().signal,
          waitUntil: (cleanup) => {
            if (Object.isFrozen(cleanups)) throw new Error('waitUntil must be called synchronously');
            cleanups.push(cleanup);
          },
        });
        void Object.freeze(cleanups);
        const settled = await Promise.allSettled(cleanups);
        const failed = settled.find((result) => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        await controller.delete(sessionId);
        this.reclaimed.delete(sessionId);
      });
    });
  }

  async fork(options: ForkSessionOptions): Promise<SessionMeta> {
    if (!isContainmentSafeSessionId(options.sourceSessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.sourceSessionId}"`);
    }
    if (options.newSessionId !== undefined && !isContainmentSafeSessionId(options.newSessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.newSessionId}"`);
    }
    return this.serializeLifecycleForKeys(
      this.lifecycleKeys(options.sourceSessionId, options.newSessionId),
      async () => {
        const entry = await this.controllerForSession(options.sourceSessionId);
        if (entry === undefined) {
          throw new Error2(
            ErrorCodes.SESSION_NOT_FOUND,
            `session ${options.sourceSessionId} does not exist`,
          );
        }
        return this.runControllerOperation(entry, (controller) => controller.fork(options));
      },
    );
  }

  async createChild(options: CreateChildSessionOptions): Promise<SessionMeta> {
    if (!isContainmentSafeSessionId(options.sourceSessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.sourceSessionId}"`);
    }
    if (options.newSessionId !== undefined && !isContainmentSafeSessionId(options.newSessionId)) {
      throw new Error2(ErrorCodes.SESSION_ID_INVALID, `Invalid session id "${options.newSessionId}"`);
    }
    return this.serializeLifecycleForKeys(
      this.lifecycleKeys(options.sourceSessionId, options.newSessionId),
      async () => {
        const entry = await this.controllerForSession(options.sourceSessionId);
        if (entry === undefined) {
          throw new Error2(
            ErrorCodes.SESSION_NOT_FOUND,
            `session ${options.sourceSessionId} does not exist`,
          );
        }
        return this.runControllerOperation(entry, (controller) => controller.createChild(options));
      },
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of [...this.controllerEntries].toReversed()) this.disposeEntry(entry);
    this.controllerEntries.clear();
    this.controllers.clear();
    this.sessions.clear();
    this.owners.clear();
    this.reclaimed.clear();
    this.willCreateEmitter.dispose();
    this.didCreateEmitter.dispose();
    this.willCloseEmitter.dispose();
    this.didCloseEmitter.dispose();
    this.willDeleteEmitter.dispose();
    this.didArchiveEmitter.dispose();
    this.didForkEmitter.dispose();
  }

  private async controllerForWorkspace(ref: ProjectInstanceRef): Promise<SessionControllerEntry> {
    const workspaceLease = await this.projects.acquire(ref);
    try {
      if (this.disposed) throw new Error('session manager is disposed');
      const workspace = workspaceLease.instance;
      const workspaceId = workspace.id;
      const generation = workspace.program.sessionControllerGeneration;
      const existing = this.controllers.get(workspaceId);
      if (existing?.generation === generation) {
        existing.operationCount += 1;
        workspaceLease.dispose();
        return existing;
      }
      const controller = workspace.program.createSessionController();
      const subscriptions = new DisposableStore();
      const entry: SessionControllerEntry = {
        workspaceId,
        workspaceLease,
        generation,
        controller,
        subscriptions,
        sessionCount: 0,
        operationCount: 1,
      };
      subscriptions.add(controller.onWillCreateSession((event) => this.willCreateEmitter.fire(event)));
      subscriptions.add(controller.onDidCreateSession((event) => {
        entry.sessionCount += 1;
        this.reclaimed.delete(event.sessionId);
        this.sessions.set(event.sessionId, event.handle);
        this.owners.set(event.sessionId, entry);
        this.pendingPublications.get(event.sessionId)?.publish();
        this.didCreateEmitter.fire(event);
      }));
      subscriptions.add(controller.onWillCloseSession((event) => this.willCloseEmitter.fire(event)));
      subscriptions.add(controller.onDidCloseSession((event) => {
        entry.sessionCount -= 1;
        this.sessions.delete(event.sessionId);
        this.owners.delete(event.sessionId);
        this.didCloseEmitter.fire(event);
        this.retireEntryIfIdle(entry);
      }));
      subscriptions.add(controller.onDidArchiveSession((event) => {
        entry.sessionCount -= 1;
        this.sessions.delete(event.sessionId);
        this.owners.delete(event.sessionId);
        this.didArchiveEmitter.fire(event);
        this.retireEntryIfIdle(entry);
      }));
      subscriptions.add(controller.onDidForkSession((event) => this.didForkEmitter.fire(event)));
      this.controllerEntries.add(entry);
      this.controllers.set(workspaceId, entry);
      if (existing !== undefined) this.retireEntryIfIdle(existing);
      return entry;
    } catch (error) {
      workspaceLease.dispose();
      throw error;
    }
  }

  private retainController(entry: SessionControllerEntry): SessionControllerEntry {
    entry.operationCount += 1;
    return entry;
  }

  private async runControllerOperation<T>(
    entry: SessionControllerEntry,
    work: (controller: SessionLifecycleService) => Promise<T>,
  ): Promise<T> {
    try {
      return await work(entry.controller);
    } finally {
      entry.operationCount -= 1;
      this.retireEntryIfIdle(entry);
    }
  }

  private retireEntryIfIdle(entry: SessionControllerEntry): void {
    if (entry.sessionCount !== 0 || entry.operationCount !== 0 || !this.controllerEntries.has(entry)) return;
    this.controllerEntries.delete(entry);
    if (this.controllers.get(entry.workspaceId) === entry) this.controllers.delete(entry.workspaceId);
    this.disposeEntry(entry);
  }

  private disposeEntry(entry: SessionControllerEntry): void {
    try {
      entry.subscriptions.dispose();
    } finally {
      try {
        entry.controller.dispose();
      } finally {
        entry.workspaceLease.dispose();
      }
    }
  }

  private async controllerForSession(sessionId: string): Promise<SessionControllerEntry | undefined> {
    const live = this.owners.get(sessionId);
    if (live !== undefined) return this.retainController(live);
    const summary = await this.index.get(sessionId);
    if (summary === undefined) return undefined;
    await this.environments.ready;
    return unlessProjectGone(
      this.controllerForWorkspace({ workspaceId: summary.projectId, reviveFrom: summary.cwd }),
    );
  }
}
