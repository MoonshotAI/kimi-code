import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IConfigService } from '#/app/config/config';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  isMcpServerAllowedByPolicy,
  MANAGED_MCP_SOURCE_ID,
  MANAGED_PLUGIN_MCP_SOURCE_ID,
} from '#/features/managedPolicy/managedPolicy';
import { mergeMcpServerEntries } from '#/features/mcp/app/mcpConfig/configLoader';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import {
  MCP_SECTION,
  mcpTunablesFromSection,
  type McpSection,
} from '#/features/mcp/app/mcpConfig/configSection';
import { ErrorCodes, Error2 } from '#/errors';
import {
  McpConnectionManager,
  type McpConnectionView,
} from '#/mcpCore/connection-manager';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpServerConfigEntry } from '#/mcpCore/config-override';
import { subscribeMcpOAuthEvents } from '#/mcpCore/oauth/connectionBinding';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { RefCountedMcpServerPool } from '#/mcpCore/refCountedPool';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionEphemeralMcpServers } from '#/features/mcp/session/ephemeralMcpServers';
import { MergedMcpConnectionView } from '#/features/mcp/session/mergedConnectionView';
import {
  arbitrateMcpSources,
  ISessionDisabledMcpSources,
  ISessionMcpSources,
  MCP_SOURCE_PRIORITY,
  type McpSource,
} from '#/features/mcp/session/mcpSource';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';

export interface SessionMcpSourceInfo {
  readonly id: string;
  readonly priority: number;
  readonly enabled: boolean;
}

export interface ISessionMcpService extends ISessionMcpHandle {
  registerSource(source: McpSource): IDisposable;
  setSourceEnabled(sourceId: string, enabled: boolean): void;
  isSourceEnabled(sourceId: string): boolean;
  listSources(): readonly SessionMcpSourceInfo[];
  upsertServer(name: string, config: McpServerConfig): Promise<void>;
  readonly callerServers: Readonly<Record<string, McpServerConfig>>;
  replaceCallerServers(servers: Readonly<Record<string, McpServerConfig>>): void;
}

export const ISessionMcpService = ISessionMcpHandle as ServiceIdentifier<ISessionMcpService>;

export class SessionMcpService extends Disposable implements ISessionMcpService {
  declare readonly _serviceBrand: undefined;

  readonly connectionManager: McpConnectionView;
  readonly ready: Promise<void>;

  private readonly view = new MergedMcpConnectionView();
  private readonly sources = new Map<string, McpSource>();
  private readonly layerDisposers = new Map<string, IDisposable>();
  private readonly sourceSubscriptions = new Map<string, IDisposable>();
  private readonly disabledSources: Set<string>;
  private readonly runtimeEmitter = new Emitter<void>();
  private runtimeEntries: Readonly<Record<string, McpServerConfig>> = {};
  private runtimeSource?: McpSource;
  private readonly callerEmitter = new Emitter<void>();
  private callerEntries: Readonly<Record<string, McpServerConfig>>;
  private callerSource?: McpSource;
  private readonly stdioCwd: () => string;
  private reconcileTail: Promise<void> = Promise.resolve();
  private shutdown?: Promise<void>;

  constructor(
    @ISessionContext private readonly context: ISessionContext,
    @ISessionEphemeralMcpServers ephemeralServers: Readonly<Record<string, McpServerConfig>>,
    @ISessionMcpSources initialSources: readonly McpSource[],
    @ISessionDisabledMcpSources disabledSources: readonly string[],
    @IConfigService private readonly config: IConfigService,
    @IMcpOAuthService private readonly oauthService: McpOAuthService,
    @IEnvironmentService private readonly environmentResolver: EnvironmentResolver,
    @IAgentIdentity private readonly identity: IAgentIdentity,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
  ) {
    super();
    this.connectionManager = this.view;
    this._register(this.view);
    this.disabledSources = new Set(disabledSources.filter((id) => !isManagedMcpSourceId(id)));
    this.stdioCwd =
      initialSources.find((source) => source.stdioCwd !== undefined)?.stdioCwd ??
      (() => this.context.cwd ?? process.cwd());
    for (const source of initialSources) {
      this.attachSource(source);
    }
    if (this.managedPolicy !== undefined) {
      const managedSource = this.createSessionSource(
        MANAGED_MCP_SOURCE_ID,
        MCP_SOURCE_PRIORITY.managed,
        () => this.managedPolicy?.mcpServers ?? {},
      );
      this.attachSource(managedSource);
      this._register(
        this.managedPolicy.onDidReload(() => {
          for (const source of this.sources.values()) this.syncSourceLayer(source);
          this.projectEffectiveEntries();
          void this.scheduleAcquire();
        }),
      );
    }
    this.callerEntries = ephemeralServers;
    this.attachCallerSource();
    this.projectEffectiveEntries();
    const configReady = Promise.all([
      this.config.ready,
      this.identity.resolved(),
      ...initialSources.map((source) => source.ready),
      ...(this.managedPolicy === undefined ? [] : [this.managedPolicy.ready]),
    ]).then(() => undefined);
    this.ready = configReady.then(async () => {
      if (this.shutdown !== undefined) return;
      this.configSettled = true;
      this.projectEffectiveEntries();
      await this.scheduleAcquire();
      await this.reconcileTail;
    });
    this.view.trackInitialLoad(this.ready);
  }

  registerSource(source: McpSource): IDisposable {
    if (isManagedMcpSourceId(source.id)) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        blockedErrorMessage(`the ${source.id} MCP source is reserved and cannot be replaced`),
      );
    }
    if (this.shutdown !== undefined) {
      void source.dispose?.();
      return toDisposable(() => {});
    }
    return this.attachSource(source);
  }

  setSourceEnabled(sourceId: string, enabled: boolean): void {
    if (isManagedMcpSourceId(sourceId)) {
      if (enabled) return;
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        blockedErrorMessage(`the ${sourceId} MCP source cannot be disabled`),
      );
    }
    if (enabled) {
      if (!this.disabledSources.delete(sourceId)) return;
    } else if (this.disabledSources.has(sourceId)) {
      return;
    } else {
      this.disabledSources.add(sourceId);
    }
    const source = this.sources.get(sourceId);
    if (source !== undefined) {
      this.syncSourceLayer(source);
    }
    this.projectEffectiveEntries();
    void this.scheduleAcquire();
  }

  isSourceEnabled(sourceId: string): boolean {
    return !this.isSourceSuppressed(sourceId);
  }

  listSources(): readonly SessionMcpSourceInfo[] {
    return [...this.sources.values()]
      .toSorted((a, b) => a.priority - b.priority)
      .map((source) => ({
        id: source.id,
        priority: source.priority,
        enabled: !this.isSourceSuppressed(source.id),
      }));
  }

  async upsertServer(name: string, config: McpServerConfig): Promise<void> {
    const policy = this.managedPolicy?.policy.mcp;
    if (policy !== undefined && !isMcpServerAllowedByPolicy(policy, name, false)) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        blockedErrorMessage(`MCP server "${name}" is not allowed`),
      );
    }
    if (this.shutdown !== undefined) return;
    this.runtimeEntries = { ...this.runtimeEntries, [name]: config };
    if (this.runtimeSource === undefined) {
      this.runtimeSource = this.createSessionSource(
        'runtime',
        MCP_SOURCE_PRIORITY.runtime,
        () => this.runtimeEntries,
        this.runtimeEmitter.event,
      );
      this.attachSource(this.runtimeSource);
    } else {
      this.runtimeEmitter.fire();
    }
    this.projectEffectiveEntries();
    await this.scheduleAcquire();
    await this.reconcileTail;
  }

  get callerServers(): Readonly<Record<string, McpServerConfig>> {
    return this.callerEntries;
  }

  replaceCallerServers(servers: Readonly<Record<string, McpServerConfig>>): void {
    if (this.shutdown !== undefined) return;
    this.callerEntries = { ...servers };
    if (this.callerSource === undefined) this.attachCallerSource();
    else this.callerEmitter.fire();
  }

  private attachCallerSource(): void {
    if (Object.keys(this.callerEntries).length === 0) return;
    this.callerSource = this.createSessionSource(
      'caller',
      MCP_SOURCE_PRIORITY.caller,
      () => this.callerEntries,
      this.callerEmitter.event,
    );
    this.attachSource(this.callerSource);
  }

  override dispose(): void {
    void this.disposeAsync().catch((error: unknown) => {
      this.log.error('session mcp disposal failed', { error });
    });
  }

  disposeAsync(): Promise<void> {
    this.shutdown ??= (async () => {
      const sources = [...this.sources.values()];
      await Promise.allSettled(
        sources.flatMap((source) =>
          source.release === undefined ? [] : [source.release(this.context.sessionId)],
        ),
      );
      for (const [id, source] of [...this.sources.entries()].toReversed()) {
        this.detachSource(id, source);
      }
      super.dispose();
    })();
    return this.shutdown;
  }

  private createSessionSource(
    id: string,
    priority: number,
    entries: () => Readonly<Record<string, McpServerConfigEntry>>,
    onDidChangeEntries?: Event<void>,
  ): McpSource {
    const manager = new McpConnectionManager({
      log: this.log,
      oauthService: this.oauthService,
      stdioCwd: this.stdioCwd,
      environmentResolver: this.environmentResolver,
      environmentId: 'local',
      requireStdioEnvironmentId: true,
      reconnectRetryEnabled: true,
      sessionId: this.context.sessionId,
      resolveDefaults: () =>
        mcpTunablesFromSection(this.config.get<McpSection | undefined>(MCP_SECTION)),
      resolveClientName: () => this.identity.current().slug,
    });
    const pool = new RefCountedMcpServerPool(manager);
    const unsubscribeOAuth = subscribeMcpOAuthEvents(this.oauthService, this.log, manager);
    return {
      id,
      priority,
      ready: Promise.resolve(),
      view: manager,
      entries,
      onDidChangeEntries,
      acquire: (ownerId, active) => pool.acquire(ownerId, active),
      release: (ownerId) => pool.release(ownerId),
      dispose: () => {
        unsubscribeOAuth();
        return manager.dispose();
      },
    };
  }

  private attachSource(source: McpSource): IDisposable {
    const previous = this.sources.get(source.id);
    if (previous !== undefined) {
      this.detachSource(source.id, previous);
    }
    this.sources.set(source.id, source);
    const subscription =
      source.onDidChangeEntries?.(() => {
        this.projectEffectiveEntries();
        void this.scheduleAcquire();
      }) ?? toDisposable(() => {});
    this.sourceSubscriptions.set(source.id, subscription);
    this.syncSourceLayer(source);
    this.projectEffectiveEntries();
    void this.scheduleAcquire();
    return toDisposable(() => {
      if (this.sources.get(source.id) === source) {
        this.detachSource(source.id, source);
      }
    });
  }

  private detachSource(id: string, source: McpSource): void {
    this.layerDisposers.get(id)?.dispose();
    this.layerDisposers.delete(id);
    this.sourceSubscriptions.get(id)?.dispose();
    this.sourceSubscriptions.delete(id);
    this.sources.delete(id);
    void source.release?.(this.context.sessionId);
    void source.dispose?.();
    this.projectEffectiveEntries();
    void this.scheduleAcquire();
  }

  private isSourceSuppressed(sourceId: string): boolean {
    if (isManagedMcpSourceId(sourceId)) return false;
    if (this.disabledSources.has(sourceId)) return true;
    return this.managedPolicy?.policy.mcp?.allowManagedOnly === true;
  }

  private sourceEntries(source: McpSource): Readonly<Record<string, McpServerConfigEntry>> {
    const policy = this.managedPolicy?.policy.mcp;
    const entries = source.entries();
    if (policy === undefined) return entries;
    const isManaged = isManagedMcpSourceId(source.id);
    if (Object.keys(entries).every((name) => isMcpServerAllowedByPolicy(policy, name, isManaged))) {
      return entries;
    }
    return Object.fromEntries(
      Object.entries(entries).filter(([name]) => isMcpServerAllowedByPolicy(policy, name, isManaged)),
    );
  }

  private syncSourceLayer(source: McpSource): void {
    if (this.isSourceSuppressed(source.id)) {
      this.layerDisposers.get(source.id)?.dispose();
      this.layerDisposers.delete(source.id);
      return;
    }
    if (this.layerDisposers.has(source.id)) return;
    this.layerDisposers.set(source.id, this.view.addLayer(source));
  }

  private activeSourcesAscending(): McpSource[] {
    return [...this.sources.values()]
      .filter((source) => !this.isSourceSuppressed(source.id))
      .toSorted((a, b) => a.priority - b.priority);
  }

  private projectEffectiveEntries(): void {
    const activeSources = this.activeSourcesAscending();
    const activeLayers = activeSources.map((source) => this.sourceEntries(source));
    const activatingNames = new Set<string>();
    if (this.configSettled) {
      for (const configs of arbitrateMcpSources(
        activeSources,
        (source) => this.sourceEntries(source),
      ).values()) {
        for (const name of Object.keys(configs)) activatingNames.add(name);
      }
    }
    this.view.setEffectiveEntries(mergeMcpServerEntries(activeLayers), activatingNames);
  }

  private configSettled = false;
  private acquireGeneration = 0;

  private scheduleAcquire(): Promise<void> {
    const generation = ++this.acquireGeneration;
    const work = async (): Promise<void> => {
      if (this.shutdown !== undefined) return;
      if (!this.configSettled) return;
      if (generation !== this.acquireGeneration) return;
      const winnersBySource = arbitrateMcpSources(
        this.activeSourcesAscending(),
        (source) => this.sourceEntries(source),
      );
      await Promise.allSettled(
        [...this.sources.values()].flatMap((source) =>
          source.acquire === undefined
            ? []
            : [
                source.acquire(
                  this.context.sessionId,
                  this.isSourceSuppressed(source.id)
                    ? {}
                    : (winnersBySource.get(source.id) ?? {}),
                ),
              ],
        ),
      );
      if (generation === this.acquireGeneration) this.projectEffectiveEntries();
    };
    const next = this.reconcileTail.catch(() => undefined).then(work);
    this.reconcileTail = next;
    return next;
  }
}

function isManagedMcpSourceId(sourceId: string): boolean {
  return sourceId === MANAGED_MCP_SOURCE_ID || sourceId === MANAGED_PLUGIN_MCP_SOURCE_ID;
}
