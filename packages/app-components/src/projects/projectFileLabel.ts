import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { foldersOfReader, projectFolders, shortFilePath } from '../lib/displayPath';

export function projectFileLabel(sessionId: string | null | undefined): ((path: string) => string) | undefined {
  if (!sessionId) return undefined;
  const store = projectsStore();
  const projectId = sessionsStore().sessions.find((session) => session.id === sessionId)?.projectId;
  const detail = projectId === undefined ? undefined : store.detailById[projectId];
  if (detail === undefined) return undefined;
  const folders = foldersOfReader(detail.workspacePath, projectFolders(detail.workspacePath, detail.paths, store.threadsFor(sessionId)));
  return (path) => shortFilePath(path, folders);
}
