import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { deserializeMessage, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import { proxyEnvForChild, reconcileChildNoProxy } from '#/_base/utils/proxy';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { EnvironmentError } from '#/environment/environmentRegistry';
import { ErrorCodes, Error2 } from '#/errors';
import { HostProcessError, HostProcessErrorCode, type IHostProcess } from '#/os/interface/hostProcess';
import type { EnvironmentResolver } from '#/app/environment/environment';

import {
  buildRequestOptions,
  KIMI_MCP_CLIENT_NAME,
  KIMI_MCP_CLIENT_VERSION,
  MCP_LIVENESS_PROBE_TIMEOUT_MS,
  McpClassifiedStartupError,
  McpToolListChangeSource,
  toMcpToolDefinition,
  toMcpToolResult,
  type SessionEvidence,
  type SessionEvidenceListener,
} from './client-shared';
import type { McpServerStdioConfig } from './config-schema';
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
}

const STDERR_BUFFER_CAPACITY = 4 * 1024;
const STDIO_DRAIN_GRACE_MS = 100;
const STDIO_EOF_GRACE_MS = 200;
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
      await this.client.connect(this.transport, buildRequestOptions(this.startupTimeoutMs));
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

  async listTools(): Promise<MCPToolDefinition[]> {
    const result = await this.client.listTools(
      undefined,
      buildRequestOptions(this.startupTimeoutMs),
    );
    return result.tools.map(toMcpToolDefinition);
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
      if (this.transport.isIntentionalClose()) return;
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
  private readonly readBuffer = new StdioFrameBuffer();
  private process: IHostProcess | undefined;
  private lease: ReturnType<EnvironmentResolver['acquire']> | undefined;
  private tracked: { dispose(): void | Promise<void> } | undefined;
  private started = false;
  private closed = false;
  private finished = false;
  private intentionalClose = false;
  private termination: Promise<void> = Promise.resolve();
  private exitErrorPromise: Promise<Error | undefined> | undefined;
  private stdoutEnded = false;
  private stderrEnded = false;
  private onCloseFired = false;
  private drainTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly config: McpServerStdioConfig,
    private readonly options: StdioMcpClientOptions,
    private readonly stderr: BoundedTail,
  ) {}

  isIntentionalClose(): boolean {
    return this.intentionalClose;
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
      const env =
        this.options.environmentId === LOCAL_ENVIRONMENT_ID
          ? mergeStdioEnv(this.config.env)
          : (this.config.env ?? {});
      const spawned = await lease.environment.process!.spawn(this.config.command, this.config.args, { cwd, env });
      if (this.closed) {
        await terminate(spawned, 0);
        throw new Error('Environment stdio transport is closed');
      }
      const process = lease.track(spawned, this.options.sessionId);
      this.process = process;
      this.tracked = lease.track(this, this.options.sessionId);
      process.stdin.on('error', (error: Error) => this.onerror?.(error));
      process.stdout.on('data', (chunk: Buffer | string) => this.onData(chunk));
      process.stdout.on('end', () => {
        this.stdoutEnded = true;
        this.finish();
        this.fireOnClose();
      });
      process.stdout.on('error', (error: Error) => this.onerror?.(error));
      process.stderr.on('data', (chunk: Buffer | string) => {
        this.stderr.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      });
      process.stderr.on('end', () => {
        this.stderrEnded = true;
        this.fireOnClose();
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
    if (!this.finished) this.intentionalClose = true;
    this.closed = true;
    this.clearDrainTimer();
    const process = this.process;
    this.process = undefined;
    if (process !== undefined) {
      try {
        process.stdin.end();
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
      this.termination = terminate(process, STDIO_EOF_GRACE_MS);
      await this.termination;
    }
    this.readBuffer.clear();
    const tracked = this.tracked;
    this.tracked = undefined;
    void tracked?.dispose();
    const lease = this.lease;
    this.lease = undefined;
    lease?.dispose();
    if (!this.onCloseFired) {
      this.onCloseFired = true;
      this.onclose?.();
    }
  }

  private onData(chunk: Buffer | string): void {
    this.readBuffer.append(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    while (true) {
      try {
        const line = this.readBuffer.readLine();
        if (line === null) return;
        this.onmessage?.(deserializeMessage(line));
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private finish(): void {
    if (this.closed || this.finished) return;
    this.finished = true;
    const process = this.process;
    this.process = undefined;
    if (process !== undefined) {
      void process.dispose();
      this.termination = terminate(process, STDIO_SELF_EXIT_GRACE_MS);
    }
    this.readBuffer.clear();
    const lease = this.lease;
    this.lease = undefined;
    void this.termination.then(() => lease?.dispose());
    const tracked = this.tracked;
    this.tracked = undefined;
    void tracked?.dispose();
    this.fireOnClose();
  }

  private fireOnClose(): void {
    if (this.onCloseFired || this.closed || !this.finished) return;
    this.clearDrainTimer();
    if (this.stdoutEnded && this.stderrEnded) {
      this.onCloseFired = true;
      this.onclose?.();
      return;
    }
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined;
      if (this.onCloseFired || this.closed) return;
      this.onCloseFired = true;
      this.onclose?.();
    }, STDIO_DRAIN_GRACE_MS);
    this.drainTimer.unref();
  }

  private clearDrainTimer(): void {
    if (this.drainTimer === undefined) return;
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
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
  if (graceTimer !== undefined) clearTimeout(graceTimer);
  if (!exited) return false;
  while (process.isProcessGroupAlive?.() === true) {
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, PROCESS_GROUP_POLL_MS).unref?.();
    });
  }
  return true;
}

export class StdioFrameBuffer {
  private parts: Buffer[] = [];
  private scannedParts = 0;

  append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.parts.push(chunk);
  }

  readLine(): string | null {
    for (let index = this.scannedParts; index < this.parts.length; index += 1) {
      const part = this.parts[index];
      if (part === undefined) continue;
      const end = part.indexOf('\n');
      if (end === -1) continue;
      const line = this.take(index, end, part);
      return line.at(-1) === '\r' ? line.slice(0, -1) : line;
    }
    this.scannedParts = this.parts.length;
    return null;
  }

  clear(): void {
    this.parts = [];
    this.scannedParts = 0;
  }

  private take(index: number, end: number, current: Buffer): string {
    const parts = this.parts;
    const line = parts.slice(0, index);
    line.push(current.subarray(0, end));
    const rest = current.subarray(end + 1);
    const tail = parts.slice(index + 1);
    this.parts = rest.length === 0 ? tail : [rest, ...tail];
    this.scannedParts = 0;
    return Buffer.concat(line).toString('utf8');
  }
}

export class BoundedTail {
  private buffer = '';
  constructor(private readonly capacity: number) {}

  push(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) <= this.capacity) return;
    let start = 0;
    let bytes = Buffer.byteLength(this.buffer);
    while (bytes > this.capacity && start < this.buffer.length) {
      const code = this.buffer.codePointAt(start);
      const size =
        code === undefined ? 1 : code > 0xffff ? 4 : code >= 0x800 ? 3 : code >= 0x80 ? 2 : 1;
      bytes -= size;
      start += code !== undefined && code > 0xffff ? 2 : 1;
    }
    const code = this.buffer.codePointAt(start);
    if (code !== undefined && code >= 0xdc00 && code <= 0xdfff && start > 0) start -= 1;
    this.buffer = this.buffer.slice(start);
  }

  snapshot(): string {
    return this.buffer;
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
