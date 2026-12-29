import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { isPlainRecord } from '#/_base/utils/canonical-args';

function drainNewlineFrames(buffer: string, onLine: (line: string) => void): string {
  let start = 0;
  for (let idx = buffer.indexOf('\n'); idx !== -1; idx = buffer.indexOf('\n', start)) {
    const raw = buffer.slice(start, idx);
    onLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    start = idx + 1;
  }
  return start === 0 ? buffer : buffer.slice(start);
}

export class AcpJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'AcpJsonRpcError';
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export interface AcpInitializeResult {
  readonly protocolVersion?: number;
  readonly agentCapabilities?: {
    readonly loadSession?: boolean;
    readonly sessionCapabilities?: { readonly resume?: unknown };
    readonly promptCapabilities?: { readonly image?: boolean; readonly audio?: boolean; readonly embeddedContext?: boolean };
  };
  readonly agentInfo?: { readonly name?: string; readonly version?: string };
}

export interface AcpSessionNewResult {
  readonly sessionId: string;
  readonly models?: unknown;
}

export type AcpContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string };

export interface AcpPromptResult {
  readonly stopReason?: string;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number; readonly cachedReadTokens?: number; readonly cachedWriteTokens?: number };
}

export interface AcpToolCallLocation { readonly path: string; readonly line?: number }

export type AcpToolCallContent =
  | { readonly type: 'content'; readonly content?: { readonly type?: string; readonly text?: string } }
  | { readonly type: 'diff'; readonly path: string; readonly oldText?: string | null; readonly newText: string }
  | { readonly type: 'terminal'; readonly terminalId: string };

export interface AcpSessionUpdatePayload {
  readonly sessionId: string;
  readonly update: {
    readonly sessionUpdate: string;
    readonly content?: unknown;
    readonly toolCallId?: string;
    readonly title?: string;
    readonly kind?: string;
    readonly status?: string;
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
    readonly locations?: readonly AcpToolCallLocation[];
    [key: string]: unknown;
  };
}

export interface AcpPermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | (string & {});
}

export interface AcpRequestPermissionParams {
  readonly sessionId: string;
  readonly toolCall?: {
    readonly toolCallId?: string;
    readonly title?: string;
    readonly kind?: string;
    readonly rawInput?: unknown;
    readonly content?: readonly AcpToolCallContent[];
    readonly locations?: readonly AcpToolCallLocation[];
  };
  readonly options: readonly AcpPermissionOption[];
}

export interface AcpRequestPermissionResult {
  readonly outcome: { readonly outcome: 'selected'; readonly optionId: string } | { readonly outcome: 'cancelled' };
}

export function matchesScrubEnvPattern(key: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (!trimmed.includes('*')) return key === trimmed;
  const escaped = trimmed.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${escaped}$`).test(key);
}

export function buildScrubbedProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  scrubEnv?: readonly string[],
  overrides?: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const patterns = (scrubEnv ?? []).map((p) => p.trim()).filter(Boolean);
  for (const [key, val] of Object.entries(baseEnv)) {
    if (typeof val === 'string' && !patterns.some((pattern) => matchesScrubEnvPattern(key, pattern))) {
      out[key] = val;
    }
  }
  if (overrides !== undefined) Object.assign(out, overrides);
  return out;
}

const SENSITIVE_BASENAME_RE =
  /^(?:\.env(?:\.(?!example$|sample$|template$).+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx))$/i;

function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasProtectedSegment(relPath: string, forWrite: boolean): boolean {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  return (forWrite && parts.includes('.git')) || SENSITIVE_BASENAME_RE.test(parts.at(-1) ?? '');
}

export async function resolveGuardedAcpWorkspacePath(
  rawPath: string,
  primaryWorkDir: string,
  additionalDirs: readonly string[],
  forWrite: boolean,
): Promise<string> {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new AcpJsonRpcError(-32602, 'Path must be a non-empty string');
  }
  let current = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(primaryWorkDir, rawPath);
  const roots = await Promise.all([primaryWorkDir, ...additionalDirs].map((d) => realpath(d).catch(() => path.resolve(d))));
  const missingTail: string[] = [];
  for (;;) {
    const st = await lstat(current).catch(() => undefined);
    if (st !== undefined) {
      current = st.isSymbolicLink() ? await realpath(current) : await realpath(current).catch(() => current);
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    missingTail.unshift(path.basename(current));
    current = parent;
  }
  const resolved = missingTail.length > 0 ? path.join(current, ...missingTail) : current;
  const matchedRoot = roots.find((root) => isInsideRoot(resolved, root));
  if (matchedRoot === undefined) {
    throw new AcpJsonRpcError(-32602, `Path "${rawPath}" is outside the active session workspace`);
  }
  if (hasProtectedSegment(path.relative(matchedRoot, resolved), forWrite)) {
    throw new AcpJsonRpcError(-32602, `Access to sensitive or protected path "${rawPath}" is denied`);
  }
  return resolved;
}

interface ManagedClientTerminal {
  readonly id: string;
  readonly child: ChildProcess;
  readonly byteLimit: number;
  output: string;
  truncated: boolean;
  exitCode: number | null;
  signal: string | null;
  exited: boolean;
  exitPromise: Promise<{ exitCode: number | null; signal: string | null }>;
}

const DEFAULT_TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024;
const MAX_STDERR_TAIL_CHARS = 4096;

export interface AcpClientCallbacks {
  readonly onSessionUpdate: (payload: AcpSessionUpdatePayload) => void;
  readonly onRequestPermission: (params: AcpRequestPermissionParams) => Promise<AcpRequestPermissionResult>;
  readonly onOutputLine?: (info: { readonly stream: 'stderr' | 'stdout'; readonly line: string }) => void;
  readonly authorizeWorkspaceWrite?: (targetPath: string) => Promise<boolean>;
  readonly authorizeTerminalCommand?: (commandLine: string, cwd: string) => Promise<boolean>;
  readonly getWorkspaceRoots: () => { readonly workDir: string; readonly additionalDirs: readonly string[] };
}

export interface AcpStdioSpawnOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly callbacks: AcpClientCallbacks;
}

interface PendingRpcCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

function tryIgnore(fn: () => void): void {
  try { fn(); } catch {}
}

export class AcpStdioConnection {
  private readonly child: ChildProcess;
  private readonly callbacks: AcpClientCallbacks;
  private readonly pending = new Map<number, PendingRpcCall>();
  private readonly terminals = new Map<string, ManagedClientTerminal>();
  private nextRequestId = 1;
  private stderrTail = '';
  private closed = false;
  private exited = false;
  private closePromise?: Promise<void>;

  constructor(options: AcpStdioSpawnOptions) {
    this.callbacks = options.callbacks;
    this.child = spawn(options.command, [...(options.args ?? [])], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.attachStreams();
  }

  get isAlive(): boolean {
    return !this.closed && !this.exited && this.child.exitCode === null && this.child.signalCode === null;
  }

  terminalOutputSnapshot(terminalId: string): string | undefined {
    return this.terminals.get(terminalId)?.output;
  }

  notify(method: string, params?: unknown): void {
    if (this.isAlive) this.writeFrame({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  request<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
    if (!this.isAlive) {
      return Promise.reject(new Error(this.closedErrorMessage(`ACP process is not running (${method})`)));
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('ACP request aborted'));
    }
    const id = this.nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
      const onAbort = (): void => {
        if (!this.pending.delete(id)) return;
        cleanup();
        reject(signal?.reason instanceof Error ? signal.reason : new Error(`ACP request "${method}" aborted`));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve: (val) => resolve(val as T), reject, cleanup });
      try {
        this.writeFrame({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.closed = true;
    this.rejectAllPending('ACP connection closed');
    this.closeAllTerminals();
    this.closePromise = new Promise<void>((resolve) => {
      if (this.exited || this.child.exitCode !== null || this.child.signalCode !== null) {
        resolve();
        return;
      }
      const finish = (): void => {
        clearTimeout(killTimer);
        resolve();
      };
      this.child.once('close', finish);
      this.child.once('exit', finish);
      tryIgnore(() => this.child.stdin?.end());
      tryIgnore(() => this.child.kill('SIGTERM'));
      const killTimer = setTimeout(() => {
        if (!this.exited && this.child.exitCode === null) tryIgnore(() => this.child.kill('SIGKILL'));
        resolve();
      }, 800);
      killTimer.unref?.();
    });
    return this.closePromise;
  }

  private writeFrame(payload: Record<string, unknown>): void {
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new Error(this.closedErrorMessage('ACP child stdin is not writable'));
    }
    try {
      stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
        if (err) this.rejectAllPending(this.closedErrorMessage(`ACP child stdin write failed: ${err.message}`));
      });
    } catch (err) {
      throw new Error(
        this.closedErrorMessage(`ACP child stdin write failed: ${err instanceof Error ? err.message : String(err)}`),
        { cause: err },
      );
    }
  }

  private attachStreams(): void {
    this.child.stdin?.on('error', () => {});
    if (this.child.stderr) {
      const errDecoder = new StringDecoder('utf8');
      let errBuf = '';
      const emitErr = (l: string): void => {
        const t = l.trim();
        if (t) tryIgnore(() => this.callbacks.onOutputLine?.({ stream: 'stderr', line: t }));
      };
      this.child.stderr.on('data', (c: Buffer | string) => {
        const text = typeof c === 'string' ? c : errDecoder.write(c);
        this.stderrTail = (this.stderrTail + text).slice(-MAX_STDERR_TAIL_CHARS);
        const parts = (errBuf + text).split(/\r?\n|\r/);
        errBuf = parts.pop() ?? '';
        for (const p of parts) emitErr(p);
      });
      this.child.stderr.on('end', () => {
        const rest = errBuf + errDecoder.end();
        errBuf = '';
        if (rest) emitErr(rest);
      });
    }
    if (this.child.stdout) {
      const decoder = new StringDecoder('utf8');
      let buffer = '';
      const onLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed: unknown;
        try { parsed = JSON.parse(trimmed); } catch {
          tryIgnore(() => this.callbacks.onOutputLine?.({ stream: 'stdout', line: trimmed }));
          return;
        }
        tryIgnore(() => this.handleIncomingFrame(parsed));
      };
      this.child.stdout.on('data', (c: Buffer | string) => {
        buffer = drainNewlineFrames(buffer + (typeof c === 'string' ? c : decoder.write(c)), onLine);
      });
      this.child.stdout.on('end', () => {
        buffer = drainNewlineFrames(buffer + decoder.end(), onLine);
        const trailing = (buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer).trim();
        buffer = '';
        if (trailing) onLine(trailing);
      });
    }
    this.child.on('error', (err) => {
      this.exited = true;
      this.rejectAllPending(this.closedErrorMessage(`ACP child process failed to start: ${err.message}`));
    });
    this.child.on('close', (code, sig) => {
      this.exited = true;
      const detail = sig !== null ? `signal ${sig}` : `exit code ${code ?? 'unknown'}`;
      this.rejectAllPending(this.closedErrorMessage(`ACP child process terminated unexpectedly (${detail})`));
      this.closeAllTerminals();
    });
  }

  private closedErrorMessage(prefix: string): string {
    const tail = this.stderrTail.trim();
    return tail ? `${prefix}: ${tail}` : prefix;
  }

  private rejectAllPending(message: string): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.cleanup();
      entry.reject(new Error(message));
    }
  }

  private handleIncomingFrame(frame: unknown): void {
    if (!isPlainRecord(frame)) return;
    const hasId = Object.hasOwn(frame, 'id') && frame['id'] !== undefined && frame['id'] !== null;
    const method = typeof frame['method'] === 'string' ? frame['method'] : undefined;
    if (method !== undefined && !hasId) {
      const params = frame['params'];
      if (method === 'session/update' && isPlainRecord(params) && isPlainRecord(params['update'])) {
        this.callbacks.onSessionUpdate({
          sessionId: typeof params['sessionId'] === 'string' ? params['sessionId'] : '',
          update: params['update'] as AcpSessionUpdatePayload['update'],
        });
      }
      return;
    }
    if (method !== undefined && hasId) {
      void this.handleClientRequest(frame['id'] as string | number, method, frame['params']);
      return;
    }
    if (hasId && typeof frame['id'] === 'number') {
      const pending = this.pending.get(frame['id']);
      if (pending === undefined) return;
      this.pending.delete(frame['id']);
      pending.cleanup();
      if (isPlainRecord(frame['error'])) {
        const err = frame['error'];
        pending.reject(
          new AcpJsonRpcError(
            typeof err['code'] === 'number' ? err['code'] : -32603,
            typeof err['message'] === 'string' ? err['message'] : 'ACP JSON-RPC error',
            err['data'],
          ),
        );
        return;
      }
      pending.resolve(frame['result']);
    }
  }

  private async handleClientRequest(id: string | number, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.dispatchClientRequest(method, params);
      if (this.isAlive) this.writeFrame({ jsonrpc: '2.0', id, result: result ?? {} });
    } catch (error) {
      if (!this.isAlive) return;
      this.writeFrame({
        jsonrpc: '2.0',
        id,
        error: {
          code: error instanceof AcpJsonRpcError ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
          ...(error instanceof AcpJsonRpcError && error.data !== undefined ? { data: error.data } : {}),
        },
      });
    }
  }

  private requireTerminal(record: Record<string, unknown>): ManagedClientTerminal {
    const terminalId = typeof record['terminalId'] === 'string' ? record['terminalId'] : '';
    const term = this.terminals.get(terminalId);
    if (term === undefined) throw new AcpJsonRpcError(-32602, `Unknown terminalId "${terminalId}"`);
    return term;
  }

  private async dispatchClientRequest(method: string, params: unknown): Promise<unknown> {
    const record = isPlainRecord(params) ? params : {};
    const { workDir, additionalDirs } = this.callbacks.getWorkspaceRoots();
    const rawPath = typeof record['path'] === 'string' ? record['path'] : '';

    switch (method) {
      case 'session/request_permission':
        return this.callbacks.onRequestPermission({
          sessionId: typeof record['sessionId'] === 'string' ? record['sessionId'] : '',
          ...(isPlainRecord(record['toolCall'])
            ? { toolCall: record['toolCall'] as AcpRequestPermissionParams['toolCall'] }
            : {}),
          options: Array.isArray(record['options'])
            ? (record['options'].filter(isPlainRecord) as unknown as AcpPermissionOption[])
            : [],
        });

      case 'fs/read_text_file': {
        const target = await resolveGuardedAcpWorkspacePath(rawPath, workDir, additionalDirs, false);
        const rawText = await readFile(target, 'utf8').catch((err: unknown) => {
          if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            throw new AcpJsonRpcError(-32002, `File not found: ${rawPath}`);
          }
          throw err;
        });
        const start = typeof record['line'] === 'number' && Number.isInteger(record['line']) && record['line'] > 1 ? record['line'] : undefined;
        const limit = typeof record['limit'] === 'number' && Number.isInteger(record['limit']) && record['limit'] > 0 ? record['limit'] : undefined;
        if (start === undefined && limit === undefined) return { content: rawText };
        const from = (start ?? 1) - 1;
        const lines = rawText.split('\n');
        return { content: (limit === undefined ? lines.slice(from) : lines.slice(from + 0, from + limit)).join('\n') };
      }

      case 'fs/write_text_file': {
        const target = await resolveGuardedAcpWorkspacePath(rawPath, workDir, additionalDirs, true);
        if (this.callbacks.authorizeWorkspaceWrite && !(await this.callbacks.authorizeWorkspaceWrite(target))) {
          throw new AcpJsonRpcError(-32000, `User denied writing to "${rawPath}"`);
        }
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, typeof record['content'] === 'string' ? record['content'] : '', 'utf8');
        return {};
      }

      case 'terminal/create': {
        const command = typeof record['command'] === 'string' ? record['command'].trim() : '';
        if (!command) throw new AcpJsonRpcError(-32602, 'terminal/create requires a non-empty command');
        const args = Array.isArray(record['args']) ? record['args'].filter((a): a is string => typeof a === 'string') : [];
        const requestedCwd =
          typeof record['cwd'] === 'string' && record['cwd'].trim()
            ? await resolveGuardedAcpWorkspacePath(record['cwd'], workDir, additionalDirs, false)
            : workDir;
        const commandLine = args.length > 0 ? `${command} ${args.join(' ')}` : command;
        if (this.callbacks.authorizeTerminalCommand && !(await this.callbacks.authorizeTerminalCommand(commandLine, requestedCwd))) {
          throw new AcpJsonRpcError(-32000, `User denied terminal command "${commandLine}"`);
        }
        const extraEnv: Record<string, string> = {};
        for (const pair of Array.isArray(record['env']) ? record['env'] : []) {
          if (isPlainRecord(pair) && typeof pair['name'] === 'string' && typeof pair['value'] === 'string') {
            extraEnv[pair['name']] = pair['value'];
          }
        }
        const rawLimit = record['outputByteLimit'];
        const byteLimit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_TERMINAL_OUTPUT_LIMIT;
        const terminalId = `acp_term_${randomUUID()}`;
        const termChild = spawn(command, args, { cwd: requestedCwd, env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
        const entry: ManagedClientTerminal = {
          id: terminalId, child: termChild, output: '', truncated: false, byteLimit,
          exitCode: null, signal: null, exited: false, exitPromise: Promise.resolve({ exitCode: null, signal: null }),
        };
        const append = (text: string): void => {
          const combined = entry.output + text;
          if (Buffer.byteLength(combined, 'utf8') <= entry.byteLimit) { entry.output = combined; return; }
          entry.truncated = true;
          const buf = Buffer.from(combined, 'utf8');
          entry.output = buf.subarray(buf.byteLength - entry.byteLimit).toString('utf8');
        };
        for (const stream of [termChild.stdout, termChild.stderr]) {
          const dec = new StringDecoder('utf8');
          stream?.on('data', (c: Buffer | string) => append(typeof c === 'string' ? c : dec.write(c)));
        }
        entry.exitPromise = new Promise((resolve) => {
          const onDone = (code: number | null, sig: NodeJS.Signals | null): void => {
            if (entry.exited) return;
            Object.assign(entry, { exited: true, exitCode: code, signal: sig });
            resolve({ exitCode: code, signal: sig });
          };
          termChild.once('close', onDone);
          termChild.once('error', () => onDone(1, null));
        });
        this.terminals.set(terminalId, entry);
        return { terminalId };
      }

      case 'terminal/output': {
        const term = this.requireTerminal(record);
        return {
          output: term.output,
          truncated: term.truncated,
          ...(term.exited ? { exitStatus: { exitCode: term.exitCode, signal: term.signal } } : {}),
        };
      }

      case 'terminal/wait_for_exit':
        return this.requireTerminal(record).exitPromise;

      case 'terminal/kill':
      case 'terminal/release': {
        const terminalId = typeof record['terminalId'] === 'string' ? record['terminalId'] : '';
        const term = this.terminals.get(terminalId);
        if (term !== undefined) {
          if (method === 'terminal/release') this.terminals.delete(terminalId);
          if (!term.exited) tryIgnore(() => term.child.kill('SIGTERM'));
        }
        return {};
      }

      default:
        throw new AcpJsonRpcError(-32601, `Method not found: ${method}`);
    }
  }

  private closeAllTerminals(): void {
    for (const [id, term] of this.terminals) {
      this.terminals.delete(id);
      if (!term.exited) tryIgnore(() => term.child.kill('SIGTERM'));
    }
  }
}
