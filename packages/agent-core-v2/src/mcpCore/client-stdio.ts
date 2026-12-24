import { McpSdkClient as Client } from './client-sdk';
import { serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import { proxyEnvForChild, reconcileChildNoProxy } from '#/_base/utils/proxy';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { EnvironmentError } from '#/environment/environmentRegistry';
import { resolveProgramPath } from '#/environment/programPath';
import { ErrorCodes, Error2 } from '#/errors';
import { HostProcessError, HostProcessErrorCode, type IHostProcess } from '#/os/interface/hostProcess';
import type { EnvironmentResolver } from '#/app/environment/environment';

import {
  buildRequestOptions,
  KIMI_MCP_CLIENT_NAME,
  KIMI_MCP_CLIENT_VERSION,
  listMcpTools,
  MCP_LIVENESS_PROBE_TIMEOUT_MS,
  McpClassifiedStartupError,
  McpToolListChangeSource,
  toMcpToolResult,
  type SessionEvidence,
  type SessionEvidenceListener,
} from './client-shared';
import type { McpServerStdioConfig } from './config-schema';
import {
  DEFAULT_MAX_STDIO_MESSAGE_BYTES,
  StdioMessageTooLargeError,
  StdioReadBuffer,
} from './stdio-read-buffer';
import type { MCPClient, MCPToolDefinition, MCPToolResult } from './types';

export interface StdioMcpClientOptions {
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly startupTimeoutMs?: number;
  readonly toolCallTimeoutMs?: number;
  readonly defaultCwd?: string;
  readonly environmentResolver: EnvironmentResolver;
  readonly environmentId: string;
  readonly sessionId?: string;
  readonly maxMessageBytes?: number;
}

const STDERR_BUFFER_CAPACITY = 4 * 1024;
const STDIO_TERMINATION_GRACE_MS = 5_000;
const STDIO_SELF_EXIT_GRACE_MS = 1_000;
const PROCESS_GROUP_POLL_MS = 50;

export class StdioMcpClient extends McpToolListChangeSource implements MCPClient {
  protected readonly client: Client;
  private readonly transport: EnvironmentStdioTransport;
  private readonly startupTimeoutMs?: number;
  private readonly toolCallTimeoutMs?: number;
  private readonly stderrBuffer = new BoundedTail(STDERR_BUFFER_CAPACITY);
  private started = false;
  protected closed = false;
  protected ready = false;
  private hooksInstalled = false;
  private sessionEvidenceListener: SessionEvidenceListener | undefined;
  private lastTransportError: Error | undefined;
  private pendingSessionEvidence: SessionEvidence | undefined;

  static readonly stderrBufferCapacity = STDERR_BUFFER_CAPACITY;
  static readonly maxMessageBytes = DEFAULT_MAX_STDIO_MESSAGE_BYTES;

  constructor(config: McpServerStdioConfig, options: StdioMcpClientOptions) {
    super();
    this.transport = new EnvironmentStdioTransport(config, options, this.stderrBuffer);
    this.client = new Client({
      name: options.clientName ?? KIMI_MCP_CLIENT_NAME,
      version: options.clientVersion ?? KIMI_MCP_CLIENT_VERSION,
    });
    this.startupTimeoutMs = options.startupTimeoutMs;
    this.toolCallTimeoutMs = options.toolCallTimeoutMs;
  }

  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP stdio client is closed');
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
      const transportError = (await this.transport.exitError()) ?? this.lastTransportError;
      throw classifyStdioStartupError(error, transportError);
    }
    if (this.closed) {
      await this.closeStartedClient();
      throw new Error2(ErrorCodes.MCP_STARTUP_FAILED, 'MCP stdio client was closed during startup');
    }
    this.ready = true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.closeStartedClient();
    await this.transport.close();
  }

  onSessionEvidence(listener: SessionEvidenceListener): void {
    this.sessionEvidenceListener = listener;
    const pending = this.pendingSessionEvidence;
    if (pending !== undefined) {
      this.pendingSessionEvidence = undefined;
      listener(pending);
    }
  }

  stderrSnapshot(): string {
    return this.stderrBuffer.snapshot();
  }

  listTools(): Promise<MCPToolDefinition[]> {
    return listMcpTools(this.client, this.startupTimeoutMs);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<MCPToolResult> {
    const requestOptions = buildRequestOptions(this.toolCallTimeoutMs, signal);
    const result = await this.client.callTool({ name, arguments: args }, undefined, requestOptions);
    return toMcpToolResult(result);
  }

  async ping(signal?: AbortSignal): Promise<void> {
    await this.client.ping(buildRequestOptions(MCP_LIVENESS_PROBE_TIMEOUT_MS, signal));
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
      const stderr = this.stderrBuffer.snapshot();
      const evidence: SessionEvidence = {
        kind: 'hard',
        reason: {
          error: this.lastTransportError,
          stderr: stderr.length > 0 ? stderr : undefined,
        },
      };
      const listener = this.sessionEvidenceListener;
      if (listener !== undefined) {
        listener(evidence);
      } else {
        this.pendingSessionEvidence = evidence;
      }
    };
    this.client.onerror = (error) => {
      this.lastTransportError = error;
    };
  }
}

class EnvironmentStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T) => void;
  private readonly readBuffer: StdioReadBuffer;
  private process: IHostProcess | undefined;
  private lease: ReturnType<EnvironmentResolver['acquire']> | undefined;
  private tracked: { dispose(): void | Promise<void> } | undefined;
  private started = false;
  private closed = false;
  private termination: Promise<void> = Promise.resolve();
  private exitErrorPromise: Promise<Error | undefined> | undefined;

  constructor(
    private readonly config: McpServerStdioConfig,
    private readonly options: StdioMcpClientOptions,
    private readonly stderr: BoundedTail,
  ) {
    this.readBuffer = new StdioReadBuffer(
      options.maxMessageBytes ?? DEFAULT_MAX_STDIO_MESSAGE_BYTES,
    );
  }

  async start(): Promise<void> {
    if (this.started) throw new Error('Environment stdio transport is already started');
    if (this.closed) throw new Error('Environment stdio transport is closed');
    if (this.config.executor !== undefined && this.config.executor !== 'local') {
      throw new Error2(
        ErrorCodes.NOT_IMPLEMENTED,
        `MCP stdio executor '${this.config.executor}' is not supported; use environment_id to select the execution environment`,
      );
    }
    this.started = true;
    const binding = {
      environmentId: this.options.environmentId,
    };
    const required = ['process'] as const;
    const lease = await this.options.environmentResolver.acquireWhenReady(binding, required);
    if (this.closed) {
      lease.dispose();
      throw new Error('Environment stdio transport is closed');
    }
    this.lease = lease;
    try {
      const host = lease.environment.host;
      const path = lease.environment.path;
      if (host === undefined || path === undefined) {
        throw new EnvironmentError('environment.unavailable', `environment ${this.options.environmentId} is not ready`);
      }
      const base = path.resolve(
        this.options.environmentId === LOCAL_ENVIRONMENT_ID
          ? this.options.defaultCwd ?? host.homeDir
          : host.cwd ?? host.homeDir,
      );
      const cwd =
        this.config.cwd === undefined
          ? base
          : path.resolve(base, this.config.cwd);
      const local = this.options.environmentId === LOCAL_ENVIRONMENT_ID;
      const env = local ? mergeStdioEnv(this.config.env) : (this.config.env ?? {});
      const command = local && host.pathClass === 'win32' ? installedProgram(this.config.command, cwd, env) : this.config.command;
      const spawned = await lease.environment.process!.spawn(command, this.config.args, { cwd, env });
      if (this.closed) {
        await terminate(spawned, 0);
        throw new Error('Environment stdio transport is closed');
      }
      const process = lease.track(spawned, this.options.sessionId);
      this.process = process;
      this.tracked = lease.track(this, this.options.sessionId);
      process.stdin.on('error', (error: Error) => this.onerror?.(error));
      process.stdout.on('data', (chunk: Buffer | string) => this.onData(chunk));
      process.stdout.on('end', () => this.finish());
      process.stdout.on('error', (error: Error) => this.onerror?.(error));
      process.stderr.on('data', (chunk: Buffer | string) => {
        this.stderr.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      });
      process.stderr.on('error', (error: Error) => this.onerror?.(error));
      this.exitErrorPromise = process.wait().then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
      void this.exitErrorPromise.then((error) => {
        if (error !== undefined) this.onerror?.(error);
        this.finish();
      });
    } catch (error) {
      if (this.lease === lease) {
        this.lease = undefined;
        lease.dispose();
      }
      throw error;
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const process = this.process;
    if (process === undefined || this.closed)
      throw new Error('Environment stdio transport is not running');
    const data = serializeMessage(message);
    await new Promise<void>((resolve, reject) => {
      process.stdin.write(data, (error) => {
        if (error !== null && error !== undefined) reject(error);
        else resolve();
      });
    });
  }

  async exitError(): Promise<Error | undefined> {
    const promise = this.exitErrorPromise;
    if (promise === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 1_000);
      timer.unref?.();
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  dispose(): Promise<void> {
    return this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return this.termination;
    this.closed = true;
    this.readBuffer.clear();
    const process = this.process;
    this.process = undefined;
    if (process !== undefined) {
      this.termination = terminate(process, 0);
      await this.termination;
    }
    const tracked = this.tracked;
    this.tracked = undefined;
    void tracked?.dispose();
    const lease = this.lease;
    this.lease = undefined;
    lease?.dispose();
    this.onclose?.();
  }

  private onData(chunk: Buffer | string): void {
    if (this.closed) return;
    this.readBuffer.append(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    while (!this.closed) {
      try {
        const message = this.readBuffer.readMessage();
        if (message === null) return;
        this.onmessage?.(message);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        this.onerror?.(failure);
        if (failure instanceof StdioMessageTooLargeError) {
          void this.close();
          return;
        }
      }
    }
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    const process = this.process;
    this.process = undefined;
    if (process !== undefined) {
      void process.dispose();
      this.termination = terminate(process, STDIO_SELF_EXIT_GRACE_MS);
    }
    this.readBuffer.clear();
    const tracked = this.tracked;
    this.tracked = undefined;
    void tracked?.dispose();
    const lease = this.lease;
    this.lease = undefined;
    void this.termination.then(() => lease?.dispose());
    this.onclose?.();
  }
}

async function terminate(process: IHostProcess, selfExitGraceMs: number): Promise<void> {
  try {
    if (!(await stopsWithin(process, selfExitGraceMs))) {
      await process.kill();
      if (!(await stopsWithin(process, STDIO_TERMINATION_GRACE_MS))) {
        await process.kill('SIGKILL');
        await stopsWithin(process, STDIO_TERMINATION_GRACE_MS);
      }
    }
  } catch {}
  void process.dispose();
}

async function stopsWithin(process: IHostProcess, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    process.wait().then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      graceTimer = setTimeout(() => {
        resolve(false);
      }, ms);
      graceTimer.unref?.();
    }),
  ]);
  clearTimeout(graceTimer);
  if (!exited) return false;
  while (process.isProcessGroupAlive?.() === true) {
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, PROCESS_GROUP_POLL_MS).unref?.();
    });
  }
  return true;
}

class BoundedTail {
  private buffer = '';
  constructor(private readonly capacity: number) {}

  push(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > this.capacity) {
      this.buffer = this.buffer.slice(this.buffer.length - this.capacity);
    }
  }

  snapshot(): string {
    return this.buffer;
  }
}

function installedProgram(command: string, cwd: string, env: Readonly<Record<string, string>>): string {
  if (/[\\/]/.test(command)) return command;
  const pathKey = Object.keys(env).toSorted().find((key) => key.toUpperCase() === 'PATH');
  try {
    return resolveProgramPath(command, { cwd, pathEnv: pathKey === undefined ? undefined : env[pathKey] });
  } catch {
    return command;
  }
}

export function mergeStdioEnv(
  configEnv?: Record<string, string>,
  parentEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value !== undefined) merged[key] = value;
  }
  if (configEnv !== undefined) Object.assign(merged, configEnv);
  Object.assign(merged, proxyEnvForChild(merged));
  reconcileChildNoProxy(merged, configEnv);
  return merged;
}

const permanentSpawnErrnos = new Set(['ENOENT', 'EACCES', 'ENOEXEC', 'ENOTDIR', 'EISDIR']);

function classifyStdioStartupError(error: unknown, transportError?: Error): unknown {
  if (transportError instanceof StdioMessageTooLargeError) {
    return new McpClassifiedStartupError('protocol', transportError.message, { cause: transportError });
  }
  if (!(error instanceof HostProcessError) || error.code !== HostProcessErrorCode.SpawnFailed) {
    const code = (transportError as NodeJS.ErrnoException | undefined)?.code;
    if (transportError !== undefined && typeof code === 'string' && permanentSpawnErrnos.has(code)) {
      return new McpClassifiedStartupError('config', transportError.message, { cause: transportError });
    }
    return error;
  }
  const cause = error.cause as { readonly code?: unknown } | undefined;
  const errno = error.details?.['errno'] ?? cause?.code;
  if (typeof errno === 'string' && permanentSpawnErrnos.has(errno)) {
    return new McpClassifiedStartupError('config', error.message, { cause: error });
  }
  return error;
}
