import { describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { DaemonApiError, FileTooLargeError } from '@moonshot-ai/app-core/api';
import { useFilePreview, type FilePreviewClient } from '../src/composables/useFilePreview';

function makeClient(overrides: Partial<FilePreviewClient>): FilePreviewClient {
  return {
    status: ref({ cwd: '/ws/a' }),
    getFileDownloadUrl: () => null,
    getFsHome: vi.fn(async () => ({ home: '', recentRoots: [] })),
    createHostFileMediaSource: vi.fn(),
    createWorkspaceFileMediaSource: vi.fn(),
    readHostFileBlob: vi.fn(),
    readHostFileContent: vi.fn(),
    readFileContent: vi.fn(),
    readWorkspaceFileBlob: vi.fn(),
    openWorkspaceFile: vi.fn(),
    revealWorkspaceFile: vi.fn(),
    ...overrides,
  };
}

const t = (key: string, params?: Record<string, unknown>) => (params?.path ? `${key} ${params.path}` : key);

function notFoundError(): DaemonApiError {
  return new DaemonApiError({ code: 40409, msg: 'not found', requestId: 'r' });
}

function tooLargeError(): DaemonApiError {
  return new DaemonApiError({ code: 41302, msg: 'file too large: logs/huge.log (26214400 bytes > 10485760)', requestId: 'r' });
}

function textBlob(text: string, type = 'text/plain'): Blob {
  return new Blob([text], { type });
}

describe('useFilePreview not-found errors', () => {
  it('reports the attempted workspace path when a relative path is missing', async () => {
    const client = makeClient({ readFileContent: vi.fn().mockRejectedValue(notFoundError()) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'package.json' });
    expect(client.readFileContent).toHaveBeenCalledWith('package.json');
    expect(preview.previewError.value).toBe('filePreview.errors.notFoundInWorkspace /ws/a/package.json');
  });

  it('falls back to the generic message when cwd is empty', async () => {
    const client = makeClient({ status: ref({ cwd: '' }), readFileContent: vi.fn().mockRejectedValue(notFoundError()) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'package.json' });
    expect(preview.previewError.value).toBe('filePreview.errors.notFound');
  });

  it('keeps the generic message for host-read misses outside the workspace', async () => {
    const client = makeClient({ readHostFileContent: vi.fn().mockRejectedValue(notFoundError()) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: '/other/proj/package.json' });
    expect(client.readHostFileContent).toHaveBeenCalledWith('/other/proj/package.json');
    expect(preview.previewError.value).toBe('filePreview.errors.notFound');
  });

  it('preserves the assumed flag on the preview target', async () => {
    const client = makeClient({
      readFileContent: vi.fn().mockResolvedValue({
        path: 'package.json',
        content: '{}',
        encoding: 'utf-8',
        mime: 'application/json',
        isBinary: false,
        size: 2,
      }),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'package.json', assumed: true });
    expect(preview.previewTarget.value?.assumed).toBe(true);
    expect(preview.previewError.value).toBeNull();
  });
});

describe('useFilePreview tilde paths', () => {
  it('expands the home directory before reading a file outside the workspace', async () => {
    const getFsHome = vi.fn(async () => ({ home: '/Users/test', recentRoots: [] }));
    const readHostFileContent = vi.fn(async (path: string) => ({
      path,
      content: '# Rules',
      encoding: 'utf-8' as const,
      mime: 'text/markdown',
      isBinary: false,
      size: 7,
    }));
    const client = makeClient({ getFsHome, readHostFileContent });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: '~/agent-workspace/rules/common.md' });

    expect(getFsHome).toHaveBeenCalledOnce();
    expect(readHostFileContent).toHaveBeenCalledWith('/Users/test/agent-workspace/rules/common.md');
    expect(preview.previewError.value).toBeNull();
    expect(preview.previewFile.value?.path).toBe('/Users/test/agent-workspace/rules/common.md');
    expect(preview.previewAbsolutePath.value).toBe('/Users/test/agent-workspace/rules/common.md');
  });

  it('normalizes an expanded Windows home directory', async () => {
    const getFsHome = vi.fn(async () => ({ home: 'C:\\Users\\test', recentRoots: [] }));
    const readHostFileContent = vi.fn(async (path: string) => ({
      path,
      content: '# Rules',
      encoding: 'utf-8' as const,
      mime: 'text/markdown',
      isBinary: false,
      size: 7,
    }));
    const client = makeClient({ status: ref({ cwd: 'C:\\work' }), getFsHome, readHostFileContent });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: '~/agent-workspace/rules/common.md' });

    expect(readHostFileContent).toHaveBeenCalledWith('C:/Users/test/agent-workspace/rules/common.md');
    expect(preview.previewError.value).toBeNull();
    expect(preview.previewAbsolutePath.value).toBe('C:/Users/test/agent-workspace/rules/common.md');
  });
});

describe('useFilePreview image and PDF Blobs', () => {
  it('loads raster images as bounded Blobs without reading encoded file content', async () => {
    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'poster/page-1.png' });
    expect(client.readWorkspaceFileBlob).toHaveBeenCalledWith('poster/page-1.png', { maxBytes: 10_485_760, signal: expect.any(AbortSignal) });
    expect(client.readFileContent).not.toHaveBeenCalled();
    expect(preview.previewFile.value).toMatchObject({
      path: 'poster/page-1.png',
      mime: 'image/png',
      isBinary: true,
      size: blob.size,
    });
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewMediaUrl.value).toBeNull();
    expect(preview.previewError.value).toBeNull();
  });

  it('loads PDFs as Blobs without a preview byte limit', async () => {
    const blob = new Blob(['%PDF-1.7'], { type: 'application/pdf' });
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'docs/report.pdf' });
    expect(client.readWorkspaceFileBlob).toHaveBeenCalledWith('docs/report.pdf', { signal: expect.any(AbortSignal) });
    expect(client.readFileContent).not.toHaveBeenCalled();
    expect(preview.previewFile.value?.mime).toBe('application/pdf');
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('clears the previous Blob when the preview closes', async () => {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'a.png' });
    expect(preview.previewBlob.value).toBe(blob);
    preview.closeFilePreview();
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewTarget.value).toBeNull();
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('aborts an image read and ignores its late Blob when its scope is disposed', async () => {
    const pendingBlob = Promise.withResolvers<Blob>();
    const readWorkspaceFileBlob = vi.fn<FilePreviewClient['readWorkspaceFileBlob']>().mockReturnValue(pendingBlob.promise);
    const client = makeClient({ readWorkspaceFileBlob });
    const scope = effectScope();
    const preview = scope.run(() => useFilePreview({ client, t }))!;
    const pending = preview.openFilePreview({ path: 'a.png' });
    scope.stop();
    expect(readWorkspaceFileBlob.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    pendingBlob.resolve(new Blob([new Uint8Array([1])], { type: 'image/png' }));
    await pending;
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewTarget.value).toBeNull();
    expect(preview.previewMediaUrl.value).toBeNull();
  });
});

describe('useFilePreview unified document previews', () => {
  const byteLimit = 10 * 1024 * 1024;

  it('loads XLSX files through the unified preview by default', async () => {
    const blob = new Blob(['spreadsheet'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'forecast.xlsx' });

    expect(client.readWorkspaceFileBlob).toHaveBeenCalledWith('forecast.xlsx', { maxBytes: byteLimit, signal: expect.any(AbortSignal) });
    expect(preview.previewFile.value).toMatchObject({ path: 'forecast.xlsx', content: '', mime: blob.type, isBinary: true, size: blob.size });
    expect(preview.previewBlob.value).toBe(blob);
    expect(client.readFileContent).not.toHaveBeenCalled();
  });

  it('reads an absolute PDF outside the workspace from its host with no byte limit', async () => {
    const blob = new Blob([new Uint8Array(byteLimit + 1)], { type: 'application/pdf' });
    const readHostFileBlob = vi.fn().mockResolvedValue(blob);
    const client = makeClient({ readHostFileBlob });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: '/shared/guide.PDF' });

    expect(readHostFileBlob).toHaveBeenCalledWith('/shared/guide.PDF', { signal: expect.any(AbortSignal) });
    expect(client.readHostFileContent).not.toHaveBeenCalled();
    expect(client.readWorkspaceFileBlob).not.toHaveBeenCalled();
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewFile.value).toMatchObject({ path: '/shared/guide.PDF', content: '', isBinary: true, size: byteLimit + 1 });
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it.each([
    { path: 'proposal', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', host: false },
    { path: '/shared/guide', mime: 'application/pdf', host: true },
  ])('keeps the recognized MIME when $path has no extension and downloads as generic binary', async ({ path, mime, host }) => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/octet-stream' });
    const readContent = vi.fn().mockResolvedValue({ path, content: 'AQID', encoding: 'base64', mime, isBinary: true, size: 3 });
    const readBlob = vi.fn().mockResolvedValue(blob);
    const client = makeClient(host
      ? { readHostFileContent: readContent, readHostFileBlob: readBlob }
      : { readFileContent: readContent, readWorkspaceFileBlob: readBlob });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path });

    expect(preview.previewFile.value).toMatchObject({ path, mime, content: '', isBinary: true });
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewError.value).toBeNull();
  });

  it.each(['draft.csv', 'proposal.docx'])('previews inline content for %s as Markdown without reading the file', async (path) => {
    const client = makeClient({});
    const preview = useFilePreview({ client, t });
    const content = '# Draft\n\nReview the outline.';

    await preview.openFilePreview({ path, content });

    expect(preview.previewFile.value).toMatchObject({ path, content, mime: 'text/markdown', isBinary: false });
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewError.value).toBeNull();
    expect(client.readFileContent).not.toHaveBeenCalled();
    expect(client.readWorkspaceFileBlob).not.toHaveBeenCalled();
    await expect(preview.downloadPreviewFile()).resolves.toBeNull();
  });

  it('opens Office at the exact cap and reports oversized Office without a partial preview', async () => {
    const blob = new Blob([new Uint8Array(byteLimit)]);
    const readWorkspaceFileBlob = vi.fn().mockResolvedValueOnce(blob).mockRejectedValueOnce(
      new FileTooLargeError({ size: byteLimit + 1, limit: byteLimit }),
    );
    const client = makeClient({ readWorkspaceFileBlob });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'forecast.XLSX' });
    expect(readWorkspaceFileBlob).toHaveBeenCalledWith('forecast.XLSX', { maxBytes: byteLimit, signal: expect.any(AbortSignal) });
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewFile.value).toMatchObject({ content: '', isBinary: true, size: byteLimit });

    await preview.openFilePreview({ path: 'big.pptx' });
    expect(readWorkspaceFileBlob).toHaveBeenCalledTimes(2);
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewError.value).toBe('filePreview.errors.tooLarge');
  });

  it('keeps the exact UTF-8 CSV source and the complete Blob', async () => {
    const source = '\uFEFFname,note\r\n测试,"a\nb"\r\n';
    const blob = textBlob(source, 'text/csv');
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'table.csv', line: 3 });

    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewFile.value).toMatchObject({ content: source, encoding: 'utf-8', isBinary: false });
    expect(preview.previewTarget.value?.line).toBe(3);
  });

  it('shows only an explicitly truncated CSV source when a full read exceeds the cap', async () => {
    const prefix = 'name,note\n测试,example\n';
    const readWorkspaceFileBlob = vi.fn()
      .mockRejectedValueOnce(new FileTooLargeError({ size: byteLimit + 1, limit: byteLimit }))
      .mockResolvedValueOnce(textBlob(prefix));
    const client = makeClient({ readWorkspaceFileBlob });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'table.csv' });

    expect(readWorkspaceFileBlob).toHaveBeenNthCalledWith(1, 'table.csv', { maxBytes: byteLimit, signal: expect.any(AbortSignal) });
    expect(readWorkspaceFileBlob).toHaveBeenNthCalledWith(2, 'table.csv', { prefixBytes: byteLimit, signal: expect.any(AbortSignal) });
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toMatchObject({ path: 'table.csv', content: prefix, truncated: true, encoding: 'utf-8' });
    expect(preview.previewError.value).toBeNull();
  });

  it('downloads the complete workspace file after a partial preview and the original host file after a failed preview', async () => {
    const original = textBlob('name,note\nrow,complete\n');
    const readWorkspaceFileBlob = vi.fn()
      .mockRejectedValueOnce(new FileTooLargeError({ size: byteLimit + 1, limit: byteLimit }))
      .mockResolvedValueOnce(textBlob('name,note\n'))
      .mockResolvedValueOnce(original);
    const readHostFileBlob = vi.fn().mockRejectedValueOnce(new Error('Preview unavailable')).mockResolvedValueOnce(original);
    const client = makeClient({ readHostFileBlob, readWorkspaceFileBlob });
    const preview = useFilePreview({ client, t, root: ref('/ws/b') });

    await preview.openFilePreview({ path: 'table.csv' });
    expect(preview.previewFile.value?.truncated).toBe(true);
    await expect(preview.downloadPreviewFile()).resolves.toBe(original);
    expect(readWorkspaceFileBlob).toHaveBeenLastCalledWith('/ws/b/table.csv');

    await preview.openFilePreview({ path: '/shared/report.docx' });
    expect(preview.previewError.value).toBe('Preview unavailable');
    await expect(preview.downloadPreviewFile()).resolves.toBe(original);
    expect(readHostFileBlob).toHaveBeenLastCalledWith('/shared/report.docx');
  });

  it('aborts superseded document reads and ignores a late Blob after close', async () => {
    const first = Promise.withResolvers<Blob>();
    const second = Promise.withResolvers<Blob>();
    const readWorkspaceFileBlob = vi.fn<FilePreviewClient['readWorkspaceFileBlob']>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const client = makeClient({ readWorkspaceFileBlob });
    const preview = useFilePreview({ client, t });

    const loadingFirst = preview.openFilePreview({ path: 'first.docx' });
    const loadingSecond = preview.openFilePreview({ path: 'second.xlsx' });
    expect(readWorkspaceFileBlob.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    first.resolve(textBlob('outdated'));
    await loadingFirst;
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewLoading.value).toBe(true);

    preview.closeFilePreview();
    expect(readWorkspaceFileBlob.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    second.resolve(textBlob('closed'));
    await loadingSecond;
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewTarget.value).toBeNull();
  });

  it('keeps the previous Blob and reports a failed refresh', async () => {
    const blob = textBlob('original');
    const failed = Promise.withResolvers<Blob>();
    const client = makeClient({
      readWorkspaceFileBlob: vi.fn().mockResolvedValueOnce(blob).mockReturnValueOnce(failed.promise),
    });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'report.docx' });
    const loaded = preview.previewLoadedSeq.value;
    const refresh = preview.openFilePreview({ path: 'report.docx' }, { preserveCurrent: true });
    expect(preview.previewRefreshing.value).toBe(true);
    failed.reject(new Error('File unavailable'));
    await refresh;

    expect(preview.previewFile.value?.path).toBe('report.docx');
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewLoadedSeq.value).toBe(loaded);
    expect(preview.previewError.value).toBeNull();
    expect(preview.previewRefreshError.value).toBe('File unavailable');
    expect(preview.previewRefreshing.value).toBe(false);
  });

  it('refreshes the same PDF while preserving its current Blob until the replacement loads', async () => {
    const blob = textBlob('%PDF-1.7 original', 'application/pdf');
    const updated = textBlob('%PDF-1.7 updated', 'application/pdf');
    const pendingBlob = Promise.withResolvers<Blob>();
    const readWorkspaceFileBlob = vi.fn<FilePreviewClient['readWorkspaceFileBlob']>()
      .mockResolvedValueOnce(blob).mockReturnValueOnce(pendingBlob.promise);
    const client = makeClient({ readWorkspaceFileBlob });
    const scope = effectScope();
    const preview = scope.run(() => useFilePreview({ client, t }))!;
    try {
      await preview.openFilePreview({ path: 'report.pdf' });
      expect(preview.previewBlob.value).toBe(blob);
      preview.refreshFilePreview();
      expect(preview.previewRefreshing.value).toBe(true);
      expect(preview.previewBlob.value).toBe(blob);
      expect(readWorkspaceFileBlob).toHaveBeenNthCalledWith(2, 'report.pdf', { signal: expect.any(AbortSignal) });

      pendingBlob.resolve(updated);
      await vi.waitFor(() => expect(preview.previewRefreshing.value).toBe(false));
      expect(preview.previewBlob.value).toBe(updated);
      expect(preview.previewTarget.value?.path).toBe('report.pdf');
      expect(preview.previewMediaUrl.value).toBeNull();
      expect(preview.previewRefreshError.value).toBeNull();
    } finally {
      scope.stop();
    }
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
  });
});

describe('useFilePreview unified media previews', () => {
  const source = () => ({
    url: 'https://example.test/api/v1/fs:download?media_preview_token=sample-grant',
    mime: 'video/mp4',
    size: 1024 * 1024 * 300,
    release: vi.fn(async () => {}),
  });

  it.each([
    { path: 'clips/demo.mp4', host: false },
    { path: '/shared/demo.mp4', host: true },
  ])('loads $path from a scoped streaming URL without materializing a Blob', async ({ path, host }) => {
    const media = source();
    const createMedia = vi.fn().mockResolvedValue(media);
    const client = makeClient(host
      ? { createHostFileMediaSource: createMedia }
      : { createWorkspaceFileMediaSource: createMedia });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path });

    expect(createMedia).toHaveBeenCalledWith(path);
    expect(preview.previewMediaUrl.value).toBe(media.url);
    expect(preview.previewFile.value).toMatchObject({ path, mime: media.mime, size: media.size, content: '', isBinary: true });
    expect(preview.previewBlob.value).toBeNull();
    expect(client.readFileContent).not.toHaveBeenCalled();
    expect(client.readHostFileContent).not.toHaveBeenCalled();
    expect(client.readWorkspaceFileBlob).not.toHaveBeenCalled();
    expect(client.readHostFileBlob).not.toHaveBeenCalled();
    preview.closeFilePreview();
    expect(media.release).toHaveBeenCalledOnce();
  });

  it('uses the selected workspace root and releases the lease when its owner is disposed', async () => {
    const media = { ...source(), mime: 'audio/mpeg' };
    const client = makeClient({ createWorkspaceFileMediaSource: vi.fn().mockResolvedValue(media) });
    const scope = effectScope();
    const preview = scope.run(() => useFilePreview({ client, t, root: ref('/ws/b') }))!;

    await preview.openFilePreview({ path: 'audio/sample.mp3' });

    expect(client.createWorkspaceFileMediaSource).toHaveBeenCalledWith('/ws/b/audio/sample.mp3');
    expect(preview.previewFile.value?.mime).toBe('audio/mpeg');
    scope.stop();
    expect(media.release).toHaveBeenCalledOnce();
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('releases a grant that arrives after its preview has closed', async () => {
    const media = source();
    const pending = Promise.withResolvers<ReturnType<typeof source>>();
    const client = makeClient({ createWorkspaceFileMediaSource: vi.fn().mockReturnValue(pending.promise) });
    const preview = useFilePreview({ client, t });
    const opening = preview.openFilePreview({ path: 'demo.mp4' });

    preview.closeFilePreview();
    pending.resolve(media);
    await opening;

    expect(media.release).toHaveBeenCalledOnce();
    expect(preview.previewTarget.value).toBeNull();
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('keeps the current playback source on a failed refresh and releases it when a new source replaces it', async () => {
    const first = source();
    const second = { ...source(), url: 'https://example.test/api/v1/fs:download?media_preview_token=next-grant' };
    const client = makeClient({
      createWorkspaceFileMediaSource: vi.fn().mockResolvedValueOnce(first)
        .mockRejectedValueOnce(new Error('File unavailable')).mockResolvedValueOnce(second),
    });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'demo.mp4' });
    await preview.openFilePreview({ path: 'demo.mp4' }, { preserveCurrent: true });

    expect(preview.previewMediaUrl.value).toBe(first.url);
    expect(preview.previewRefreshError.value).toBe('File unavailable');
    expect(first.release).not.toHaveBeenCalled();

    await preview.openFilePreview({ path: 'demo.mp4' }, { preserveCurrent: true });

    expect(first.release).toHaveBeenCalledOnce();
    expect(preview.previewMediaUrl.value).toBe(second.url);
    expect(preview.previewRefreshError.value).toBeNull();
    preview.closeFilePreview();
  });

  it('retains the binary file fallback for an unsupported preview format', async () => {
    const file = { path: 'data.bin', content: 'AA==', encoding: 'base64', mime: 'application/octet-stream', isBinary: true, size: 1 };
    const client = makeClient({ readFileContent: vi.fn().mockResolvedValue(file) });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: file.path });

    expect(preview.previewFile.value).toEqual(file);
    expect(client.createWorkspaceFileMediaSource).not.toHaveBeenCalled();
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('bounds unified image reads and keeps full download and external open available after an oversized image is rejected', async () => {
    const size = 10 * 1024 * 1024;
    const blob = new Blob(['image'], { type: 'image/png' });
    const original = new Blob([new Uint8Array(size + 1)], { type: 'image/png' });
    const readWorkspaceFileBlob = vi.fn()
      .mockResolvedValueOnce(blob)
      .mockRejectedValueOnce(new FileTooLargeError({ size: original.size, limit: size }))
      .mockResolvedValueOnce(original);
    const openWorkspaceFile = vi.fn(async () => true);
    const client = makeClient({ readWorkspaceFileBlob, openWorkspaceFile });
    const preview = useFilePreview({ client, t });

    await preview.openFilePreview({ path: 'sample.png' });
    expect(client.readWorkspaceFileBlob).toHaveBeenCalledWith('sample.png', { maxBytes: size, signal: expect.any(AbortSignal) });
    expect(preview.previewBlob.value).toBe(blob);
    await preview.openFilePreview({ path: 'large.png' });
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewError.value).toBe('filePreview.errors.tooLarge');
    expect(readWorkspaceFileBlob).toHaveBeenNthCalledWith(2, 'large.png', { maxBytes: size, signal: expect.any(AbortSignal) });

    await expect(preview.downloadPreviewFile()).resolves.toBe(original);
    expect(readWorkspaceFileBlob).toHaveBeenCalledTimes(3);
    expect(readWorkspaceFileBlob).toHaveBeenLastCalledWith('large.png');
    expect(preview.previewExternalActions.value).toBe(true);
    expect(preview.previewAbsolutePath.value).toBe('/ws/a/large.png');
    preview.openPreviewInEditor();
    expect(openWorkspaceFile).toHaveBeenCalledExactlyOnceWith('large.png', undefined);
  });
});

describe('useFilePreview oversized text files', () => {
  it('shows the leading slice with a truncated flag when fs:read rejects with FS_TOO_LARGE', async () => {
    const client = makeClient({
      readFileContent: vi.fn().mockRejectedValue(tooLargeError()),
      readWorkspaceFileBlob: vi.fn().mockResolvedValue(textBlob('x'.repeat(2048))),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'logs/huge.log' });
    expect(client.readWorkspaceFileBlob).toHaveBeenCalledWith('logs/huge.log', { prefixBytes: 10_485_760 });
    expect(preview.previewError.value).toBeNull();
    expect(preview.previewFile.value).toMatchObject({
      path: 'logs/huge.log',
      encoding: 'utf-8',
      truncated: true,
      size: 26214400,
    });
    expect(preview.previewFile.value?.content).toHaveLength(2048);
  });

  it('falls back to the blob size when the error message carries no total', async () => {
    const client = makeClient({
      readFileContent: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r' })),
      readWorkspaceFileBlob: vi.fn().mockResolvedValue(textBlob('x'.repeat(2048))),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'logs/huge.log' });
    expect(preview.previewFile.value?.size).toBe(2048);
  });

  it('slices the stream down to the preview byte cap', async () => {
    const oversized = 'y'.repeat(11 * 1024 * 1024);
    const client = makeClient({
      readFileContent: vi.fn().mockRejectedValue(tooLargeError()),
      readWorkspaceFileBlob: vi.fn().mockResolvedValue(textBlob(oversized)),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'logs/huge.log' });
    expect(preview.previewFile.value?.truncated).toBe(true);
    expect(preview.previewFile.value?.content.length).toBeLessThanOrEqual(10_485_760);
  });

  it('reports tooLarge instead of a preview when the stream is octet-stream without NUL bytes', async () => {
    const binary = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'application/octet-stream' });
    const client = makeClient({
      readFileContent: vi.fn().mockRejectedValue(tooLargeError()),
      readWorkspaceFileBlob: vi.fn().mockResolvedValue(binary),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'data/huge.dat' });
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewError.value).toBe('filePreview.errors.tooLarge');
  });

  it('reports tooLarge instead of a preview when the oversized file is binary', async () => {
    const binary = new Blob([new Uint8Array([0, 1, 2, 3])], { type: 'text/plain' });
    const client = makeClient({
      readFileContent: vi.fn().mockRejectedValue(tooLargeError()),
      readWorkspaceFileBlob: vi.fn().mockResolvedValue(binary),
    });
    const preview = useFilePreview({ client, t });
    await preview.openFilePreview({ path: 'data/huge.bin' });
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewError.value).toBe('filePreview.errors.tooLarge');
  });

  it('clears loaded preview data when the owning effect scope is disposed', async () => {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const client = makeClient({ readWorkspaceFileBlob: vi.fn().mockResolvedValue(blob) });
    const scope = effectScope();
    const preview = scope.run(() => useFilePreview({ client, t }))!;
    await preview.openFilePreview({ path: 'a.png' });
    expect(preview.previewBlob.value).toBe(blob);
    scope.stop();
    expect(preview.previewBlob.value).toBeNull();
    expect(preview.previewFile.value).toBeNull();
    expect(preview.previewTarget.value).toBeNull();
    expect(preview.previewMediaUrl.value).toBeNull();
  });
});

describe('useFilePreview additional workspace roots', () => {
  it('uses the selected root for text and external actions and keeps it across root changes', async () => {
    const readFileContent = vi.fn().mockResolvedValue({
      path: 'e.txt',
      content: 'content',
      encoding: 'utf-8',
      mime: 'text/plain',
      isBinary: false,
      size: 7,
    });
    const getFileDownloadUrl = vi.fn(() => 'blob:download');
    const openWorkspaceFile = vi.fn();
    const revealWorkspaceFile = vi.fn();
    const readHostFileContent = vi.fn();
    const client = makeClient({
      readFileContent,
      getFileDownloadUrl,
      openWorkspaceFile,
      revealWorkspaceFile,
      readHostFileContent,
    });
    const root = ref('/ws/b');
    const preview = useFilePreview({ client, t, root });

    await preview.openFilePreview({ path: '/ws/b/e.txt' });

    expect(readFileContent).toHaveBeenCalledWith('/ws/b/e.txt');
    expect(readHostFileContent).not.toHaveBeenCalled();
    expect(preview.previewNormalizedPath.value).toBe('e.txt');
    expect(preview.previewAbsolutePath.value).toBe('/ws/b/e.txt');
    expect(preview.previewExternalActions.value).toBe(true);
    expect(preview.previewDownloadUrl.value).toBe('blob:download');
    expect(getFileDownloadUrl).toHaveBeenCalledWith('/ws/b/e.txt');

    preview.openPreviewInEditor();
    preview.revealPreviewFile();
    expect(openWorkspaceFile).toHaveBeenCalledWith('/ws/b/e.txt', undefined);
    expect(revealWorkspaceFile).toHaveBeenCalledWith('/ws/b/e.txt');

    root.value = '/ws/c';
    await preview.refreshFilePreview();
    expect(readFileContent).toHaveBeenNthCalledWith(1, '/ws/b/e.txt');
    expect(readFileContent).toHaveBeenNthCalledWith(2, '/ws/b/e.txt');
    expect(preview.previewAbsolutePath.value).toBe('/ws/b/e.txt');
  });

  it('uses the selected root for image Blobs', async () => {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const readWorkspaceFileBlob = vi.fn().mockResolvedValue(blob);
    const readFileContent = vi.fn();
    const client = makeClient({ readWorkspaceFileBlob, readFileContent });
    const preview = useFilePreview({ client, t, root: ref('/ws/b') });

    await preview.openFilePreview({ path: '/ws/b/image.png' });

    expect(readWorkspaceFileBlob).toHaveBeenCalledWith('/ws/b/image.png', { maxBytes: 10_485_760, signal: expect.any(AbortSignal) });
    expect(readFileContent).not.toHaveBeenCalled();
    expect(preview.previewNormalizedPath.value).toBe('image.png');
    expect(preview.previewExternalActions.value).toBe(true);
    expect(preview.previewBlob.value).toBe(blob);
    expect(preview.previewMediaUrl.value).toBeNull();
  });

  it('builds native absolute preview paths for Windows roots', async () => {
    for (const [cwd, expected] of [
      ['C:\\work', 'C:\\work\\notes.md'],
      ['C:\\work\\', 'C:\\work\\notes.md'],
      ['\\\\server\\share', '\\\\server\\share\\notes.md'],
    ]) {
      const client = makeClient({
        status: ref({ cwd }),
        readFileContent: vi.fn().mockResolvedValue({ path: 'notes.md', content: '# Notes', encoding: 'utf-8', mime: 'text/markdown', isBinary: false, size: 7 }),
      });
      const preview = useFilePreview({ client, t });
      await preview.openFilePreview({ path: 'notes.md' });
      expect(preview.previewAbsolutePath.value).toBe(expected);
    }
  });
});
