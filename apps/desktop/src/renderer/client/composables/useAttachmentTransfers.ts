import type { TurnAttachment } from '../../core/client/types';
import { composerSessionScope } from '../../core/lib';
import type { AttachmentEntry, AttachmentInventoryState } from '../../editor/features/attachment';
import { liveComposerEditorFor, type ComposerEditorApi } from '../../editor/runtime';
import { getClientApi } from '../client/api';
import { BrowserScreenshotRecovery, composerAttachmentStore, createVideoThumbnail, mergePatchedDraftEntries, type BrowserScreenshotAsset } from '../lib';
import type { useComposerDraft } from './useComposerDraft';
import type { usePromptPipeline } from './usePromptPipeline';

const MAX_REMINT_ATTEMPTS = 3;

export type AttachmentPatch = Parameters<ComposerEditorApi['updateAttachmentEntry']>[1];

export interface AttachmentTransfersDeps {
  uploadImage: ReturnType<typeof usePromptPipeline>['uploadImage'];
  scopeId: () => string | undefined;
  editor: () => ComposerEditorApi | null;
  inventory: () => AttachmentInventoryState;
  draft: Pick<ReturnType<typeof useComposerDraft>, 'loadDraftAttachments' | 'saveDraftAttachments'>;
  resetHistoryBrowsing: () => void;
  onEntryPatched: (attId: string, patch: AttachmentPatch) => void;
  readScreenshotAsset?: (assetId: string) => Promise<BrowserScreenshotAsset>;
}

export function useAttachmentTransfers({ uploadImage, scopeId, editor, inventory, draft, resetHistoryBrowsing, onEntryPatched, readScreenshotAsset: readAsset }: AttachmentTransfersDeps) {
  const screenshotRecovery = new BrowserScreenshotRecovery(composerAttachmentStore);
  const remintInflight = new Set<string>();
  const remintFailures = new Map<string, number>();
  const remintRetryTimers = new Map<string, number>();

  function scopeOf(sid = scopeId()): string {
    return composerSessionScope(sid);
  }

  function patchEntry(
    sid: string | undefined,
    attId: string,
    patch: AttachmentPatch,
  ): void {
    const scope = scopeOf(sid);
    const live = liveComposerEditorFor(scope);
    if (live !== undefined) live.updateAttachmentEntry(attId, patch);
    else {
      const patched = composerAttachmentStore.patch(scope, attId, patch);
      draft.saveDraftAttachments(sid, mergePatchedDraftEntries(draft.loadDraftAttachments(sid), attId, patch, patched));
    }
    if (scope === scopeOf()) onEntryPatched(attId, patch);
  }

  function driveUpload(
    file: Blob,
    name: string,
    sid: string | undefined,
    attId: string,
  ): void {
    const scope = scopeOf(sid);
    composerAttachmentStore.setSource(scope, attId, file);
    const task = composerAttachmentStore.beginUpload(scope, attId);
    if (task === null) return;
    const isCurrent = (): boolean =>
      composerAttachmentStore.uploadIsCurrent(scope, attId, task.generation);
    let lastPercent = -1;
    let lastProgressAt = 0;
    const onProgress = (loaded: number, total: number): void => {
      if (!isCurrent()) return;
      if (total <= 0) return;
      const percent = Math.floor((loaded / total) * 100);
      const now = Date.now();
      if (percent === lastPercent) return;
      if (loaded < total && now - lastProgressAt < 120) return;
      lastPercent = percent;
      lastProgressAt = now;
      patchEntry(sid, attId, { uploadProgress: loaded / total });
    };
    void uploadImage(file, name, onProgress, task.signal).then((result) => {
      if (!isCurrent()) return;
      patchEntry(sid, attId, result?.fileId ? { fileId: result.fileId, mediaType: result.mediaType, uploading: false, error: undefined, uploadProgress: undefined } : { uploading: false, error: 'upload-failed', uploadProgress: undefined });
      composerAttachmentStore.settleUpload(scope, attId, task.generation);
    }).catch(() => {
      if (!isCurrent()) return;
      patchEntry(sid, attId, { uploading: false, error: 'upload-failed', uploadProgress: undefined });
      composerAttachmentStore.settleUpload(scope, attId, task.generation);
    });
  }

  function mintVideoThumbnail(
    source: Blob,
    sid: string | undefined,
    attId: string,
    expected: Pick<AttachmentEntry, 'key' | 'size' | 'lastModified'>,
  ): Promise<void> {
    const scope = scopeOf(sid);
    return createVideoThumbnail(source).then((thumbnailUrl) => {
      if (thumbnailUrl === undefined) return;
      const current = composerAttachmentStore.entry(scope, attId);
      const active = liveComposerEditorFor(scope)?.getAttachmentInventory().activeIds.has(attId) === true;
      if (
        !active ||
        current?.kind !== 'video' ||
        current.key !== expected.key ||
        current.size !== expected.size ||
        current.lastModified !== expected.lastModified
      ) return;
      patchEntry(sid, attId, { thumbnailUrl });
    });
  }

  function upsertEntry(entry: AttachmentEntry): void {
    const destinationSid = scopeId();
    const destinationScope = scopeOf(destinationSid);
    const foreignSession =
      entry.sessionId !== undefined && entry.sessionId !== destinationSid && entry.fileId !== undefined;
    if (!foreignSession) {
      composerAttachmentStore.upsert(destinationScope, entry);
      return;
    }
    const sourceSessionId = entry.sessionId!;
    const sourceFileId = entry.fileId!;
    const adopted: AttachmentEntry = {
      ...entry,
      uploading: true,
      uploadProgress: undefined,
      fileId: undefined,
      sessionId: undefined,
      error: undefined,
      previewUrl: undefined,
    };
    composerAttachmentStore.upsert(destinationScope, adopted);
    composerAttachmentStore.setRemoteSource(destinationScope, entry.attId, {
      sessionId: sourceSessionId, fileId: sourceFileId,
    });
    const adoptionTask = composerAttachmentStore.beginUpload(destinationScope, entry.attId);
    if (adoptionTask === null) return;
    const isCurrent = (): boolean =>
      composerAttachmentStore.uploadIsCurrent(destinationScope, entry.attId, adoptionTask.generation);
    const adoptionEntry = (): AttachmentEntry | undefined => {
      const current = composerAttachmentStore.entry(destinationScope, entry.attId);
      return current?.key === adopted.key && current.uploading ? current : undefined;
    };
    void getClientApi().getSessionMediaBlob(sourceSessionId, sourceFileId, { signal: adoptionTask.signal })
      .then((blob) => {
        if (!isCurrent() || adoptionEntry() === undefined) return;
        composerAttachmentStore.setSource(destinationScope, entry.attId, blob);
        patchEntry(destinationSid, entry.attId, {
          size: blob.size || entry.size,
          mediaType: entry.mediaType || blob.type || undefined,
          previewUrl: URL.createObjectURL(blob),
        });
        if (entry.kind === 'video') {
          const current = composerAttachmentStore.entry(destinationScope, entry.attId);
          if (current !== undefined && current.thumbnailUrl === undefined) {
            void mintVideoThumbnail(blob, destinationSid, entry.attId, current);
          }
        }
        if (isCurrent()) driveUpload(blob, entry.name, destinationSid, entry.attId);
      })
      .catch(() => {
        if (!isCurrent() || adoptionEntry() === undefined) return;
        patchEntry(destinationSid, entry.attId, {
          uploading: false,
          error: 'upload-interrupted',
        });
        if (isCurrent()) {
          composerAttachmentStore.settleUpload(destinationScope, entry.attId, adoptionTask.generation);
        }
      });
  }

  function hydrateUnbackedMedia(att: TurnAttachment, attId: string): void {
    if (editor() === null) return;
    resetHistoryBrowsing();
    const destinationSid = scopeId();
    const destinationScope = scopeOf(destinationSid);
    const kind = att.kind === 'video' ? 'video' : 'image';
    if (att.url === '') {
      patchEntry(destinationSid, attId, { uploading: false, error: 'upload-interrupted' });
      return;
    }
    const adoptionKey = composerAttachmentStore.entry(destinationScope, attId)?.key;
    const adoptionTask = composerAttachmentStore.beginUpload(destinationScope, attId);
    if (adoptionKey === undefined || adoptionTask === null) return;
    const isCurrent = (): boolean =>
      composerAttachmentStore.uploadIsCurrent(destinationScope, attId, adoptionTask.generation);
    const adoptionEntry = (): AttachmentEntry | undefined => {
      const current = composerAttachmentStore.entry(destinationScope, attId);
      return current?.key === adoptionKey && current.uploading ? current : undefined;
    };
    const superseded = (): boolean =>
      !isCurrent() && composerAttachmentStore.uploadRunning(destinationScope, attId);
    void fetch(att.url)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`media fetch ${res.status}`))))
      .then((blob) => {
        if (superseded() || adoptionEntry() === undefined) return;
        composerAttachmentStore.setSource(destinationScope, attId, blob);
        patchEntry(destinationSid, attId, {
          size: blob.size || att.size,
          mediaType: att.mediaType || blob.type || undefined,
          previewUrl: URL.createObjectURL(blob),
        });
        if (kind === 'video') {
          const current = composerAttachmentStore.entry(destinationScope, attId);
          if (current !== undefined && current.thumbnailUrl === undefined) {
            void mintVideoThumbnail(blob, destinationSid, attId, current);
          }
        }
        const target = liveComposerEditorFor(destinationScope);
        const targetInventory = target?.getAttachmentInventory();
        const active = targetInventory?.activeIds.has(attId) === true;
        if (isCurrent() || active) {
          driveUpload(blob, att.name ?? kind, destinationSid, attId);
        } else {
          composerAttachmentStore.releaseInactiveResources(
            destinationScope,
            targetInventory?.activeIds ?? new Set(),
          );
        }
      })
      .catch(() => {
        if (superseded() || adoptionEntry() === undefined) return;
        patchEntry(destinationSid, attId, { uploading: false, error: 'upload-interrupted' });
        if (isCurrent()) {
          composerAttachmentStore.settleUpload(destinationScope, attId, adoptionTask.generation);
        }
      });
  }

  function readRemoteScreenshot(source: { sessionId: string; fileId: string }, signal: AbortSignal): Promise<Blob> {
    return getClientApi().getSessionMediaBlob(source.sessionId, source.fileId, { signal });
  }

  function recoverScreenshot(attId: string, retry = false): Promise<boolean> {
    const sid = scopeId();
    return screenshotRecovery.recover({
      scope: scopeOf(sid), attId, retry,
      readAsset,
      readRemote: readRemoteScreenshot,
      patch: (patch) => patchEntry(sid, attId, patch),
      upload: (blob, name) => driveUpload(blob, name, sid, attId),
    });
  }

  function recoverOnlineMedia(): void {
    screenshotRecovery.resetAttempts();
    remintPreviews();
  }

  function scheduleRemintRetry(inflightKey: string, destinationScope: string): void {
    const failures = (remintFailures.get(inflightKey) ?? 0) + 1;
    if (failures >= MAX_REMINT_ATTEMPTS) {
      remintFailures.delete(inflightKey);
      return;
    }
    remintFailures.set(inflightKey, failures);
    if (remintRetryTimers.has(inflightKey)) return;
    const timer = window.setTimeout(() => {
      remintRetryTimers.delete(inflightKey);
      if (editor() !== null && scopeOf() === destinationScope) remintPreviews();
    }, 250 * (2 ** (failures - 1)));
    remintRetryTimers.set(inflightKey, timer);
  }

  function remintPreviews(): void {
    if (editor() === null) return;
    const destinationSid = scopeId();
    const destinationScope = scopeOf(destinationSid);
    const activeIds = new Set(inventory().activeIds);
    for (const entry of composerAttachmentStore.entries(destinationScope)) {
      if (activeIds.has(entry.attId) && entry.purpose === 'browser-screenshot' && entry.fileId === undefined) {
        void recoverScreenshot(entry.attId);
        continue;
      }
      const missingImagePreview = entry.kind === 'image' && entry.previewUrl === undefined;
      const missingVideoThumbnail = entry.kind === 'video' && entry.thumbnailUrl === undefined;
      if (!activeIds.has(entry.attId) || entry.fileId === undefined || (!missingImagePreview && !missingVideoThumbnail)) continue;
      const { attId, fileId, sessionId: resourceSessionId } = entry;
      const inflightKey = `${destinationScope} ${resourceSessionId ?? ''} ${attId} ${fileId}`;
      if (remintInflight.has(inflightKey)) continue;
      remintInflight.add(inflightKey);
      const remintTask = composerAttachmentStore.beginUpload(destinationScope, attId);
      if (remintTask === null) {
        remintInflight.delete(inflightKey);
        continue;
      }
      const isCurrent = (): boolean =>
        composerAttachmentStore.uploadIsCurrent(destinationScope, attId, remintTask.generation);
      const readOptions = {
        signal: remintTask.signal,
        ...(entry.kind === 'video' ? { prefixBytes: 2 * 1024 * 1024 } : {}),
      };
      const api = getClientApi();
      const request = resourceSessionId !== undefined
        ? api.getSessionMediaBlob(resourceSessionId, fileId, readOptions)
        : api.getFileBlob(fileId, readOptions);
      void request
        .then(async (blob) => {
          if (!isCurrent()) return;
          const current = composerAttachmentStore.entry(destinationScope, attId);
          if (
            current === undefined ||
            current.fileId !== fileId ||
            current.sessionId !== resourceSessionId
          ) return;
          if (current.kind === 'image' && current.previewUrl === undefined) {
            patchEntry(destinationSid, attId, { previewUrl: URL.createObjectURL(blob) });
          } else if (current.kind === 'video' && current.thumbnailUrl === undefined) {
            await mintVideoThumbnail(blob, destinationSid, attId, current);
          }
          remintFailures.delete(inflightKey);
        })
        .catch(() => {
          if (isCurrent()) scheduleRemintRetry(inflightKey, destinationScope);
        })
        .finally(() => {
          const stale = !isCurrent();
          if (isCurrent()) {
            composerAttachmentStore.settleUpload(destinationScope, attId, remintTask.generation);
          }
          remintInflight.delete(inflightKey);
          if (stale) {
            queueMicrotask(() => {
              const target = liveComposerEditorFor(destinationScope);
              const current = composerAttachmentStore.entry(destinationScope, attId);
              if (
                target?.getAttachmentInventory().activeIds.has(attId) === true &&
                current?.fileId === fileId &&
                current.sessionId === resourceSessionId &&
                current.previewUrl === undefined &&
                !composerAttachmentStore.uploadRunning(destinationScope, attId)
              ) remintPreviews();
            });
          }
        });
    }
  }

  function canRecoverScreenshot(scope: string, attId: string): boolean {
    return screenshotRecovery.canRecover(scope, attId, { readRemote: readRemoteScreenshot });
  }

  function stopRetries(): void {
    for (const timer of remintRetryTimers.values()) window.clearTimeout(timer);
    remintRetryTimers.clear();
    remintFailures.clear();
  }

  return {
    patchEntry,
    driveUpload,
    mintVideoThumbnail,
    upsertEntry,
    hydrateUnbackedMedia,
    canRecoverScreenshot,
    recoverScreenshot,
    recoverOnlineMedia,
    remintPreviews,
    stopRetries,
  };
}
