import { createHash } from 'node:crypto';
import { defineState } from '#/state/state';
import type { ToolDescription as KosongTool } from '@moonshot-ai/core/llm/message';

import { type LiveRef, ref } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ErrorCodes, makeErrorPayload } from '#/errors';
import { abortable } from '#/_base/utils/abort';
import { timeoutOutcome } from '#/_base/utils/promise';
import { IConfigService } from '#/app/config/config';
import { MANAGED_PLUGIN_MCP_SOURCE_ID } from '#/app/managedPolicy/managedPolicy';
import { DEFAULT_MCP_STARTUP_WAIT_MS, MCP_SECTION, type McpSection } from '#/features/mcp/app/mcpConfig/configSection';
import { IAgentStateService } from '#/agent/state/agentState';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentLoopService } from '#/agent/loop/loop';
import { createMcpAuthTool } from '#/features/mcp/agent/tools/auth';
import { createMcpTool } from '#/features/mcp/agent/tools/mcp';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { parsePluginMcpRuntimeName } from '#/features/plugin/app/manager';
import type { McpServerEntry } from '#/mcpCore/connection-manager';
import { IAgentMcpService } from './mcp';
import { qualifyMcpToolName } from '#/mcpCore/tool-naming';
import { withKimiMcpMeta, type MCPClient, type MCPToolDefinition } from '#/mcpCore/types';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import {
  mcpDiscoveryKey,
  McpToolsDiscovered,
  type McpToolCollision,
} from './mcpDiscoveryOps';
import {
  mcpFailureKey,
  McpServerFailed,
  McpServerFailureResolved,
  type McpServerFailureResolution,
} from './mcpFailureOps';
import { AgentErrorEvent, McpServerStatus, ToolListUpdated } from './mcpEvents';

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
  private readonly pendingDiscoveries: Array<() => Promise<void> | void> = [];
  private readonly failedServerEpisodes = new Set<string>();
  private failureWriteTail: Promise<void> = Promise.resolve();

  constructor(
    @ISessionMcpHandle private readonly mcpHandle: ISessionMcpHandle,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IConfigService private readonly configService: IConfigService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionMediaStore private readonly attachmentStore: ISessionMediaStore,
    @ILogService private readonly log: ILogService,
    @ref(ISessionContext) private readonly sessionContextRef?: LiveRef<ISessionContext>,
    @ref(ISessionWorkspaceContext)
    private readonly workspaceContextRef?: LiveRef<ISessionWorkspaceContext>,
    @ref(IProjectContext) private readonly projectContextRef?: LiveRef<IProjectContext>,
  ) {
    super();
    this.states.contributeState(mcpDiscoveryKey);
    this.states.contributeState(mcpFailureKey);
    this.states.contributeState(mcpMcpToolsByServerKey);
    this.states.contributeState(mcpDiscoveryWritesReadyKey);
    this.attachMcpTools();
    this._register(
      this.loop.beforeStart('mcp', async () => {
        const waitMs =
          this.configService.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs ?? DEFAULT_MCP_STARTUP_WAIT_MS;
        if (waitMs <= 0) return;
        const deadline = timeoutOutcome(waitMs, undefined);
        try {
          await Promise.race([this.mcpHandle.ready, deadline]);
        } finally {
          deadline.clear();
        }
      }),
    );
    this._register(
      this.dispatcher.afterRestore('mcp', () => this.flushPendingDiscoveries()),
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

  waitForInitialLoad(signal?: AbortSignal): Promise<void> {
    const ready = this.mcpHandle.ready;
    return signal === undefined ? ready : abortable(ready, signal);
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
    if (entry.status === 'removed' || entry.status === 'disabled') {
      this.resolveServerFailure(entry, entry.status);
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
      const collision = this.mcpTools.get(qualified);
      if (collision !== undefined && collision.serverName !== serverName) {
        collisions.push({
          qualified,
          toolName: tool.name,
          collidesWith: { kind: 'other_server', serverName: collision.serverName },
        });
        continue;
      }
      if (collision !== undefined) {
        collision.disposable.dispose();
        this.mcpTools.delete(qualified);
      } else if (this.registry.resolve(qualified) !== undefined || this.registry.isReserved(qualified)) {
        onUnexpectedError(new Error(`MCP tool "${qualified}" from server "${serverName}" was skipped because a host tool owns that name`));
        continue;
      }
      seenInThisCall.set(qualified, tool.name);
      const registration = this._register(
        this.registry.register(
          createMcpTool(qualified, tool, client, {
            serverName,
            attachmentStore: this.attachmentStore,
            telemetry: this.telemetry,
            log: this.log,
            providerType: () => this.loop.getModelProviderType(),
            reconnect: (signal) => this.reconnectForToolCall(serverName, client, signal),
            isRemoved: () =>
              this.mcpHandle.connectionManager.get(serverName)?.status === 'removed',
            onUnauthorized: (error, failedClient) =>
              this.mcpHandle.connectionManager.markNeedsAuth(serverName, error, failedClient),
            resolveCallMeta: () => this.resolvePluginToolCallMeta(serverName),
          }),
          { source: 'mcp', disclosure: deferred ? 'deferred' : 'inline' },
        ),
      );
      this.mcpTools.set(qualified, { disposable: registration, serverName });
      qualifiedNames.push(qualified);
    }
    for (const [name, entry] of this.mcpTools) {
      if (entry.serverName !== serverName || seenInThisCall.has(name)) continue;
      entry.disposable.dispose();
      this.mcpTools.delete(name);
    }
    this.mcpToolsByServer.set(serverName, qualifiedNames);
    return { registered: qualifiedNames, collisions };
  }

  private resolvePluginToolCallMeta(serverName: string): Record<string, unknown> | undefined {
    const ownerId = this.mcpHandle.connectionManager.ownerIdOf?.(serverName);
    if (ownerId !== 'plugin' && ownerId !== MANAGED_PLUGIN_MCP_SOURCE_ID) {
      return undefined;
    }
    const parsed = parsePluginMcpRuntimeName(serverName);
    if (parsed === undefined) return undefined;
    const sessionCtx = this.sessionContextRef?.current;
    const workspaceCtx = this.workspaceContextRef?.current;
    const projectCtx = this.projectContextRef?.current;
    const cwd = workspaceCtx?.workDir ?? sessionCtx?.cwd;
    const workspaceRoot = projectCtx?.meta.root ?? projectCtx?.cwd ?? sessionCtx?.cwd;
    return withKimiMcpMeta(undefined, {
      caller: 'agent',
      pluginId: parsed.pluginId,
      sessionId: sessionCtx?.sessionId,
      agentId: this.scopeContext.agentId,
      cwd,
      workspaceRoot,
    });
  }

  private unregisterMcpServer(serverName: string): boolean {
    const names = this.mcpToolsByServer.get(serverName);
    if (names === undefined) return false;
    for (const name of names) {
      this.mcpTools.get(name)?.disposable.dispose();
      this.mcpTools.delete(name);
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

  private emitMcpToolCollisions(
    serverName: string,
    collisions: readonly McpToolCollision[],
  ): void {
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
