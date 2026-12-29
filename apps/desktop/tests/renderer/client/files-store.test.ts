import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { KimiWebApi } from '../../../src/renderer/core/api';
import { DaemonApiError, FileTooLargeError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { clearImageBlobCache, invalidateImageBlobUrl, invalidateImageBlobsForSession, useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { retainImageObjectUrl } from '../../../src/renderer/core/lib';
import { useFileDiffs } from '../../../src/renderer/client/composables/useFileDiffs';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

const {
  loadGitStatus,
  observeSessionMoves,
  probeWorkspacePath,
  readWorkspaceFileBlob,
  getFileDownloadUrl,
  resolveImageUrl,
  openWorkspaceFile,
  revealWorkspaceFile,
  loadFileTreeChildren,
  toggleFileTreeDir,
  refreshFileTree,
  searchFiles,
  resetFilesSearch,
} = useWorkspaceFiles();
const { readFileContent, loadFileDiff } = useFileDiffs();

const apiMock = {
  listDirectory: vi.fn(),
  listWorkspaceDirectory: vi.fn(),
  suggestFiles: vi.fn(),
  suggestFilesAtRoots: vi.fn(),
  readFile: vi.fn(),
  readHostFileContent: vi.fn(),
  downloadSessionFile: vi.fn(),
  downloadHostFile: vi.fn(),
  getFileDownloadUrl: vi.fn(),
  openFile: vi.fn(),
  revealFile: vi.fn(),
  getGitStatus: vi.fn(),
  getFileDiff: vi.fn(),
};

function resetStores(): void {
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  workspacesStore().workspaces = [];
  workspacesStore().storedActiveWorkspaceId = null;
  filesStore().fileTreeRootByWorkspace = {};
  filesStore().gitStatusBySessionRoot = {};
  filesStore().clearFileDiff();
  setProductTracker(noopProductTracker);
}

beforeEach(() => {
  resetStores();
  for (const mock of Object.values(apiMock)) mock.mockReset();
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
});

afterEach(() => {
  clearImageBlobCache();
  resetClientApi();
  resetKimiClientDeps();
  setProductTracker(noopProductTracker);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('filesStore loadGitStatus', () => {
  beforeEach(() => {
    filesStore().gitStatusBySession = {};
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo' } as never]);
  });

  it('preserves the existing API call shape without options', async () => {
    apiMock.getGitStatus.mockResolvedValue({ available: true, entries: [], pullRequest: null });
    await loadGitStatus('s1');
    expect(apiMock.getGitStatus).toHaveBeenCalledWith('s1');
    expect(filesStore().gitStatusBySession.s1).toBeDefined();
  });

  it('skips an already cancelled read', async () => {
    await loadGitStatus('s1', { signal: AbortSignal.abort() });
    expect(apiMock.getGitStatus).not.toHaveBeenCalled();
  });

  it('does not let an aborted A-B-A read overwrite git status or pull request metadata', async () => {
    const controller = new AbortController();
    const options = { signal: controller.signal, background: true };
    let resolveFirst!: (value: unknown) => void;
    const current = {
      available: true,
      entries: [],
      pullRequest: { number: 2, state: 'open', url: 'https://example.com/pull/2' },
    };
    apiMock.getGitStatus
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValue(current);

    const first = loadGitStatus('s1', options);
    expect(apiMock.getGitStatus).toHaveBeenCalledWith('s1', undefined, options);
    controller.abort();
    await loadGitStatus('s2');
    await loadGitStatus('s1', { signal: new AbortController().signal });
    resolveFirst({ available: false, entries: [], pullRequest: null });
    await first;

    expect(filesStore().gitStatusBySession.s1).toEqual(current);
    expect(sessionsStore().sessions.find((session) => session.id === 's1')?.pullRequest).toEqual(current.pullRequest);
  });

  it('leaves the cache untouched and reports no failure on cancellation', async () => {
    const failure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
    const controller = new AbortController();
    apiMock.getGitStatus.mockRejectedValue(new DOMException('cancelled', 'AbortError'));

    const pending = loadGitStatus('s1', { signal: controller.signal });
    controller.abort();
    await pending;

    expect(filesStore().gitStatusBySession.s1).toBeUndefined();
    expect(failure).not.toHaveBeenCalled();
    failure.mockRestore();
  });

  it('keeps root-scoped git status separate from the primary status', async () => {
    const primary = { branch: 'main', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null };
    const additional = { branch: 'feature', ahead: 1, behind: 0, entries: { 'src/a.ts': 'modified' }, additions: 2, deletions: 1, pullRequest: null };
    apiMock.getGitStatus.mockImplementation((_id, input) => Promise.resolve(input?.root === '/extra' ? additional : primary));

    await loadGitStatus('s1');
    await loadGitStatus('s1', { root: '/extra' });

    expect(apiMock.getGitStatus).toHaveBeenNthCalledWith(2, 's1', { root: '/extra' }, { root: '/extra' });
    expect(filesStore().gitStatusBySession.s1).toEqual(primary);
    expect(filesStore().gitStatusForRoot('s1', '/extra')).toEqual(additional);
  });

  it('ignores stale root responses after an A-B-A switch', async () => {
    const requests: Array<{ root: string; resolve: (value: unknown) => void }> = [];
    apiMock.getGitStatus.mockImplementation((_id, input) => new Promise((resolve) => {
      requests.push({ root: input.root, resolve });
    }));
    const firstA = loadGitStatus('s1', { root: '/a' });
    const firstB = loadGitStatus('s1', { root: '/b' });
    const secondA = loadGitStatus('s1', { root: '/a' });
    const current = { branch: 'new-a', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null };

    requests[2]!.resolve(current);
    await secondA;
    requests[0]!.resolve({ ...current, branch: 'old-a' });
    await firstA;
    requests[1]!.resolve({ ...current, branch: 'b' });
    await firstB;

    expect(filesStore().gitStatusForRoot('s1', '/a')).toEqual(current);
    expect(filesStore().gitStatusForRoot('s1', '/b')?.branch).toBe('b');
  });
});

describe('filesStore loadFileDiff', () => {
  beforeEach(() => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.getFileDiff.mockResolvedValue({ path: 'src/a.ts', diff: '', truncated: false });
    apiMock.readFile.mockResolvedValue({ path: '/extra/src/a.ts', content: '', encoding: 'utf-8', size: 0, isBinary: false });
  });

  it('passes root to the diff request and full-text fallback', async () => {
    await loadFileDiff('src/a.ts', { root: '/extra' });

    expect(apiMock.getFileDiff).toHaveBeenCalledExactlyOnceWith(
      's1',
      'src/a.ts',
      { root: '/extra' },
      expect.objectContaining({ background: false }),
    );
    expect(apiMock.readFile).toHaveBeenCalledExactlyOnceWith('s1', {
      path: '/extra/src/a.ts',
      length: 10_485_760,
      allowExternalSymlinks: true,
    });
    expect(filesStore().fileDiffEmptyFile).toBe(true);
    expect(filesStore().selectedDiffRoot).toBe('/extra');
    filesStore().clearFileDiff();
    expect(filesStore().selectedDiffRoot).toBeUndefined();
  });

  it('keeps diff reads in the foreground and aborts superseded reads', async () => {
    await loadFileDiff('src/a.ts');
    const firstOptions = apiMock.getFileDiff.mock.calls[0]?.[3];
    await loadFileDiff('src/b.ts');
    const secondOptions = apiMock.getFileDiff.mock.calls[1]?.[3];

    expect(firstOptions?.background).toBe(false);
    expect(firstOptions?.signal.aborted).toBe(true);
    expect(secondOptions?.background).toBe(false);
    expect(secondOptions?.signal.aborted).toBe(false);
  });
});

describe('filesStore probeWorkspacePath', () => {
  it('probes a relative file through the session api', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockResolvedValue({});

    expect(await probeWorkspacePath('src/a.ts', 'file')).toBe(true);
    expect(apiMock.readFile).toHaveBeenCalledWith('s1', {
      path: 'src/a.ts',
      length: 1,
      allowExternalSymlinks: true,
    });
  });

  it('probes a relative folder through listDirectory', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.listDirectory.mockResolvedValue({ items: [] });

    expect(await probeWorkspacePath('src', 'folder')).toBe(true);
    expect(apiMock.listDirectory).toHaveBeenCalledWith('s1', {
      path: 'src',
      allowExternalSymlinks: true,
    });
  });

  it('returns false only for the path-not-found code', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 40409, msg: 'nope', requestId: 'r' }));
    expect(await probeWorkspacePath('src/a.ts', 'file')).toBe(false);

    apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 500, msg: 'boom', requestId: 'r' }));
    expect(await probeWorkspacePath('src/a.ts', 'file')).toBe(true);
  });

  it('reads absolute paths from the host without a session', async () => {
    apiMock.readHostFileContent.mockResolvedValue({ content: 'x' });

    expect(await probeWorkspacePath('/etc/hosts', 'file')).toBe(true);
    expect(apiMock.readHostFileContent).toHaveBeenCalledWith('/etc/hosts');
    expect(apiMock.readFile).not.toHaveBeenCalled();
  });

  it('resolves a relative path against the first visible workspace without a session', async () => {
    workspacesStore().workspaces = [{ id: 'ws1', root: '/repo/ws1', name: 'ws1', sessionCount: 0 }];
    apiMock.readHostFileContent.mockResolvedValue({ content: 'x' });

    expect(await probeWorkspacePath('docs/a.md', 'file')).toBe(true);
    expect(apiMock.readHostFileContent).toHaveBeenCalledWith('/repo/ws1/docs/a.md');
  });

  it('returns true when there is no workspace to resolve against', async () => {
    expect(await probeWorkspacePath('docs/a.md', 'file')).toBe(true);
    expect(apiMock.readHostFileContent).not.toHaveBeenCalled();
  });
});

describe('filesStore readFileContent', () => {
  const readResult = {
    path: 'a.txt',
    content: 'hello',
    encoding: 'utf-8' as const,
    mime: 'text/plain',
    isBinary: false,
    size: 5,
    truncated: false,
    etag: 'e1',
  };

  it('requests the protocol-max length so previews are not silently truncated', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockResolvedValue(readResult);

    const file = await readFileContent('a.txt');

    expect(apiMock.readFile).toHaveBeenCalledWith('s1', {
      path: 'a.txt',
      length: 10_485_760,
      allowExternalSymlinks: true,
    });
    expect(file).toMatchObject({ path: 'a.txt', truncated: false });
  });

  it('carries the truncated flag from the daemon response', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockResolvedValue({ ...readResult, truncated: true });

    const file = await readFileContent('a.txt');

    expect(file?.truncated).toBe(true);
  });

  it('rethrows FS_TOO_LARGE so the caller can fall back to a streamed read', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r' }));

    await expect(readFileContent('a.txt')).rejects.toMatchObject({ code: 41302 });
  });

  it('rethrows path-not-found and swallows other errors as null', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 40409, msg: 'nope', requestId: 'r' }));
    await expect(readFileContent('a.txt')).rejects.toMatchObject({ code: 40409 });

    apiMock.readFile.mockRejectedValue(new Error('boom'));
    expect(await readFileContent('a.txt')).toBeNull();
  });
});

describe('filesStore readWorkspaceFileBlob', () => {
  it('streams the file through the session download endpoint', async () => {
    sessionsStore().setActiveSessionId('s1');
    const blob = new Blob(['x'], { type: 'image/png' });
    apiMock.downloadSessionFile.mockResolvedValue(blob);

    expect(await readWorkspaceFileBlob('img/a.png')).toBe(blob);
    expect(apiMock.downloadSessionFile).toHaveBeenCalledWith('s1', 'img/a.png', {
      prefixBytes: undefined,
      allowExternalSymlinks: true,
    });
  });

  it('passes prefixBytes through for partial reads', async () => {
    sessionsStore().setActiveSessionId('s1');
    const blob = new Blob(['x'], { type: 'text/plain' });
    apiMock.downloadSessionFile.mockResolvedValue(blob);

    await readWorkspaceFileBlob('logs/a.log', { prefixBytes: 4096 });
    expect(apiMock.downloadSessionFile).toHaveBeenCalledWith('s1', 'logs/a.log', {
      prefixBytes: 4096,
      allowExternalSymlinks: true,
    });
  });

  it('streams a draft workspace file through the host download endpoint', async () => {
    workspacesStore().workspaces = [{ id: 'ws1', root: '/repo', name: 'repo', sessionCount: 0 }];
    workspacesStore().storedActiveWorkspaceId = 'ws1';
    const blob = new Blob(['x'], { type: 'image/png' });
    apiMock.downloadHostFile.mockResolvedValue(blob);

    expect(await readWorkspaceFileBlob('img/a.png', { prefixBytes: 4096 })).toBe(blob);
    expect(apiMock.downloadHostFile).toHaveBeenCalledWith('/repo/img/a.png', { prefixBytes: 4096 });
    expect(apiMock.downloadSessionFile).not.toHaveBeenCalled();
  });

  it('returns null without an active session or workspace', async () => {
    expect(await readWorkspaceFileBlob('img/a.png')).toBeNull();
    expect(apiMock.downloadSessionFile).not.toHaveBeenCalled();
    expect(apiMock.downloadHostFile).not.toHaveBeenCalled();
  });
});

describe('filesStore getFileDownloadUrl', () => {
  it('allows external symlinks in the session download URL', () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.getFileDownloadUrl.mockReturnValue('https://example.test/download');

    expect(getFileDownloadUrl('link/a.png')).toBe(
      'https://example.test/download',
    );
    expect(apiMock.getFileDownloadUrl).toHaveBeenCalledWith('s1', 'link/a.png', {
      allowExternalSymlinks: true,
    });
  });
});

describe('filesStore resolveImageUrl', () => {
  it('passes through remote and data urls untouched', async () => {
    expect(await resolveImageUrl('https://x/y.png')).toBe('https://x/y.png');
    expect(await resolveImageUrl('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(apiMock.readFile).not.toHaveBeenCalled();
  });

  it('reads a workspace-relative image through the session api', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockResolvedValue({
      isBinary: true,
      encoding: 'base64',
      mime: 'image/png',
      content: 'QUJD',
    });

    expect(await resolveImageUrl('assets/a.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readFile).toHaveBeenCalledWith('s1', {
      path: 'assets/a.png',
      length: 10_485_760,
      allowExternalSymlinks: true,
    });
  });

  it('returns the source when the read fails or the content is truncated', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockRejectedValue(new Error('boom'));
    expect(await resolveImageUrl('assets/a.png')).toBe('assets/a.png');

    apiMock.readFile.mockResolvedValue({ isBinary: true, encoding: 'base64', mime: 'image/png', content: 'QUJD', truncated: true });
    expect(await resolveImageUrl('assets/a.png')).toBe('assets/a.png');
  });

  it('maps an absolute path inside the session cwd to a relative read', async () => {
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app' } as never]);
    sessionsStore().setActiveSessionId('s1');
    apiMock.readFile.mockResolvedValue({
      isBinary: true,
      encoding: 'base64',
      mime: 'image/png',
      content: 'QUJD',
    });

    expect(await resolveImageUrl('/repo/app/assets/a.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readFile).toHaveBeenCalledWith('s1', {
      path: 'assets/a.png',
      length: 10_485_760,
      allowExternalSymlinks: true,
    });
    expect(apiMock.readHostFileContent).not.toHaveBeenCalled();
  });

  it('reads an absolute path outside the session cwd from the host', async () => {
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app' } as never]);
    sessionsStore().setActiveSessionId('s1');
    apiMock.readHostFileContent.mockResolvedValue({
      isBinary: true,
      encoding: 'base64',
      mime: 'image/png',
      content: 'QUJD',
    });

    expect(await resolveImageUrl('/elsewhere/a.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readHostFileContent).toHaveBeenCalledWith('/elsewhere/a.png');
    expect(apiMock.readFile).not.toHaveBeenCalled();
  });

  it('expands ~ through the session host and reads file URLs as local paths', async () => {
    const remoteApi = {
      getFsHome: vi.fn(async () => ({ home: '/home/remote-user', recentRoots: [] })),
      readHostFileContent: vi.fn(async () => ({ isBinary: true, encoding: 'base64', mime: 'image/png', content: 'QUJD' })),
    };
    const localApi = createFakeKimiWebApi(apiMock as unknown as KimiWebApi);
    initClientApi(createFakeKimiWebApi({
      ...apiMock,
      deviceApi: (hostId: string | undefined) => (hostId === 'ssh-1' ? remoteApi : localApi) as never,
    } as unknown as KimiWebApi));
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app', hostId: 'ssh-1' } as never]);
    sessionsStore().setActiveSessionId('s1');

    expect(await resolveImageUrl('~/Pictures/cat.png')).toBe('data:image/png;base64,QUJD');
    expect(remoteApi.getFsHome).toHaveBeenCalledTimes(1);
    expect(remoteApi.readHostFileContent).toHaveBeenCalledWith('/home/remote-user/Pictures/cat.png');

    remoteApi.readHostFileContent.mockClear();
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app' } as never]);
    apiMock.readHostFileContent.mockResolvedValue({ isBinary: true, encoding: 'base64', mime: 'image/png', content: 'QUJD' });
    expect(await resolveImageUrl('file:///Users/alice/My%20Cat.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readHostFileContent).toHaveBeenCalledWith('/Users/alice/My Cat.png');
  });

  it('reads an image written with a Windows home path from the home directory', async () => {
    initClientApi(createFakeKimiWebApi({
      ...apiMock,
      getFsHome: async () => ({ home: 'C:\\Users\\me', recentRoots: [] }),
    } as unknown as KimiWebApi));
    sessionsStore().setSessions([{ id: 's1', cwd: 'D:\\work' } as never]);
    sessionsStore().setActiveSessionId('s1');
    apiMock.readHostFileContent.mockResolvedValue({ isBinary: true, encoding: 'base64', mime: 'image/png', content: 'QUJD' });

    expect(await resolveImageUrl('~\\Pictures\\cat.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readHostFileContent).toHaveBeenCalledWith('C:\\Users\\me\\Pictures\\cat.png');
  });

  it('keeps literal percent names and Windows file URLs intact when reading from the host', async () => {
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app' } as never]);
    sessionsStore().setActiveSessionId('s1');
    apiMock.readHostFileContent.mockResolvedValue({ isBinary: true, encoding: 'base64', mime: 'image/png', content: 'QUJD' });

    expect(await resolveImageUrl('/repo/my%20cat.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readHostFileContent).toHaveBeenNthCalledWith(1, '/repo/my%20cat.png');

    expect(await resolveImageUrl('file:///D:/My%20Pics/cat.png')).toBe('data:image/png;base64,QUJD');
    expect(apiMock.readHostFileContent).toHaveBeenNthCalledWith(2, 'D:/My Pics/cat.png');
  });

  it('streams local images larger than the 10 MiB read limit as bounded object URLs', async () => {
    const createObjectURL = vi.fn(() => 'blob:large-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([{ id: 's1', cwd: '/repo/app' } as never]);
      sessionsStore().setActiveSessionId('s1');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      apiMock.downloadSessionFile.mockResolvedValue(new Blob(['x'], { type: 'image/png' }));

      expect(await resolveImageUrl('assets/big.png')).toBe('blob:large-image');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledWith('s1', 'assets/big.png', {
        allowExternalSymlinks: true,
        maxBytes: 50 * 1024 * 1024,
      });

      apiMock.readHostFileContent.mockRejectedValue(new FileTooLargeError({ size: 12 * 1024 * 1024, limit: 10_485_760 }));
      apiMock.downloadHostFile.mockRejectedValue(new FileTooLargeError({ size: 80 * 1024 * 1024, limit: 50 * 1024 * 1024 }));
      expect(await resolveImageUrl('/elsewhere/huge.png')).toBe('/elsewhere/huge.png');
    } finally {
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });

  it('deduplicates concurrent streamed blob requests for the same large local image', async () => {
    const createObjectURL = vi.fn(() => 'blob:shared-large-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([{ id: 's-dedup', cwd: '/repo/app' } as never]);
      sessionsStore().setActiveSessionId('s-dedup');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      let finishDownload!: (blob: Blob) => void;
      apiMock.downloadSessionFile.mockImplementation(() => new Promise<Blob>((resolve) => { finishDownload = resolve; }));

      const first = resolveImageUrl('assets/concurrent-big.png');
      const second = resolveImageUrl('assets/concurrent-big.png');
      await vi.waitFor(() => expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(1));
      finishDownload(new Blob(['shared'], { type: 'image/png' }));

      expect(await Promise.all([first, second])).toEqual(['blob:shared-large-image', 'blob:shared-large-image']);
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(1);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    } finally {
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });

  it('recovers after a synchronous throw while starting a streamed blob download', async () => {
    const createObjectURL = vi.fn(() => 'blob:recovered-large-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([{ id: 's-sync-throw', cwd: '/repo/app' } as never]);
      sessionsStore().setActiveSessionId('s-sync-throw');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      apiMock.downloadSessionFile
        .mockImplementationOnce(() => {
          throw new Error('host not ready');
        })
        .mockResolvedValueOnce(new Blob(['recovered'], { type: 'image/png' }));

      expect(await resolveImageUrl('assets/sync-throw-big.png')).toBe('assets/sync-throw-big.png');
      expect(await resolveImageUrl('assets/sync-throw-big.png')).toBe('blob:recovered-large-image');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    } finally {
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });

  it('defers LRU blob eviction release across the microtask turn so concurrent callers can retain evicted URLs', async () => {
    vi.useFakeTimers();
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:lru-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([{ id: 's-lru', cwd: '/repo/app' } as never]);
      sessionsStore().setActiveSessionId('s-lru');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      const resolvers: Array<(blob: Blob) => void> = [];
      let notifyAllStarted!: () => void;
      const allStarted = new Promise<void>((resolve) => { notifyAllStarted = resolve; });
      apiMock.downloadSessionFile.mockImplementation(() => new Promise<Blob>((resolve) => {
        resolvers.push(resolve);
        if (resolvers.length === 3) notifyAllStarted();
      }));

      const first = resolveImageUrl('assets/a.png');
      const second = resolveImageUrl('assets/b.png');
      const third = resolveImageUrl('assets/c.png');
      await allStarted;

      const bigBlob = (size: number) => ({ size, type: 'image/png' } as Blob);
      resolvers[0]!(bigBlob(30 * 1024 * 1024));
      resolvers[1]!(bigBlob(30 * 1024 * 1024));
      resolvers[2]!(bigBlob(30 * 1024 * 1024));

      const [urlA, urlB, urlC] = await Promise.all([first, second, third]);
      expect([urlA, urlB, urlC]).toEqual(['blob:lru-1', 'blob:lru-2', 'blob:lru-3']);
      expect(revokeObjectURL).not.toHaveBeenCalled();

      const releaseA = retainImageObjectUrl(urlA);
      expect(releaseA).toBeTypeOf('function');
      vi.advanceTimersByTime(0);
      expect(revokeObjectURL).not.toHaveBeenCalledWith(urlA);

      releaseA!();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(urlA);
    } finally {
      clearImageBlobCache();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('revokes unretained LRU-evicted blobs after the deferred macrotask completes', async () => {
    vi.useFakeTimers();
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:unretained-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([{ id: 's-lru-drop', cwd: '/repo/app' } as never]);
      sessionsStore().setActiveSessionId('s-lru-drop');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      apiMock.downloadSessionFile.mockImplementation(async () => ({ size: 30 * 1024 * 1024, type: 'image/png' } as Blob));

      const urlA = await resolveImageUrl('assets/a.png');
      await resolveImageUrl('assets/b.png');
      await resolveImageUrl('assets/c.png');
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(0);
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(urlA);
    } finally {
      clearImageBlobCache();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('invalidates individual blob URLs, session-scoped inside/outside blobs, and in-flight downloads cleanly', async () => {
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:inv-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([
        { id: 's1', cwd: '/repo/one' } as never,
        { id: 's2', cwd: '/repo/two' } as never,
      ]);
      sessionsStore().setActiveSessionId('s1');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      apiMock.readHostFileContent.mockRejectedValue(new FileTooLargeError({ size: 12 * 1024 * 1024, limit: 10_485_760 }));
      apiMock.downloadSessionFile.mockImplementation(async () => new Blob(['session'], { type: 'image/png' }));
      apiMock.downloadHostFile.mockImplementation(async () => new Blob(['host'], { type: 'image/png' }));

      const firstInside = await resolveImageUrl('assets/chart.png');
      expect(firstInside).toBe('blob:inv-1');
      expect(await resolveImageUrl('assets/chart.png')).toBe('blob:inv-1');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(1);

      invalidateImageBlobUrl(firstInside);
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(firstInside);

      const refreshedInside = await resolveImageUrl('assets/chart.png');
      expect(refreshedInside).toBe('blob:inv-2');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);

      const outsideS1 = await resolveImageUrl('/elsewhere/shared.png');
      expect(outsideS1).toBe('blob:inv-3');

      sessionsStore().setActiveSessionId('s2');
      const outsideS2 = await resolveImageUrl('/elsewhere/shared.png');
      expect(outsideS2).toBe('blob:inv-4');

      sessionsStore().setActiveSessionId('s1');
      let resolveInFlight!: (blob: Blob) => void;
      apiMock.downloadSessionFile.mockImplementationOnce(() => new Promise<Blob>((resolve) => { resolveInFlight = resolve; }));
      const inFlight = resolveImageUrl('assets/late.png');
      await vi.waitFor(() => expect(resolveInFlight).toBeTypeOf('function'));

      invalidateImageBlobsForSession('s1');
      expect(revokeObjectURL).toHaveBeenCalledWith(refreshedInside);
      expect(revokeObjectURL).toHaveBeenCalledWith(outsideS1);
      expect(revokeObjectURL).not.toHaveBeenCalledWith(outsideS2);

      resolveInFlight(new Blob(['stale'], { type: 'image/png' }));
      expect(await inFlight).toBe('assets/late.png');

      apiMock.downloadSessionFile.mockResolvedValueOnce(new Blob(['fresh'], { type: 'image/png' }));
      expect(await resolveImageUrl('assets/late.png')).toBe('blob:inv-5');
    } finally {
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });

  it('invalidates cached streamed blobs when a session moves to a different cwd', async () => {
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:move-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    const stop = observeSessionMoves();
    try {
      sessionsStore().setSessions([{ id: 's-move', cwd: '/repo/a' } as never]);
      sessionsStore().setActiveSessionId('s-move');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));
      apiMock.downloadSessionFile.mockImplementation(async () => new Blob(['moved'], { type: 'image/png' }));
      apiMock.getGitStatus.mockResolvedValue({ available: true, entries: [], pullRequest: null });

      const beforeMove = await resolveImageUrl('assets/shot.png');
      expect(beforeMove).toBe('blob:move-1');

      sessionsStore().setSessions([{ id: 's-move', cwd: '/repo/b' } as never]);
      await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(beforeMove));

      const afterMove = await resolveImageUrl('assets/shot.png');
      expect(afterMove).toBe('blob:move-2');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });

  it('retries an in-flight streamed blob on refresh invalidation and aborts on session switch', async () => {
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:refresh-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    try {
      sessionsStore().setSessions([
        { id: 's1', cwd: '/repo/one' } as never,
        { id: 's2', cwd: '/repo/two' } as never,
      ]);
      sessionsStore().setActiveSessionId('s1');
      apiMock.readFile.mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' }));

      let finishStale!: (blob: Blob) => void;
      let finishFresh!: (blob: Blob) => void;
      apiMock.downloadSessionFile
        .mockImplementationOnce(() => new Promise<Blob>((resolve) => { finishStale = resolve; }))
        .mockImplementationOnce(() => new Promise<Blob>((resolve) => { finishFresh = resolve; }));

      const firstCaller = resolveImageUrl('assets/chart.png');
      await vi.waitFor(() => expect(finishStale).toBeTypeOf('function'));

      invalidateImageBlobsForSession('s1', { reason: 'refresh' });
      const secondCaller = resolveImageUrl('assets/chart.png');
      await vi.waitFor(() => expect(finishFresh).toBeTypeOf('function'));

      finishStale(new Blob(['stale'], { type: 'image/png' }));
      finishFresh(new Blob(['fresh'], { type: 'image/png' }));

      expect(await Promise.all([firstCaller, secondCaller])).toEqual(['blob:refresh-1', 'blob:refresh-1']);
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
      expect(createObjectURL).toHaveBeenCalledTimes(1);

      let finishRead!: (err: unknown) => void;
      apiMock.readFile.mockImplementationOnce(() => new Promise((_resolve, reject) => { finishRead = reject; }));
      const switchedCall = resolveImageUrl('assets/other.png');
      await vi.waitFor(() => expect(finishRead).toBeTypeOf('function'));
      sessionsStore().setActiveSessionId('s2');
      finishRead(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r2' }));

      expect(await switchedCall).toBe('assets/other.png');
      expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
    } finally {
      clearImageBlobCache();
      vi.unstubAllGlobals();
    }
  });
});

describe('filesStore open/reveal failure reporting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports an openFile failure through the hook and returns false', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.openFile.mockRejectedValue(new Error('boom'));
    const failure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});

    expect(await openWorkspaceFile('a.ts', 3)).toBe(false);
    expect(failure).toHaveBeenCalledWith('openFile', expect.anything(), { sessionId: 's1' }, expect.anything());
  });

  it('returns true on a successful openFile', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.openFile.mockResolvedValue({});
    expect(await openWorkspaceFile('a.ts', 3)).toBe(true);
  });

  it('reports a revealFile failure through the hook and returns false', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.revealFile.mockRejectedValue(new Error('boom'));
    const failure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});

    expect(await revealWorkspaceFile('a.ts')).toBe(false);
    expect(failure).toHaveBeenCalledWith('revealFile', expect.anything(), { sessionId: 's1' }, expect.anything());
  });

  it('is a no-op without an active session', async () => {
    expect(await openWorkspaceFile('a.ts')).toBe(false);
    expect(await revealWorkspaceFile('a.ts')).toBe(false);
    expect(apiMock.openFile).not.toHaveBeenCalled();
    expect(apiMock.revealFile).not.toHaveBeenCalled();
  });
});

describe('filesStore file tree', () => {
  beforeEach(() => {
    filesStore().fileTreeBySession = {};
  });

  it('loads directory children into the per-session cache', async () => {
    const items = [{ path: 'src', name: 'src', kind: 'directory', modifiedAt: '2026-01-01' }];
    apiMock.listDirectory.mockResolvedValue({ items, truncated: false });

    await loadFileTreeChildren('s1', '.');

    expect(apiMock.listDirectory).toHaveBeenCalledWith('s1', {
      path: '.',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
    expect(filesStore().fileTreeBySession.s1?.children['.']).toEqual(items);
    expect(filesStore().fileTreeBySession.s1?.loading['.']).toBe(false);
    expect(filesStore().fileTreeBySession.s1?.failed['.']).toBe(false);
  });

  it('loads the draft workspace root without a session', async () => {
    const items = [
      { path: 'src', name: 'src', kind: 'directory', modifiedAt: '' },
      { path: 'link', name: 'link', kind: 'symlink', isDirectory: true, modifiedAt: '' },
      { path: 'README.md', name: 'README.md', kind: 'file', modifiedAt: '' },
    ];
    apiMock.listWorkspaceDirectory.mockResolvedValue({ items, truncated: false });

    await loadFileTreeChildren('workspace:/repo', '.', { root: '/repo' });

    expect(apiMock.listWorkspaceDirectory).toHaveBeenCalledWith('/repo', {
      path: '.',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
    expect(apiMock.suggestFiles).not.toHaveBeenCalled();
    expect(apiMock.listDirectory).not.toHaveBeenCalled();
    expect(filesStore().fileTreeBySession['workspace:/repo']?.children['.']).toEqual(items);
  });

  it('loads an absolute additional draft root and its direct children', async () => {
    const rootItems = [{ path: 'e.txt', name: 'e.txt', kind: 'file', modifiedAt: '' }];
    const childItems = [{ path: 'src/a.ts', name: 'a.ts', kind: 'file', modifiedAt: '' }];
    apiMock.listWorkspaceDirectory
      .mockResolvedValueOnce({ items: rootItems, truncated: false })
      .mockResolvedValueOnce({ items: childItems, truncated: false });

    await loadFileTreeChildren('workspace:/extra', '/extra', { root: '/extra' });
    await loadFileTreeChildren('workspace:/extra', '/extra/src', { root: '/extra' });

    expect(apiMock.listWorkspaceDirectory).toHaveBeenNthCalledWith(1, '/extra', {
      path: '/extra',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
    expect(apiMock.listWorkspaceDirectory).toHaveBeenNthCalledWith(2, '/extra', {
      path: '/extra/src',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
    expect(filesStore().fileTreeBySession['workspace:/extra']?.children['/extra']).toEqual(rootItems);
    expect(filesStore().fileTreeBySession['workspace:/extra']?.children['/extra/src']).toEqual(childItems);
  });

  it('uses the registered workspace ID for additional root loads, expansion and refresh', async () => {
    apiMock.listWorkspaceDirectory.mockResolvedValue({ items: [], truncated: false });
    const scope = { workspaceId: 'wm_1', root: '/extra' };

    await loadFileTreeChildren('workspace:wm_1', '/extra', scope);
    await toggleFileTreeDir('workspace:wm_1', '/extra/src', scope);
    await refreshFileTree('workspace:wm_1', scope);

    expect(apiMock.listWorkspaceDirectory.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const call of apiMock.listWorkspaceDirectory.mock.calls) expect(call[0]).toBe('wm_1');
  });

  it('loads only direct children when expanding a draft workspace directory', async () => {
    const items = [
      { path: 'src/nested', name: 'nested', kind: 'directory', modifiedAt: '' },
      { path: 'src/a.ts', name: 'a.ts', kind: 'file', modifiedAt: '' },
    ];
    apiMock.listWorkspaceDirectory.mockResolvedValue({ items, truncated: false });

    await toggleFileTreeDir('workspace:/repo', 'src', { root: '/repo' });

    expect(apiMock.listWorkspaceDirectory).toHaveBeenCalledWith('/repo', {
      path: 'src',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
    expect(filesStore().fileTreeBySession['workspace:/repo']?.children.src).toEqual(items);
  });

  it('remembers and validates file tree roots by workspace', () => {
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    const roots = ['/a', '/b'];

    expect(filesStore().resolveFileTreeRoot('w1', roots, '/cwd')).toBe('/a');
    filesStore().selectFileTreeRoot('w1', roots, '/b', '/cwd');
    expect(filesStore().resolveFileTreeRoot('w1', roots, '/cwd')).toBe('/b');
    expect(filesStore().fileTreeRootByWorkspace).toEqual({ w1: '/b' });

    filesStore().selectFileTreeRoot('w1', roots, '/b', '/cwd');
    filesStore().selectFileTreeRoot('w1', roots, '/outside', '/cwd');
    filesStore().selectFileTreeRoot(null, roots, '/a', '/cwd');
    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('file_tree_root_switched', {});

    expect(filesStore().resolveFileTreeRoot('w2', roots, '/cwd')).toBe('/a');
    filesStore().selectFileTreeRoot('w2', roots, '/b', '/cwd');
    expect(filesStore().resolveFileTreeRoot('w2', roots, '/cwd')).toBe('/b');
    expect(filesStore().resolveFileTreeRoot('w1', roots, '/cwd')).toBe('/b');
    expect(filesStore().resolveFileTreeRoot('w1', ['/a'], '/cwd')).toBe('/a');
    expect(filesStore().resolveFileTreeRoot('w1', [], '/cwd')).toBe('/cwd');
    expect(trackMock).toHaveBeenCalledTimes(2);
  });

  it('expands a directory lazily and collapses without refetching', async () => {
    apiMock.listDirectory.mockResolvedValue({ items: [], truncated: false });

    await toggleFileTreeDir('s1', 'src');
    expect(filesStore().fileTreeBySession.s1?.expanded.src).toBe(true);
    expect(apiMock.listDirectory).toHaveBeenCalledWith('s1', {
      path: 'src',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });

    await toggleFileTreeDir('s1', 'src');
    expect(filesStore().fileTreeBySession.s1?.expanded.src).toBeUndefined();

    await toggleFileTreeDir('s1', 'src');
    expect(apiMock.listDirectory).toHaveBeenCalledTimes(1);
  });

  it('expands a directory named like an Object.prototype member', async () => {
    apiMock.listDirectory.mockResolvedValue({ items: [], truncated: false });

    await toggleFileTreeDir('s1', 'constructor');

    expect(filesStore().fileTreeBySession.s1?.expanded['constructor']).toBe(true);
    expect(apiMock.listDirectory).toHaveBeenCalledWith('s1', {
      path: 'constructor',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
  });

  it('keeps the files-tab preview target per session and clears it with the tree', () => {
    filesStore().setFilePreviewTarget('s1', { path: 'a.ts' });
    expect(filesStore().filePreviewTargetOf('s1')).toEqual({ path: 'a.ts' });
    expect(filesStore().filePreviewTargetOf('s2')).toBeNull();

    filesStore().setFilePreviewTarget('s1', null);
    expect(filesStore().filePreviewTargetOf('s1')).toBeNull();

    filesStore().setFilePreviewTarget('s1', { path: 'b.ts' });
    filesStore().clearSessionFileTree('s1');
    expect(filesStore().filePreviewTargetOf('s1')).toBeNull();
  });

  it('keeps old children and marks failure when a refresh load fails', async () => {
    const items = [{ path: 'a.ts', name: 'a.ts', kind: 'file', modifiedAt: '' }];
    apiMock.listDirectory.mockResolvedValueOnce({ items, truncated: false });
    await loadFileTreeChildren('s1', '.');

    apiMock.listDirectory.mockRejectedValueOnce(new Error('boom'));
    await refreshFileTree('s1');

    const state = filesStore().fileTreeBySession.s1;
    expect(state?.children['.']).toEqual(items);
    expect(state?.failed['.']).toBe(true);
  });

  it('refreshes the root plus every expanded directory', async () => {
    apiMock.listDirectory.mockResolvedValue({ items: [], truncated: false });
    await toggleFileTreeDir('s1', 'src');
    apiMock.listDirectory.mockClear();

    await refreshFileTree('s1');

    const paths = apiMock.listDirectory.mock.calls.map((call) => (call[1] as { path: string }).path).sort();
    expect(paths).toEqual(['.', 'src']);
  });

  it('drops the cache of collapsed directories on refresh so re-expanding refetches', async () => {
    apiMock.listDirectory.mockResolvedValue({ items: [], truncated: false });
    await loadFileTreeChildren('s1', '.');
    await toggleFileTreeDir('s1', 'src');
    await toggleFileTreeDir('s1', 'src');
    apiMock.listDirectory.mockClear();

    await refreshFileTree('s1');

    expect(filesStore().fileTreeBySession.s1?.children.src).toBeUndefined();
    const paths = apiMock.listDirectory.mock.calls.map((call) => (call[1] as { path: string }).path);
    expect(paths).toEqual(['.']);

    await toggleFileTreeDir('s1', 'src');
    expect(apiMock.listDirectory).toHaveBeenCalledWith('s1', {
      path: 'src',
      showHidden: true,
      allowIgnoredGlobs: ['.tmp', '.tmp/**'],
      allowExternalSymlinks: true,
    });
  });

  it('does not issue duplicate loads for the same in-flight directory', async () => {
    let resolveLoad!: (value: unknown) => void;
    apiMock.listDirectory.mockImplementation(() => new Promise((resolve) => { resolveLoad = resolve; }));

    const first = loadFileTreeChildren('s1', '.');
    const second = loadFileTreeChildren('s1', '.');
    resolveLoad({ items: [], truncated: false });
    await Promise.all([first, second]);

    expect(apiMock.listDirectory).toHaveBeenCalledTimes(1);
  });

  it('clears per-session tree state', async () => {
    apiMock.listDirectory.mockResolvedValue({ items: [], truncated: false });
    await loadFileTreeChildren('s1', '.');

    filesStore().clearSessionFileTree('s1');

    expect(filesStore().fileTreeBySession.s1).toBeUndefined();
  });
});

describe('filesStore searchFiles', () => {
  it.each([null, 'missing'])('uses the visible workspace when the saved selection is %s', async (saved) => {
    workspacesStore().workspaces = [{ id: 'project', root: '/project', name: 'project', sessionCount: 0 }];
    workspacesStore().storedActiveWorkspaceId = saved;
    resetFilesSearch();
    apiMock.suggestFiles.mockResolvedValue({ items: [{ path: 'notes.txt', name: 'notes.txt', kind: 'file' }] });

    expect(await searchFiles('notes')).toEqual([{ path: 'notes.txt', name: 'notes.txt', kind: 'file', matchPositions: undefined }]);
    expect(apiMock.suggestFiles).toHaveBeenCalledWith('project', { query: 'notes', limit: 20 }, { signal: undefined });
  });

  it('searches only an explicitly selected absolute root', async () => {
    apiMock.suggestFilesAtRoots.mockResolvedValue({
      items: [{ path: 'src/notes.txt', name: 'notes.txt', kind: 'file', matchPositions: [4] }],
      truncated: false,
    });

    expect(await searchFiles('notes', { root: '/repo/B' })).toEqual([
      { path: 'src/notes.txt', name: 'notes.txt', kind: 'file', matchPositions: [4] },
    ]);
    expect(apiMock.suggestFilesAtRoots).toHaveBeenCalledWith(
      ['/repo/B'],
      { query: 'notes', limit: 20 },
      { signal: undefined },
    );
    expect(apiMock.suggestFiles).not.toHaveBeenCalled();
  });

  describe('for a selected session', () => {
    const request = [{ query: 'notes', limit: 20 }, { signal: undefined }];
    const inProject = { items: [{ path: 'src/in-project.txt', name: 'in-project.txt', kind: 'file' }], truncated: false };
    const atRoots = {
      items: [
        { path: 'in-session.txt', name: 'in-session.txt', kind: 'file' },
        { path: '/shared/extra.txt', name: 'extra.txt', kind: 'file' },
      ],
      truncated: false,
    };

    function selectSession(cwd: string, session: Record<string, unknown> = {}): void {
      sessionsStore().setSessions([{ id: 's1', workspaceId: 'wd_repo', cwd, ...session } as never]);
      sessionsStore().setActiveSessionId('s1');
    }

    async function suggestedPaths(): Promise<string[]> {
      return (await searchFiles('notes')).map((item) => item.path);
    }

    beforeEach(() => {
      resetFilesSearch();
      workspacesStore().hiddenWorkspaceIds = [];
      workspacesStore().workspaces = [
        { id: 'wd_repo', root: '/repo', name: 'repo', kind: 'implicit', additionalDirs: ['/shared'], sessionCount: 2 },
      ];
      apiMock.suggestFiles.mockResolvedValue(inProject);
      apiMock.suggestFilesAtRoots.mockResolvedValue(atRoots);
    });

    it.each([
      ['a worktree', '/repo-fix', ['/repo-fix', '/shared']],
      ['a subdirectory of the project', '/repo/src', ['/repo/src', '/shared']],
      ['a directory that used to be the project root and is still registered', '/shared', ['/shared', '/repo']],
    ])('completes from the working directory of a session in %s', async (_label, cwd, roots) => {
      selectSession(cwd);

      expect(await suggestedPaths()).toEqual(['in-session.txt', '/shared/extra.txt']);
      expect(apiMock.suggestFilesAtRoots).toHaveBeenCalledExactlyOnceWith(roots, ...request);
      expect(apiMock.suggestFiles).not.toHaveBeenCalled();
    });

    it.each(['/repo', '/repo/'])('asks for the project when the session runs in its root, spelled %s', async (cwd) => {
      selectSession(cwd);

      expect(await suggestedPaths()).toEqual(['src/in-project.txt']);
      expect(apiMock.suggestFiles).toHaveBeenCalledExactlyOnceWith('wd_repo', ...request);
      expect(apiMock.suggestFilesAtRoots).not.toHaveBeenCalled();
    });

    it('asks for the project on the draft page even though its sessions run elsewhere', async () => {
      selectSession('/repo-fix');
      sessionsStore().setActiveSessionId(undefined);
      workspacesStore().selectWorkspace('wd_repo');

      expect(await suggestedPaths()).toEqual(['src/in-project.txt']);
      expect(apiMock.suggestFilesAtRoots).not.toHaveBeenCalled();
    });

    it('completes from the working directory alone while the project of the session is not listed', async () => {
      workspacesStore().workspaces = [];
      selectSession('/repo-fix');

      expect(await suggestedPaths()).toEqual(['in-session.txt', '/shared/extra.txt']);
      expect(apiMock.suggestFilesAtRoots).toHaveBeenCalledExactlyOnceWith(['/repo-fix'], ...request);
    });

    it('completes from the working directory when its only additional directory is rejected', async () => {
      apiMock.suggestFilesAtRoots.mockImplementation(async (roots: readonly string[]) => {
        if (roots.includes('/shared')) throw new DaemonApiError({ code: 40409, msg: 'root not found: /shared', requestId: 'r1' });
        return atRoots;
      });
      selectSession('/repo-fix');

      expect(await suggestedPaths()).toEqual(['in-session.txt', '/shared/extra.txt']);
      expect(apiMock.suggestFilesAtRoots.mock.calls.map(([roots]) => roots)).toEqual([['/repo-fix', '/shared'], ['/shared'], ['/repo-fix']]);
    });

    it('keeps the other additional directories when one of them is gone', async () => {
      workspacesStore().workspaces = [
        { id: 'wd_repo', root: '/repo', name: 'repo', kind: 'implicit', additionalDirs: ['/gone', '/shared'], sessionCount: 2 },
      ];
      apiMock.suggestFilesAtRoots.mockImplementation(async (roots: readonly string[]) => {
        if (roots.includes('/gone')) throw new DaemonApiError({ code: 40409, msg: 'root not found: /gone', requestId: 'r1' });
        return atRoots;
      });
      selectSession('/repo-fix');

      expect(await suggestedPaths()).toEqual(['in-session.txt', '/shared/extra.txt']);
      expect(apiMock.suggestFilesAtRoots.mock.calls.at(-1)).toEqual([['/repo-fix', '/shared'], ...request]);
    });

    it('does not publish previews from single-root reachability probes', async () => {
      apiMock.suggestFilesAtRoots.mockImplementation(async (
        roots: readonly string[],
        _input: { query: string; limit?: number },
        opts?: { onPreview?: (result: unknown) => void },
      ) => {
        if (roots.includes('/gone')) throw new DaemonApiError({ code: 40409, msg: 'root not found: /gone', requestId: 'r1' });
        if (roots.length === 1 && roots[0] === '/shared') {
          opts?.onPreview?.({ items: [{ path: 'probe-relative.txt', name: 'probe-relative.txt', kind: 'file' }], truncated: true });
        }
        return atRoots;
      });
      workspacesStore().workspaces = [
        { id: 'wd_repo', root: '/repo', name: 'repo', kind: 'implicit', additionalDirs: ['/gone', '/shared'], sessionCount: 2 },
      ];
      selectSession('/repo-fix');
      const onPreview = vi.fn();

      expect(await searchFiles('notes', { onPreview })).toEqual([
        { path: 'in-session.txt', name: 'in-session.txt', kind: 'file', matchPositions: undefined },
        { path: '/shared/extra.txt', name: 'extra.txt', kind: 'file', matchPositions: undefined },
      ]);
      expect(onPreview).not.toHaveBeenCalled();
    });

    it('suggests nothing when the working directory is gone', async () => {
      apiMock.suggestFilesAtRoots.mockRejectedValue(
        new DaemonApiError({ code: 40409, msg: 'root not found: /repo-fix', requestId: 'r1' }),
      );
      selectSession('/repo-fix');

      expect(await suggestedPaths()).toEqual([]);
      expect(apiMock.suggestFiles).not.toHaveBeenCalled();
    });

    it('asks the SSH host that runs the session', async () => {
      const remote = { suggestFilesAtRoots: vi.fn().mockResolvedValue(atRoots) };
      initClientApi(createFakeKimiWebApi({ ...apiMock, deviceApi: (hostId?: string) => (hostId === 'devbox' ? remote : apiMock) } as never));
      setKimiClientDeps({
        t: (key) => key,
      });
      workspacesStore().workspaces = [
        { id: 'wm_remote', root: '/home/me/repo', name: 'repo', kind: 'managed', additionalDirs: [], sessionCount: 1, hostId: 'devbox' },
      ];
      selectSession('/home/me/repo-fix', { workspaceId: 'wm_remote', hostId: 'devbox' });

      expect(await suggestedPaths()).toEqual(['in-session.txt', '/shared/extra.txt']);
      expect(remote.suggestFilesAtRoots).toHaveBeenCalledExactlyOnceWith(['/home/me/repo-fix'], ...request);
      expect(apiMock.suggestFilesAtRoots).not.toHaveBeenCalled();
    });
  });
});
