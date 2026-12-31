import { spawn } from 'node:child_process';

import { errorStatusCode } from '@moonshot-ai/core/llm/protocol/errors';
import type { LlmCredentialProvider } from '@moonshot-ai/core/llm/request';

export const API_KEY_COMMAND_TIMEOUT_MS = 15_000;
export const API_KEY_COMMAND_MAX_STDOUT_BYTES = 65_536;
export const API_KEY_COMMAND_EXPIRY_SKEW_MS = 30_000;

const STDERR_DRAIN_BYTES = 4_096;
const UNIX_MS_THRESHOLD = 1e11;

export type ApiKeyCommand = string | string[];

export class ApiKeyCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiKeyCommandError';
  }
}

export function normalizeApiKeyCommand(value: unknown): ApiKeyCommand | undefined {
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : undefined;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    if (!value.every((part): part is string => typeof part === 'string')) return undefined;
    return value;
  }
  return undefined;
}

function cacheKey(command: ApiKeyCommand): string {
  return JSON.stringify(command);
}

export interface ApiKeyCommandCredential {
  readonly apiKey: string;
  readonly expiresAtMs?: number;
}

export interface ApiKeyCommandRunResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stdoutOverflow: boolean;
  readonly wroteStderr: boolean;
}

export interface ApiKeyCommandRunOptions {
  readonly timeoutMs: number;
}

export type ApiKeyCommandRunner = (
  command: ApiKeyCommand,
  options: ApiKeyCommandRunOptions,
) => Promise<ApiKeyCommandRunResult>;

export interface ApiKeyCommandStoreOptions {
  readonly runner?: ApiKeyCommandRunner;
  readonly now?: () => number;
  readonly expirySkewMs?: number;
}

export interface ApiKeyCommandCallOptions {
  readonly providerName?: string;
  readonly timeoutMs?: number;
}

export interface ApiKeyCommandStore {
  resolve(command: ApiKeyCommand, options?: ApiKeyCommandCallOptions): Promise<ApiKeyCommandCredential>;
  refresh(command: ApiKeyCommand, options?: ApiKeyCommandCallOptions): Promise<ApiKeyCommandCredential>;
  clear(): void;
}

function spawnTarget(command: ApiKeyCommand): {
  readonly file: string;
  readonly args: readonly string[];
  readonly viaShell: boolean;
} {
  if (typeof command !== 'string') {
    const [file, ...args] = command;
    if (file === undefined || file.trim().length === 0) {
      throw new ApiKeyCommandError('api_key_command array must start with a non-empty executable.');
    }
    return { file, args, viaShell: false };
  }
  const isWin = process.platform === 'win32';
  return {
    file: isWin ? (process.env['ComSpec'] ?? 'cmd.exe') : 'sh',
    args: isWin ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command],
    viaShell: isWin,
  };
}

export function runApiKeyCommand(
  command: ApiKeyCommand,
  options: ApiKeyCommandRunOptions,
): Promise<ApiKeyCommandRunResult> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const target = spawnTarget(command);
    const child = spawn(target.file, [...target.args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWin,
      windowsHide: true,
      windowsVerbatimArguments: isWin && target.viaShell,
    });

    const killTree = (): void => {
      if (child.pid === undefined) return;
      if (isWin) {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {}
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutOverflow = false;
    let timedOut = false;
    let wroteStderr = false;
    let stderrDrained = 0;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutOverflow) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > API_KEY_COMMAND_MAX_STDOUT_BYTES) {
        stdoutOverflow = true;
        stdoutChunks.length = 0;
        killTree();
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrDrained >= STDERR_DRAIN_BYTES) return;
      stderrDrained += chunk.byteLength;
      if (chunk.byteLength > 0) wroteStderr = true;
    });
    child.once('error', (error) => {
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        exitCode: code,
        signal,
        timedOut,
        stdout: stdoutOverflow ? '' : Buffer.concat(stdoutChunks).toString('utf8'),
        stdoutOverflow,
        wroteStderr,
      });
    });
  });
}

export function parseApiKeyCommandOutput(
  stdout: string,
  context: { readonly label: string; readonly nowMs: number },
): ApiKeyCommandCredential {
  const text = stdout.replace(/[\r\n]+$/, '');
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} produced no output (expected an API key or a JSON object with "api_key").`,
    );
  }
  if (trimmed.startsWith('{')) return parseJsonCredential(trimmed, context);
  if (text.includes('\n') || text.includes('\r')) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} printed multiple lines (expected a single-line API key or a JSON object with "api_key").`,
    );
  }
  if (trimmed.includes('\0')) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} printed a key containing invalid characters.`,
    );
  }
  return { apiKey: trimmed };
}

function parseJsonCredential(
  json: string,
  context: { readonly label: string; readonly nowMs: number },
): ApiKeyCommandCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} printed malformed JSON (stdout content is omitted).`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} must print a JSON object with "api_key".`,
    );
  }
  const record = parsed as Record<string, unknown>;
  const apiKey = typeof record['api_key'] === 'string' ? record['api_key'].trim() : '';
  if (apiKey.length === 0 || apiKey.includes('\n') || apiKey.includes('\r') || apiKey.includes('\0')) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} printed JSON without a valid "api_key" string.`,
    );
  }
  const rawExpiry = record['expires_at'];
  if (rawExpiry === undefined || rawExpiry === null) {
    return { apiKey };
  }
  const expiresAtMs = parseExpiryMs(rawExpiry);
  if (expiresAtMs === undefined) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} printed an invalid "expires_at" (expected an ISO 8601 timestamp or a Unix timestamp).`,
    );
  }
  if (expiresAtMs <= context.nowMs) {
    throw new ApiKeyCommandError(
      `api_key_command for ${context.label} returned an already-expired credential.`,
    );
  }
  return { apiKey, expiresAtMs };
}

function parseExpiryMs(value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return value < UNIX_MS_THRESHOLD ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value.trim());
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function labelOf(providerName: string | undefined): string {
  return providerName === undefined ? 'the configured provider' : `provider "${providerName}"`;
}

function stderrNote(wroteStderr: boolean): string {
  return wroteStderr
    ? ' Its stderr output is omitted from this error to avoid leaking credentials; run the command manually to diagnose.'
    : '';
}

export function createApiKeyCommandStore(
  storeOptions: ApiKeyCommandStoreOptions = {},
): ApiKeyCommandStore {
  const runner = storeOptions.runner ?? runApiKeyCommand;
  const now = storeOptions.now ?? Date.now;
  const expirySkewMs = storeOptions.expirySkewMs ?? API_KEY_COMMAND_EXPIRY_SKEW_MS;
  const cached = new Map<string, ApiKeyCommandCredential>();
  const generation = new Map<string, number>();
  const inFlight = new Map<
    string,
    { readonly generation: number; readonly promise: Promise<ApiKeyCommandCredential> }
  >();

  function currentGeneration(key: string): number {
    return generation.get(key) ?? 0;
  }

  function isReusable(credential: ApiKeyCommandCredential, nowMs: number): boolean {
    return credential.expiresAtMs === undefined || nowMs < credential.expiresAtMs - expirySkewMs;
  }

  function run(
    command: ApiKeyCommand,
    options: ApiKeyCommandCallOptions | undefined,
  ): Promise<ApiKeyCommandCredential> {
    const key = cacheKey(command);
    const gen = currentGeneration(key);
    const active = inFlight.get(key);
    if (active !== undefined && active.generation === gen) return active.promise;
    const label = labelOf(options?.providerName);
    const timeoutMs = options?.timeoutMs ?? API_KEY_COMMAND_TIMEOUT_MS;
    const promise = (async (): Promise<ApiKeyCommandCredential> => {
      let result: ApiKeyCommandRunResult;
      try {
        result = await runner(command, { timeoutMs });
      } catch (error) {
        if (error instanceof ApiKeyCommandError) throw error;
        throw new ApiKeyCommandError(
          `api_key_command for ${label} could not be started (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
      if (result.timedOut) {
        throw new ApiKeyCommandError(
          `api_key_command for ${label} timed out after ${String(timeoutMs)}ms and was terminated.${stderrNote(result.wroteStderr)}`,
        );
      }
      if (result.stdoutOverflow) {
        throw new ApiKeyCommandError(
          `api_key_command for ${label} printed more than ${String(API_KEY_COMMAND_MAX_STDOUT_BYTES)} bytes and was terminated.`,
        );
      }
      if (result.exitCode !== 0) {
        const reason =
          result.exitCode === null
            ? `was terminated by ${result.signal ?? 'an unknown signal'}`
            : `exited with code ${String(result.exitCode)}`;
        throw new ApiKeyCommandError(
          `api_key_command for ${label} ${reason}.${stderrNote(result.wroteStderr)}`,
        );
      }
      const nowMs = now();
      const credential = parseApiKeyCommandOutput(result.stdout, { label, nowMs });
      if (currentGeneration(key) === gen && isReusable(credential, nowMs)) {
        cached.set(key, credential);
      }
      return credential;
    })().finally(() => {
      const active = inFlight.get(key);
      if (active?.promise === promise) inFlight.delete(key);
    });
    inFlight.set(key, { generation: gen, promise });
    return promise;
  }

  return {
    async resolve(command, options) {
      const key = cacheKey(command);
      const hit = cached.get(key);
      if (hit !== undefined && isReusable(hit, now())) return hit;
      return run(command, options);
    },
    async refresh(command, options) {
      const key = cacheKey(command);
      cached.delete(key);
      generation.set(key, currentGeneration(key) + 1);
      return run(command, options);
    },
    clear() {
      cached.clear();
      generation.clear();
    },
  };
}

const defaultStore = createApiKeyCommandStore();

export function defaultApiKeyCommandStore(): ApiKeyCommandStore {
  return defaultStore;
}

export function canRecoverWithApiKeyCommand(error: unknown): boolean {
  const kind = typeof error === 'object' && error !== null && 'kind' in error ? error.kind : undefined;
  if (kind === 'rate_limit' || kind === 'context_overflow') return false;
  return errorStatusCode(error) === 401;
}

export function createApiKeyCommandCredentialProvider(
  command: ApiKeyCommand,
  options: {
    readonly providerName: string;
    readonly store?: ApiKeyCommandStore;
    readonly timeoutMs?: number;
  },
): LlmCredentialProvider {
  const store = options.store ?? defaultStore;
  const callOptions = { providerName: options.providerName, timeoutMs: options.timeoutMs };
  let refreshed: Promise<ApiKeyCommandCredential> | undefined;
  return {
    resolve: async () => {
      const pending = refreshed;
      refreshed = undefined;
      const credential =
        pending === undefined ? await store.resolve(command, callOptions) : await pending;
      return { apiKey: credential.apiKey };
    },
    canRecover: canRecoverWithApiKeyCommand,
    invalidate: () => {
      refreshed ??= store.refresh(command, callOptions);
      refreshed.catch(() => {});
    },
  };
}
