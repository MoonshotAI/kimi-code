// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onToast, type ToastEvent } from '../../../src/renderer/client/client';
import { composerAttachmentStore } from '../../../src/renderer/client/lib';
import { usePasteImageAutoMention } from '../../../src/renderer/client/composables';
import { warningsStore } from '../../../src/renderer/client/stores';
import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import type { AttachmentEntry } from '../../../src/renderer/editor/features/attachment';
import { composerSchema, createComposerSnapshot, docToText, textToDoc, type ComposerDocumentSnapshot } from '../../../src/renderer/editor/model';
import { buildPromptContent } from '../../../src/renderer/client/lib/browserReferenceSubmission';
import { closeComposer, eventually, installComposerBrowser, openComposer, pressKey, type ComposerPageOptions } from './helpers/composerPage';
import { settle } from './helpers/dom';

let toastTitles: string[] = [];
let offToast: (() => void) | undefined;

beforeEach(() => {
  installComposerBrowser();
  toastTitles = [];
  offToast = onToast((event: ToastEvent) => {
    if (event.type === 'show' && event.options?.title !== undefined) toastTitles.push(event.options.title);
  });
});

afterEach(() => {
  offToast?.();
  offToast = undefined;
  usePasteImageAutoMention().setPasteImageAutoMention(false);
  warningsStore().warnings = [];
  closeComposer();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Uploaded = { id: string; name: string; mediaType: string; size: number };

const pngFile = (name: string) => new File(['png-bytes'], name, { type: 'image/png' });

async function openGuardComposer(options: ComposerPageOptions = {}) {
  return openComposer({
    ...options,
    api: {
      getFileBlob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
      getFileUrl: (id: string) => `/files/${id}`,
      ...options.api,
    },
  });
}

describe('Composer attachment submit guard', () => {
  it('keeps the draft and shows an uploading toast when Enter is pressed before the image upload finishes', async () => {
    const pending = deferred<Uploaded>();
    const uploadFile = vi.fn(() => pending.promise);
    const page = await openGuardComposer({ api: { uploadFile } });
    page.composer.fillDraft('explain this image');
    await settle();
    page.composer.addFiles([pngFile('diagram.png')]);
    await settle();

    await eventually(() => expect(document.querySelector('.media-thumb.uploading')).not.toBeNull());
    const draftBefore = page.text();
    await pressKey('Enter');

    expect(page.on.submit).not.toHaveBeenCalled();
    expect(page.text()).toBe(draftBefore);
    expect(toastTitles.join(' ')).toContain('Wait for attachments to finish uploading');

    const sendButton = document.querySelector<HTMLButtonElement>('button.send')!;
    expect(sendButton.disabled).toBe(false);
    sendButton.click();
    await settle();
    expect(page.on.submit).not.toHaveBeenCalled();
    expect(page.text()).toBe(draftBefore);

    pending.resolve({ id: 'f_diagram', name: 'diagram.png', mediaType: 'image/png', size: 8 });
    await eventually(() => expect(document.querySelector('.media-thumb.uploading')).toBeNull());

    await pressKey('Enter');
    expect(page.on.submit).toHaveBeenCalledTimes(1);
    expect(page.on.submit.mock.calls[0]![0]).toMatchObject({
      attachments: [{ fileId: 'f_diagram', kind: 'image' }],
    });
    expect(page.on.submit.mock.calls[0]![0].text).toContain('explain this image');
  });

  it('blocks steer and Cmd+Enter queue with feedback while an image is still uploading in a running session', async () => {
    const pending = deferred<Uploaded>();
    const uploadFile = vi.fn(() => pending.promise);
    const page = await openGuardComposer({
      session: { mainTurnActive: true },
      api: { uploadFile },
    });
    page.composer.fillDraft('queue this image');
    await settle();
    page.composer.addFiles([pngFile('queued-shot.png')]);
    await settle();
    await eventually(() => expect(document.querySelector('.media-thumb.uploading')).not.toBeNull());

    await pressKey('Enter');
    expect(page.on.steer).not.toHaveBeenCalled();
    expect(page.on.submit).not.toHaveBeenCalled();
    expect(toastTitles.join(' ')).toContain('Wait for attachments to finish uploading');

    toastTitles = [];
    await pressKey('Enter', { metaKey: true });
    expect(page.on.steer).not.toHaveBeenCalled();
    expect(page.on.submit).not.toHaveBeenCalled();
    expect(page.text()).toContain('queue this image');
    expect(toastTitles.join(' ')).toContain('Wait for attachments to finish uploading');

    pending.resolve({ id: 'f_queued', name: 'queued-shot.png', mediaType: 'image/png', size: 9 });
    await eventually(() => expect(document.querySelector('.media-thumb.uploading')).toBeNull());

    await pressKey('Enter', { metaKey: true });
    expect(page.on.submit).toHaveBeenCalledTimes(1);
    expect(page.on.submit.mock.calls[0]![0]).toMatchObject({
      forceQueue: true,
      attachments: [{ fileId: 'f_queued' }],
    });
  });

  it('marks an upload that settles without a fileId as failed and blocks Enter instead of sending text only', async () => {
    const uploadFile = vi.fn(async ({ name = '' }: { file: Blob; name?: string }) => ({ id: '', name, mediaType: 'image/png', size: 8 }));
    const page = await openGuardComposer({ api: { uploadFile } });
    page.composer.fillDraft('what is in this image');
    await settle();
    page.composer.addFiles([pngFile('blank.png')]);

    await eventually(() => expect(document.querySelector('.media-thumb.is-error')).not.toBeNull());
    const draftBefore = page.text();
    await pressKey('Enter');

    expect(page.on.submit).not.toHaveBeenCalled();
    expect(page.text()).toBe(draftBefore);
    expect(toastTitles.join(' ')).toContain('failed to upload');
  });

  it('blocks Enter for a restored attachment entry missing fileId instead of silently stripping the image', async () => {
    const page = await openGuardComposer();
    const broken: AttachmentEntry = {
      attId: 'img00001',
      key: 'blob:img00001',
      kind: 'image',
      name: 'restored.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
    };
    page.composer.loadForEdit(
      'analyze this image',
      createComposerSnapshot(textToDoc('analyze this image'), [broken], ['img00001']),
    );
    await settle();

    await pressKey('Enter');

    expect(page.on.submit).not.toHaveBeenCalled();
    expect(page.text()).toBe('analyze this image');
    expect(toastTitles.join(' ')).toContain('Image 1');
    expect(toastTitles.join(' ')).toContain('failed to upload');
  });

  it('blocks Enter for an active inventory attachment whose store entry disappeared', async () => {
    const page = await openGuardComposer();
    const broken: AttachmentEntry = {
      attId: 'img00002',
      key: 'blob:img00002',
      kind: 'image',
      name: 'gone.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
      fileId: 'f_gone',
    };
    page.composer.loadForEdit(
      'Describe this image',
      createComposerSnapshot(textToDoc('Describe this image'), [broken], ['img00002']),
    );
    await settle();
    expect(composerAttachmentStore.entries(page.sessionId).map((entry) => entry.attId)).toEqual(['img00002']);
    composerAttachmentStore.remove(page.sessionId, 'img00002');
    await settle();

    await pressKey('Enter');

    expect(page.on.submit).not.toHaveBeenCalled();
    expect(toastTitles.join(' ')).toContain('no longer available');
  });

  it('blocks Enter for a document attachment pill absent from both inventory and store', async () => {
    const page = await openGuardComposer();
    const draft = 'see [a.pdf](kimi-code-composer://attachments/1)';
    page.composer.loadForEdit(
      draft,
      createComposerSnapshot(textToDoc(draft, { reviveMentions: true }), [], []),
    );
    await settle();

    await pressKey('Enter');

    expect(page.on.submit).not.toHaveBeenCalled();
    expect(document.querySelector('.attachment-pill')).not.toBeNull();
    expect(toastTitles.join(' ')).toContain('no longer available');
  });

  it('renders a removable placeholder for an inventory attachment whose store entry disappeared', async () => {
    const page = await openGuardComposer();
    const broken: AttachmentEntry = {
      attId: 'img00002',
      key: 'blob:img00002',
      kind: 'image',
      name: 'gone.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
      fileId: 'f_gone',
    };
    page.composer.loadForEdit(
      'describe this image',
      createComposerSnapshot(textToDoc('describe this image'), [broken], ['img00002']),
    );
    await settle();
    composerAttachmentStore.remove(page.sessionId, 'img00002');
    await settle();

    const placeholder = document.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="img00002"]');
    expect(placeholder).not.toBeNull();
    const removeButton = placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm');
    expect(removeButton).not.toBeNull();

    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();

    removeButton!.click();
    await settle();

    expect(document.querySelector('[data-media-att-id="img00002"]')).toBeNull();
    expect(page.text()).toBe('describe this image');

    await pressKey('Enter');
    expect(page.on.submit).toHaveBeenCalledTimes(1);
    expect(page.on.submit.mock.calls[0]![0]).toMatchObject({ text: 'describe this image', attachments: [] });
  });

  function loadBrowserReferenceDraft(
    page: Awaited<ReturnType<typeof openComposer>>,
    kind: 'element' | 'region',
    opts?: { inlinePill?: boolean },
  ): void {
    const bounds = { x: 10, y: 10, width: 100, height: 30 };
    const capture: BrowserCapture = {
      version: 1,
      id: 'cap-1',
      ordinal: 1,
      label: 'Save button',
      capturedAt: '2026-09-07T00:00:00.000Z',
      page: { url: 'https://example.test/settings', title: 'Settings' },
      target: kind === 'region' ? { kind: 'region', bounds } : { kind: 'element', tagName: 'button', bounds },
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 2 },
      screenshot: { attachmentId: 'shotbr01', crop: bounds, pixelWidth: 200, pixelHeight: 60 },
    };
    const entry: AttachmentEntry = {
      attId: 'shotbr01',
      key: 'blob:shotbr01',
      kind: 'image',
      name: 'browser-shot.png',
      purpose: 'browser-screenshot',
      refCount: 0,
      uploading: false,
      fileId: 'f_shotbr01',
      previewUrl: 'blob:preview-mock',
    };
    const doc = composerSchema.nodes.doc.create(null, composerSchema.nodes.paragraph.create(null, [
      composerSchema.text('Fix '),
      composerSchema.nodes.browser_reference.create({ refId: 'ref-1', label: capture.label }),
      composerSchema.text(' please'),
      ...(opts?.inlinePill === true
        ? [composerSchema.text(' '), composerSchema.nodes.attachment.create({ attId: 'shotbr01', kind: 'image', name: 'shot.png' })]
        : []),
    ]));
    const snapshot = createComposerSnapshot(doc, [entry], ['shotbr01'], {
      references: [{ id: 'ref-1', captureId: capture.id, includeScreenshot: true }],
      captures: [capture],
    });
    page.composer.loadForEdit(docToText(doc), snapshot);
  }

  it.each([
    { kind: 'element' as const, keepRef: true },
    { kind: 'region' as const, keepRef: false },
  ])('recovers a missing $kind browser screenshot without stranding the reference', async ({ kind, keepRef }) => {
    const page = await openGuardComposer({
      api: { getSessionMediaBlob: async () => new Blob(['png-bytes'], { type: 'image/png' }) },
    });
    loadBrowserReferenceDraft(page, kind);
    await settle();
    composerAttachmentStore.remove(page.sessionId, 'shotbr01');
    await settle();

    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();

    const placeholder = document.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="shotbr01"]');
    expect(placeholder).not.toBeNull();
    placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm')!.click();
    await settle();

    expect(document.querySelector('[data-media-att-id="shotbr01"]')).toBeNull();
    await pressKey('Enter');

    expect(page.on.submit).toHaveBeenCalledTimes(1);
    const submitted = page.on.submit.mock.calls[0]![0] as { text: string; attachments: never[]; snapshot: ComposerDocumentSnapshot };
    expect(submitted.snapshot.browserReferences ?? []).toEqual(
      keepRef ? [{ id: 'ref-1', captureId: 'cap-1', includeScreenshot: false }] : [],
    );
    expect(submitted.text.includes('browser-references/ref-1')).toBe(keepRef);
    expect(() => buildPromptContent(submitted)).not.toThrow();
  });

  it('removes a missing browser screenshot even when an inline pill also references it', async () => {
    const page = await openGuardComposer({
      api: { getSessionMediaBlob: async () => new Blob(['png-bytes'], { type: 'image/png' }) },
    });
    loadBrowserReferenceDraft(page, 'element', { inlinePill: true });
    await settle();
    composerAttachmentStore.remove(page.sessionId, 'shotbr01');
    await settle();

    const placeholder = document.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="shotbr01"]');
    expect(placeholder).not.toBeNull();
    placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm')!.click();
    await settle();

    expect(document.querySelector('[data-media-att-id="shotbr01"]')).toBeNull();
    expect(document.querySelector('.attachment-pill')).toBeNull();

    await pressKey('Enter');

    expect(page.on.submit).toHaveBeenCalledTimes(1);
    const submitted = page.on.submit.mock.calls[0]![0] as { text: string; attachments: never[]; snapshot: ComposerDocumentSnapshot };
    expect(submitted.snapshot.browserReferences?.[0]?.includeScreenshot).toBe(false);
    expect(() => buildPromptContent(submitted)).not.toThrow();
  });
});
