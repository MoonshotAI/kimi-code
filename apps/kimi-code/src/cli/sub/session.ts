/**
 * `kimi session` sub-command group.
 *
 * CLI glue only: listing semantics (workspace scoping, recency order,
 * archived filtering) are owned by the SDK/engine; this file parses options
 * and formats rows.
 */

import type { ListSessionsOptions, SessionSummary } from '@moonshot-ai/kimi-code-sdk';
import type { Command } from 'commander';

import { t } from '#/i18n';

interface WritableLike {
  write(chunk: string): boolean;
}

export interface SessionListDeps {
  readonly listSessions: (options: ListSessionsOptions) => Promise<readonly SessionSummary[]>;
  readonly cwd: () => string;
  readonly stdout: WritableLike;
  readonly stderr: WritableLike;
  readonly exit: (code: number) => never;
}

export interface SessionListOptions {
  readonly all: boolean;
  readonly archived: boolean;
  readonly cwd?: string;
  readonly limit?: number;
  readonly json: boolean;
}

export async function handleSessionList(
  deps: SessionListDeps,
  opts: SessionListOptions,
): Promise<void> {
  const workDir = opts.all ? undefined : (opts.cwd ?? deps.cwd());
  const sessions = await deps.listSessions({
    workDir,
    includeArchived: opts.archived ? true : undefined,
  });
  const limited = opts.limit === undefined ? sessions : sessions.slice(0, opts.limit);
  if (opts.json) {
    deps.stdout.write(`${JSON.stringify(limited, null, 2)}\n`);
    return;
  }
  if (limited.length === 0) {
    deps.stdout.write(`${t('tui.statusMessages.sessionListEmpty')}\n`);
    return;
  }
  for (const summary of limited) {
    deps.stdout.write(`${formatRow(summary, opts.all)}\n`);
  }
}

export function registerSessionCommand(parent: Command, deps?: Partial<SessionListDeps>): void {
  const session = parent.command('session').description(t('cli.commandDescriptions.session'));

  session
    .command('list')
    .description(t('cli.commandDescriptions.sessionList'))
    .option('--cwd <path>', t('cli.optionDescriptions.sessionListCwd'))
    .option('--all', t('cli.optionDescriptions.sessionListAll'), false)
    .option('--archived', t('cli.optionDescriptions.sessionListArchived'), false)
    .option('--limit <n>', t('cli.optionDescriptions.sessionListLimit'), parseLimitOption)
    .option('--json', t('cli.optionDescriptions.sessionListJson'), false)
    .action(
      async (options: {
        cwd?: string;
        all?: boolean;
        archived?: boolean;
        limit?: number;
        json?: boolean;
      }) => {
        const resolved = await createDefaultSessionListDeps(deps);
        try {
          await handleSessionList(resolved, {
            all: options.all === true,
            archived: options.archived === true,
            cwd: options.cwd,
            limit: options.limit,
            json: options.json === true,
          });
        } catch (error) {
          resolved.stderr.write(`${errorMessage(error)}\n`);
          resolved.exit(1);
        } finally {
          await resolved.close();
        }
      },
    );
}

async function createDefaultSessionListDeps(
  overrides: Partial<SessionListDeps> = {},
): Promise<SessionListDeps & { readonly close: () => Promise<void> }> {
  // The harness runtime pulls the engine; load it on dispatch so registering
  // the command stays free of it.
  const { CliHarnessRuntime } = await import('#/cli/harness');
  const runtime = new CliHarnessRuntime();
  return {
    listSessions:
      overrides.listSessions ??
      ((options: ListSessionsOptions) => runtime.getHarness().listSessions(options)),
    cwd: overrides.cwd ?? (() => process.cwd()),
    stdout: overrides.stdout ?? process.stdout,
    stderr: overrides.stderr ?? process.stderr,
    exit: overrides.exit ?? ((code: number) => process.exit(code)),
    close: () => runtime.close(),
  };
}

function formatRow(summary: SessionSummary, showWorkDir: boolean): string {
  const archived =
    summary.archived === true ? t('tui.statusMessages.sessionListArchivedSuffix') : '';
  const title = sanitizeField(summary.title ?? summary.lastPrompt ?? '');
  const base = `${formatTimestamp(summary.updatedAt)}  ${summary.id}  ${title}${archived}`;
  return showWorkDir ? `${base}  ${sanitizeField(summary.workDir)}` : base;
}

function sanitizeField(value: string): string {
  return value.replaceAll(/[\x00-\x1f\x7f]+/g, ' ').trim();
}

function formatTimestamp(epochMs: number): string {
  const date = new Date(epochMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseLimitOption(value: string): number {
  // `Number.parseInt` stops at the first non-digit, so `--limit 10abc` would
  // silently list 10 rows. Only a plain decimal integer is a limit.
  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(t('tui.statusMessages.sessionListLimitInvalid', { value }));
  }
  return parsed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
