import type {
  CreatedWorktree,
  CreateWorktreeInput,
  CreateWorktreeOptions,
  RunSetupScriptInput,
  RunSetupScriptOptions,
  WorktreeListing,
} from '@moonshot-ai/kimi-code-sdk';
import { isAbsolute, relative } from 'pathe';

import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';

export interface WorktreeLaunchClient {
  createWorktree(input: CreateWorktreeInput, options?: CreateWorktreeOptions): Promise<CreatedWorktree>;
  runWorktreeSetupScript(
    input: RunSetupScriptInput,
    options?: RunSetupScriptOptions,
  ): Promise<{ readonly exitCode: number }>;
  listWorktrees(cwd: string): Promise<WorktreeListing>;
}

export interface LaunchWorktreeRequest {
  readonly name?: string;
  readonly base?: string;
}

export interface PreparedLaunchWorktree {
  readonly created?: CreatedWorktree;
  readonly ready: boolean;
}

export function worktreeNotTrustedMessage(): string {
  return (
    'This project is not trusted; cannot create a worktree with -w/--worktree.\n' +
    '  Run `kimi` here and choose "Trust and continue", or set KIMI_CODE_TRUST_WORKSPACE=1, to trust it first.'
  );
}

export async function prepareLaunchWorktree(
  client: WorktreeLaunchClient,
  request: LaunchWorktreeRequest,
  cwd: string,
  write: (text: string) => void,
): Promise<PreparedLaunchWorktree> {
  let created: CreatedWorktree;
  try {
    created = await client.createWorktree({ cwd, name: request.name, base: request.base });
  } catch (error) {
    write(`error: ${errorMessage(error)}\n`);
    return { ready: false };
  }
  reportCreation(created, cwd, write);
  if (created.setupScript === undefined) return { created, ready: true };
  const script = setupScriptLabel(created, created.setupScript);
  try {
    const { exitCode } = await client.runWorktreeSetupScript(
      { worktreePath: created.worktree.path, sourceRoot: created.sourceRoot },
      {
        onOutput: (text) => {
          write(text);
        },
      },
    );
    if (exitCode === 0) return { created, ready: true };
    write(`error: The worktree setup script ${script} exited with code ${String(exitCode)}.\n`);
  } catch (error) {
    write(`error: ${errorMessage(error)}\n`);
  }
  return { created, ready: false };
}

export async function describeWorktree(
  client: Pick<WorktreeLaunchClient, 'listWorktrees'>,
  created: CreatedWorktree,
): Promise<string> {
  const listing = await client.listWorktrees(created.repoRoot).catch(() => null);
  const current = listing?.worktrees.find((entry) => entry.path === created.worktree.path) ?? created.worktree;
  const head = current.head ?? created.worktree.head ?? '';
  const checkout = current.branch ?? `detached at ${head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`;
  return `Worktree: ${current.path} (${checkout})`;
}

function reportCreation(created: CreatedWorktree, cwd: string, write: (text: string) => void): void {
  const copied = created.copiedFiles;
  if (copied.length > 0) {
    const listed = copied.slice(0, WORKTREE_LISTED_FILES).join(', ');
    const more =
      copied.length > WORKTREE_LISTED_FILES
        ? ` +${String(copied.length - WORKTREE_LISTED_FILES)} more`
        : '';
    write(
      `Copied ${String(copied.length)} ${copied.length === 1 ? 'file' : 'files'} from .worktreeinclude: ${listed}${more}\n`,
    );
  }
  if (created.sourceDirty) {
    write(`Uncommitted changes in ${created.sourceRoot} stay there.\n`);
  }
  if (created.cwdFallback) {
    const subdir = relative(created.sourceRoot, cwd);
    write(`${subdir} doesn't exist at this commit, so the session starts at the worktree root.\n`);
  }
}

function setupScriptLabel(created: CreatedWorktree, setupScript: string): string {
  const fromWorktree = relative(created.worktree.path, setupScript);
  const inWorktree =
    fromWorktree !== '' && !/^\.\.(?:[\\/]|$)/.test(fromWorktree) && !isAbsolute(fromWorktree);
  return inWorktree ? fromWorktree : relative(created.sourceRoot, setupScript);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
