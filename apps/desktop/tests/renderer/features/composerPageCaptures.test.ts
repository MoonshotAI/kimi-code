// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { appSession } from '../../../src/renderer/client/testing';
import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import type { AttachmentEntry } from '../../../src/renderer/editor/features/attachment';
import type { ComposerDocumentSnapshot } from '../../../src/renderer/editor/model/snapshot';
import {
  ComposerBrowserReferenceHostKey,
  type BrowserReferenceComposerTarget,
  type ComposerBrowserReferenceHost,
} from '../../../src/renderer/features/composer/browserReferences';
import { closeComposer, eventually, field, installComposerBrowser, openComposer, pressKey, WORKSPACE, type ComposerPageOptions } from './helpers/composerPage';
import { getByRole, getByText, msg, press, queryByRole, screen, settle, textOf } from './helpers/dom';

beforeEach(() => installComposerBrowser());
afterEach(() => {
  warningsStore().warnings = [];
  closeComposer();
});

const capture = (id: string, label: string, title: string, target: BrowserCapture['target'], attachmentId?: string): BrowserCapture => ({
  version: 1,
  id,
  ordinal: 1,
  label,
  capturedAt: '2026-03-04T05:06:00.000Z',
  page: { url: `https://example.com/${id}`, title },
  target,
  viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 1 },
  ...(attachmentId === undefined ? {} : { screenshot: { attachmentId, crop: { x: 0, y: 0, width: 10, height: 10 }, pixelWidth: 10, pixelHeight: 10 } }),
});
const bounds = { x: 0, y: 0, width: 10, height: 10 };

const draft = (screenshot: Partial<AttachmentEntry>): ComposerDocumentSnapshot => ({
  version: 1,
  doc: { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'Fix ' },
    { type: 'browser_reference', attrs: { refId: 'br_save', label: 'Save button' } },
    { type: 'text', text: ' and ' },
    { type: 'browser_reference', attrs: { refId: 'br_head', label: 'Header' } },
  ] }] },
  attachments: [{ attId: 'shot', key: 'blob:shot', kind: 'image', name: 'capture.png', uploading: false, refCount: 0, purpose: 'browser-screenshot', ...screenshot }],
  attachmentOrder: [],
  browserReferences: [
    { id: 'br_save', captureId: 'bc_save', comment: 'Too small' },
    { id: 'br_head', captureId: 'bc_head', includeScreenshot: true },
  ],
  browserCaptures: [
    capture('bc_save', 'Save button', 'Settings', { kind: 'element', tagName: 'button', bounds }),
    capture('bc_head', 'Header', 'Home', { kind: 'element', tagName: 'header', bounds }, 'shot'),
  ],
});

const THUMBNAIL = 'data:image/png;base64,AAAA';

async function openDraft(uploaded = false, screenshot: Partial<AttachmentEntry> = {}) {
  const page = await openComposer({ api: { getSessionMediaBlob: async () => new Blob(['pixels'], { type: 'image/png' }) } });
  page.composer.loadForEdit('', draft({ ...(uploaded ? { fileId: 'id-shot', sessionId: page.sessionId } : { error: 'upload-failed' }), ...screenshot }));
  await settle();
  return page;
}

const reference = (label: string) => getByText(field(), label).closest<HTMLElement>('[data-browser-ref-id]')!;
const dialog = (name: string) => screen.getByRole('dialog', { name });
const comment = (name: string) => getByRole(dialog(name), 'textbox') as HTMLTextAreaElement;
const write = async (input: HTMLTextAreaElement, value: string): Promise<void> => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
const button = (name: string, label: string) => getByRole(dialog(name), 'button', { name: label });
const closed = () => eventually(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));

it('shows what was captured and changes the comment of the clicked reference only', async () => {
  const page = await openDraft();
  expect(press(reference('Save button'), 'ArrowRight').defaultPrevented).toBe(false);
  await settle();
  expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  reference('Save button').click();
  await settle();
  expect(textOf(dialog('Save button'))).toContain('Settings');
  expect(getByRole(dialog('Save button'), 'link').getAttribute('href')).toBe('https://example.com/bc_save');
  expect(comment('Save button').value).toBe('Too small');
  await write(comment('Save button'), 'Make it bigger');
  button('Save button', msg('browserReference.save')).click();
  await closed();
  expect(textOf(field())).toBe('Fix Save button Make it bigger and Header');

  expect(press(reference('Header'), 'Enter').defaultPrevented).toBe(true);
  await settle();
  expect(comment('Header').value).toBe('');
  await write(comment('Header'), 'Wrong colour');
  comment('Header').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  await closed();
  expect(textOf(field())).toBe('Fix Save button Make it bigger and Header Wrong colour');
  expect(page.on.submit).not.toHaveBeenCalled();
});

it('keeps the comment when the user cancels or moves to another session', async () => {
  const page = await openDraft();
  reference('Save button').click();
  await settle();
  await write(comment('Save button'), 'Never mind');
  button('Save button', msg('common.cancel')).click();
  await closed();
  expect(textOf(field())).toContain('Save button Too small');

  sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'elsewhere', workspaceId: WORKSPACE })];
  reference('Save button').click();
  await settle();
  await write(comment('Save button'), 'Never mind');
  sessionsStore().activeSessionId = 'elsewhere';
  await closed();
  sessionsStore().activeSessionId = page.sessionId;
  await eventually(() => expect(textOf(field())).toContain('Save button Too small'));
});

it('says so when nothing is known any more about the clicked reference', async () => {
  const page = await openComposer();
  const { browserCaptures, ...rest } = draft({ error: 'upload-failed' });
  page.composer.loadForEdit('', { ...rest, browserCaptures: browserCaptures!.slice(1) });
  await settle();
  reference('Save button').click();
  await settle();
  expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  expect(warningsStore().warnings.map((warning) => warning.title)).toEqual([msg('browserReference.missing')]);
  reference('Header').click();
  await settle();
  expect(dialog('Header')).toBeDefined();
});

it('says that the screenshot of a capture is missing', async () => {
  await openDraft();
  reference('Header').click();
  await settle();
  expect(textOf(getByRole(dialog('Header'), 'status'))).toBe(msg('browserReference.screenshotUnavailable'));
  expect(queryByRole(dialog('Header'), 'button', { name: msg('browserReference.retryScreenshot') })).toBeNull();
  button('Header', msg('common.cancel')).click();
  await closed();
  reference('Save button').click();
  await settle();
  expect(queryByRole(dialog('Save button'), 'status')).toBeNull();
});

it('reads the screenshot of a capture again when the user asks for it', async () => {
  const getSessionMediaBlob = vi.fn(async () => new Blob(['pixels'], { type: 'image/png' }));
  getSessionMediaBlob.mockRejectedValueOnce(new Error('offline'));
  let finishUpload = (): void => {};
  const uploadFile = vi.fn(() => new Promise<{ id: string; name: string; mediaType: string; size: number }>((resolve) => {
    finishUpload = () => resolve({ id: 'id-again', name: 'capture.png', mediaType: 'image/png', size: 6 });
  }));
  const page = await openComposer({ api: { getSessionMediaBlob, uploadFile } });
  page.composer.loadForEdit('', draft({ fileId: 'theirs', sessionId: 'other-session' }));
  await settle();
  reference('Header').click();
  await settle();
  expect(textOf(getByRole(dialog('Header'), 'status'))).toBe(msg('browserReference.screenshotFailed'));
  expect(uploadFile).not.toHaveBeenCalled();
  button('Header', msg('browserReference.retryScreenshot')).click();
  await closed();
  await eventually(() => expect(uploadFile).toHaveBeenCalledTimes(1));
  expect(getSessionMediaBlob.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([['other-session', 'theirs'], ['other-session', 'theirs']]);
  await settle();
  reference('Header').click();
  await settle();
  expect(textOf(getByRole(dialog('Header'), 'status'))).toBe(msg('browserReference.screenshotUploading'));
  button('Header', msg('common.cancel')).click();
  await closed();
  finishUpload();
  await settle();
  reference('Header').click();
  await settle();
  expect(queryByRole(dialog('Header'), 'status')).toBeNull();
});

it('mentions a capture of this message once more from the @ menu', async () => {
  const page = await openDraft(true, { thumbnailUrl: THUMBNAIL });
  reference('Header').click();
  await settle();
  expect(queryByRole(dialog('Header'), 'status')).toBeNull();
  button('Header', msg('common.cancel')).click();
  await closed();
  await page.placeCaret(page.text().length);
  await page.type(' see @head');
  expect(screen.getAllByRole('option').map(textOf)).toEqual([expect.stringContaining('Header')]);
  expect(screen.getByRole('option').querySelector('img')?.getAttribute('src')).toBe(THUMBNAIL);
  await pressKey('Tab');
  expect(textOf(field())).toBe('Fix Save button Too small and Header see Header');
  await pressKey('Enter');
  const [sent] = page.on.submit.mock.lastCall!;
  const references = sent.snapshot?.browserReferences ?? [];
  expect(references.map((entry) => entry.captureId)).toEqual(['bc_save', 'bc_head', 'bc_head']);
  expect(new Set(references.map((entry) => entry.id)).size).toBe(3);
});

describe('captures taken in the built-in browser', () => {
  const openWithBrowser = async (host: Partial<ComposerBrowserReferenceHost> = {}, api: ComposerPageOptions['api'] = {}) => {
    let target: BrowserReferenceComposerTarget | undefined;
    const edit = vi.fn<ComposerBrowserReferenceHost['edit']>(async () => null);
    const readAsset = vi.fn(async (_id: string) => ({ data: btoa('pixels'), mimeType: 'image/png', name: 'capture.png', size: 6 }));
    const uploadFile = vi.fn(async ({ name = '' }: { name?: string }) => ({ id: `id-${name}`, name, mediaType: 'image/png', size: 6 }));
    const browser: ComposerBrowserReferenceHost = {
      registerTarget: (next) => { target = next; return () => {}; },
      beginPick: async () => {},
      isPicking: () => false,
      cancelPick: () => {},
      edit,
      readAsset,
      locate: async () => true,
      syncMarkers: () => {},
      ...host,
    };
    const page = await openComposer({ api: { uploadFile, ...api }, render: { provide: [[ComposerBrowserReferenceHostKey as never, browser]] } });
    page.composer.fillDraft('Fix this ');
    await settle();
    const added = await target!.accept(
      { capture: capture('bc_new', 'Buy button', 'Shop', { kind: 'element', tagName: 'button', bounds }, 'pending'), assetId: 'asset-1', thumbnail: THUMBNAIL, size: 6 },
      'Too low',
      'end-of-text',
      new AbortController().signal,
    );
    expect(added).toBe(true);
    await settle();
    return { ...page, edit, readAsset, uploadFile };
  };
  const stateShown = async (page: Awaited<ReturnType<typeof openWithBrowser>>) => {
    reference('Buy button').click();
    await settle();
    return page.edit.mock.lastCall![4];
  };

  it('go into the message with their comment and screenshot', async () => {
    const page = await openWithBrowser();
    expect(textOf(field())).toBe('Fix this Buy button Too low');
    expect(page.readAsset.mock.calls).toEqual([['asset-1']]);
    expect(await stateShown(page)).toBeUndefined();
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-browser-asset-1.png']);
  });

  it('get their screenshot as soon as the network is back', async () => {
    const readAsset = vi.fn(async (_id: string) => ({ data: btoa('pixels'), mimeType: 'image/png', name: 'capture.png', size: 6 }));
    readAsset.mockRejectedValueOnce(new Error('offline'));
    const page = await openWithBrowser({ readAsset });
    expect(await stateShown(page)).toBe('failed');
    window.dispatchEvent(new Event('online'));
    await eventually(() => expect(page.uploadFile).toHaveBeenCalledTimes(1));
    await settle();
    expect(await stateShown(page)).toBeUndefined();
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-browser-asset-1.png']);
  });

  it('get their screenshot after all when they are removed and taken back', async () => {
    const readAsset = vi.fn(async (_id: string) => ({ data: btoa('pixels'), mimeType: 'image/png', name: 'capture.png', size: 6 }));
    readAsset.mockRejectedValueOnce(new Error('offline'));
    const page = await openWithBrowser({ readAsset });
    expect(await stateShown(page)).toBe('failed');
    await page.erase(0, page.text().length);
    expect(textOf(field())).toBe('');
    await pressKey('z', { ctrlKey: true });
    expect(textOf(field())).toBe('Fix this Buy button Too low');
    await eventually(() => expect(page.uploadFile).toHaveBeenCalledTimes(1));
    await settle();
    expect(await stateShown(page)).toBeUndefined();
  });

  it('keep their screenshot when it is stored while the user looks at another session', async () => {
    let finishUpload = (): void => {};
    const uploadFile = vi.fn(() => new Promise<{ id: string; name: string; mediaType: string; size: number }>((resolve) => {
      finishUpload = () => resolve({ id: 'id-stored', name: 'capture.png', mediaType: 'image/png', size: 6 });
    }));
    const page = await openWithBrowser({}, { uploadFile });
    expect(await stateShown(page)).toBe('uploading');
    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'elsewhere', workspaceId: WORKSPACE })];
    sessionsStore().activeSessionId = 'elsewhere';
    await eventually(() => expect(textOf(field())).toBe(''));
    finishUpload();
    await settle();
    sessionsStore().activeSessionId = page.sessionId;
    await eventually(() => expect(textOf(field())).toBe('Fix this Buy button Too low'));
    await settle();
    expect(uploadFile).toHaveBeenCalledTimes(1);
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-stored']);
  });

  it.each([
    ['are shown on their page on request', true, []],
    ['are reported as outdated when their page has changed', false, [msg('browserReference.stale')]],
  ])('%s', async (_what, located, warnings) => {
    const locate = vi.fn(async (_capture: BrowserCapture) => located);
    const page = await openWithBrowser({ locate });
    page.edit.mockResolvedValueOnce({ comment: 'Much too low', locate: true });
    reference('Buy button').click();
    await settle();
    expect(locate.mock.calls.map(([{ page: { url } }]) => url)).toEqual(['https://example.com/bc_new']);
    expect(warningsStore().warnings.map((warning) => warning.title)).toEqual(warnings);
    expect(textOf(field())).toBe('Fix this Buy button Much too low');
  });
});
