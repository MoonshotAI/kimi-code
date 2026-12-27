import { type Readable } from 'node:stream';

import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunCommandOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly signal?: AbortSignal;
}

export async function runCommand(
  runner: IHostProcessService,
  args: readonly string[],
  options: RunCommandOptions = {},
): Promise<RunResult> {
  const command = args[0];
  if (command === undefined) throw new Error('runCommand requires a command');
  const proc: IHostProcess = await runner.spawn(command, args.slice(1), {
    cwd: options.cwd,
    env: options.env,
  });

  const signal = options.signal;
  const onAbort = (): void => {
    void proc.kill('SIGKILL');
  };
  if (signal !== undefined) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readStream(proc.stdout),
      readStream(proc.stderr),
      proc.wait().catch(() => -1),
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export function readStream(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    stream.setEncoding('utf-8');
    stream.on('data', (chunk: string) => {
      data += chunk;
    });
    stream.once('end', () => resolve(data));
    stream.once('error', reject);
  });
}

export interface StreamCommandLinesOptions {
  readonly cwd?: string;
  readonly signal: AbortSignal;
  readonly onLine: (line: string, stop: () => void) => void;
}

export async function streamCommandLines(
  runner: IHostProcessService,
  command: string,
  args: readonly string[],
  options: StreamCommandLinesOptions,
): Promise<{ readonly exitCode: number; readonly killed: boolean; readonly stderr: string }> {
  const proc = await runner.spawn(command, args, { cwd: options.cwd });
  let killed = false;
  const kill = (): void => {
    if (killed) return;
    killed = true;
    void proc.kill('SIGKILL');
  };
  let streaming = true;
  const stop = (): void => {
    if (streaming) kill();
  };
  const { signal } = options;
  const onAbort = (): void => kill();
  if (signal.aborted) kill();
  else signal.addEventListener('abort', onAbort, { once: true });

  let stdoutBuf = '';
  const drainStdout = async (): Promise<void> => {
    proc.stdout.setEncoding('utf-8');
    try {
      for await (const chunk of proc.stdout) {
        stdoutBuf += chunk as string;
        let nl = stdoutBuf.indexOf('\n');
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl);
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line.length > 0) options.onLine(line, stop);
          nl = stdoutBuf.indexOf('\n');
        }
      }
      streaming = false;
      if (stdoutBuf.length > 0) options.onLine(stdoutBuf, stop);
    } catch (error) {
      const premature = error instanceof Error
        && (error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE';
      if (!(killed && premature)) throw error;
    }
  };

  try {
    const [, stderr, exitCode] = await Promise.all([
      drainStdout(),
      readStream(proc.stderr),
      proc.wait().catch(() => -1),
    ]);
    return { exitCode, killed, stderr };
  } finally {
    signal.removeEventListener('abort', onAbort);
    try {
      void proc.dispose();
    } catch {
    }
  }
}
