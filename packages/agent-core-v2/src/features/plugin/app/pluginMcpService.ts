import { createDecorator, type LiveRef, ref, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { abortable } from '#/_base/utils/abort';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IConfigService } from '#/app/config/config';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import { IFlagService } from '#/app/flag/flag';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { Error2, ErrorCodes } from '#/errors';
import {
  MCP_SECTION,
  mcpTunablesFromSection,
  type McpSection,
} from '#/features/mcp/app/mcpConfig/configSection';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import {
  McpConnectionManager,
  stableConfigJson,
  type McpConnectionView,
  type McpServerEntry,
  type McpStatusListener,
} from '#/mcpCore/connection-manager';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { subscribeMcpOAuthEvents } from '#/mcpCore/oauth/connectionBinding';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import {
  withKimiMcpMeta,
  type MCPClient,
  type MCPToolResult,
} from '#/mcpCore/types';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { UI_PLUGINS_FLAG_ID } from './flag';
import { parsePluginMcpRuntimeName } from './manager';
import { IPluginService } from './plugin';
import { normalizePluginId } from './types';
import { IPluginUiGovernanceService } from './uiGovernance';

export interface CallPluginMcpToolOptions {
  readonly pluginId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly args?: Record<string, unknown>;
  readonly sessionId?: string;
  readonly meta?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export interface PluginMcpBinding {
  readonly view: McpConnectionView & { rescheduleRetries(): void };
  acquire(ownerId: string, servers: Readonly<Record<string, McpServerConfig>>): Promise<void>;
  release(ownerId: string): Promise<void>;
  dispose(): Promise<void>;
}

export interface IPluginMcpService {
  readonly _serviceBrand: undefined;
  createBinding(options?: { readonly stdioCwd?: () => string }): PluginMcpBinding;
  callTool(input: CallPluginMcpToolOptions): Promise<MCPToolResult>;
  releaseAllUiLeases(): Promise<void>;
}

export const IPluginMcpService: ServiceIdentifier<IPluginMcpService> =
  createDecorator<IPluginMcpService>('pluginMcpService');

interface PooledBucket {
  readonly key: string;
  readonly pluginId: string | undefined;
  readonly runtimeName: string;
  readonly config: McpServerConfig;
  readonly manager: McpConnectionManager;
  readonly unsubscribeOAuth: () => void;
  readonly leases: Set<string>;
}

interface BoundBucketSubscription {
  readonly bucket: PooledBucket;
  readonly leaseId: string;
  readonly unsubscribeStatus: () => void;
}

interface ResolvedUiSessionContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly workspaceRoot: string;
}

export class PluginMcpService extends Service implements IPluginMcpService {
  declare readonly _serviceBrand: undefined;

  private readonly buckets = new Map<string, PooledBucket>();
  private readonly leaseToBucketKey = new Map<string, string>();
  private readonly uiLeasesByPlugin = new Map<string, Set<string>>();
  private readonly keyQueues = new Map<string, Promise<void>>();
  private nextBindingSeq = 0;
  private disposed = false;
  private shutdownPromise?: Promise<void>;

  constructor(
    @IPluginService private readonly plugins: IPluginService,
    @IConfigService private readonly configService: IConfigService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
    @IEnvironmentService private readonly environmentResolver: EnvironmentResolver,
    @IMcpOAuthService private readonly oauth: McpOAuthService,
    @ILogService private readonly log: ILogService,
    @ref(IPluginUiGovernanceService)
    private readonly uiGovernanceRef?: LiveRef<IPluginUiGovernanceService>,
    @ref(IFlagService)
    private readonly flagsRef?: LiveRef<IFlagService>,
    @ref(ISessionManager)
    private readonly sessionManagerRef?: LiveRef<ISessionManager>,
    @ref(ISessionIndex)
    private readonly sessionIndexRef?: LiveRef<ISessionIndex>,
    @ref(IProjectService)
    private readonly projectServiceRef?: LiveRef<IProjectService>,
  ) {
    super();

    this._register(
      this.plugins.onDidMutate((ev) => {
        const pluginId = normalizePluginId(ev.mutation.id);
        void this.handlePluginMutation(pluginId, ev.mutation.kind);
      }),
    );

    this._register(
      this.plugins.onDidReload((ev) => {
        ev.waitUntil(this.releaseAllUiLeases());
      }),
    );

    const attachGovernance = (governance: IPluginUiGovernanceService): void => {
      this._register(
        governance.onDidChange((ev) => {
          if (ev.kind === 'governance' || ev.kind === 'remove') {
            void this.releaseUiLeasesForPlugin(normalizePluginId(ev.pluginId));
          }
        }),
      );
    };
    if (this.uiGovernanceRef?.current !== undefined) {
      attachGovernance(this.uiGovernanceRef.current);
    } else if (this.uiGovernanceRef !== undefined) {
      let attached = false;
      this._register(
        this.uiGovernanceRef.onDidChange(() => {
          if (!attached && this.uiGovernanceRef?.current !== undefined) {
            attached = true;
            attachGovernance(this.uiGovernanceRef.current);
          }
        }),
      );
    }

    const attachFlags = (flags: IFlagService): void => {
      if (typeof flags.onDidChangeFlags === 'function') {
        this._register(
          flags.onDidChangeFlags(() => {
            if (!flags.enabled(UI_PLUGINS_FLAG_ID)) {
              void this.releaseAllUiLeases();
            }
          }),
        );
      }
    };
    if (this.flagsRef?.current !== undefined) {
      attachFlags(this.flagsRef.current);
    } else if (this.flagsRef !== undefined) {
      let attached = false;
      this._register(
        this.flagsRef.onDidChange(() => {
          if (!attached && this.flagsRef?.current !== undefined) {
            attached = true;
            attachFlags(this.flagsRef.current);
          }
        }),
      );
    }

    this.unitBook.register(() => this.shutdownAll(), 'plugin-mcp-shutdown');
  }

  createBinding(options: { readonly stdioCwd?: () => string } = {}): PluginMcpBinding {
    const bindingId = ++this.nextBindingSeq;
    const owners = new Map<string, Readonly<Record<string, McpServerConfig>>>();
    const active = new Map<string, BoundBucketSubscription>();
    const listeners = new Set<McpStatusListener>();
    let bindingTail: Promise<void> = Promise.resolve();
    let initialLoad: Promise<void> = Promise.resolve();
    let bindingDisposed = false;

    const emit = (entry: McpServerEntry): void => {
      if (bindingDisposed) return;
      for (const listener of Array.from(listeners)) {
        try {
          listener(entry);
        } catch {}
      }
    };

    const reconcile = async (): Promise<void> => {
      if (bindingDisposed || this.disposed) return;
      const desired = new Map<string, McpServerConfig>();
      for (const servers of owners.values()) {
        for (const [name, serverConfig] of Object.entries(servers)) {
          if (serverConfig.enabled === false) continue;
          desired.set(name, normalizeBucketConfig(serverConfig, options.stdioCwd));
        }
      }

      for (const [name, sub] of Array.from(active.entries())) {
        const targetConfig = desired.get(name);
        const targetKey =
          targetConfig === undefined ? undefined : computeBucketKey(name, targetConfig);
        if (targetKey === sub.bucket.key) continue;
        sub.unsubscribeStatus();
        active.delete(name);
        await this.releaseLease(sub.leaseId);
        if (targetConfig === undefined) {
          emit({
            name,
            transport: sub.bucket.config.transport,
            status: 'disabled',
            toolCount: 0,
          });
        }
      }

      const connects: Promise<void>[] = [];
      for (const [name, normalizedConfig] of desired.entries()) {
        if (active.has(name)) continue;
        const leaseId = `binding:${bindingId}:${name}`;
        connects.push(
          (async () => {
            const bucket = await this.acquireBucket(leaseId, name, normalizedConfig, (created) => {
              if (bindingDisposed) return () => {};
              return created.manager.onStatusChange((entry) => {
                if (active.get(name)?.bucket === created) {
                  emit(entry);
                }
              });
            });
            if (bindingDisposed) {
              await this.releaseLease(leaseId);
              return;
            }
            const unsubscribeStatus = bucket.unsubscribeListener;
            active.set(name, { bucket: bucket.pooled, leaseId, unsubscribeStatus });
            const current = bucket.pooled.manager.get(name);
            if (current !== undefined) {
              emit(current);
            }
          })(),
        );
      }
      if (connects.length > 0) {
        const pending = Promise.allSettled(connects).then(() => undefined);
        initialLoad = pending;
        await pending;
      }
    };

    const enqueueBinding = (work: () => Promise<void>): Promise<void> => {
      const next = bindingTail.catch(() => undefined).then(work);
      bindingTail = next;
      return next;
    };

    const view: McpConnectionView & { rescheduleRetries(): void } = {
      oauthService: this.oauth,
      list: () =>
        Array.from(active.values()).flatMap(({ bucket }) => {
          const entry = bucket.manager.get(bucket.runtimeName);
          return entry === undefined ? [] : [entry];
        }),
      get: (name: string) => active.get(name)?.bucket.manager.get(name),
      deferredOf: (name: string) => active.get(name)?.bucket.manager.deferredOf(name) ?? false,
      resolved: (name: string) => active.get(name)?.bucket.manager.resolved(name),
      getRemoteServerUrl: (name: string) =>
        active.get(name)?.bucket.manager.getRemoteServerUrl(name),
      markNeedsAuth: (name: string, error: unknown, client?: MCPClient) => {
        const sub = active.get(name);
        if (sub === undefined) return Promise.resolve(false);
        return sub.bucket.manager.markNeedsAuth(name, error, client);
      },
      reconnect: (name: string) => {
        const sub = active.get(name);
        if (sub === undefined) {
          return Promise.reject(
            new Error2(ErrorCodes.MCP_SERVER_NOT_FOUND, `Unknown MCP server: ${name}`),
          );
        }
        return sub.bucket.manager.reconnect(name);
      },
      reconnectAndJoin: (name: string) => view.reconnect(name),
      waitForInitialLoad: (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        const waits = Promise.all([
          initialLoad,
          ...Array.from(active.values(), ({ bucket }) => bucket.manager.waitForInitialLoad()),
        ]).then(() => undefined);
        return signal === undefined ? waits : abortable(waits, signal);
      },
      initialLoadDurationMs: () => {
        if (active.size === 0) return 0;
        return Math.max(
          ...Array.from(active.values(), ({ bucket }) => bucket.manager.initialLoadDurationMs()),
        );
      },
      onStatusChange: (listener: McpStatusListener) => {
        if (bindingDisposed) return () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      rescheduleRetries: () => {
        for (const { bucket } of active.values()) {
          bucket.manager.rescheduleRetries();
        }
      },
    };

    return {
      view,
      acquire: (ownerId, servers) =>
        enqueueBinding(async () => {
          if (Object.keys(servers).length === 0) {
            owners.delete(ownerId);
          } else {
            owners.set(ownerId, servers);
          }
          await reconcile();
        }),
      release: (ownerId) =>
        enqueueBinding(async () => {
          owners.delete(ownerId);
          await reconcile();
        }),
      dispose: () =>
        enqueueBinding(async () => {
          if (bindingDisposed) return;
          bindingDisposed = true;
          owners.clear();
          listeners.clear();
          const subs = Array.from(active.values());
          active.clear();
          for (const sub of subs) {
            sub.unsubscribeStatus();
          }
          await Promise.allSettled(subs.map((sub) => this.releaseLease(sub.leaseId)));
        }),
    };
  }

  async callTool(input: CallPluginMcpToolOptions): Promise<MCPToolResult> {
    if (this.disposed) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Server is shutting down');
    }

    const flags = this.flagsRef?.current;
    if (flags !== undefined && !flags.enabled(UI_PLUGINS_FLAG_ID)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'UI plugins experimental flag "ui_plugins" is disabled',
      );
    }

    const pluginId = normalizePluginId(input.pluginId.trim());
    const serverName = input.serverName.trim();
    const toolName = input.toolName.trim();
    if (pluginId.length === 0 || serverName.length === 0 || toolName.length === 0) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'plugin_id, server_name, and tool_name must be non-empty',
      );
    }

    const info = await this.plugins.getPluginInfo({ id: pluginId });
    if (!info.enabled || info.state !== 'ok') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" is not enabled`,
        { details: { pluginId } },
      );
    }

    const entries = await this.plugins.mcpServerEntries();
    const ownedEntry = entries.find(
      (entry) => entry.pluginId === pluginId && entry.serverName === serverName,
    );
    if (ownedEntry === undefined) {
      throw new Error2(
        ErrorCodes.MCP_SERVER_NOT_FOUND,
        `Plugin "${pluginId}" does not own an MCP server named "${serverName}"`,
        { details: { pluginId, serverName } },
      );
    }
    if (ownedEntry.config.enabled === false) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `MCP server "${serverName}" on plugin "${pluginId}" is disabled`,
        { details: { pluginId, serverName } },
      );
    }

    const normalizedConfig = normalizeBucketConfig(ownedEntry.config);
    const uiLeaseId = `ui:${pluginId}:${ownedEntry.name}`;
    let pluginLeases = this.uiLeasesByPlugin.get(pluginId);
    if (pluginLeases === undefined) {
      pluginLeases = new Set<string>();
      this.uiLeasesByPlugin.set(pluginId, pluginLeases);
    }
    pluginLeases.add(uiLeaseId);

    const { pooled } = await this.acquireBucket(uiLeaseId, ownedEntry.name, normalizedConfig);
    const resolved = pooled.manager.resolved(ownedEntry.name);
    if (resolved === undefined) {
      const status = pooled.manager.get(ownedEntry.name);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        status?.error ??
          `MCP server "${serverName}" on plugin "${pluginId}" is unavailable (${status?.status ?? 'disconnected'})`,
        { details: { pluginId, serverName, status: status?.status } },
      );
    }

    if (!resolved.enabledNames.has(toolName)) {
      const existsRaw = resolved.rawTools.some((t) => t.name === toolName);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        existsRaw
          ? `Tool "${toolName}" is disabled on MCP server "${serverName}"`
          : `Tool "${toolName}" was not found on MCP server "${serverName}" of plugin "${pluginId}"`,
        { details: { pluginId, serverName, toolName } },
      );
    }

    const sessionCtx = await this.resolveUiSessionContext(input.sessionId);
    const meta = withKimiMcpMeta(input.meta, {
      caller: 'ui',
      pluginId,
      ...(sessionCtx !== undefined
        ? {
            sessionId: sessionCtx.sessionId,
            cwd: sessionCtx.cwd,
            workspaceRoot: sessionCtx.workspaceRoot,
          }
        : {}),
    });

    return resolved.client.callTool(toolName, input.args ?? {}, input.signal, meta);
  }

  async releaseAllUiLeases(): Promise<void> {
    if (this.disposed) {
      await this.shutdownPromise;
      return;
    }
    const leaseIds: string[] = [];
    for (const leases of this.uiLeasesByPlugin.values()) {
      for (const leaseId of leases) leaseIds.push(leaseId);
    }
    this.uiLeasesByPlugin.clear();
    await Promise.allSettled(leaseIds.map((leaseId) => this.releaseLease(leaseId)));
  }

  private async releaseUiLeasesForPlugin(pluginId: string): Promise<void> {
    if (this.disposed) return;
    const leases = this.uiLeasesByPlugin.get(pluginId);
    if (leases === undefined || leases.size === 0) return;
    const leaseIds = Array.from(leases);
    this.uiLeasesByPlugin.delete(pluginId);
    await Promise.allSettled(leaseIds.map((leaseId) => this.releaseLease(leaseId)));
  }

  private async handlePluginMutation(
    pluginId: string,
    kind: 'install' | 'update' | 'enable' | 'disable' | 'remove' | 'mcp-server',
  ): Promise<void> {
    await this.releaseUiLeasesForPlugin(pluginId);
    if (kind === 'update' || kind === 'install') {
      const matching = Array.from(this.buckets.values()).filter(
        (bucket) => bucket.pluginId === pluginId && bucket.leases.size > 0,
      );
      await Promise.allSettled(
        matching.map((bucket) =>
          this.enqueueForKey(bucket.key, async () => {
            if (this.buckets.get(bucket.key) === bucket && bucket.leases.size > 0) {
              await bucket.manager.reconnect(bucket.runtimeName).catch(() => undefined);
            }
          }),
        ),
      );
    }
  }

  private async resolveUiSessionContext(
    rawSessionId: string | undefined,
  ): Promise<ResolvedUiSessionContext | undefined> {
    const sessionId = rawSessionId?.trim() ?? '';
    if (sessionId.length === 0) return undefined;

    const live = this.sessionManagerRef?.current?.get(sessionId);
    if (live !== undefined) {
      try {
        const sessionCtx = live.accessor.get(ISessionContext);
        let cwd = sessionCtx.cwd;
        try {
          cwd = live.accessor.get(ISessionWorkspaceContext).workDir || cwd;
        } catch {}
        const project = await this.projectServiceRef?.current
          ?.get(sessionCtx.workspaceId)
          .catch(() => undefined);
        return {
          sessionId: sessionCtx.sessionId,
          cwd,
          workspaceRoot: project?.root ?? cwd,
        };
      } catch {}
    }

    const indexed = await this.sessionIndexRef?.current?.get(sessionId).catch(() => undefined);
    if (indexed !== undefined) {
      const project = await this.projectServiceRef?.current
        ?.get(indexed.projectId)
        .catch(() => undefined);
      const indexedCwd = indexed.cwd ?? project?.root;
      if (indexedCwd !== undefined) {
        return {
          sessionId: indexed.id,
          cwd: indexedCwd,
          workspaceRoot: project?.root ?? indexedCwd,
        };
      }
    }

    return undefined;
  }

  private async acquireBucket(
    leaseId: string,
    runtimeName: string,
    normalizedConfig: McpServerConfig,
    attachListener?: (bucket: PooledBucket) => () => void,
  ): Promise<{ readonly pooled: PooledBucket; readonly unsubscribeListener: () => void }> {
    await this.configService.ready;
    await this.identity.resolved();

    const targetKey = computeBucketKey(runtimeName, normalizedConfig);
    const previousKey = this.leaseToBucketKey.get(leaseId);
    if (previousKey !== undefined && previousKey !== targetKey) {
      await this.releaseLease(leaseId);
    }

    let resultBucket: PooledBucket | undefined;
    let unsubscribeListener: () => void = () => {};

    await this.enqueueForKey(targetKey, async () => {
      if (this.disposed) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Server is shutting down');
      }
      let bucket = this.buckets.get(targetKey);
      if (bucket === undefined) {
        const manager = new McpConnectionManager({
          log: this.log,
          oauthService: this.oauth,
          environmentResolver: this.environmentResolver,
          environmentId: 'local',
          stdioCwd: normalizedConfig.transport === 'stdio' ? normalizedConfig.cwd : undefined,
          reconnectRetryEnabled: true,
          resolveClientName: () => this.identity.current().slug,
          resolveDefaults: () =>
            mcpTunablesFromSection(this.configService.get<McpSection | undefined>(MCP_SECTION)),
        });
        const unsubscribeOAuth = subscribeMcpOAuthEvents(this.oauth, this.log, manager);
        bucket = {
          key: targetKey,
          pluginId: parsePluginMcpRuntimeName(runtimeName)?.pluginId,
          runtimeName,
          config: normalizedConfig,
          manager,
          unsubscribeOAuth,
          leases: new Set([leaseId]),
        };
        this.buckets.set(targetKey, bucket);
        this.leaseToBucketKey.set(leaseId, targetKey);
        if (attachListener !== undefined) {
          unsubscribeListener = attachListener(bucket);
        }
        await manager.connectAll({ [runtimeName]: normalizedConfig });
      } else {
        bucket.leases.add(leaseId);
        this.leaseToBucketKey.set(leaseId, targetKey);
        if (attachListener !== undefined) {
          unsubscribeListener = attachListener(bucket);
        }
        await bucket.manager.connect(runtimeName, normalizedConfig);
      }
      resultBucket = bucket;
    });

    return { pooled: resultBucket!, unsubscribeListener };
  }

  private async releaseLease(leaseId: string): Promise<void> {
    const bucketKey = this.leaseToBucketKey.get(leaseId);
    if (bucketKey === undefined) return;
    await this.enqueueForKey(bucketKey, async () => {
      if (this.leaseToBucketKey.get(leaseId) !== bucketKey) return;
      this.leaseToBucketKey.delete(leaseId);
      const bucket = this.buckets.get(bucketKey);
      if (bucket === undefined) return;
      bucket.leases.delete(leaseId);
      if (bucket.leases.size > 0) return;
      this.buckets.delete(bucketKey);
      bucket.unsubscribeOAuth();
      await bucket.manager.dispose();
    });
  }

  private enqueueForKey(key: string, work: () => Promise<void>): Promise<void> {
    const prev = this.keyQueues.get(key) ?? Promise.resolve();
    const run = prev.then(work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.keyQueues.set(key, tail);
    void tail.then(() => {
      if (this.keyQueues.get(key) === tail) {
        this.keyQueues.delete(key);
      }
    });
    return run;
  }

  private shutdownAll(): Promise<void> {
    this.disposed = true;
    this.shutdownPromise ??= (async () => {
      this.leaseToBucketKey.clear();
      this.uiLeasesByPlugin.clear();
      const allBuckets = Array.from(this.buckets.values());
      this.buckets.clear();
      for (const bucket of allBuckets) {
        bucket.leases.clear();
        bucket.unsubscribeOAuth();
      }
      await Promise.allSettled(allBuckets.map((bucket) => bucket.manager.dispose()));
    })();
    return this.shutdownPromise;
  }
}

function normalizeBucketConfig(
  config: McpServerConfig,
  stdioCwd?: () => string,
): McpServerConfig {
  if (config.transport === 'stdio') {
    return {
      ...config,
      enabled: true,
      cwd: config.cwd ?? stdioCwd?.() ?? process.cwd(),
    };
  }
  return {
    ...config,
    enabled: true,
  };
}

function computeBucketKey(runtimeName: string, normalizedConfig: McpServerConfig): string {
  return `${runtimeName}\0${stableConfigJson(normalizedConfig)}`;
}
