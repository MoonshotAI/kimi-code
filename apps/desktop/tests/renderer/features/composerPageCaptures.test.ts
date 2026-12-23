// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { appSession } from '../../../src/renderer/client/testing';
import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import type { AttachmentEntry } from '../../../src/renderer/editor/features/attachment';
import type { ComposerDocumentSnapshot } from '../../../src/renderer/editor/model/snapshot';
import { closeComposer, eventually, field, installComposerBrowser, openComposer, pressKey, WORKSPACE } from './helpers/composerPage';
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

async function openDraft(uploaded = false) {
  const page = await openComposer({ api: { getSessionMediaBlob: async () => new Blob(['pixels'], { type: 'image/png' }) } });
  page.composer.loadForEdit('', draft(uploaded ? { fileId: 'id-shot', sessionId: page.sessionId } : { error: 'upload-failed' }));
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
  const uploadFile = vi.fn(async () => ({ id: 'id-again', name: 'capture.png', mediaType: 'image/png', size: 6 }));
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
  expect(queryByRole(dialog('Header'), 'status')).toBeNull();
});

it('mentions a capture of this message once more from the @ menu', async () => {
  const page = await openDraft(true);
  reference('Header').click();
  await settle();
  expect(queryByRole(dialog('Header'), 'status')).toBeNull();
  button('Header', msg('common.cancel')).click();
  await closed();
  await page.placeCaret(page.text().length);
  await page.type(' see @head');
  expect(screen.getAllByRole('option').map(textOf)).toEqual([expect.stringContaining('Header')]);
  await pressKey('Tab');
  expect(textOf(field())).toBe('Fix Save button Too small and Header see Header');
  await pressKey('Enter');
  const [sent] = page.on.submit.mock.lastCall!;
  const references = sent.snapshot?.browserReferences ?? [];
  expect(references.map((entry) => entry.captureId)).toEqual(['bc_save', 'bc_head', 'bc_head']);
  expect(new Set(references.map((entry) => entry.id)).size).toBe(3);
});
