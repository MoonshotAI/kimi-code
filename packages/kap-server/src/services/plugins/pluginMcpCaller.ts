import {
  Error2,
  ErrorCodes,
  IPluginMcpService,
  type MCPToolResult,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

export interface CallPluginMcpToolInput {
  readonly pluginId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly args?: Record<string, unknown>;
  readonly sessionId?: string;
  readonly meta?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export class PluginMcpDirectCaller {
  private readonly pluginMcp: IPluginMcpService;
  private closed = false;

  constructor(core: Scope) {
    this.pluginMcp = core.accessor.get(IPluginMcpService);
  }

  async callTool(input: CallPluginMcpToolInput): Promise<MCPToolResult> {
    if (this.closed) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Server is shutting down');
    }
    return this.pluginMcp.callTool(input);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pluginMcp.releaseAllUiLeases();
  }
}
