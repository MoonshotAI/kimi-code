
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { FileTooLargeError, isDaemonApiError, isFileTooLargeError, type FileDownloadOptions, type FileMediaSource } from '@moonshot-ai/app-core/api';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { expandWorkspacePathTilde, isAbsoluteLocalPath, logWarn, normalizeRelativePath, pathRelativeTo, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { FILE_PREVIEW_MAX_BYTES, type FileData, type FilePreviewRequest } from '@moonshot-ai/app-core/client';
import { getDocumentPreviewKind, type DocumentPreviewKind } from '@moonshot-ai/app-core/preview';

export interface FilePreviewClient {
  status: Ref<{ cwd: string }>;
  getFileDownloadUrl(path: string): string | null;
  getFsHome(): Promise<{ home: string; recentRoots: string[] }>;
  createHostFileMediaSource(path: string): Promise<FileMediaSource>;
  createWorkspaceFileMediaSource(path: string): Promise<FileMediaSource | null>;
  readHostFileBlob(path: string, opts?: FileDownloadOptions): Promise<Blob>;
  readHostFileContent(path: string): Promise<FileData>;
  readFileContent(path: string): Promise<FileData | null>;
  readWorkspaceFileBlob(path: string, opts?: FileDownloadOptions): Promise<Blob | null>;
  openWorkspaceFile(path: string, line?: number): Promise<boolean>;
  revealWorkspaceFile(path: string): Promise<boolean>;
}

const FS_PATH_NOT_FOUND = 40409;
const FS_TOO_LARGE = 41302;
const FS_TOO_LARGE_SIZE_PATTERN = /\((\d+) bytes >/;

function isNotFoundError(err: unknown): boolean {
  return isDaemonApiError(err) && err.code === FS_PATH_NOT_FOUND;
}

function isFsTooLargeError(err: unknown): boolean {
  return (isDaemonApiError(err) && err.code === FS_TOO_LARGE) || isFileTooLargeError(err);
}

function fsTooLargeTotalSize(err: unknown): number | undefined {
  if (!isDaemonApiError(err)) return undefined;
  const match = FS_TOO_LARGE_SIZE_PATTERN.exec(err.message);
  if (match === null) return undefined;
  const size = Number(match[1]);
  return Number.isSafeInteger(size) ? size : undefined;
}

const MEDIA_PREVIEW_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
};

function mediaMimeForPath(path: string): string | undefined {
  const match = /\.[^./\\]+$/.exec(path);
  if (match === null) return undefined;
  return MEDIA_PREVIEW_MIME[match[0].toLowerCase()];
}

function looksBinary(sample: Uint8Array): boolean {
  return sample.includes(0);
}

function normalizeAbsolutePath(path: string): string {
  if (path.startsWith('\\\\')) return path;
  const drive = /^[a-zA-Z]:/.test(path) ? path.slice(0, 2) : '';
  const out: string[] = [];
  for (const part of path.slice(drive.length).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return drive ? `${drive}/${out.join('/')}` : `/${out.join('/')}`;
}

export interface UseFilePreviewOptions {
  client: FilePreviewClient;
  t: Translator;
  root?: Ref<string | undefined>;
  documentPreviewEnabled?: Ref<boolean>;
}

export function useFilePreview({ client, t, root, documentPreviewEnabled }: UseFilePreviewOptions) {

  const previewTarget = ref<FilePreviewRequest | null>(null);
  const previewFile = ref<FileData | null>(null);
  const previewBlob = shallowRef<Blob | null>(null);
  const previewLoading = ref(false);
  const previewError = ref<string | null>(null);
  const previewRefreshError = ref<string | null>(null);
  const previewNormalizedPath = ref<string | null>(null);
  const previewLoadedSeq = ref(0);
  const previewLoadStartedSeq = ref(0);
  const previewRefreshing = ref(false);
  const previewRoot = ref('');
  let previewRequestSeq = 0;
  let activePreviewRead: AbortController | undefined;

  const previewMediaUrl = ref<string | null>(null);
  let previewObjectUrl: string | null = null;
  let previewMediaSource: FileMediaSource | null = null;

  function releaseMediaSource(source: FileMediaSource): void {
    void source.release().catch(() => logWarn('[kimi-code] Failed to release a media preview grant'));
  }

  function setMediaBlob(blob: Blob | null): void {
    if (previewMediaSource !== null) {
      releaseMediaSource(previewMediaSource);
      previewMediaSource = null;
    }
    if (previewObjectUrl !== null) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    if (blob !== null && typeof URL.createObjectURL === 'function') {
      previewObjectUrl = URL.createObjectURL(blob);
    }
    previewMediaUrl.value = previewObjectUrl;
  }

  if (getCurrentScope() !== undefined) {
    onScopeDispose(resetFilePreview);
  }

  const previewDownloadUrl = computed(() => {
    const path = previewNormalizedPath.value;
    return path ? client.getFileDownloadUrl(toClientPath(path)) : null;
  });
  const previewExternalActions = computed(
    () => previewTarget.value !== null && previewNormalizedPath.value !== null,
  );

  function trimTrailingSlash(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') : path;
  }

  function currentRoot(): string {
    return previewRoot.value || client.status.value.cwd;
  }

  function toClientPath(path: string): string {
    const root = currentRoot();
    if (!root || root === client.status.value.cwd || isAbsoluteLocalPath(path)) return path;
    return `${trimTrailingSlash(root)}/${path}`;
  }

  function workspaceRelativePath(absPath: string): string | null {
    const relative = pathRelativeTo(absPath, currentRoot());
    if (relative === null || relative.split(/[\\/]+/).includes('..')) return null;
    const rel = normalizeRelativePath(relative);
    return rel || null;
  }

  const previewAbsolutePath = computed(() => {
    const target = previewTarget.value;
    if (!target) return null;
    const normalized = previewNormalizedPath.value;
    if (normalized === null) return target.path;
    const cwd = currentRoot();
    return cwd ? resolveLocalPath(cwd, normalized) : normalized;
  });

  function normalizePreviewPath(inputPath: string): { path: string } | { error: string } {
    const raw = inputPath.trim();
    if (!raw) return { error: t('filePreview.errors.emptyPath') };
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      return { error: t('filePreview.errors.unsupportedPath') };
    }
    if (raw.startsWith('~')) {
      return { error: t('filePreview.errors.outsideWorkspace') };
    }

    const cwd = trimTrailingSlash(currentRoot());
    if (raw.startsWith('/')) {
      if (!cwd || (raw !== cwd && !raw.startsWith(`${cwd}/`))) {
        return { error: t('filePreview.errors.outsideWorkspace') };
      }
      const relative = raw === cwd ? '' : raw.slice(cwd.length + 1);
      if (relative.split(/[\\/]+/).includes('..')) {
        return { error: t('filePreview.errors.outsideWorkspace') };
      }
      const path = normalizeRelativePath(relative);
      return path ? { path } : { error: t('filePreview.errors.isDirectory') };
    }

    if (raw.split(/[\\/]+/).includes('..')) {
      return { error: t('filePreview.errors.outsideWorkspace') };
    }

    const path = normalizeRelativePath(raw);
    return path ? { path } : { error: t('filePreview.errors.emptyPath') };
  }

  async function openFilePreview(
    target: FilePreviewRequest,
    opts?: { preserveCurrent?: boolean; preserveRoot?: boolean },
  ): Promise<void> {
    const requestSeq = ++previewRequestSeq;
    activePreviewRead?.abort();
    activePreviewRead = new AbortController();
    const signal = activePreviewRead.signal;
    const useDocumentViewer = documentPreviewEnabled?.value === true;
    const preserve = opts?.preserveCurrent === true && previewFile.value !== null && previewTarget.value?.path === target.path;
    if (!preserve && opts?.preserveRoot !== true) previewRoot.value = root?.value ?? client.status.value.cwd;
    previewRefreshError.value = null;
    if (preserve) {
      previewRefreshing.value = true;
    } else {
      previewFile.value = null;
      previewBlob.value = null;
      previewError.value = null;
      previewLoading.value = true;
      previewRefreshing.value = false;
      setMediaBlob(null);
    }
    previewTarget.value = target;
    if (!preserve) previewNormalizedPath.value = null;

    if (typeof target.content === 'string') {
      settleLoadingState(preserve);
      previewFile.value = {
        path: target.path,
        content: target.content,
        encoding: 'utf-8',
        mime: 'text/markdown',
        isBinary: false,
        size: target.content.length,
      };
      return;
    }

    previewLoadStartedSeq.value += 1;

    if (target.path === '~' || target.path.startsWith('~/')) {
      try {
        const { home } = await client.getFsHome();
        if (requestSeq !== previewRequestSeq) return;
        if (home) target = { ...target, path: expandWorkspacePathTilde(target.path, home) };
      } catch (err) {
        if (requestSeq !== previewRequestSeq) return;
        setLoadFailure(err instanceof Error ? err.message : t('filePreview.errors.loadFailed'), preserve);
        settleLoadingState(preserve);
        return;
      }
    }

    if (!isAbsoluteLocalPath(target.path) && target.path.split(/[\\/]+/).includes('..')) {
      const cwd = trimTrailingSlash(currentRoot());
      if (cwd) target = { ...target, path: normalizeAbsolutePath(`${cwd}/${target.path}`) };
    }

    if (isAbsoluteLocalPath(target.path)) {
      target = { ...target, path: normalizeAbsolutePath(target.path) };
      previewTarget.value = target;
      const relPath = workspaceRelativePath(target.path);
      if (relPath !== null) {
        target = { ...target, path: relPath };
      } else {
        try {
          const kind = useDocumentViewer ? getDocumentPreviewKind(target.path) : undefined;
          if (kind !== undefined) {
            await openDocumentPreview(target.path, { kind, host: true, requestSeq, preserve, signal });
            return;
          }
          const result = await client.readHostFileContent(target.path);
          if (requestSeq !== previewRequestSeq) return;
          previewNormalizedPath.value = null;
          const mimeKind = useDocumentViewer ? getDocumentPreviewKind(target.path, result.mime) : undefined;
          if (mimeKind !== undefined) {
            await openDocumentPreview(target.path, { kind: mimeKind, mime: result.mime, host: true, requestSeq, preserve, signal });
            return;
          }
          setLoadedFile({
            path: target.path,
            content: result.content,
            encoding: result.encoding,
            mime: result.mime,
            isBinary: result.isBinary,
            size: result.size,
          });
        } catch (err) {
          if (requestSeq !== previewRequestSeq) return;
          setLoadFailure(
            isNotFoundError(err) ? t('filePreview.errors.notFound')
              : isFileTooLargeError(err) ? t('filePreview.errors.tooLarge')
              : err instanceof Error ? err.message : t('filePreview.errors.loadFailed'),
            preserve,
          );
        } finally {
          if (requestSeq === previewRequestSeq) settleLoadingState(preserve);
        }
        return;
      }
    }

    const normalized = normalizePreviewPath(target.path);
    if ('error' in normalized) {
      settleLoadingState(preserve);
      setLoadFailure(normalized.error, preserve);
      return;
    }
    previewNormalizedPath.value = normalized.path;

    try {
      const kind = useDocumentViewer ? getDocumentPreviewKind(normalized.path) : undefined;
      if (kind !== undefined) {
        await openDocumentPreview(normalized.path, { kind, requestSeq, preserve, signal });
        return;
      }

      const mediaMime = mediaMimeForPath(normalized.path);
      if (mediaMime !== undefined) {
        await openStreamedMediaPreview(normalized.path, mediaMime, requestSeq, preserve);
        return;
      }

      const result = await client.readFileContent(toClientPath(normalized.path));
      if (requestSeq !== previewRequestSeq) return;
      if (result) {
        const mimeKind = useDocumentViewer ? getDocumentPreviewKind(normalized.path, result.mime) : undefined;
        if (mimeKind !== undefined) {
          await openDocumentPreview(normalized.path, { kind: mimeKind, mime: result.mime, requestSeq, preserve, signal });
          return;
        }
        setLoadedFile({ ...result, path: result.path || normalized.path });
      } else {
        setLoadFailure(t('filePreview.errors.loadFailed'), preserve);
      }
    } catch (err) {
      if (requestSeq !== previewRequestSeq) return;
      if (isFsTooLargeError(err)) {
        await openTruncatedTextPreview(normalized.path, requestSeq, preserve, fsTooLargeTotalSize(err));
      } else {
        setLoadFailure(
          isNotFoundError(err) ? workspaceNotFoundMessage(normalized.path)
            : err instanceof Error ? err.message : t('filePreview.errors.loadFailed'),
          preserve,
        );
      }
    } finally {
      if (requestSeq === previewRequestSeq) {
        settleLoadingState(preserve);
      }
    }
  }

  function workspaceNotFoundMessage(path: string): string {
    const cwd = trimTrailingSlash(currentRoot());
    return cwd
      ? t('filePreview.errors.notFoundInWorkspace', { path: `${cwd}/${path}` })
      : t('filePreview.errors.notFound');
  }

  async function openDocumentPreview(
    path: string,
    { kind, mime, host, requestSeq, preserve, signal }: {
      kind: DocumentPreviewKind;
      mime?: string;
      host?: boolean;
      requestSeq: number;
      preserve: boolean;
      signal: AbortSignal;
    },
  ): Promise<void> {
    const clientPath = host ? path : toClientPath(path);
    const readBlob = (options: FileDownloadOptions) => host
      ? client.readHostFileBlob(clientPath, options)
      : client.readWorkspaceFileBlob(clientPath, options);
    try {
      if (kind === 'audio' || kind === 'video') {
        const source = await (host
          ? client.createHostFileMediaSource(clientPath)
          : client.createWorkspaceFileMediaSource(clientPath));
        if (requestSeq !== previewRequestSeq) {
          if (source !== null) releaseMediaSource(source);
          return;
        }
        if (source === null) {
          setLoadFailure(t('filePreview.errors.loadFailed'), preserve);
          return;
        }
        setMediaBlob(null);
        previewMediaSource = source;
        previewMediaUrl.value = source.url;
        setLoadedFile({
          path,
          content: '',
          encoding: 'base64',
          mime: mime ?? source.mime,
          isBinary: true,
          size: source.size,
        });
        return;
      }
      let blob: Blob | null;
      let truncated = false;
      let totalSize: number | undefined;
      try {
        blob = await readBlob(kind === 'pdf' ? { signal } : { signal, maxBytes: FILE_PREVIEW_MAX_BYTES });
        if (kind !== 'pdf' && blob !== null && blob.size > FILE_PREVIEW_MAX_BYTES) {
          throw new FileTooLargeError({ size: blob.size, limit: FILE_PREVIEW_MAX_BYTES });
        }
      } catch (err) {
        if (requestSeq !== previewRequestSeq) return;
        if (kind !== 'csv' || !isFsTooLargeError(err)) throw err;
        truncated = true;
        totalSize = fsTooLargeTotalSize(err);
        const prefix = await readBlob({ signal, prefixBytes: FILE_PREVIEW_MAX_BYTES });
        blob = prefix?.slice(0, FILE_PREVIEW_MAX_BYTES, prefix.type) ?? null;
      }
      if (requestSeq !== previewRequestSeq) return;
      if (blob === null) {
        setLoadFailure(t(truncated ? 'filePreview.errors.tooLarge' : 'filePreview.errors.loadFailed'), preserve);
        return;
      }
      const content = kind === 'csv'
        ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer())
        : '';
      if (requestSeq !== previewRequestSeq) return;
      setLoadedFile({
        path,
        content,
        encoding: kind === 'csv' ? 'utf-8' : 'base64',
        mime: kind === 'csv' ? 'text/csv' : mime ?? (blob.type || 'application/octet-stream'),
        isBinary: kind !== 'csv',
        size: totalSize ?? blob.size,
        ...(truncated ? { truncated } : {}),
      }, truncated ? null : blob);
    } catch (err) {
      if (requestSeq !== previewRequestSeq) return;
      setLoadFailure(
        isNotFoundError(err) ? (host ? t('filePreview.errors.notFound') : workspaceNotFoundMessage(path))
          : isFsTooLargeError(err) ? t('filePreview.errors.tooLarge')
          : err instanceof Error ? err.message : t('filePreview.errors.loadFailed'),
        preserve,
      );
    }
  }

  async function openStreamedMediaPreview(
    path: string,
    mime: string,
    requestSeq: number,
    preserve: boolean,
  ): Promise<void> {
    try {
      const blob = await client.readWorkspaceFileBlob(toClientPath(path));
      if (requestSeq !== previewRequestSeq) return;
      if (blob) {
        setMediaBlob(blob);
        setLoadedFile({
          path,
          content: '',
          encoding: 'base64',
          mime,
          isBinary: true,
          size: blob.size,
        });
      } else {
        setLoadFailure(t('filePreview.errors.loadFailed'), preserve);
      }
    } catch (err) {
      if (requestSeq !== previewRequestSeq) return;
      setLoadFailure(isNotFoundError(err) ? workspaceNotFoundMessage(path) : t('filePreview.errors.loadFailed'), preserve);
    }
  }

  async function openTruncatedTextPreview(
    path: string,
    requestSeq: number,
    preserve: boolean,
    totalSize?: number,
  ): Promise<void> {
    try {
      const blob = await client.readWorkspaceFileBlob(toClientPath(path), { prefixBytes: FILE_PREVIEW_MAX_BYTES });
      if (requestSeq !== previewRequestSeq) return;
      if (!blob) {
        setLoadFailure(t('filePreview.errors.tooLarge'), preserve);
        return;
      }
      const sample = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
      if (requestSeq !== previewRequestSeq) return;
      if (blob.type === 'application/octet-stream' || looksBinary(sample)) {
        setLoadFailure(t('filePreview.errors.tooLarge'), preserve);
        return;
      }
      const head = await blob.slice(0, FILE_PREVIEW_MAX_BYTES).text();
      if (requestSeq !== previewRequestSeq) return;
      setLoadedFile({
        path,
        content: head,
        encoding: 'utf-8',
        mime: 'text/plain',
        isBinary: false,
        size: totalSize ?? blob.size,
        truncated: true,
      });
    } catch (err) {
      if (requestSeq !== previewRequestSeq) return;
      setLoadFailure(isNotFoundError(err) ? workspaceNotFoundMessage(path) : t('filePreview.errors.tooLarge'), preserve);
    }
  }

  function setLoadedFile(file: FileData, blob: Blob | null = null): void {
    previewFile.value = file;
    previewBlob.value = blob;
    previewLoadedSeq.value += 1;
  }

  function setLoadFailure(message: string, preserve: boolean): void {
    if (preserve) previewRefreshError.value = message;
    else previewError.value = message;
  }

  function settleLoadingState(preserve: boolean): void {
    activePreviewRead = undefined;
    if (preserve) previewRefreshing.value = false;
    else previewLoading.value = false;
  }

  function resetFilePreview(): void {
    previewRequestSeq += 1;
    activePreviewRead?.abort();
    activePreviewRead = undefined;
    previewTarget.value = null;
    previewNormalizedPath.value = null;
    previewFile.value = null;
    previewBlob.value = null;
    previewError.value = null;
    previewRefreshError.value = null;
    previewLoading.value = false;
    previewRefreshing.value = false;
    setMediaBlob(null);
  }

  function closeFilePreview(): void {
    resetFilePreview();
  }

  function refreshFilePreview(): void {
    const target = previewTarget.value;
    if (!target || previewRefreshing.value) return;
    void openFilePreview(target, { preserveCurrent: true });
  }

  async function downloadPreviewFile(): Promise<Blob | null> {
    const target = previewTarget.value;
    if (target === null || typeof target.content === 'string') return null;
    const path = previewNormalizedPath.value;
    if (path !== null) return client.readWorkspaceFileBlob(toClientPath(path));
    if (isAbsoluteLocalPath(target.path)) return client.readHostFileBlob(target.path);
    return null;
  }

  function openPreviewInEditor(): void {
    const path = previewFile.value?.path ?? previewTarget.value?.path;
    if (!path) return;
    void client.openWorkspaceFile(toClientPath(path), previewTarget.value?.line);
  }

  function revealPreviewFile(): void {
    const path = previewFile.value?.path ?? previewTarget.value?.path;
    if (!path) return;
    void client.revealWorkspaceFile(toClientPath(path));
  }

  if (documentPreviewEnabled !== undefined) {
    watch(documentPreviewEnabled, () => {
      const target = previewTarget.value;
      if (target !== null) void openFilePreview(target, { preserveRoot: true });
    }, { flush: 'sync' });
  }

  return {
    previewTarget,
    previewFile,
    previewBlob,
    previewLoading,
    previewError,
    previewRefreshError,
    previewNormalizedPath,
    previewLoadedSeq,
    previewLoadStartedSeq,
    previewRefreshing,
    previewDownloadUrl,
    previewExternalActions,
    previewAbsolutePath,
    previewMediaUrl,
    openFilePreview,
    closeFilePreview,
    refreshFilePreview,
    downloadPreviewFile,
    openPreviewInEditor,
    revealPreviewFile,
  };
}
