import type { AppSession } from '@moonshot-ai/app-core/api';
import { isWorktreeSession } from '@moonshot-ai/app-core/lib';

export function skillScopeKey(workspaceId: string, cwd?: string): string {
  return cwd === undefined || cwd.length === 0 ? workspaceId : `${workspaceId}\0${cwd}`;
}

export function sessionSkillCwd(session: AppSession | undefined): string | undefined {
  if (session === undefined || !isWorktreeSession(session)) return undefined;
  return session.worktree?.path;
}
