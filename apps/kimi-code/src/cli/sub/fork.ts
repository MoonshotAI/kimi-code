import { createInterface } from 'node:readline/promises';

import type { SessionSummary } from '@moonshot-ai/kimi-code-sdk';
import type { Command } from 'commander';

import { cliProcessDeps, createCliCommandHarness } from './command-harness';

interface WritableLike {
  write(chunk: string): boolean;
}

export interface ForkedSessionResult {
  readonly id: string;
  readonly title?: string | undefined;
}

export interface ForkDeps {
  readonly listSessions: (workDir: string) => Promise<readonly SessionSummary[]>;
  readonly forkSession: (sessionId: string) => Promise<ForkedSessionResult>;
  readonly confirmPreviousSession: (summary: SessionSummary) => Promise<boolean>;
  readonly cwd: () => string;
  readonly stdout: WritableLike;
  readonly stderr: WritableLike;
  readonly exit: (code: number) => never;
}

export interface ForkOptions {
  readonly yes: boolean;
  readonly cwd?: string | undefined;
}

export async function handleFork(
  deps: ForkDeps,
  sessionId: string | undefined,
  opts: ForkOptions,
): Promise<void> {
  let resolvedId = normalizeOptionalSessionId(sessionId);
  if (resolvedId === undefined) {
    const sessions = await deps.listSessions(opts.cwd ?? deps.cwd());
    const latest = sessions[0];
    if (latest === undefined) {
      deps.stderr.write('No previous session found to fork.\n');
      deps.exit(1);
    }
    if (!opts.yes) {
      const confirmed = await deps.confirmPreviousSession(latest);
      if (!confirmed) {
        deps.stdout.write('Fork cancelled.\n');
        return;
      }
    }
    resolvedId = latest.id;
  }

  const startedAt = Date.now();
  try {
    const forked = await deps.forkSession(resolvedId);
    const elapsedMs = Date.now() - startedAt;
    const title = forked.title === undefined ? '' : ` ("${forked.title}")`;
    deps.stdout.write(`Forked to ${forked.id}${title} in ${elapsedMs}ms\n`);
  } catch (error) {
    deps.stderr.write(`${errorMessage(error)}\n`);
    deps.exit(1);
  }
}

export function registerForkCommand(parent: Command, deps?: Partial<ForkDeps>): void {
  parent
    .command('fork')
    .description('Fork a session into a new session.')
    .option(
      '--cwd <path>',
      'Working directory used to find the most recent session to fork. Defaults to the current directory.',
    )
    .option('-y, --yes', 'Skip previous-session confirmation.')
    .argument('[sessionId]', 'Session id to fork. Defaults to the most recent session.')
    .action(async (sessionId: string | undefined, options: { cwd?: string; yes?: boolean }) => {
      const resolved = createDefaultForkDeps(deps);
      try {
        await handleFork(resolved, sessionId, {
          yes: options.yes === true,
          cwd: options.cwd,
        });
      } finally {
        await resolved.close();
      }
    });
}

function createDefaultForkDeps(overrides: Partial<ForkDeps> = {}): ForkDeps & {
  readonly close: () => Promise<void>;
} {
  const command = createCliCommandHarness();
  return {
    listSessions:
      overrides.listSessions ??
      ((workDir: string) =>
        command.getHarness().listSessions({
          workDir,
        })),
    forkSession:
      overrides.forkSession ??
      ((sessionId: string) =>
        command.withTelemetry(async () => {
          const forked = await command.getHarness().forkSession({ id: sessionId });
          return { id: forked.id, title: forked.summary?.title };
        })),
    confirmPreviousSession: overrides.confirmPreviousSession ?? confirmPreviousSession,
    ...cliProcessDeps(overrides),
    close: command.close,
  };
}

function normalizeOptionalSessionId(sessionId: string | undefined): string | undefined {
  const trimmed = sessionId?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

async function confirmPreviousSession(summary: SessionSummary): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const title = summary.title === undefined ? summary.id : `${summary.title} (${summary.id})`;
    const answer = await rl.question(`Fork previous session "${title}"? [Y/n] `);
    const trimmed = answer.trim().toLowerCase();
    return trimmed === '' || trimmed === 'y' || trimmed === 'yes';
  } finally {
    rl.close();
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
