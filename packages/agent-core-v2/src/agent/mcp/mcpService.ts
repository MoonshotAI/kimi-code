import { createHash } from 'node:crypto';
import { type IDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { abortable } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import { createMcpAuthTool } from '#/agent/mcp/tools/auth';
import { createMcpTool } from '#/agent/mcp/tools/mcp';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { environmentTempTarget, IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { LifecycleScope } from '#/app/scopes';
import { ErrorCodes, makeErrorPayload } from '#/errors';
import type { McpServerEntry } from '#/mcpCore/connection-manager';
import { qualifyMcpToolName } from '#/mcpCore/tool-naming';
import type { MCPClient, MCPToolDefinition } from '#/mcpCore/types';
import { ISessionMcpHandle } from '#/session/mcp/sessionMcpHandle';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import type { ToolDescription as KosongTool } from '#human/llm/message';

import { IAgentMcpService, MCP_INITIAL_LOAD_WAIT_MS } from './mcp';
import { mcpDiscoveryKey, McpToolsDiscovered, type McpToolCollision } from './mcpDiscoveryOps';
import { AgentErrorEvent, McpServerStatus, ToolListUpdated } from './mcpEvents';
import {
  mcpFailureKey,
  McpServerFailed,
  McpServerFailureResolved,
  type McpServerFailureResolution,
} from './mcpFailureOps';

interface McpToolRegistration {
  readonly disposable: IDisposable;
  readonly serverName: string;
}

export const mcpMcpToolsByServerKey = defineState<Map<string, string[]>>(
  'mcp.mcpToolsByServer',
  () => new Map(),
);
export const mcpDiscoveryWritesReadyKey = defineState<boolean>(
  'mcp.discoveryWritesReady',
  () => false,
);

export class AgentMcpService extends Service implements IAgentMcpService {
  declare readonly _serviceBrand: undefined;
  private readonly mcpTools = new Map<string, McpToolRegistration>();
  private readonly pendingMcpTools = new Map<string, McpToolRegistration>();
  private readonly pendingDiscoveries: Array<() => Promise<void> | void> = [];
  private readonly failedServerEpisodes = new Set<string>();
  private registered = false;
  private failureWriteTail: Promise<void> = Promise.resolve();
  private initialLoadWaitExpired = false;

  constructor(
    @ISessionMcpHandle private readonly mcpHandle: ISessionMcpHandle,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentLoopService loop: IAgentLoopService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @ISessionMediaStore private readonly attachmentStore: ISessionMediaStore,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
  ) {
    super();
    this.register();
    this.attachMcpTools();
    this._register(
      this.dispatcher.hooks.onDidRestore.register('mcp', async (_ctx, next) => {
        await this.flushPendingDiscoveries();
        await next();
      }),
    );
  }

  private get mcpToolsByServer(): Map<string, string[]> {
    return this.states.get(mcpMcpToolsByServerKey);
  }

  private get discoveryWritesReady(): boolean {
    return this.states.get(mcpDiscoveryWritesReadyKey);
  }

  private set discoveryWritesReady(value: boolean) {
    this.states.set(mcpDiscoveryWritesReadyKey, value);
  }

  get oauthService() {
    return this.mcpHandle.connectionManager.oauthService;
  }

  waitForInitialLoad(
    signal?: AbortSignal,
    budgetMs: number = MCP_INITIAL_LOAD_WAIT_MS,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (this.initialLoadWaitExpired) return Promise.resolve();
    if (budgetMs <= 0) {
      this.initialLoadWaitExpired = true;
      return Promise.resolve();
    }
    return waitWithin(this.mcpHandle.ready, budgetMs, signal).then((settled) => {
      if (settled) return;
      this.initialLoadWaitExpired = true;
      const entries = this.mcpHandle.connectionManager.list();
      this.telemetry.track2('mcp_initial_load_wait', {
        budget_ms: budgetMs,
        pending_count: entries.filter((entry) => entry.status === 'pending').length,
        total_count: entries.length,
      });
    });
  }

  initialLoadDurationMs(): number {
    return this.mcpHandle.connectionManager.initialLoadDurationMs();
  }

  list() {
    return this.mcpHandle.connectionManager.list();
  }

  resolved(name: string) {
    return this.mcpHandle.connectionManager.resolved(name);
  }

  getRemoteServerUrl(name: string) {
    return this.mcpHandle.connectionManager.getRemoteServerUrl(name);
  }

  async reconnect(name: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.mcpHandle.connectionManager.reconnect(name);
    signal?.throwIfAborted();
  }

  private reconnectForToolCall(
    serverName: string,
    staleClient: MCPClient,
    signal?: AbortSignal,
  ): Promise<MCPClient | undefined> {
    const work = this.joinHealedOrReconnect(serverName, staleClient);
    return signal === undefined ? work : abortable(work, signal);
  }

  private async joinHealedOrReconnect(
    serverName: string,
    staleClient: MCPClient,
  ): Promise<MCPClient | undefined> {
    const healed = this.resolved(serverName)?.client;
    if (healed !== undefined && healed !== staleClient) return healed;
    await this.mcpHandle.connectionManager.reconnectAndJoin(serverName);
    const current = this.resolved(serverName)?.client;
    return current !== undefined && current !== staleClient ? current : undefined;
  }

  onStatusChange(listener: Parameters<IAgentMcpService['onStatusChange']>[0]) {
    const unsubscribe = this.mcpHandle.connectionManager.onStatusChange(listener);
    return {
      dispose: unsubscribe,
    };
  }

  register(): void {
    if (this.registered) return;
    this.registered = true;
    this.states.contributeState(mcpDiscoveryKey);
    this.states.contributeState(mcpFailureKey);
    this.states.contributeState(mcpMcpToolsByServerKey);
    this.states.contributeState(mcpDiscoveryWritesReadyKey);
  }

  private attachMcpTools(): void {
    for (const entry of this.list()) {
      this.handleMcpServerStatusChange(entry);
    }
    this._register(
      this.onStatusChange((entry) => {
        this.handleMcpServerStatusChange(entry);
      }),
    );
  }

  private handleMcpServerStatusChange(entry: McpServerEntry): void {
    if (!this.mcpHandle.isBaselineServer(entry.name)) return;
    void this.dispatcher.dispatch(
      new McpServerStatus({
        agentId: this.scopeContext.agentId,
        server: {
          name: entry.name,
          transport: entry.transport,
          status: entry.status,
          toolCount: entry.toolCount,
          error: entry.error,
          nextRetryAt: entry.nextRetryAt,
        },
      }),
    );
    if (entry.status === 'connected') {
      this.resolveServerFailure(entry, 'recovered');
      this.registerConnectedMcpServer(entry);
      return;
    }
    if (entry.status === 'needs-auth') {
      this.resolveServerFailure(entry, 'needs-auth');
      this.registerNeedsAuthMcpServer(entry);
      return;
    }
    if (entry.status === 'failed') {
      this.recordServerFailure(entry);
      return;
    }
    if (entry.status === 'pending') {
      return;
    }
    if (entry.status === 'removed') {
      this.resolveServerFailure(entry, 'removed');
      return;
    }
    if (entry.status === 'disabled') {
      this.resolveServerFailure(entry, 'disabled');
      const removed = this.unregisterMcpServer(entry.name);
      if (removed) {
        void this.dispatcher.dispatch(
          new ToolListUpdated({
            agentId: this.scopeContext.agentId,
            reason: 'mcp.disconnected',
            serverName: entry.name,
          }),
        );
      }
    }
  }

  private recordServerFailure(entry: McpServerEntry): void {
    if (this.failedServerEpisodes.has(entry.name)) return;
    this.failedServerEpisodes.add(entry.name);
    this.enqueueFailureWrite(async () => {
      if (this.states.get(mcpFailureKey).open.includes(entry.name)) return;
      await this.dispatcher.dispatch(
        new McpServerFailed({
          agentId: this.scopeContext.agentId,
          serverName: entry.name,
          transport: entry.transport,
          error: entry.error,
          nextRetryAt: entry.nextRetryAt,
        }),
      );
    });
  }

  private resolveServerFailure(
    entry: McpServerEntry,
    resolution: McpServerFailureResolution,
  ): void {
    this.failedServerEpisodes.delete(entry.name);
    this.enqueueFailureWrite(async () => {
      if (!this.states.get(mcpFailureKey).open.includes(entry.name)) return;
      await this.dispatcher.dispatch(
        new McpServerFailureResolved({
          agentId: this.scopeContext.agentId,
          serverName: entry.name,
          transport: entry.transport,
          resolution,
        }),
      );
    });
  }

  private enqueueFailureWrite(work: () => Promise<void>): void {
    const run = async (): Promise<void> => {
      if (!this.discoveryWritesReady) {
        this.pendingDiscoveries.push(work);
        return;
      }
      await work();
    };
    this.failureWriteTail = this.failureWriteTail.then(run, run);
    void this.failureWriteTail.catch((error) => {
      onUnexpectedError(error);
    });
  }

  private registerConnectedMcpServer(entry: McpServerEntry): void {
    const resolved = this.resolved(entry.name);
    if (resolved === undefined) return;
    const result = this.registerMcpServer(
      entry.name,
      resolved.client,
      resolved.tools,
      resolved.enabledNames,
      resolved.deferred,
    );
    this.emitMcpToolCollisions(entry.name, result.collisions);
    this.recordDiscovery(entry.name, resolved.rawTools, resolved.enabledNames, result.collisions);
    void this.dispatcher.dispatch(
      new ToolListUpdated({
        agentId: this.scopeContext.agentId,
        reason: 'mcp.connected',
        serverName: entry.name,
      }),
    );
  }

  private registerNeedsAuthMcpServer(entry: McpServerEntry): void {
    this.unregisterMcpServer(entry.name);
    const oauthService = this.oauthService;
    const serverUrl = this.getRemoteServerUrl(entry.name);
    if (oauthService === undefined || serverUrl === undefined) return;
    const tool = createMcpAuthTool({
      serverName: entry.name,
      serverUrl,
      oauthService,
      reconnect: (signal) => this.reconnect(entry.name, signal),
    });
    const deferred = this.mcpHandle.connectionManager.deferredOf(entry.name);
    const disposable = this._register(
      this.registry.register(tool, {
        source: 'mcp',
        disclosure: deferred ? 'deferred' : 'inline',
      }),
    );
    this.mcpTools.set(tool.name, { disposable, serverName: entry.name });
    this.mcpToolsByServer.set(entry.name, [tool.name]);
    void this.dispatcher.dispatch(
      new ToolListUpdated({
        agentId: this.scopeContext.agentId,
        reason: 'mcp.connected',
        serverName: entry.name,
      }),
    );
  }

  private registerMcpServer(
    serverName: string,
    client: MCPClient,
    tools: readonly KosongTool[],
    enabledTools: ReadonlySet<string>,
    deferred: boolean,
  ): {
    readonly registered: readonly string[];
    readonly collisions: readonly McpToolCollision[];
  } {
    const qualifiedNames: string[] = [];
    const collisions: McpToolCollision[] = [];
    const seenInThisCall = new Map<string, string>();
    for (const tool of tools) {
      if (!enabledTools.has(tool.name)) continue;
      const qualified = qualifyMcpToolName(serverName, tool.name);
      const firstInThisCall = seenInThisCall.get(qualified);
      if (firstInThisCall !== undefined) {
        collisions.push({
          qualified,
          toolName: tool.name,
          collidesWith: { kind: 'same_server', toolName: firstInThisCall },
        });
        continue;
      }
      const existingEntry = this.mcpTools.get(qualified);
      const pendingEntry = this.pendingMcpTools.get(qualified);
      const collision = existingEntry ?? pendingEntry;
      if (collision !== undefined && collision.serverName !== serverName) {
        collisions.push({
          qualified,
          toolName: tool.name,
          collidesWith: { kind: 'other_server', serverName: collision.serverName },
        });
        continue;
      }
      if (
        collision === undefined &&
        (this.registry.resolve(qualified) !== undefined || this.registry.isReserved(qualified))
      ) {
        onUnexpectedError(
          new Error(
            `MCP tool "${qualified}" from server "${serverName}" was skipped because a host tool owns that name`,
          ),
        );
        continue;
      }
      seenInThisCall.set(qualified, tool.name);
      const registration = this._register(
        this.registry.register(
          createMcpTool(qualified, tool, client, {
            serverName,
            attachmentStore: this.attachmentStore,
            originals: () => environmentTempTarget(this.environment, 'original-images'),
            telemetry: this.telemetry,
            providerType: () => this.profile.getModelProviderType(),
            reconnect: (signal) => this.reconnectForToolCall(serverName, client, signal),
            isRemoved: () => this.mcpHandle.connectionManager.get(serverName)?.status === 'removed',
            onUnauthorized: (error, failedClient) =>
              this.mcpHandle.connectionManager.markNeedsAuth(serverName, error, failedClient),
          }),
          { source: 'mcp', disclosure: deferred ? 'deferred' : 'inline' },
        ),
      );
      if (registration.status !== 'pending') {
        existingEntry?.disposable.dispose();
        pendingEntry?.disposable.dispose();
        this.mcpTools.set(qualified, { disposable: registration, serverName });
        this.pendingMcpTools.delete(qualified);
      } else {
        pendingEntry?.disposable.dispose();
        this.pendingMcpTools.set(qualified, { disposable: registration, serverName });
      }
      qualifiedNames.push(qualified);
    }
    for (const [name, entry] of this.mcpTools) {
      if (entry.serverName !== serverName || seenInThisCall.has(name)) continue;
      entry.disposable.dispose();
      this.mcpTools.delete(name);
    }
    for (const [name, entry] of this.pendingMcpTools) {
      if (entry.serverName !== serverName || seenInThisCall.has(name)) continue;
      entry.disposable.dispose();
      this.pendingMcpTools.delete(name);
    }
    this.mcpToolsByServer.set(serverName, qualifiedNames);
    return { registered: qualifiedNames, collisions };
  }

  private unregisterMcpServer(serverName: string): boolean {
    const names = this.mcpToolsByServer.get(serverName);
    if (names === undefined) return false;
    for (const name of names) {
      this.mcpTools.get(name)?.disposable.dispose();
      this.pendingMcpTools.get(name)?.disposable.dispose();
      this.mcpTools.delete(name);
      this.pendingMcpTools.delete(name);
    }
    this.mcpToolsByServer.delete(serverName);
    return true;
  }

  private recordDiscovery(
    serverName: string,
    rawTools: readonly MCPToolDefinition[],
    enabledNames: ReadonlySet<string>,
    collisions: readonly McpToolCollision[],
  ): void {
    const enabledNamesSnapshot = [...enabledNames].toSorted((a, b) => a.localeCompare(b));
    const work = (): void => {
      const hash = createHash('sha256')
        .update(JSON.stringify({ tools: rawTools, enabledNames: enabledNamesSnapshot, collisions }))
        .digest('hex');
      const key = `${serverName}\n${hash}`;
      if (this.states.get(mcpDiscoveryKey).seen.includes(key)) return;
      void this.dispatcher.dispatch(
        new McpToolsDiscovered({
          agentId: this.scopeContext.agentId,
          serverName,
          hash,
          tools: rawTools,
          enabledNames: enabledNamesSnapshot,
          collisions: collisions.length > 0 ? collisions : undefined,
        }),
      );
    };
    if (!this.discoveryWritesReady) {
      this.pendingDiscoveries.push(work);
      return;
    }
    work();
  }

  private flushPendingDiscoveries(): Promise<void> {
    this.discoveryWritesReady = true;
    const pending = this.pendingDiscoveries.splice(0);
    const flush = async (): Promise<void> => {
      for (const work of pending) {
        await work();
      }
    };
    this.failureWriteTail = this.failureWriteTail.then(flush, flush);
    void this.failureWriteTail.catch((error) => {
      onUnexpectedError(error);
    });
    return this.failureWriteTail;
  }

  private emitMcpToolCollisions(serverName: string, collisions: readonly McpToolCollision[]): void {
    if (collisions.length === 0) return;
    const summary = collisions
      .map((collision) =>
        collision.collidesWith.kind === 'same_server'
          ? `"${collision.toolName}" -> ${collision.qualified} (collides with "${collision.collidesWith.toolName}" from the same server)`
          : `"${collision.toolName}" -> ${collision.qualified} (collides with server "${collision.collidesWith.serverName}")`,
      )
      .join('; ');
    void this.dispatcher.dispatch(
      new AgentErrorEvent({
        ...makeErrorPayload(
          ErrorCodes.MCP_TOOL_NAME_COLLISION,
          `MCP server "${serverName}" registered ${collisions.length} tool name` +
            `${collisions.length === 1 ? '' : 's'} ` +
            `that collide with existing qualified names; the losing tools were dropped: ${summary}`,
          { details: { serverName, collisions: collisions as readonly unknown[] } },
        ),
        agentId: this.scopeContext.agentId,
      }),
    );
  }
}

function waitWithin(
  ready: Promise<void>,
  budgetMs: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, budgetMs);
    timer.unref?.();
  });
  const settled = ready.then(() => true);
  const race = Promise.race([settled, budget]);
  const guarded = signal === undefined ? race : abortable(race, signal);
  return guarded.finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentMcpService,
  AgentMcpService,
  ScopeActivation.OnScopeCreated,
  'mcp',
);
