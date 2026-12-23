import {
  Error2,
  ErrorCodes,
  IAgentIdentity,
  IConfigService,
  IEnvironmentService,
  IFlagService,
  ILogService,
  IMcpOAuthService,
  IPluginService,
  IPluginUiGovernanceService,
  MCP_SECTION,
  type McpSection,
  normalizePluginId,
  type Scope,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { McpConnectionManager } from '@moonshot-ai/agent-core-v2/mcpCore/connection-manager';
import type { MCPToolResult } from '@moonshot-ai/agent-core-v2/mcpCore/types';

export interface CallPluginMcpToolInput {
  readonly pluginId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly args?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export class PluginMcpDirectCaller {
  private readonly managers = new Map<string, McpConnectionManager>();
  private readonly subscriptions: Array<{ dispose(): void }> = [];
  private closed = false;

  constructor(private readonly core: Scope) {
    const plugins = core.accessor.get(IPluginService);
    const governance = core.accessor.get(IPluginUiGovernanceService);
    const flags = core.accessor.get(IFlagService);

    this.subscriptions.push(
      plugins.onDidReload(() => {
        void this.resetAll();
      }),
      governance.onDidChange((ev) => {
        if (ev.kind === 'governance' || ev.kind === 'remove') {
          void this.resetPlugin(ev.pluginId);
        }
      }),
      flags.onDidChangeFlags(() => {
        if (!flags.enabled(UI_PLUGINS_FLAG_ID)) {
          void this.resetAll();
        }
      }),
    );
  }

  async callTool(input: CallPluginMcpToolInput): Promise<MCPToolResult> {
    if (this.closed) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Server is shutting down');
    }

    const flags = this.core.accessor.get(IFlagService);
    if (!flags.enabled(UI_PLUGINS_FLAG_ID)) {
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

    const plugins = this.core.accessor.get(IPluginService);
    const info = await plugins.getPluginInfo({ id: pluginId });
    if (!info.enabled || info.state !== 'ok') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" is not enabled`,
        { details: { pluginId } },
      );
    }

    const entries = await plugins.mcpServerEntries();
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

    const manager = await this.getOrConnectManager(pluginId, ownedEntry.name, ownedEntry.config);
    const resolved = manager.resolved(ownedEntry.name);
    if (resolved === undefined) {
      const status = manager.get(ownedEntry.name);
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

    return resolved.client.callTool(toolName, input.args ?? {}, input.signal);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const sub of this.subscriptions.splice(0)) {
      sub.dispose();
    }
    await this.resetAll();
  }

  private async getOrConnectManager(
    pluginId: string,
    runtimeName: string,
    config: Parameters<McpConnectionManager['connect']>[1],
  ): Promise<McpConnectionManager> {
    const key = `${pluginId}\0${runtimeName}`;
    let manager = this.managers.get(key);
    if (manager === undefined) {
      const configService = this.core.accessor.get(IConfigService);
      await configService.ready;
      const identity = this.core.accessor.get(IAgentIdentity);
      await identity.resolved();
      manager = new McpConnectionManager({
        log: this.core.accessor.get(ILogService),
        oauthService: this.core.accessor.get(IMcpOAuthService),
        environmentResolver: this.core.accessor.get(IEnvironmentService),
        environmentId: 'local',
        stdioCwd: config.transport === 'stdio' ? (config.cwd ?? process.cwd()) : undefined,
        resolveClientName: () => identity.current().slug,
        resolveDefaults: () => {
          const section = configService.get<McpSection | undefined>(MCP_SECTION);
          return {
            startupTimeoutMs: section?.startupTimeoutMs,
            toolTimeoutMs: section?.toolTimeoutMs,
          };
        },
      });
      if (this.closed) {
        await manager.shutdown();
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Server is shutting down');
      }
      this.managers.set(key, manager);
    }
    await manager.connect(runtimeName, config);
    return manager;
  }

  private async resetPlugin(pluginId: string): Promise<void> {
    const prefix = `${normalizePluginId(pluginId)}\0`;
    const closing: Promise<void>[] = [];
    for (const [key, manager] of this.managers) {
      if (key.startsWith(prefix)) {
        this.managers.delete(key);
        closing.push(manager.shutdown());
      }
    }
    await Promise.allSettled(closing);
  }

  private async resetAll(): Promise<void> {
    const managers = [...this.managers.values()];
    this.managers.clear();
    await Promise.allSettled(managers.map((m) => m.shutdown()));
  }
}
