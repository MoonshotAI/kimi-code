import { join } from 'pathe';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { InstantiationService } from '#/_base/di/instantiationService';
import { Disposable } from '#/_base/di/lifecycle';
import { AsyncEmitter, Emitter } from '#/_base/event';
import { BugIndicatingError } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { LifecycleScope } from '#/app/scopes';
import {
  createScopedChildHandle,
  type IAgentScopeHandle
} from '#/_base/di/scope';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionMetadata, type AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import {
  subagentParentAgentId,
  subagentProfileName,
  withSubagentProfile,
} from '#/session/agentLifecycle/subagentMetadata';
import {
  agentContextOf,
  IAgentScopeContext,
  makeAgentScopeContext,
} from '#/agent/scopeContext/scopeContext';
import { IEnvironmentService } from '#/app/environment/environment';
import { IAgentLoopSeed, IAgentLoopService } from '#/agent/loop/loop';
import {
  attachInteractionAgent,
  detachInteractionAgent,
  purgeInteractionSession,
} from '#/features/interaction/interactionWiring';
import {
  IAgentProfileService,
  ProfileError,
  type ProfileBindingSnapshot,
} from '#/features/agentProfile/agent/profile';
import { ProfileErrors } from '#/features/agentProfile/agent/errors';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { abortError, isAbortError } from '#/_base/utils/abort';
import { timeoutOutcome } from '#/_base/utils/promise';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';

import { closeTrailingOpenToolExchange } from '#/agent/contextMemory/openToolExchange';
import { IAgentEnvironmentBindingSeed, IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { EnvironmentSetBinding } from '#/agent/environmentBinding/environmentBindingOps';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IWireService } from '#/wire/wire';
import { WireService } from '#/wire/wireService';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { AgentBlobServiceImpl } from '#/agent/blob/agentBlobServiceImpl';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService, type SessionLockLease } from '#/persistence/interface/sessionLock';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { bindTelemetryScope } from '#/app/telemetry/telemetryService';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { Loop } from '@moonshot-ai/core/loop/index';

import { ManagedAgent } from './managedAgent';
import {
  type AgentClosedEvent,
  type AgentClosingHookEvent,
  type AgentListFilter,
  type AgentOpenedEvent,
  type AgentOpeningHookEvent,
  type AgentScopeCreatedEvent,
  type CreateAgentOptions,
  type ForkAgentOptions,
  IAgentLifecycleService,
  MAIN_AGENT_ID,
  type RemoveAgentOptions,
} from './agentLifecycle';
import {
  AgentClosed,
  AgentClosing,
  AgentOpened,
  AgentOpening,
  type AgentCloseReason,
  type AgentOpenSource,
} from './agentLifecycleEvents';

let nextAgentId = 0;

const REMOVE_PROMPT_QUIESCE_TIMEOUT_MS = 3_000;
const AGENT_CLOSING_HOOK_TIMEOUT_MS = 5_000;
const NO_ABORT = new AbortController().signal;

async function bindDefaultMainProfile(
  profile: IAgentProfileService,
): Promise<ProfileBindingSnapshot | undefined> {
  try {
    return await profile.bind({ profile: DEFAULT_AGENT_PROFILE_NAME });
  } catch (error) {
    if (error instanceof ProfileError && error.code === ProfileErrors.codes.MODEL_NOT_CONFIGURED) {
      return undefined;
    }
    if (
      isError2(error) &&
      (error.code === ErrorCodes.CONFIG_INVALID || error.code === ProfileErrors.codes.MODEL_CONFIG_INVALID)
    ) {
      return undefined;
    }
    throw error;
  }
}

export class AgentLifecycleService extends Disposable implements IAgentLifecycleService {
  declare readonly _serviceBrand: undefined;
  private readonly roster = new Map<string, ManagedAgent>();
  private readonly creating = new Map<string, Promise<AgentContext>>();
  private readonly removing = new Map<ManagedAgent, Promise<void>>();
  private readonly cancelledAgentIds = new Set<string>();
  private nextLifecycleGeneration = 0;
  private readonly onAgentOpeningEmitter = this._register(new AsyncEmitter<AgentOpeningHookEvent>());
  private readonly onDidCreateEmitter = this._register(new Emitter<AgentContext>());
  private readonly onDidCreateScopeEmitter = this._register(new Emitter<AgentScopeCreatedEvent>());
  private readonly onAgentOpenedEmitter = this._register(new Emitter<AgentOpenedEvent>());
  private readonly onAgentClosingEmitter = this._register(new AsyncEmitter<AgentClosingHookEvent>());
  private readonly onAgentClosedEmitter = this._register(new Emitter<AgentClosedEvent>());

  get onAgentOpening() {
    return this.onAgentOpeningEmitter.event;
  }
  get onDidCreate() {
    return this.onDidCreateEmitter.event;
  }
  get onDidCreateScope() {
    return this.onDidCreateScopeEmitter.event;
  }
  get onAgentOpened() {
    return this.onAgentOpenedEmitter.event;
  }
  get onAgentClosing() {
    return this.onAgentClosingEmitter.event;
  }
  get onAgentClosed() {
    return this.onAgentClosedEmitter.event;
  }

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionWorkdir private readonly workdir: ISessionWorkdir,
    @IEnvironmentService private readonly environments: IEnvironmentService,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAppendLogStore private readonly appendLogStore: IAppendLogStore,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @IBlobStore private readonly blobStore: IBlobStore,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @ILogService private readonly logger: ILogService,
    @IKosongConfigService private readonly kosongConfig: IKosongConfigService,
  ) {
    super();
    this._register(
      this.onAgentClosed((context) => {
        detachInteractionAgent(context.agentId, this.ctx.sessionId);
      }),
    );
    this._register({
      dispose: () => {
        purgeInteractionSession(this.ctx.sessionId);
      },
    });
  }

  private sessionEventBus(): ISessionEventBus | undefined {
    try {
      return this.instantiation.invokeFunction((accessor) => accessor.get(ISessionEventBus));
    } catch {
      return undefined;
    }
  }

  async create(opts: CreateAgentOptions = {}): Promise<AgentContext> {
    if (opts.agentId !== undefined) {
      const inflight = this.creating.get(opts.agentId);
      if (inflight !== undefined) return inflight;
      const existing = this.roster.get(opts.agentId);
      if (existing !== undefined && !existing.closing) return existing.context;
    }
    const agentId = opts.agentId ?? (await this.nextAvailableAgentId());
    const promise = this.doCreate(agentId, opts);
    this.creating.set(agentId, promise);
    try {
      return await promise;
    } finally {
      this.creating.delete(agentId);
    }
  }

  whenCreateSettled(agentId?: string): Promise<void> {
    if (agentId !== undefined) {
      const pending = this.creating.get(agentId);
      return pending === undefined ? Promise.resolve() : pending.then(() => undefined, () => undefined);
    }
    if (this.creating.size === 0) return Promise.resolve();
    return Promise.allSettled(this.creating.values()).then(() => undefined);
  }

  private async nextAvailableAgentId(): Promise<string> {
    let maxSuffix = -1;
    const consider = (id: string): void => {
      const match = /^agent-(\d+)$/.exec(id);
      if (match !== null) maxSuffix = Math.max(maxSuffix, Number(match[1]));
    };
    for (const id of this.roster.keys()) consider(id);
    const persisted = (await this.sessionMetadata.read()).agents ?? {};
    for (const id of Object.keys(persisted)) consider(id);
    const onDisk = await this.storage.list(this.ctx.scope('agents'));
    for (const id of onDisk) consider(id);
    const candidate = Math.max(maxSuffix + 1, nextAgentId);
    nextAgentId = candidate + 1;
    return `agent-${String(candidate)}`;
  }

  private async doCreate(agentId: string, opts: CreateAgentOptions): Promise<AgentContext> {
    if (this.roster.has(agentId)) {
      throw new Error2(ErrorCodes.AGENT_ALREADY_EXISTS, `Agent "${agentId}" already exists`, {
        details: { agentId },
      });
    }
    const agent = await this.buildAgentScope(agentId, opts);
    if (!this.roster.has(agentId)) {
      throw abortError(`Agent "${agentId}" linking was cancelled`);
    }
    return agent;
  }

  private async announceClosing(
    agent: AgentContext,
    handle: IAgentScopeHandle | undefined,
    loop: Loop | undefined,
    reason: AgentCloseReason,
  ): Promise<void> {
    const eventBus = this.sessionEventBus();
    eventBus?.publish(new AgentClosing({ agentId: agent.agentId, reason }), agent);
    const controller = new AbortController();
    const deadline = timeoutOutcome(AGENT_CLOSING_HOOK_TIMEOUT_MS, 'timeout' as const);
    try {
      const outcome = await Promise.race([
        this.onAgentClosingEmitter
          .fireAsyncConcurrent({ ...agent, context: agent, handle, loop, reason }, controller.signal)
          .then(() => 'settled' as const),
        deadline,
      ]);
      if (outcome === 'timeout') {
        controller.abort(abortError(`Agent "${agent.agentId}" closing hooks timed out`));
        this.logger.warn('agent closing hooks timed out', { agentId: agent.agentId, reason });
      }
    } finally {
      deadline.clear();
    }
  }

  private async buildAgentScope(
    agentId: string,
    opts: CreateAgentOptions,
  ): Promise<AgentContext> {
    const agentScope = this.ctx.scope(`agents/${agentId}`);
    const agentHomedir = join(this.bootstrap.homeDir, agentScope);
    const generation = ++this.nextLifecycleGeneration;
    const meta: AgentMeta = {
      homedir: agentHomedir,
      type: agentId === 'main' ? 'main' : 'sub',
      parentAgentId: agentId === 'main' ? undefined : 'main',
      forkedFrom: opts.forkedFrom,
      labels: withSubagentProfile(
        opts.labels,
        agentId === 'main' ? undefined : opts.binding?.profile,
      ),
    };
    const scopeContext = makeAgentScopeContext({
      agentId,
      agentScope,
      forkedFrom: opts.forkedFrom,
      meta,
      generation,
    });
    const agent = scopeContext.agentContext;
    const eventBus = this.sessionEventBus();
    eventBus?.activateAgent(agent);
    let managed: ManagedAgent | undefined;
    let finalizerArmed = false;
    let openingAnnounced = false;
    let closedAnnounced = false;
    let stage = 'seal';
    let containerRef: InstantiationService | undefined;
    let createdHandle: IAgentScopeHandle | undefined;
    let scopeHandle: IAgentScopeHandle | undefined;
    let loopService: IAgentLoopService | undefined;
    let wireView: WireService | undefined;
    let lease: SessionLockLease | undefined;
    const contributedSeeds: Array<readonly [ServiceIdentifier<unknown>, unknown]> = [];
    const contributedDescriptors: Array<readonly [ServiceIdentifier<unknown>, SyncDescriptor<unknown>]> = [];
    const telemetryBinding = bindTelemetryScope(this.telemetry, {
      agent_id: agentId,
      mode: 'agent',
    });
    const announceClosed = (reason: AgentCloseReason): void => {
      if (closedAnnounced) return;
      closedAnnounced = true;
      eventBus?.publish(new AgentClosed({ agentId, reason }), agent);
    };
    try {
      if (this.sessionLocks.tryHold(this.ctx.sessionId)) {
        lease = this.sessionLocks.lease(this.ctx.sessionId);
      }
      const blobView = new AgentBlobServiceImpl(this.blobStore, scopeContext);
      const wire = new WireService(
        scopeContext,
        this.appendLogStore,
        blobView,
        this.storage,
        this.logger,
        telemetryBinding.telemetry,
        this.sessionLocks,
        this.ctx,
      );
      wireView = wire;
      stage = 'seal';
      if (lease === undefined) {
        await wire.openReadOnly();
      } else {
        await wire.seal();
        await wire.open();
      }
      const persistedAgents = (await this.sessionMetadata.read()).agents ?? {};
      const reopened = persistedAgents[agentId] !== undefined || wire.readLoopChain().length > 0;
      const source: AgentOpenSource =
        opts.forkedFrom !== undefined
          ? 'fork'
          : agentId === MAIN_AGENT_ID
            ? (reopened ? 'resume' : 'startup')
            : 'subagent';
      const parentAgentId = subagentParentAgentId(meta);
      const requestedProfile = opts.binding?.profile ?? opts.initialProfile?.profileName ?? subagentProfileName(meta);
      stage = 'opening';
      openingAnnounced = true;
      eventBus?.publish(new AgentOpening({
        agentId,
        source,
        reopened,
        parentAgentId,
        forkedFrom: opts.forkedFrom,
        profile: requestedProfile,
      }), agent);
      await this.onAgentOpeningEmitter.fireAsyncConcurrent({
        agentId,
        meta,
        source,
        reopened,
        contributeSeed: (id, value) => {
          if (value instanceof SyncDescriptor) {
            contributedDescriptors.push([id as ServiceIdentifier<unknown>, value as SyncDescriptor<unknown>]);
          } else {
            contributedSeeds.push([id as ServiceIdentifier<unknown>, value]);
          }
        },
      }, NO_ABORT);
      if (this.cancelledAgentIds.has(agentId)) {
        throw abortError(`Agent "${agentId}" was closed while starting`);
      }
      stage = 'scope';
      const handle = createScopedChildHandle(
        this.instantiation,
        LifecycleScope.Agent,
        agentId,
        {
          seeds: [
            [IAgentScopeContext, scopeContext],
            [ITelemetryService, telemetryBinding.telemetry],
            [IAgentEnvironmentBindingSeed, {
              _serviceBrand: undefined,
              binding: opts.environmentId === undefined
                ? { environmentId: this.workdir.environmentId, cwd: this.workdir.cwd }
                : { environmentId: opts.environmentId, cwd: opts.environmentCwd },
            }],
            [IAgentBlobService, blobView],
            [IWireService, wire],
            [IAgentLoopSeed, {
              _serviceBrand: undefined,
              initialTools: opts.initialTools,
            }],
            ...contributedSeeds,
          ],
          configureContainer: (container) => {
            for (const [id, descriptor] of contributedDescriptors) {
              container.provide(id, descriptor, { activation: 'ondemand' });
            }
            container.anchorKernelEntry(
              () => telemetryBinding.dispose(),
              'telemetry:agent-context',
            );
            container.anchorKernelEntry(() => {
              wire.dispose();
            }, 'wire-view-dispose');
            container.anchorKernelFinalizer(() => {
              announceClosed(managed?.closeReason ?? 'open_failed');
            }, 'agent-lifecycle-closed-event');
            container.anchorKernelFinalizer(() => {
              eventBus?.deactivateAgent(agent);
            }, 'agent-event-bus-deactivate');
            finalizerArmed = true;
            containerRef = container;
          },
        },
      ) as IAgentScopeHandle;
      createdHandle = handle;
      const container = containerRef!;
      const loop = handle.accessor.get(IAgentLoopService);
      loopService = loop;
      const agentScopeHandle: IAgentScopeHandle = {
        id: agentId,
        kind: LifecycleScope.Agent,
        accessor: {
          get: (id) => container.invokeFunction((accessor) => accessor.get(id)),
        },
        dispose: async () => {
          try {
            await loop.close();
          } finally {
            await container.disposeAsync();
          }
        },
      };
      scopeHandle = agentScopeHandle;
      this.rosterAdopt(agentScopeHandle);
      managed = this.roster.get(agentId);
      if (this.cancelledAgentIds.has(agentId)) {
        throw abortError(`Agent "${agentId}" was closed while starting`);
      }
      stage = 'register';
      if (lease !== undefined) await this.sessionMetadata.registerAgent(agentId, meta);
      if (this.cancelledAgentIds.has(agentId)) {
        await this.sessionMetadata.unregisterAgent(agentId).catch(() => {});
        throw abortError(`Agent "${agentId}" was closed while starting`);
      }
      this.onDidCreateEmitter.fire(agent);
      this.onDidCreateScopeEmitter.fire({ context: agent, handle, meta });
      stage = 'binding';
      if (opts.environmentId !== undefined && opts.environmentId !== LOCAL_ENVIRONMENT_ID) {
        await handle.accessor.get(IEventDispatcher).dispatch(
          new EnvironmentSetBinding({
            agentId,
            environmentId: opts.environmentId,
            cwd: opts.environmentCwd,
          }),
        );
      }
      stage = 'restore';
      await this.kosongConfig?.ready;
      await handle.accessor.get(IEventDispatcher).restore();
      const binding = handle.accessor.get(IAgentEnvironmentBindingService);
      if (binding.current.environmentId.startsWith('acp:') && this.environments.current(binding.current.environmentId) === undefined) {
        binding.bind(this.workdir.environmentId, binding.current.cwd ?? this.workdir.cwd);
      }
      attachInteractionAgent(agentId, this.ctx.sessionId, handle.accessor.get(IEventBus), handle.accessor.get(IEventDispatcher));
      stage = 'bootstrap';
      const shouldStartImmediately =
        loop.hasPersistedState || opts.initialProfile !== undefined || opts.initialTools !== undefined;
      const initialProfile = await this.bindBootstrap(handle, opts);
      if (initialProfile !== undefined) await loop.setProfile(initialProfile);
      stage = 'toolActivation';
      await handle.accessor.get(IAgentToolActivationService).activate();
      if (this.cancelledAgentIds.has(agentId)) {
        throw abortError(`Agent "${agentId}" was closed while starting`);
      }
      stage = 'opened';
      const boundProfile = loop.data().profileName ?? requestedProfile;
      eventBus?.publish(new AgentOpened({
        agentId,
        source,
        reopened,
        parentAgentId,
        forkedFrom: opts.forkedFrom,
        profile: boundProfile,
      }), agent);
      this.onAgentOpenedEmitter.fire({
        context: agent,
        handle: agentScopeHandle,
        loop: loop.loop,
        meta,
        source,
        reopened,
      });
      stage = 'start';
      if (shouldStartImmediately) {
        await loop.ready();
      } else if (managed !== undefined) {
        const currentManaged = managed;
        void loop.ready().catch(() =>
          this.ensureRemoved(currentManaged, { reason: 'open_failed' }).catch(onUnexpectedError),
        );
      }
      return agent;
    } catch (error) {
      this.telemetry.track2('agent_create_failed', {
        agent_id: agentId,
        stage,
        error_type: error instanceof Error ? error.name : 'Unknown',
      });
      if (openingAnnounced && !closedAnnounced) {
        await this.announceClosing(agent, scopeHandle, loopService?.loop, 'open_failed');
      }
      if (managed !== undefined) {
        managed.closing = true;
        managed.closeReason = 'open_failed';
        if (this.roster.get(agentId) === managed) this.roster.delete(agentId);
        managed.killSpace();
        try {
          await managed.handle.dispose();
        } catch { }
      } else {
        if (createdHandle !== undefined) {
          try {
            await createdHandle.dispose();
          } catch { }
        }
        wireView?.dispose();
        telemetryBinding.dispose();
      }
      if (!finalizerArmed) eventBus?.deactivateAgent(agent);
      if (openingAnnounced) {
        announceClosed('open_failed');
        this.onAgentClosedEmitter.fire({ ...agent, context: agent, reason: 'open_failed' });
      }
      throw error;
    } finally {
      lease?.release();
    }
  }

  private async bindBootstrap(
    handle: IAgentScopeHandle,
    opts: CreateAgentOptions,
  ): Promise<ProfileBindingSnapshot | undefined> {
    const profile = handle.accessor.get(IAgentProfileService);
    let initialProfile: ProfileBindingSnapshot | undefined;
    if (opts.binding !== undefined) {
      initialProfile = await profile.bind(opts.binding);
    } else if (opts.initialProfile !== undefined) {
      initialProfile = profile.applyBindingSnapshot(opts.initialProfile);
    } else if (handle.id === MAIN_AGENT_ID && !handle.accessor.get(IAgentLoopService).hasPersistedState) {
      initialProfile = await bindDefaultMainProfile(profile);
    }
    handle.accessor.get(IAgentPermissionModeService).applyStartupDefault();
    return initialProfile;
  }

  async fork(sourceContext: AgentContext, opts?: ForkAgentOptions): Promise<AgentContext> {
    const sourceManaged = this.managedFor(sourceContext);
    if (sourceManaged === undefined) {
      throw new Error2(
        ErrorCodes.AGENT_NOT_FOUND,
        `Source agent "${sourceContext.agentId}" does not exist`,
        { details: { agentId: sourceContext.agentId } },
      );
    }
    if (opts?.agentId !== undefined && this.get(opts.agentId) !== undefined) {
      throw new Error2(ErrorCodes.AGENT_ALREADY_EXISTS, `Agent "${opts.agentId}" already exists`, {
        details: { agentId: opts.agentId },
      });
    }
    const source = sourceManaged.handle;
    const sourceLoop = source.accessor.get(IAgentLoopService);
    await sourceLoop.ready();
    const sourceData = sourceLoop.data();
    const override = opts?.binding;
    const sourceBinding = source.accessor.get(IAgentEnvironmentBindingService).current;
    const childContext = await this.create({
      agentId: opts?.agentId,
      binding: override?.profile === undefined ? undefined : {
        profile: override.profile,
        model: override.model ?? sourceData.modelAlias,
        thinking: override.thinking ?? sourceData.thinkingLevel,
      },
      initialProfile: override?.profile === undefined ? sourceData : undefined,
      initialTools: override?.profile === undefined ? sourceLoop.baselineTools() : undefined,
      environmentId: sourceBinding.environmentId,
      environmentCwd: sourceBinding.cwd,
      forkedFrom: source.id,
      labels: withSubagentProfile(opts?.labels, override?.profile ?? sourceData.profileName),
    });
    const child = this.requireManaged(childContext).handle;

    const childLoop = child.accessor.get(IAgentLoopService);
    if (override !== undefined && override.profile === undefined) {
      if (override.model !== undefined) await childLoop.setModel(override.model);
      if (override.thinking !== undefined) childLoop.setThinking(override.thinking);
    }

    const sourceMessages = sourceLoop.previewRequestContent().messages;
    if (sourceMessages.length > 0) {
      await child.accessor
        .get(IAgentLoopService)
        .initializeHistory(closeTrailingOpenToolExchange(sourceMessages));
    }
    return childContext;
  }

  get(agentId: string): AgentContext | undefined {
    const managed = this.roster.get(agentId);
    if (managed === undefined || managed.closing || !managed.active) return undefined;
    return managed.context;
  }

  list(filter?: AgentListFilter): readonly AgentContext[] {
    const all = [...this.roster.values()]
      .filter((managed) => managed.active && !managed.closing)
      .map((managed) => managed.context);
    const prefix = filter?.prefix;
    if (prefix === undefined) return all;
    return all.filter((context) => context.agentId.startsWith(prefix));
  }

  handleOf(agentId: string): IAgentScopeHandle | undefined {
    const managed = this.roster.get(agentId);
    if (managed === undefined || managed.closing || !managed.active) return undefined;
    return managed.handle;
  }

  adopt(handle: IAgentScopeHandle): AgentContext {
    const agent = agentContextOf(handle);
    const agentId = agent.agentId;
    const existing = this.roster.get(agentId);
    if (existing !== undefined) {
      if (!existing.closing && existing.context === agent) return existing.context;
      if (!existing.closing) {
        throw new Error(`Agent "${agentId}" is already managed by a different context`);
      }
    }
    this.adoptAgentScope(agent, handle);
    return agent;
  }

  private adoptAgentScope(
    agent: AgentContext,
    handle: IAgentScopeHandle,
  ): void {
    try {
      const scopeContext = handle.accessor.get(IAgentScopeContext);
      const meta: AgentMeta = scopeContext.meta ?? {
        homedir: '',
        type: agent.agentId === MAIN_AGENT_ID ? 'main' : 'sub',
      };
      const forkedFrom = scopeContext.forkedFrom ?? meta.forkedFrom;
      const reopened = false;
      const source: AgentOpenSource =
        forkedFrom !== undefined
          ? 'fork'
          : agent.agentId === MAIN_AGENT_ID
            ? 'startup'
            : 'subagent';
      const eventBus = this.sessionEventBus();
      eventBus?.activateAgent(agent);
      eventBus?.publish(new AgentOpening({
        agentId: agent.agentId,
        source,
        reopened,
        parentAgentId: subagentParentAgentId(meta),
        forkedFrom,
        profile: subagentProfileName(meta),
      }), agent);
      void this.onAgentOpeningEmitter.fireAsyncConcurrent({
        agentId: agent.agentId,
        meta,
        source,
        reopened,
        contributeSeed: () => {
          throw new BugIndicatingError('contributeSeed requires an unconstructed agent scope');
        },
      }, NO_ABORT);
      const scopeHandle: IAgentScopeHandle = {
        ...handle,
        dispose: () => handle.accessor.get(IAgentLoopService).close().then(() => handle.dispose()),
      };
      this.rosterAdopt(scopeHandle);
      this.onDidCreateEmitter.fire(agent);
      this.onDidCreateScopeEmitter.fire({ context: agent, handle: scopeHandle, meta });
      attachInteractionAgent(agent.agentId, this.ctx.sessionId, handle.accessor.get(IEventBus), handle.accessor.get(IEventDispatcher));
      const loop = handle.accessor.get(IAgentLoopService);
      eventBus?.publish(new AgentOpened({
        agentId: agent.agentId,
        source,
        reopened,
        parentAgentId: subagentParentAgentId(meta),
        forkedFrom,
        profile: loop.data().profileName ?? subagentProfileName(meta),
      }), agent);
      this.onAgentOpenedEmitter.fire({ context: agent, handle: scopeHandle, loop: loop.loop, meta, source, reopened });
    } catch (error) {
      const managed = this.roster.get(agent.agentId);
      if (managed !== undefined && managed.context === agent) {
        managed.closing = true;
        this.roster.delete(agent.agentId);
        managed.killSpace();
      }
      throw error;
    }
  }

  private rosterAdopt(handle: IAgentScopeHandle): AgentContext {
    const agent = agentContextOf(handle);
    const existing = this.roster.get(agent.agentId);
    if (existing !== undefined) {
      if (!existing.closing && existing.context === agent) return existing.context;
      if (!existing.closing) {
        throw new Error(`Agent "${agent.agentId}" is already managed by a different context`);
      }
    }
    const managed = new ManagedAgent(agent, handle);
    managed.active = true;
    this.roster.set(agent.agentId, managed);
    return agent;
  }

  async remove(agent: AgentContext, opts?: RemoveAgentOptions): Promise<void> {
    const managed = this.roster.get(agent.agentId);
    if (managed === undefined || managed.context !== agent) return;
    await this.ensureRemoved(managed, opts);
  }

  async removeById(agentId: string, opts?: RemoveAgentOptions): Promise<void> {
    this.cancelledAgentIds.add(agentId);
    try {
      const inflight = this.creating.get(agentId);
      if (inflight !== undefined) {
        try {
          await inflight;
        } catch (error) {
          if (!isAbortError(error)) throw error;
        }
      }
      const managed = this.roster.get(agentId);
      if (managed !== undefined) {
        await this.ensureRemoved(managed, opts);
      }
    } finally {
      this.cancelledAgentIds.delete(agentId);
    }
  }

  private ensureRemoved(managed: ManagedAgent, opts?: { readonly reason?: AgentCloseReason }): Promise<void> {
    const existing = this.removing.get(managed);
    if (existing !== undefined) return existing;
    managed.closing = true;
    const task = this.removeManaged(managed.context, managed, opts?.reason ?? 'remove').finally(() => {
      this.removing.delete(managed);
    });
    this.removing.set(managed, task);
    return task;
  }

  private async removeManaged(
    agent: AgentContext,
    managed: ManagedAgent,
    reason: AgentCloseReason,
  ): Promise<void> {
    managed.closeReason = reason;
    const handle = managed.handle;
    const loop = handle.accessor.get(IAgentLoopService);
    await this.announceClosing(agent, handle, loop.loop, reason);
    const compactionService = handle.accessor.get(IAgentFullCompactionService);
    compactionService.cancel();
    const compaction = compactionService.compacting;
    const compactionSettled = compaction?.promise.catch(() => undefined) ?? Promise.resolve();
    const abortReason = abortError('Agent removed');
    if (compaction !== null && !compaction.abortController.signal.aborted) {
      compaction.abortController.abort(abortReason);
    }
    let stopError: Error | undefined;
    const closing = loop.quiesceAndClose({ reason: abortReason, timeoutMs: REMOVE_PROMPT_QUIESCE_TIMEOUT_MS });
    const deadline = timeoutOutcome(REMOVE_PROMPT_QUIESCE_TIMEOUT_MS, undefined);
    try {
      await Promise.race([compactionSettled, deadline]);
      await closing;
    } catch (error) {
      stopError = error instanceof Error ? error : new Error(String(error));
    } finally {
      deadline.clear();
    }
    await handle.accessor.get(IEventDispatcher).flush().catch(onUnexpectedError);
    managed.killSpace();
    try {
      await managed.handle.dispose();
    } catch (error) {
      stopError ??= error instanceof Error ? error : new Error(String(error));
    }
    if (this.roster.get(agent.agentId) === managed) this.roster.delete(agent.agentId);
    detachInteractionAgent(agent.agentId, this.ctx.sessionId);
    this.onAgentClosedEmitter.fire({ ...agent, context: agent, reason });
    if (stopError !== undefined) throw stopError;
  }

  private managedFor(agent: AgentContext): ManagedAgent | undefined {
    const managed = this.roster.get(agent.agentId);
    if (managed === undefined || managed.context !== agent || managed.closing) return undefined;
    return managed;
  }

  private requireManaged(agent: AgentContext): ManagedAgent {
    const managed = this.managedFor(agent);
    if (managed === undefined) {
      throw new Error(
        `Agent ${agent.agentId}:${String(agent.generation)} is not a lifecycle-issued context`,
      );
    }
    return managed;
  }
}
