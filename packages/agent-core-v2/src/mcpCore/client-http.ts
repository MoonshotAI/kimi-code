import { timeoutOutcome } from '#/_base/utils/promise';
import { ErrorCodes, Error2 } from '#/errors';
import type { McpServerHttpConfig } from './config-schema';
import { McpSdkClient as Client } from './client-sdk';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

import {
  buildRequestOptions,
  KIMI_MCP_CLIENT_NAME,
  KIMI_MCP_CLIENT_VERSION,
  listMcpTools,
  MCP_LIVENESS_PROBE_TIMEOUT_MS,
  McpReplacedConnectionTimeoutError,
  McpToolListChangeSource,
  McpToolOutcomeUnknownError,
  toMcpToolResult,
  type SessionEvidence,
  type SessionEvidenceListener,
} from './client-shared';
import { buildMcpRemoteHeaders, classifyRemoteStartupError } from './client-remote';
import { createMcpOAuthFetch } from './oauth/provider';
import type { MCPClient, MCPToolDefinition, MCPToolResult } from './types';

export interface HttpMcpClientOptions {
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly startupTimeoutMs?: number;
  readonly toolCallTimeoutMs?: number;
  readonly envLookup?: (name: string) => string | undefined;
  readonly fetch?: typeof fetch;
  readonly oauthProvider?: OAuthClientProvider;
}

export class HttpMcpClient extends McpToolListChangeSource implements MCPClient {
  protected readonly client: Client;
  private readonly transport: StreamableHTTPClientTransport;
  private readonly startupTimeoutMs?: number;
  private readonly toolCallTimeoutMs?: number;
  private started = false;
  protected closed = false;
  protected ready = false;
  private hooksInstalled = false;
  private sessionEvidenceListener: SessionEvidenceListener | undefined;
  private lastTransportError: Error | undefined;
  private pendingSessionEvidence: SessionEvidence | undefined;
  private hardEvidenceFired = false;
  private retired = false;
  private cutAtLimit = false;
  private readonly activeCalls = new Set<Promise<unknown>>();
  private readonly maintenance = new Set<AbortController>();

  constructor(private readonly config: McpServerHttpConfig, options: HttpMcpClientOptions = {}) {
    super();
    const envLookup = options.envLookup ?? ((name) => process.env[name]);
    const headers = buildMcpHttpHeaders(config, envLookup);

    this.transport = new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: headers !== undefined ? { headers } : undefined,
      fetch: createMcpOAuthFetch(options.oauthProvider, options.fetch),
      authProvider: options.oauthProvider,
    });
    this.client = new Client({
      name: options.clientName ?? KIMI_MCP_CLIENT_NAME,
      version: options.clientVersion ?? KIMI_MCP_CLIENT_VERSION,
    });
    this.startupTimeoutMs = options.startupTimeoutMs;
    this.toolCallTimeoutMs = options.toolCallTimeoutMs;
  }

  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP HTTP client is closed');
    }
    if (this.started) return;
    this.started = true;
    this.installTransportHooks();
    try {
      await this.client.connect(
        this.transport,
        buildRequestOptions(this.startupTimeoutMs, undefined),
      );
    } catch (error) {
      await this.closeStartedClient();
      throw classifyRemoteStartupError(this.config, error);
    }
    if (this.closed) {
      await this.closeStartedClient();
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP HTTP client was closed during startup');
    }
    this.ready = true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.closeStartedClient();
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

  onSessionEvidence(listener: SessionEvidenceListener): void {
    this.sessionEvidenceListener = listener;
    const pending = this.pendingSessionEvidence;
    if (pending !== undefined) {
      this.pendingSessionEvidence = undefined;
      listener(pending);
    }
  }

  listTools(): Promise<MCPToolDefinition[]> {
    return this.maintain(undefined, (signal) => listMcpTools(this.client, this.startupTimeoutMs, signal));
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<MCPToolResult> {
    if (this.retired) throw new McpError(ErrorCode.ConnectionClosed, 'MCP connection was replaced');
    const requestOptions = buildRequestOptions(this.toolCallTimeoutMs, signal);
    const call = this.client.callTool({ name, arguments: args }, undefined, requestOptions);
    this.activeCalls.add(call);
    try {
      return toMcpToolResult(await call);
    } catch (error) {
      if (this.cutAtLimit && error instanceof McpToolOutcomeUnknownError) {
        throw new McpToolOutcomeUnknownError(new McpReplacedConnectionTimeoutError());
      }
      throw error;
    } finally {
      this.activeCalls.delete(call);
    }
  }

  async ping(signal?: AbortSignal): Promise<void> {
    await this.maintain(signal, (either) => this.client.ping(buildRequestOptions(MCP_LIVENESS_PROBE_TIMEOUT_MS, either)));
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

  private async closeStartedClient(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.client.close();
  }

  private installTransportHooks(): void {
    if (this.hooksInstalled) return;
    this.hooksInstalled = true;
    this.client.onclose = () => {
      if (this.closed) return;
      if (!this.ready) return;
      this.fireSessionEvidence({ kind: 'hard', reason: { error: this.lastTransportError } });
    };
    this.client.onerror = (error) => {
      this.lastTransportError = error;
      if (this.closed) return;
      if (!this.ready) return;
      if (isUnauthorizedTransportError(error)) {
        this.fireSessionEvidence({ kind: 'hard', reason: { error } });
        return;
      }
      if (isSseReconnectionExhaustedError(error)) {
        this.fireSessionEvidence({ kind: 'weak', reason: { error } });
      }
    };
  }

  private fireSessionEvidence(evidence: SessionEvidence): void {
    if (this.hardEvidenceFired) return;
    if (evidence.kind === 'hard') this.hardEvidenceFired = true;
    const listener = this.sessionEvidenceListener;
    if (listener !== undefined) {
      listener(evidence);
    } else {
      this.pendingSessionEvidence = evidence;
    }
  }
}

export function isUnauthorizedTransportError(error: Error): boolean {
  return error.name === 'UnauthorizedError';
}

export function isSseReconnectionExhaustedError(error: Error): boolean {
  return /Maximum reconnection attempts/i.test(error.message);
}

export function buildMcpHttpHeaders(
  config: McpServerHttpConfig,
  envLookup: (name: string) => string | undefined,
): Record<string, string> | undefined {
  return buildMcpRemoteHeaders(config, envLookup);
}
