import { resolveProgramPath } from '#/environment/programPath';
import { Error2, ErrorCodes } from '#/errors';
import type { IHostProcess } from '#/os/interface/hostProcess';

const KILL_GRACE_MS = 2_000;
const OUTPUT_GRACE_MS = 1_000;

export interface RunOptions {
  readonly cwd: string;
  readonly stdin?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onOutput?: (text: string) => void;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function localProgram(command: string, cwd: string): string | undefined {
  try {
    return resolveProgramPath(command, { cwd });
  } catch {
    return undefined;
  }
}

export function cancelledError(): Error2 {
  return new Error2(ErrorCodes.WORKTREE_CANCELLED, 'Worktree operation cancelled.');
}

export async function waitForProcess(proc: IHostProcess, options: RunOptions): Promise<RunResult> {
  const startedAt = Date.now();
  let stdout = '';
  let stderr = '';
  const emitOutput = (text: string): void => {
    try {
      options.onOutput?.(text);
    } catch {}
  };
  let streamError: unknown;
  const output = Promise.all([
    drain(proc.stdout, (text) => {
      stdout += text;
      emitOutput(text);
    }),
    drain(proc.stderr, (text) => {
      stderr += text;
      emitOutput(text);
    }),
  ]).catch((error: unknown) => {
    streamError = error;
  });
  proc.stdin.on('error', () => {});
  proc.stdin.end(options.stdin);

  const exit = proc.wait().catch(() => -1);
  const outcome = await firstOutcome(exit, options.timeoutMs, options.signal);
  if (outcome !== 'exit') await terminate(proc, exit);
  const exitCode = await exit;
  if (outcome === 'exit') {
    const drainMs =
      options.timeoutMs === undefined
        ? undefined
        : Math.max(OUTPUT_GRACE_MS, options.timeoutMs - (Date.now() - startedAt));
    const drainOutcome = await firstOutcome(
      output.then(() => 0),
      drainMs,
      options.signal,
    );
    if (drainOutcome === 'abort') throw cancelledError();
    if (drainOutcome === 'timeout') {
      const note = `output stream did not close within ${(options.timeoutMs ?? 0) / 1000}s`;
      return { exitCode: -1, stdout, stderr: stderr === '' ? note : `${stderr.trimEnd()}\n${note}` };
    }
    if (streamError !== undefined) {
      const detail = streamError instanceof Error ? streamError.message : 'output stream failed';
      const note = `failed to read process output: ${detail}`;
      return { exitCode: -1, stdout, stderr: stderr === '' ? note : `${stderr.trimEnd()}\n${note}` };
    }
    return { exitCode, stdout, stderr };
  }
  await settlesWithin(output, OUTPUT_GRACE_MS);
  if (outcome === 'abort') throw cancelledError();
  const note = `timed out after ${(options.timeoutMs ?? 0) / 1000}s`;
  return { exitCode: -1, stdout, stderr: stderr === '' ? note : `${stderr.trimEnd()}\n${note}` };
}

async function firstOutcome(
  exit: Promise<number>,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
): Promise<'exit' | 'timeout' | 'abort'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        resolve('timeout');
      }, timeoutMs);
    }
  });
  const aborted = new Promise<'abort'>((resolve) => {
    onAbort = () => {
      resolve('abort');
    };
    if (signal?.aborted === true) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([exit.then(() => 'exit' as const), timedOut, aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  }
}

async function terminate(proc: IHostProcess, exit: Promise<number>): Promise<void> {
  await proc.kill('SIGTERM').catch(() => {});
  if (await settlesWithin(exit, KILL_GRACE_MS)) return;
  await proc.kill('SIGKILL').catch(() => {});
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), elapsed]);
  } finally {
    clearTimeout(timer);
  }
}

async function drain(stream: AsyncIterable<Uint8Array | string>, sink: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (text !== '') sink(text);
  }
  const rest = decoder.decode();
  if (rest !== '') sink(rest);
}
