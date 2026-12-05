import { workspacePaths } from '../support/verbs';

export function showsPath(shown: string, path: string, workspace: string): boolean {
  return shown !== '' && [path, ...workspacePaths(path, workspace)].some((full) => full.startsWith(shown));
}
