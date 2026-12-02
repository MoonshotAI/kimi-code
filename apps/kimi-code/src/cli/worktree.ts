import type {
  CreatedWorktree,
  CreateWorktreeInput,
  CreateWorktreeOptions,
  WorktreeListing,
} from '@moonshot-ai/kimi-code-sdk';
import { relative } from 'pathe';

import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import { t } from '#/i18n';

export interface WorktreeLaunchClient {
  createWorktree(input: CreateWorktreeInput, options?: CreateWorktreeOptions): Promise<CreatedWorktree>;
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
    write(`${t('tui.statusMessages.mainError', { message: errorMessage(error) })}\n`);
    return { ready: false };
  }
  reportCreation(created, cwd, write);
  return { created, ready: true };
}

export async function describeWorktree(
  client: Pick<WorktreeLaunchClient, 'listWorktrees'>,
  created: CreatedWorktree,
): Promise<string> {
  const listing = await client.listWorktrees(created.repoRoot).catch(() => null);
  const current = listing?.worktrees.find((entry) => entry.path === created.worktree.path) ?? created.worktree;
  const head = current.head ?? created.worktree.head ?? '';
  const checkout =
    current.branch ??
    t('tui.statusMessages.worktreeDetachedAt', {
      sha: head.slice(0, WORKTREE_SHORT_SHA_LENGTH),
    });
  return t('tui.statusMessages.worktreeCreated', { path: current.path, checkout });
}

function reportCreation(created: CreatedWorktree, cwd: string, write: (text: string) => void): void {
  const copied = created.copiedFiles;
  if (copied.length > 0) {
    const listed = copied.slice(0, WORKTREE_LISTED_FILES).join(', ');
    const more =
      copied.length > WORKTREE_LISTED_FILES
        ? t('tui.statusMessages.worktreeCopiedFilesMore', {
            count: copied.length - WORKTREE_LISTED_FILES,
          })
        : '';
    write(
      `${t('tui.statusMessages.worktreeCopiedFiles', {
        count: copied.length,
        plural: copied.length === 1 ? '' : 's',
        list: `${listed}${more}`,
      })}\n`,
    );
  }
  if (created.sourceDirty) {
    write(`${t('tui.statusMessages.worktreeSourceDirty', { path: created.sourceRoot })}\n`);
  }
  if (created.cwdFallback) {
    const subdir = relative(created.sourceRoot, cwd);
    write(`${t('tui.statusMessages.worktreeCwdFallback', { path: subdir })}\n`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
