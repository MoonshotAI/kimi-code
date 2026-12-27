import { z } from 'zod';

import { type IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

import type { HookResult } from './types';

export interface RunHookOptions {
  readonly timeout: number;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_SECONDS = 30;
const KILL_GRACE_MS = 100;
const OptionalStringSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    return undefined;
  },
  z.string().optional(),
);
const HookSpecificOutputSchema = z.preprocess(
  (value) => (isRecord(value) ? value : undefined),
  z
    .looseObject({
      message: OptionalStringSchema,
      permissionDecision: z.unknown().optional(),
      permissionDecisionReason: z.unknown().optional(),
      additionalContext: OptionalStringSchema,
      updatedInput: z.unknown().optional(),
      updatedToolOutput: z.unknown().optional(),
      appendToolOutput: z.unknown().optional(),
    })
    .optional(),
);
const HookJsonOutputSchema = z.looseObject({
  message: OptionalStringSchema,
  hookSpecificOutput: HookSpecificOutputSchema,
});

export async function runHook(
  hostProcess: IHostProcessService,
  command: string,
  input: Record<string, unknown>,
  options: RunHookOptions,
): Promise<HookResult> {
  let proc: IHostProcess;
  try {
    proc = await hostProcess.spawn(command, [], {
      shell: true,
      cwd: options.cwd,
      env: options.env,
    });
  } catch (error) {
    return allowResult({ stderr: errorMessage(error), errored: true, error: errorMessage(error) });
  }

  return new Promise<HookResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = timeoutSeconds(options.timeout) * 1000;

    const cleanup = (): void => {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const settle = (result: HookResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    proc.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    const stdoutDone = new Promise<void>((done) => proc.stdout.once('end', done));
    const stderrDone = new Promise<void>((done) => proc.stderr.once('end', done));
    void Promise.all([proc.wait(), stdoutDone, stderrDone]).then(
      ([code]) => {
        void proc.dispose();
        settle(resultFromExitCode(code, stdout, stderr));
      },
      (error) => {
        void proc.dispose();
        settle(allowResult({ stdout, stderr: stderr + errorMessage(error), errored: true, error: errorMessage(error) }));
      },
    );

    const timeout = setTimeout(() => {
      killProcess(proc);
      settle(allowResult({ stdout, stderr, timedOut: true }));
    }, timeoutMs);

    const onAbort = (): void => {
      killProcess(proc);
      settle(allowResult({ stdout, stderr }));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) {
      onAbort();
      return;
    }

    proc.stdin.on('error', () => {});
    proc.stdin.end(JSON.stringify(input));
  });
}

function timeoutSeconds(timeout: number): number {
  return Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_SECONDS;
}

function resultFromExitCode(exitCode: number, stdout: string, stderr: string): HookResult {
  if (exitCode === 2) {
    const message = stderr.trim();
    return {
      action: 'block',
      message,
      reason: message,
      stdout,
      stderr,
      exitCode,
    };
  }

  const structured = exitCode === 0 ? structuredOutput(stdout) : undefined;
  if (structured?.action === 'block') {
    return {
      action: 'block',
      message: structured.message ?? structured.reason,
      reason: structured.reason,
      stdout,
      stderr,
      exitCode,
      structuredOutput: structured.structuredOutput,
    };
  }

  return allowResult({
    message: structured?.message,
    stdout,
    stderr,
    exitCode,
    structuredOutput: structured?.structuredOutput,
    additionalContext: structured?.additionalContext,
    updatedInput: structured?.updatedInput,
    invalidUpdatedInput: structured?.invalidUpdatedInput,
    updatedToolOutput: structured?.updatedToolOutput,
    invalidUpdatedToolOutput: structured?.invalidUpdatedToolOutput,
    appendToolOutput: structured?.appendToolOutput,
    invalidAppendToolOutput: structured?.invalidAppendToolOutput,
  });
}

interface StructuredHookOutput {
  readonly action?: 'block';
  readonly reason?: string;
  readonly message?: string;
  readonly structuredOutput: true;
  readonly additionalContext?: string;
  readonly updatedInput?: Record<string, unknown>;
  readonly invalidUpdatedInput?: string;
  readonly updatedToolOutput?: string | readonly unknown[];
  readonly invalidUpdatedToolOutput?: string;
  readonly appendToolOutput?: string;
  readonly invalidAppendToolOutput?: string;
}

function structuredOutput(stdout: string): StructuredHookOutput | undefined {
  const text = stdout.trim();
  if (text.length === 0) return undefined;

  try {
    const parsed = JSON.parse(text) as unknown;
    const output = HookJsonOutputSchema.safeParse(parsed);
    if (!output.success) return undefined;

    const { message, hookSpecificOutput } = output.data;
    const additionalContext = nonEmpty(hookSpecificOutput?.additionalContext);
    const mutation = extractMutation(hookSpecificOutput);
    const result: StructuredHookOutput = {
      message: message ?? hookSpecificOutput?.message,
      structuredOutput: true as const,
      additionalContext,
      ...mutation,
    };
    if (hookSpecificOutput?.permissionDecision !== 'deny') {
      return result;
    }
    return {
      action: 'block',
      message: result.message,
      reason:
        typeof hookSpecificOutput.permissionDecisionReason === 'string'
          ? hookSpecificOutput.permissionDecisionReason
          : undefined,
      structuredOutput: true as const,
    };
  } catch {
    return undefined;
  }
}

function extractMutation(
  output: {
    updatedInput?: unknown;
    updatedToolOutput?: unknown;
    appendToolOutput?: unknown;
  } | undefined,
): Pick<
  StructuredHookOutput,
  | 'updatedInput'
  | 'invalidUpdatedInput'
  | 'updatedToolOutput'
  | 'invalidUpdatedToolOutput'
  | 'appendToolOutput'
  | 'invalidAppendToolOutput'
> {
  if (output === undefined) return {};
  let updatedInput: Record<string, unknown> | undefined;
  let invalidUpdatedInput: string | undefined;
  let updatedToolOutput: string | readonly unknown[] | undefined;
  let invalidUpdatedToolOutput: string | undefined;
  let appendToolOutput: string | undefined;
  let invalidAppendToolOutput: string | undefined;
  if (output.updatedInput !== undefined) {
    if (isRecord(output.updatedInput)) updatedInput = output.updatedInput;
    else invalidUpdatedInput = 'updatedInput must be an object';
  }
  if (output.updatedToolOutput !== undefined) {
    if (typeof output.updatedToolOutput === 'string' || Array.isArray(output.updatedToolOutput)) {
      updatedToolOutput = output.updatedToolOutput as string | readonly unknown[];
    } else {
      invalidUpdatedToolOutput = 'updatedToolOutput must be a string or an array of content parts';
    }
  }
  if (output.appendToolOutput !== undefined && output.appendToolOutput !== null) {
    if (typeof output.appendToolOutput === 'string') {
      if (output.appendToolOutput.length > 0) {
        appendToolOutput = output.appendToolOutput;
      }
    } else {
      invalidAppendToolOutput = 'appendToolOutput must be a string';
    }
  }
  return {
    updatedInput,
    invalidUpdatedInput,
    updatedToolOutput,
    invalidUpdatedToolOutput,
    appendToolOutput,
    invalidAppendToolOutput,
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

function allowResult(input: Omit<HookResult, 'action'>): HookResult {
  return {
    action: 'allow',
    ...input,
  };
}

function killProcess(proc: IHostProcess): void {
  void proc.kill('SIGTERM');
  const killTimer = setTimeout(() => {
    void proc.kill('SIGKILL');
  }, KILL_GRACE_MS);
  killTimer.unref();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
