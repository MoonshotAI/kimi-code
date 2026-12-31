import { fork, spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { NodeReplBrowserChannel } from '../../shared/node-repl-browser';

export const NODE_REPL_DEFAULT_TIMEOUT_S = 30;
export const NODE_REPL_MAX_TIMEOUT_S = 600;
const STREAM_LIMIT = 20_000;

export type NodeReplOutcome = 'ok' | 'error' | 'timeout' | 'exited' | 'cancelled';

export interface NodeReplRunResult {
  readonly outcome: NodeReplOutcome;
  readonly value?: string;
  readonly error?: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly timeoutMs?: number;
  readonly exit?: string;
  readonly stateLost?: string;
}

export interface NodeReplRunOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface NodeReplProcessOptions {
  readonly cwd: () => string;
  readonly env?: () => NodeJS.ProcessEnv;
  readonly workerPath?: string;
  readonly execPath?: string;
  readonly browser?: (post: (message: Record<string, unknown>) => void) => NodeReplBrowserChannel;
}

class OutputBuffer {
  private text = '';
  private dropped = 0;

  push(chunk: string): void {
    const room = STREAM_LIMIT - this.text.length;
    if (room > 0) this.text += chunk.slice(0, room);
    this.dropped += Math.max(0, chunk.length - Math.max(room, 0));
  }

  drop(count: unknown): void {
    if (typeof count === 'number' && count > 0) this.dropped += count;
  }

  take(): string {
    const text = this.dropped > 0 ? `${this.text}\n… [${this.dropped} more characters truncated]` : this.text;
    this.text = '';
    this.dropped = 0;
    return text;
  }
}

interface ActiveRun {
  readonly id: number;
  readonly finish: (result: Pick<NodeReplRunResult, 'outcome' | 'value' | 'error' | 'timeoutMs' | 'exit'>) => void;
}

function defaultWorkerPath(): string {
  return fileURLToPath(new URL('./node-repl-worker.cjs', import.meta.url));
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal !== null) return `signal ${signal}`;
  return `code ${code ?? 'unknown'}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export class NodeReplProcess {
  private child: ChildProcess | undefined;
  private browser: NodeReplBrowserChannel | undefined;
  private active: ActiveRun | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private lost: string | undefined;
  private disposed = false;
  private readonly stdout = new OutputBuffer();
  private readonly stderr = new OutputBuffer();

  constructor(private readonly options: NodeReplProcessOptions) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  run(code: string, options: NodeReplRunOptions): Promise<NodeReplRunResult> {
    const result = this.tail.then(() => this.runNow(code, options));
    this.tail = result.catch(() => undefined);
    return result;
  }

  reset(): Promise<boolean> {
    const result = this.tail.then(() => {
      const running = this.child !== undefined;
      this.stop();
      this.lost = undefined;
      this.stdout.take();
      this.stderr.take();
      return running;
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private runNow(code: string, options: NodeReplRunOptions): Promise<NodeReplRunResult> {
    if (this.disposed) return Promise.resolve(this.collect({ outcome: 'exited', exit: 'disposed' }));
    if (options.signal?.aborted === true) return Promise.resolve(this.collect({ outcome: 'cancelled' }));
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.child ?? this.start();
      } catch (error) {
        resolve(this.collect({ outcome: 'error', error: `Could not start the Node.js REPL: ${error instanceof Error ? error.message : String(error)}` }));
        return;
      }
      const id = ++this.nextId;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => {
        if (this.active?.id !== id) return;
        this.active.finish({ outcome: 'cancelled' });
        this.stop('the previous call was cancelled');
      };
      this.active = {
        id,
        finish: (result) => {
          if (this.active?.id !== id) return;
          this.active = undefined;
          if (timer !== undefined) clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);
          setImmediate(() => resolve(this.collect(result)));
        },
      };
      timer = setTimeout(() => {
        if (this.active?.id !== id) return;
        this.active.finish({ outcome: 'timeout', timeoutMs: options.timeoutMs });
        this.stop(`the previous call timed out after ${options.timeoutMs / 1000}s`);
      }, options.timeoutMs);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        child.send({ type: 'run', id, code });
      } catch (error) {
        this.active.finish({ outcome: 'error', error: `Could not reach the Node.js REPL: ${error instanceof Error ? error.message : String(error)}` });
        this.stop('the REPL process stopped responding');
      }
    });
  }

  private collect(result: Pick<NodeReplRunResult, 'outcome' | 'value' | 'error' | 'timeoutMs' | 'exit'>): NodeReplRunResult {
    const stateLost = result.outcome === 'ok' || result.outcome === 'error' ? this.takeLost() : undefined;
    return {
      ...result,
      stdout: this.stdout.take(),
      stderr: this.stderr.take(),
      ...(stateLost === undefined ? {} : { stateLost }),
    };
  }

  private takeLost(): string | undefined {
    const lost = this.lost;
    this.lost = undefined;
    return lost;
  }

  private start(): ChildProcess {
    const env = this.options.env?.() ?? process.env;
    const child = fork(this.options.workerPath ?? defaultWorkerPath(), [], {
      cwd: this.options.cwd(),
      env: { ...env, ...(this.options.browser === undefined ? {} : { KIMI_NODE_REPL_BROWSER: '1' }), ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', NO_COLOR: '1', TERM: 'dumb' },
      execPath: this.options.execPath ?? process.execPath,
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'json',
      detached: process.platform !== 'win32',
    });
    this.child = child;
    const browser = this.options.browser?.((message) => {
      if (this.child !== child || !child.connected) return;
      try { child.send(message); } catch { this.browser?.dispose(); }
    });
    this.browser = browser;
    child.once('exit', () => {
      browser?.dispose();
      if (this.browser === browser) this.browser = undefined;
    });
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => this.stdout.push(chunk));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => this.stderr.push(chunk));
    child.on('message', (message: unknown) => this.onMessage(child, message));
    child.on('error', (error) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.active?.finish({ outcome: 'error', error: `The Node.js REPL failed: ${error.message}` });
      killTree(child);
    });
    child.on('exit', (code, signal) => {
      if (process.platform !== 'win32') killGroup(child);
      if (this.child !== child) return;
      this.child = undefined;
      const exit = describeExit(code, signal);
      if (this.active !== undefined) {
        this.active.finish({ outcome: 'exited', exit });
        return;
      }
      this.lost = `the REPL process exited (${exit})`;
    });
    return child;
  }

  private onMessage(child: ChildProcess, message: unknown): void {
    if (this.child !== child || !isRecord(message)) return;
    if (message['type'] === 'browser') {
      this.browser?.handle(message);
      return;
    }
    if (message['type'] === 'output') {
      const text = typeof message['text'] === 'string' ? message['text'] : '';
      (message['stream'] === 'stderr' ? this.stderr : this.stdout).push(text);
      return;
    }
    const active = this.active;
    if (message['type'] !== 'result' || active === undefined || active.id !== message['id']) return;
    if (isRecord(message['dropped'])) {
      this.stdout.drop(message['dropped']['stdout']);
      this.stderr.drop(message['dropped']['stderr']);
    }
    if (message['ok'] === true) {
      active.finish({ outcome: 'ok', value: typeof message['value'] === 'string' ? message['value'] : '' });
    } else {
      active.finish({ outcome: 'error', error: typeof message['error'] === 'string' ? message['error'] : 'Unknown error' });
    }
  }

  private stop(reason?: string): void {
    const child = this.child;
    this.child = undefined;
    this.browser?.dispose();
    this.browser = undefined;
    if (reason !== undefined && child !== undefined) this.lost = reason;
    this.active?.finish({ outcome: 'exited', exit: 'stopped' });
    if (child !== undefined && child.exitCode === null && child.signalCode === null) killTree(child);
  }
}

function killGroup(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}

function killTree(child: ChildProcess): void {
  if (process.platform !== 'win32') {
    if (!killGroup(child)) child.kill('SIGKILL');
    return;
  }
  if (child.pid === undefined) {
    child.kill('SIGKILL');
    return;
  }
  const fallback = (): void => { child.kill('SIGKILL'); };
  spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    .once('error', fallback)
    .once('exit', fallback);
}

export class NodeReplSessions {
  private readonly repls = new Map<string, NodeReplProcess>();

  constructor(private readonly create: (sessionId: string, cwd: () => string) => NodeReplProcess = (_sessionId, cwd) => new NodeReplProcess({ cwd })) {}

  get(sessionId: string, cwd: () => string): NodeReplProcess {
    let repl = this.repls.get(sessionId);
    if (repl === undefined) {
      repl = this.create(sessionId, cwd);
      this.repls.set(sessionId, repl);
    }
    return repl;
  }

  peek(sessionId: string): NodeReplProcess | undefined {
    return this.repls.get(sessionId);
  }

  close(sessionId: string): void {
    this.repls.get(sessionId)?.dispose();
    this.repls.delete(sessionId);
  }

  dispose(): void {
    for (const repl of this.repls.values()) repl.dispose();
    this.repls.clear();
  }
}

function section(label: string, text: string): string {
  return `${label}:\n${text.replace(/\n$/, '')}`;
}

export function formatNodeReplResult(result: NodeReplRunResult): { output: string; isError: boolean } {
  const parts: string[] = [];
  if (result.stateLost !== undefined) {
    parts.push(`Note: started a fresh REPL because ${result.stateLost}; earlier variables and modules are gone.`);
  }
  if (result.stdout.length > 0) parts.push(section('stdout', result.stdout));
  if (result.stderr.length > 0) parts.push(section('stderr', result.stderr));
  switch (result.outcome) {
    case 'ok':
      parts.push(parts.length === 0 ? (result.value ?? '') : section('result', result.value ?? ''));
      return { output: parts.join('\n\n'), isError: false };
    case 'error':
      parts.push(section('error', result.error ?? 'Unknown error'));
      break;
    case 'timeout':
      parts.push(`Timed out after ${(result.timeoutMs ?? 0) / 1000}s. The REPL process was stopped, so all earlier state is gone; the next call starts a fresh REPL.`);
      break;
    case 'cancelled':
      parts.push('Cancelled. The REPL process was stopped, so all earlier state is gone; the next call starts a fresh REPL.');
      break;
    case 'exited':
      parts.push(`The REPL process exited (${result.exit ?? 'unknown'}), so all earlier state is gone; the next call starts a fresh REPL.`);
      break;
  }
  return { output: parts.join('\n\n'), isError: true };
}
