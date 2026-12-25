import type { ProjectWorktreeRecord } from '../projectWorktrees';
import { updateClaimed, type WorktreeHost } from './worktreeHost';

export type CleanupReason = 'automatic' | 'requested';

export async function cleanUp(
  host: WorktreeHost,
  claimed: ProjectWorktreeRecord,
  reason: CleanupReason,
): Promise<ProjectWorktreeRecord> {
  const { projectId, cleanup: previous } = claimed;
  const script = await host.scriptFiles.approved(projectId, 'cleanup');
  if (script.status === 'none') return claimed;
  if (script.status === 'unapproved') {
    if (reason === 'requested') return claimed;
    throw new Error('The cleanup script is waiting for a review.');
  }
  if (previous?.status === 'failed' && previous.scriptSha256 === script.sha256) {
    if (reason === 'requested') return claimed;
    throw new Error('The cleanup script failed here before.');
  }
  const meta = await host.requireProject(projectId);
  const mainPath = host.mainFolder(meta);
  const cleanup = await host.scriptFiles.run(claimed, 'cleanup', mainPath === undefined ? {} : { mainPath });
  return updateClaimed(host, projectId, claimed, { cleanup });
}
