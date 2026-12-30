// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { useComposerDraft } from '../../../src/renderer/client/composables';
import { useAttachmentTransfers, type AttachmentTransfersDeps } from '../../../src/renderer/client/composables/useAttachmentTransfers';
import { composerAttachmentStore } from '../../../src/renderer/client/lib';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AttachmentEntry } from '../../../src/renderer/editor/features/attachment';

type UploadResult = Awaited<ReturnType<AttachmentTransfersDeps['uploadImage']>>;

function entry(overrides?: Partial<AttachmentEntry>): AttachmentEntry {
  return { attId: 'm1', key: 'blob:m1', kind: 'image', name: 'chart.png', refCount: 1, uploading: true, ...overrides };
}

function setup(sessionId: string) {
  const state = { scopeId: sessionId };
  const draft = useComposerDraft({ sessionId: () => state.scopeId });
  const uploads: { name?: string; signal?: AbortSignal; finish: (result: UploadResult) => void; fail: () => void }[] = [];
  const onEntryPatched = vi.fn();
  const transfers = useAttachmentTransfers({
    uploadImage: (_file, name, _onProgress, signal) => new Promise<UploadResult>((resolve, reject) => {
      uploads.push({ name, signal, finish: resolve, fail: () => reject(new Error('connection lost')) });
    }),
    scopeId: () => state.scopeId,
    editor: () => ({}) as never,
    inventory: () => ({ orderedIds: ['m1'], activeIds: new Set(['m1']), refCounts: new Map([['m1', 1]]), resourceRevision: 0 }),
    draft,
    resetHistoryBrowsing: () => {},
    onEntryPatched,
  });
  return { state, draft, uploads, onEntryPatched, transfers };
}

let sessions = 0;
let first: string;
let second: string;

beforeEach(() => {
  sessions += 1;
  first = `transfer-first-${sessions}`;
  second = `transfer-second-${sessions}`;
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
});

afterEach(() => {
  composerAttachmentStore.clear(first);
  composerAttachmentStore.clear(second);
  resetClientApi();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an upload that ends after the user switched sessions', () => {
  it('lands in the draft of the session it started in and leaves the open session alone', async () => {
    const { state, draft, uploads, onEntryPatched, transfers } = setup(first);
    composerAttachmentStore.upsert(first, entry());
    composerAttachmentStore.upsert(second, entry({ name: 'other.png' }));
    draft.saveDraftAttachments(first, [entry()]);
    transfers.driveUpload(new Blob(['pixels']), 'chart.png', first, 'm1');

    state.scopeId = second;
    uploads[0]!.finish({ fileId: 'file-1', name: 'chart.png', mediaType: 'image/png' });

    await vi.waitFor(() => expect(composerAttachmentStore.entry(first, 'm1')).toMatchObject({ fileId: 'file-1', uploading: false }));
    expect(draft.loadDraftAttachments(first)).toMatchObject([{ attId: 'm1', fileId: 'file-1' }]);
    expect(composerAttachmentStore.entry(second, 'm1')).toMatchObject({ name: 'other.png', uploading: true });
    expect(composerAttachmentStore.entry(second, 'm1')?.fileId).toBeUndefined();
    expect(onEntryPatched).not.toHaveBeenCalled();
  });
});

describe('an upload that is started again', () => {
  it('clears the failure once the second attempt succeeds', async () => {
    const { uploads, transfers } = setup(first);
    composerAttachmentStore.upsert(first, entry());
    transfers.driveUpload(new Blob(['pixels']), 'chart.png', first, 'm1');
    uploads[0]!.fail();
    await vi.waitFor(() => expect(composerAttachmentStore.entry(first, 'm1')).toMatchObject({ uploading: false, error: 'upload-failed' }));
    expect(composerAttachmentStore.uploadRunning(first, 'm1')).toBe(false);

    transfers.driveUpload(new Blob(['pixels']), 'chart.png', first, 'm1');
    uploads[1]!.finish({ fileId: 'file-2', name: 'chart.png', mediaType: 'image/png' });
    await vi.waitFor(() => expect(composerAttachmentStore.entry(first, 'm1')?.fileId).toBe('file-2'));
    expect(composerAttachmentStore.entry(first, 'm1')?.error).toBeUndefined();
  });

  it('ignores the late result of the attempt it replaced', async () => {
    const { uploads, transfers } = setup(first);
    composerAttachmentStore.upsert(first, entry());
    transfers.driveUpload(new Blob(['old']), 'chart.png', first, 'm1');
    transfers.driveUpload(new Blob(['new']), 'chart.png', first, 'm1');
    expect(uploads[0]!.signal?.aborted).toBe(true);

    uploads[1]!.finish({ fileId: 'new', name: 'chart.png', mediaType: 'image/png' });
    await vi.waitFor(() => expect(composerAttachmentStore.entry(first, 'm1')?.fileId).toBe('new'));
    uploads[0]!.finish({ fileId: 'old', name: 'chart.png', mediaType: 'image/png' });
    await Promise.resolve();
    await Promise.resolve();
    expect(composerAttachmentStore.entry(first, 'm1')?.fileId).toBe('new');
  });
});

describe('the preview of a stored image', () => {
  const stored = () => entry({ uploading: false, fileId: 'file-1' });

  it('is read again after a failure', async () => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(new Blob(['pixels']));
    initClientApi(createFakeKimiWebApi({ getFileBlob } as never));
    const { transfers } = setup(first);
    composerAttachmentStore.upsert(first, stored());

    transfers.remintPreviews();
    await vi.advanceTimersByTimeAsync(249);
    expect(getFileBlob).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getFileBlob).toHaveBeenCalledTimes(2);
    expect(composerAttachmentStore.entry(first, 'm1')?.previewUrl).toBe('blob:preview');
  });

  it('is given up after three failures', async () => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn().mockRejectedValue(new Error('offline'));
    initClientApi(createFakeKimiWebApi({ getFileBlob } as never));
    const { transfers } = setup(first);
    composerAttachmentStore.upsert(first, stored());

    transfers.remintPreviews();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getFileBlob).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['the user switched sessions', (rig: ReturnType<typeof setup>) => { rig.state.scopeId = second; }],
    ['the composer closed', (rig: ReturnType<typeof setup>) => rig.transfers.stopRetries()],
  ])('is not read again when %s', async (_reason, leave) => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn().mockRejectedValue(new Error('offline'));
    initClientApi(createFakeKimiWebApi({ getFileBlob } as never));
    const rig = setup(first);
    composerAttachmentStore.upsert(first, stored());

    rig.transfers.remintPreviews();
    await vi.advanceTimersByTimeAsync(0);
    leave(rig);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getFileBlob).toHaveBeenCalledTimes(1);
  });
});
