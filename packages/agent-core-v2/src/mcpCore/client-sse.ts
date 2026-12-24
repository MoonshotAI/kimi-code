import { ErrorCodes, Error2 } from '#/errors';
import type { McpServerSseConfig } from './config-schema';
import { McpSdkClient as Client } from './client-sdk';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';

import {
  buildRequestOptions,
  KIMI_MCP_CLIENT_NAME,
  KIMI_MCP_CLIENT_VERSION,
  McpToolListChangeSource,
  type SessionEvidence,
} from './client-shared';
import { buildMcpRemoteHeaders, classifyRemoteStartupError } from './client-remote';
import { createMcpOAuthFetch } from './oauth/provider';
import type { MCPClient } from './types';

export interface SseMcpClientOptions {
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly startupTimeoutMs?: number;
  readonly toolCallTimeoutMs?: number;
  readonly envLookup?: (name: string) => string | undefined;
  readonly fetch?: typeof fetch;
  readonly oauthProvider?: OAuthClientProvider;
}

export class SseMcpClient extends McpToolListChangeSource implements MCPClient {
  protected readonly client: Client;
  private readonly transport: SSEClientTransport;
  protected readonly startupTimeoutMs?: number;
  protected readonly toolCallTimeoutMs?: number;
  private sessionEvidenceFired = false;

  constructor(private readonly config: McpServerSseConfig, options: SseMcpClientOptions = {}) {
    super();
    const envLookup = options.envLookup ?? ((name) => process.env[name]);
    const headers = buildMcpRemoteHeaders(config, envLookup);

    this.transport = new SSEClientTransport(new URL(config.url), {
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
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP SSE client is closed');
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
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP SSE client was closed during startup');
    }
    this.ready = true;
  }

  private installTransportHooks(): void {
    this.installClientHooks(
      () => {
        this.fireSessionEvidence({ kind: 'hard', reason: { error: this.lastTransportError } });
      },
      (error) => {
        if (isTerminalSseTransportError(error)) {
          this.fireSessionEvidence({ kind: 'hard', reason: { error } });
        }
      },
    );
  }

  private fireSessionEvidence(evidence: SessionEvidence): void {
    if (this.sessionEvidenceFired) return;
    this.sessionEvidenceFired = true;
    this.deliverSessionEvidence(evidence);
  }
}

export function isTerminalSseTransportError(error: Error): boolean {
  if (error.name === 'UnauthorizedError') return true;
  return error instanceof SseError && error.code !== undefined;
}
