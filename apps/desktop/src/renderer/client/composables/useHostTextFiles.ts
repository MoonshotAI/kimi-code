import { getClientApi } from '../client/api';

export function useHostTextFiles() {
  async function loadServerHome(): Promise<string> {
    return (await getClientApi().getMeta()).homeDir;
  }

  function readHostTextFile(path: string) {
    return getClientApi().readHostTextFile(path);
  }

  function writeHostTextFile(path: string, content: string, revision: string | null) {
    return getClientApi().writeHostTextFile(path, content, revision);
  }

  return { loadServerHome, readHostTextFile, writeHostTextFile };
}
