import type { IAppendLogStore } from '#/persistence/interface/appendLogStore';

import type { IProjectService } from './project';
import { SESSION_INDEX_KEY, SESSION_INDEX_SCOPE, sessionIndexLine, type SessionIndexLine } from './projectAlias';

/** Adds the changed visibility of a session to the log that folders are rebuilt from. */
export async function logSessionVisibility(
  projects: IProjectService,
  appendLogs: IAppendLogStore,
  workspaceId: string,
  session: Omit<SessionIndexLine, 'projectRoot'>,
): Promise<void> {
  const projectRoot = (await projects.get(workspaceId))?.root ?? session.workDir;
  appendLogs.append(SESSION_INDEX_SCOPE, SESSION_INDEX_KEY, sessionIndexLine(session, projectRoot));
  await appendLogs.flush();
}
