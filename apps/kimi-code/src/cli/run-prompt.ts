import { readFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import type { CLIOptions } from './options';

export async function readStdinText(stdin: Readable = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function resolvePromptInput(opts: CLIOptions): Promise<CLIOptions> {
  if (opts.promptStdin === true) {
    let prompt: string;
    try {
      prompt = await readStdinText();
    } catch (error) {
      throw new Error(
        `Failed to read prompt from stdin: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    return { ...opts, prompt, promptStdin: false };
  }
  const path = opts.promptFile;
  if (path === undefined) return opts;
  try {
    return { ...opts, prompt: await readFile(path, 'utf8'), promptFile: undefined };
  } catch (error) {
    throw new Error(
      `Failed to read prompt file "${path}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export async function raceWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guarded = promise.catch((error: unknown) => {
    if (timedOut) return;
    throw error;
  });
  const timedOutSignal = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([guarded, timedOutSignal]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface PromptOutput {
  readonly columns?: number | undefined;
  write(chunk: string): boolean;
}

export interface PromptRunIO {
  readonly stdout?: PromptOutput;
  readonly stderr?: PromptOutput;
  readonly process?: PromptProcess;
}

export interface PromptProcess {
  on(signal: NodeJS.Signals, listener: () => Promise<void>): unknown;
  off(signal: NodeJS.Signals, listener: () => Promise<void>): unknown;
  exit(code?: number): never | void;
}

export async function runPrompt(
  opts: CLIOptions,
  version: string,
  io: PromptRunIO = {},
): Promise<void> {
  const { isCliKapEnabled } = await import('./kap/client');
  if (isCliKapEnabled()) {
    const { runKapPrint } = await import('./kap/run-kap-print');
    await runKapPrint(opts, version, io);
    return;
  }
  const { runV2Print } = await import('./v2/run-v2-print');
  await runV2Print(opts, version, io);
}

export function requireConfiguredModel(...models: readonly (string | undefined)[]): string {
  const model = configuredModel(...models);
  if (model === undefined) {
    throw new Error(
      'No model configured. Run `kimi` and use /login to sign in, then retry; or set default_model in config.toml.',
    );
  }
  return model;
}

export function configuredModel(...models: readonly (string | undefined)[]): string | undefined {
  return models.find((model) => model !== undefined && model.trim().length > 0);
}

export function installPromptTerminationCleanup(
  promptProcess: PromptProcess,
  cleanup: () => Promise<void>,
): () => void {
  let terminating = false;
  const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => {
    const exitCode = signalExitCode(signal);
    const handler = async (): Promise<void> => {
      if (terminating) {
        promptProcess.exit(exitCode);
        return;
      }
      terminating = true;
      try {
        await cleanup();
      } finally {
        promptProcess.exit(exitCode);
      }
    };
    promptProcess.on(signal, handler);
    return [signal, handler] as const;
  });
  return () => {
    for (const [signal, handler] of handlers) promptProcess.off(signal, handler);
  };
}

export function signalExitCode(signal: NodeJS.Signals): number {
  if (signal === 'SIGINT') return 130;
  if (signal === 'SIGHUP') return 129;
  return 143;
}
