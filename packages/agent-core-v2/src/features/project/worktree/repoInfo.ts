import { stat } from 'node:fs/promises';

import type { IWorktreeService } from '#/features/worktree/app/worktree';
import { countStatusEntries } from '#/features/worktree/app/worktreePorcelain';

import type { ProjectRepoInfo } from '../projectWorktrees';
import type { ProjectGit } from './projectGit';

export async function readRepoInfo(
  git: ProjectGit,
  worktrees: IWorktreeService,
  folder: string | undefined,
): Promise<ProjectRepoInfo> {
  const present =
    folder !== undefined &&
    (await stat(folder).then(
      (info) => info.isDirectory(),
      () => false,
    ));
  if (!present) return { isRepo: false, dirtyFiles: 0, unavailableReason: 'folder_missing' };
  if (!git.available(folder)) return { isRepo: false, dirtyFiles: 0, unavailableReason: 'git_missing' };
  const checkout = await worktrees.resolveCheckout(folder);
  if (checkout === undefined || checkout.bare) {
    return { isRepo: false, dirtyFiles: 0, unavailableReason: 'not_a_repo' };
  }
  const { repoRoot } = checkout;
  if (checkout.relativePath !== '' && checkout.relativePath !== '.') {
    return { isRepo: true, repoRoot, dirtyFiles: 0, unavailableReason: 'nested_in_repo' };
  }
  const headBranch = await git.line(['symbolic-ref', '--quiet', '--short', 'HEAD'], folder);
  const status = await git.run(
    ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
    folder,
  );
  if (status.exitCode !== 0) return { isRepo: false, dirtyFiles: 0, unavailableReason: 'not_a_repo' };
  const info = {
    isRepo: true,
    repoRoot,
    ...(headBranch === undefined ? {} : { headBranch }),
    dirtyFiles: countStatusEntries(status.stdout),
  };
  return (await git.commitOf('HEAD', folder)) === undefined ? { ...info, unavailableReason: 'no_commits' } : info;
}
