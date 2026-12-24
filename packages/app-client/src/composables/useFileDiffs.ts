import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import { buildFullDiffTexts, parseDiff } from '@moonshot-ai/app-core/client';
import { logWarn, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { filesStore } from '../stores/files';
import { projectsStore } from '../stores/projects';
import { sessionsStore } from '../stores/sessions';

const FS_PATH_NOT_FOUND_CODE = 40409;
const FS_TOO_LARGE_CODE = 41302;
const WORKSPACE_READ_MAX_BYTES = 10_485_760;

export function useFileDiffs() {
  const store = filesStore();

  async function readFileContent(path: string): Promise<{
    path: string;
    content: string;
    encoding: 'utf-8' | 'base64';
    mime: string;
    languageId?: string;
    isBinary: boolean;
    size: number;
    lineCount?: number;
    truncated: boolean;
  } | null> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    try {
      const api = getClientApi();
      const result = await api.readFile(sid, {
        path,
        length: WORKSPACE_READ_MAX_BYTES,
        allowExternalSymlinks: true,
      });
      return {
        path: result.path,
        content: result.content,
        encoding: result.encoding,
        mime: result.mime,
        languageId: result.languageId,
        isBinary: result.isBinary,
        size: result.size,
        lineCount: result.lineCount,
        truncated: result.truncated,
      };
    } catch (err) {
      logWarn('[kimi-code] readFileContent failed for', path, err);
      if (
        isDaemonApiError(err) &&
        (err.code === FS_PATH_NOT_FOUND_CODE || err.code === FS_TOO_LARGE_CODE)
      ) {
        throw err;
      }
      return null;
    }
  }

  async function loadFileDiff(path: string, opts?: { preserveCurrent?: boolean; root?: string; agentId?: string }): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    const { root, agentId } = opts ?? {};
    const { requestSeq, cacheKey, preserve, signal } = store.beginFileDiffLoad(
      sid,
      path,
      root,
      opts?.preserveCurrent === true,
      agentId,
    );
    const isCurrent = (): boolean =>
      store.isFileDiffRequestCurrent(requestSeq, path, root) && sessionsStore().activeSessionId === sid;
    const threadFolder =
      agentId === undefined
        ? undefined
        : projectsStore().threadsFor(sid).find((thread) => thread.id === agentId)?.workspace?.path;
    const readRoot = root ?? threadFolder;
    const readPath = readRoot === undefined ? path : resolveLocalPath(readRoot, path);
    try {
      const api = getClientApi();
      const result = await api.getFileDiff(
        sid,
        path,
        root === undefined && agentId === undefined ? undefined : { root, agentId },
        { background: false, signal },
      );
      if (!isCurrent()) return;
      const rows = parseDiff(result.diff);
      if (rows.length === 0) {
        const file = await readFileContent(readPath).catch(() => null);
        if (!isCurrent()) return;
        store.commitEmptyFileDiff(requestSeq, cacheKey, rows, file !== null && file.size === 0);
        return;
      }
      if (!preserve) store.setFileDiffLines(rows);
      const texts = await buildFullDiffTexts(rows, {
        truncated: result.truncated,
        readNewText: async () => {
          const file = await readFileContent(readPath).catch(() => null);
          if (!file || file.isBinary || file.encoding !== 'utf-8') return null;
          return file.content;
        },
      });
      if (!isCurrent()) return;
      store.commitFileDiff(requestSeq, cacheKey, rows, texts);
    } catch (err) {
      store.failFileDiffLoad(requestSeq, path, preserve);
      logWarn('[loadFileDiff] diff unavailable for', path, err);
    } finally {
      store.finishFileDiffLoad(requestSeq);
    }
  }

  return {
    readFileContent,
    loadFileDiff,
  };
}
