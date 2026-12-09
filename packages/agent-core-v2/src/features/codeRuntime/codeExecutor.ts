import type { IHostTimers } from '#/os/interface/hostTimers';

import type {
  CodeRunOutcome,
  CodeToolCallRequest,
  CodeToolCallResult,
} from './codeRuntime';
import { CODE_SHIM_SOURCE, CODE_SHIM_SUBCOMMAND } from './codeShimSource';
import { MEMORY_CAP_BYTES, MemoryCapUnavailableError, createMemoryGuard, type MemoryGuard } from './memoryGuard';

const SYSTEM_HOST_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_CHARS = 100_000;
const DEFAULT_MAX_TOOL_CALLS = 50;
const MAX_TOOL_CALL_PAYLOAD_CHARS = 256 * 1024;
const STDERR_CAPTURE_CHARS = 4_096;
const RAW_OUTPUT_CEILING_CHARS = DEFAULT_MAX_OUTPUT_CHARS * 4;
const IS_WINDOWS = process.platform === 'win32';

export interface CodeRunOptions {
  readonly timeoutMs?: number;
  readonly maxOutputChars?: number;
  readonly maxToolCalls?: number;
  readonly signal?: AbortSignal;
  readonly timers?: IHostTimers;
  readonly onToolCall?: (request: CodeToolCallRequest) => Promise<CodeToolCallResult>;
}

interface ShimError {
  readonly kind: string;
  readonly message: string;
}

export interface CodeExitRoute {
  readonly memoryLimitExceeded: boolean;
  readonly outputLimitHit: boolean;
  readonly exitCode: number;
  readonly stderr: string;
}

export type CodeExitKind = 'memory-limit' | 'output-limit' | 'worker-exit';

export function classifyCodeExit(route: CodeExitRoute): { kind: CodeExitKind; message: string } {
  if (route.outputLimitHit) {
    return { kind: 'output-limit', message: 'program output exceeded the size limit' };
  }
  if (route.memoryLimitExceeded) {
    return { kind: 'memory-limit', message: 'program exceeded the memory budget and was terminated' };
  }
  const stderrNote = route.stderr.trim().length > 0 ? `: ${route.stderr.trim().slice(-500)}` : '';
  return {
    kind: 'worker-exit',
    message: `code subprocess exited with code ${String(route.exitCode)} without reporting a result${stderrNote}`,
  };
}

function shimSpawnCommand(): readonly string[] {
  const assets = (globalThis as { __KIMI_BUN_ASSETS__?: Record<string, unknown> })
    .__KIMI_BUN_ASSETS__;
  if (assets !== undefined && Object.keys(assets).length > 0) {
    return [process.execPath, CODE_SHIM_SUBCOMMAND];
  }
  return [process.execPath, '-e', `${CODE_SHIM_SOURCE}(require, process)`];
}

function normalizeShimError(error: unknown): ShimError {
  if (typeof error === 'object' && error !== null) {
    const kind = (error as { kind?: unknown }).kind;
    const message = (error as { message?: unknown }).message;
    if (typeof kind === 'string' && typeof message === 'string') {
      return { kind, message };
    }
  }
  return { kind: 'worker-error', message: 'code subprocess reported a malformed error' };
}

async function captureStderr(
  stream: ReadableStream<Uint8Array>,
  sink: { text: string },
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (sink.text.length < STDERR_CAPTURE_CHARS) {
        sink.text += decoder.decode(value, { stream: true });
        if (sink.text.length > STDERR_CAPTURE_CHARS) {
          sink.text = sink.text.slice(0, STDERR_CAPTURE_CHARS);
        }
      }
    }
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
}

export async function runCodeInSubprocess(
  code: string,
  options: CodeRunOptions = {},
): Promise<CodeRunOutcome> {
  const timeoutMs = Math.min(
    Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000),
    MAX_TIMEOUT_MS,
  );
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const hostTimers = options.timers ?? SYSTEM_HOST_TIMERS;

  let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn({
      cmd: [...shimSpawnCommand()],
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      ...(IS_WINDOWS ? {} : { detached: true }),
    });
  } catch (error) {
    return {
      logs: [],
      error: {
        kind: 'worker-error',
        message: `failed to spawn code subprocess: ${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }

  const killChild = (): void => {
    if (!IS_WINDOWS && proc.pid > 0) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
        return;
      } catch (groupError) {
        if ((groupError as NodeJS.ErrnoException).code === 'ESRCH') return;
      }
    }
    try {
      proc.kill();
    } catch (killError) {
      void killError;
    }
  };

  let guard: MemoryGuard | undefined;
  try {
    guard = createMemoryGuard(proc.pid, MEMORY_CAP_BYTES, killChild);
  } catch (error) {
    if (proc.exitCode === null) {
      const exited = await Promise.race([
        proc.exited.then(() => true),
        new Promise<false>((resolveRace) => {
          setTimeout(() => resolveRace(false), 500);
        }),
      ]);
      if (!exited) {
        killChild();
        await proc.exited.catch(() => 0);
        const reason =
          error instanceof MemoryCapUnavailableError
            ? error.message
            : `memory cap setup failed: ${error instanceof Error ? error.message : String(error)}`;
        return {
          logs: [],
          error: {
            kind: 'sandbox-unavailable',
            message: `refusing to run without memory enforcement: ${reason}`,
          },
        };
      }
    }
    guard = undefined;
  }

  return new Promise<CodeRunOutcome>((resolve) => {
    const logs: string[] = [];
    const stderrSink = { text: '' };
    let settled = false;
    let rawChars = 0;
    let rawLimitHit = false;
    let toolCallCount = 0;
    const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    const rpcController = new AbortController();
    let stdinQueue: Promise<unknown> = Promise.resolve();
    const timer = hostTimers.setTimeout(() => {
      settle({
        logs: [...logs],
        error: { kind: 'timeout', message: `program did not finish within ${timeoutMs}ms` },
      });
    }, timeoutMs);

    const writeStdinLine = (payload: unknown): Promise<unknown> => {
      const serialized = `${JSON.stringify(payload)}\n`;
      stdinQueue = stdinQueue.then(
        () => (settled ? 0 : Promise.resolve(proc.stdin.write(serialized))),
        () => 0,
      );
      return stdinQueue;
    };

    const cleanup = (): void => {
      hostTimers.clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      rpcController.abort();
      try {
        void Promise.resolve(proc.stdin.end()).catch(() => 0);
      } catch (endError) {
        void endError;
      }
      guard?.dispose();
      killChild();
    };

    const settle = (outcome: CodeRunOutcome): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = (): void => {
      settle({
        logs: [...logs],
        error: { kind: 'cancelled', message: 'code run cancelled' },
      });
    };

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let message: unknown;
      try {
        message = JSON.parse(trimmed);
      } catch {
        logs.push(trimmed);
        return;
      }
      if (typeof message !== 'object' || message === null) {
        logs.push(trimmed);
        return;
      }
      const type = (message as { type?: unknown }).type;
      if (type === 'log') {
        const text = (message as { text?: unknown }).text;
        if (typeof text === 'string') logs.push(text);
        return;
      }
      if (type === 'tool-call') {
        const id = (message as { id?: unknown }).id;
        const name = (message as { name?: unknown }).name;
        const args = (message as { args?: unknown }).args;
        if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string' || name.length === 0) {
          return;
        }
        const reply = (outcome: CodeToolCallResult): void => {
          if (settled) return;
          void writeStdinLine({ type: 'tool-result', id, ...outcome });
        };
        if (options.onToolCall === undefined) {
          reply({ ok: false, error: 'tool bridge is not enabled' });
          return;
        }
        if (name === 'run_code') {
          reply({ ok: false, error: 'recursive run_code calls are not allowed' });
          return;
        }
        toolCallCount += 1;
        if (toolCallCount > maxToolCalls) {
          reply({ ok: false, error: `program exceeded maximum of ${maxToolCalls} tool calls` });
          return;
        }
        const encodedArgs = safeArgsSize(args);
        if (encodedArgs > MAX_TOOL_CALL_PAYLOAD_CHARS) {
          reply({ ok: false, error: 'tool call arguments exceed payload limit' });
          return;
        }
        void options
          .onToolCall({ callId: id, name, args, signal: rpcController.signal })
          .then(reply, (error: unknown) => {
            reply({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        return;
      }
      if (type === 'done') {
        const value = (message as { value?: unknown }).value;
        const error = (message as { error?: unknown }).error;
        settle({
          logs: [...logs],
          ...(value !== undefined ? { value } : {}),
          ...(error !== undefined ? { error: normalizeShimError(error) } : {}),
        });
        return;
      }
      logs.push(trimmed);
    };

    const readStdout = async (): Promise<void> => {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          rawChars += value.byteLength;
          if (rawChars > RAW_OUTPUT_CEILING_CHARS && !rawLimitHit) {
            rawLimitHit = true;
            killChild();
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          let index = buffer.indexOf('\n');
          while (index >= 0) {
            handleLine(buffer.slice(0, index));
            buffer = buffer.slice(index + 1);
            index = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.trim().length > 0) handleLine(buffer);
      } catch {
        return;
      } finally {
        reader.releaseLock();
      }
    };

    const onExited = (exitCode: number): void => {
      if (settled) return;
      const classification = classifyCodeExit({
        memoryLimitExceeded: guard?.exceeded() === true,
        outputLimitHit: rawLimitHit,
        exitCode,
        stderr: stderrSink.text,
      });
      settle({
        logs: [...logs],
        error: { kind: classification.kind, message: classification.message },
      });
    };

    void readStdout();
    void captureStderr(proc.stderr, stderrSink);
    void proc.exited.then(onExited);

    options.signal?.addEventListener('abort', onAbort);
    if (options.signal?.aborted) {
      onAbort();
      return;
    }

    const initialWrite = writeStdinLine({
      code,
      maxOutputChars,
      timeoutMs,
      toolBridge: options.onToolCall !== undefined,
    });
    if (options.onToolCall === undefined) {
      void initialWrite
        .then(() => proc.stdin.end())
        .catch(() => {});
    }
  });
}

function safeArgsSize(args: unknown): number {
  if (args === undefined) return 0;
  try {
    return JSON.stringify(args).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
