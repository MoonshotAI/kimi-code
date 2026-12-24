import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

import { timeoutOutcome } from '#/_base/utils/promise';

import { HttpMcpClient, type HttpMcpClientOptions } from './client-http';
import {
  listMcpTools,
  McpReplacedConnectionTimeoutError,
  McpToolOutcomeUnknownError,
} from './client-shared';
import type { McpServerHttpConfig } from './config-schema';
import type { MCPToolDefinition, MCPToolResult } from './types';

export class ReplaceableHttpMcpClient extends HttpMcpClient {
  private retired = false;
  private cutAtLimit = false;
  private readonly activeCalls = new Set<Promise<unknown>>();
  private readonly maintenance = new Set<AbortController>();

  constructor(config: McpServerHttpConfig, private readonly options: HttpMcpClientOptions = {}) {
    super(config, options);
  }

  get hasActiveCalls(): boolean {
    return this.activeCalls.size > 0;
  }

  async finishActiveCalls(limitMs: number): Promise<void> {
    this.retired = true;
    for (const request of this.maintenance) request.abort();
    const limit = timeoutOutcome(limitMs, 'limit' as const);
    const settled = Promise.allSettled(this.activeCalls);
    this.cutAtLimit = (await Promise.race([settled, limit])) === 'limit';
    limit.clear();
  }

  override listTools(): Promise<MCPToolDefinition[]> {
    return this.maintain(undefined, (signal) => listMcpTools(this.client, this.options.startupTimeoutMs, signal));
  }

  override async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    meta?: Record<string, unknown>,
  ): Promise<MCPToolResult> {
    if (this.retired) throw new McpError(ErrorCode.ConnectionClosed, 'MCP connection was replaced');
    const call =
      meta === undefined
        ? super.callTool(name, args, signal)
        : super.callTool(name, args, signal, meta);
    this.activeCalls.add(call);
    try {
      return await call;
    } catch (error) {
      if (this.cutAtLimit && error instanceof McpToolOutcomeUnknownError) {
        throw new McpToolOutcomeUnknownError(new McpReplacedConnectionTimeoutError());
      }
      throw error;
    } finally {
      this.activeCalls.delete(call);
    }
  }

  override ping(signal?: AbortSignal): Promise<void> {
    return this.maintain(signal, (either) => super.ping(either));
  }

  private async maintain<T>(signal: AbortSignal | undefined, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    if (this.retired) abort.abort();
    this.maintenance.add(abort);
    try {
      return await request(signal === undefined ? abort.signal : AbortSignal.any([signal, abort.signal]));
    } finally {
      this.maintenance.delete(abort);
    }
  }
}
