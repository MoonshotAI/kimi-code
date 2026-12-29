// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { firstPromptsFor, takeFirstDraft, beginFirstPrompt, bindFirstPrompt, settleFirstPrompt, whenFirstDraftSettles } from '../../../src/renderer/client/lib/firstPromptDrafts';
import { promptStore, sessionsStore } from '../../../src/renderer/client/stores';
import { clearStashedEditorStates } from '../../../src/renderer/editor/runtime/editorStateCache';
import { createComposerSnapshot, textToDoc } from '../../../src/renderer/editor/model';
import { closeComposer, field, installComposerBrowser, openComposer, pressKey, WORKSPACE } from './helpers/composerPage';
import { msg, screen, settle } from './helpers/dom';

beforeEach(() => {
  installComposerBrowser();
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
});

afterEach(() => {
  for (const item of firstPromptsFor(WORKSPACE, '', promptStore().draftEntryNonce)) {
    takeFirstDraft(item, 'original');
    takeFirstDraft(item, 'followUp');
  }
  closeComposer();
  clearStashedEditorStates();
  sessionStorage.clear();
});

async function start() {
  const uploadFile = vi.fn(async ({ name, file }: { name?: string; file: Blob }) => ({
    id: 'file-' + name, name: name ?? '', mediaType: file.type, size: file.size,
  }));
  const page = await openComposer({ session: null, api: {
    uploadFile, getFileUrl: id => '/files/' + id, getFileBlob: async () => new Blob(['image']),
  } });
  const text = 'first question';
  const snapshot = createComposerSnapshot(textToDoc(text), [], []);
  const first = beginFirstPrompt(WORKSPACE, promptStore().draftEntryNonce, { text, snapshot })!;
  await settle();
  return { page, first, uploadFile };
}

it('keeps the next message editable and ignores Enter until the first submission is accepted', async () => {
  const { page, first } = await start();
  page.composer.fillDraft('second question');
  await settle();
  await pressKey('Enter');
  expect(page.on.submit).not.toHaveBeenCalled();
  expect(page.on.steer).not.toHaveBeenCalled();
  expect(field().textContent).toContain('second question');
  bindFirstPrompt(first, 'created');
  sessionsStore().activeSessionId = 'created';
  await settle();
  settleFirstPrompt(first, 'accepted');
  await settle();
  expect(field().textContent).toContain('second question');
  await pressKey('Enter');
  expect(page.on.submit.mock.calls.map(([submission]) => submission.text)).toEqual(['second question']);
});

it('offers the failed first question separately while keeping the next draft intact', async () => {
  const { page, first } = await start();
  page.composer.fillDraft('another thought');
  await settle();
  settleFirstPrompt(first, 'failed');
  await settle();
  expect(field().textContent).toContain('another thought');
  expect(document.body.textContent).toContain('first question');
  const restore = () => screen.getByRole('button', { name: msg('composer.firstRestore') }) as HTMLButtonElement;
  expect(restore().disabled).toBe(true);
  page.composer.fillDraft('');
  await settle();
  restore().click();
  await settle();
  expect(field().textContent).toContain('first question');
  expect(first.original).toBeUndefined();
});

it('returns the failed message directly to the empty input', async () => {
  const { first } = await start();
  settleFirstPrompt(first, 'failed');
  await settle();
  expect(field().textContent).toContain('first question');
  expect(first.original).toBeUndefined();
});

it('keeps the recovery copy when the destination storage is full', async () => {
  const { first } = await start();
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  settleFirstPrompt(first, 'failed');
  await settle();
  expect(field().textContent).toContain('first question');
  expect(first.original?.text).toBe('first question');
  expect(document.body.textContent).toContain(msg('composer.firstStorageError'));
  expect(Object.values(sessionStorage).some(s => String(s).includes('first question'))).toBe(true);
});

it('finishes uploading an annotated screenshot in the follow-up before handing it to the new session', async () => {
  const { page, first, uploadFile } = await start();
  expect(page.composer.insertScreenshotAnnotation(new File(['content'], 'shot.png', { type: 'image/png' }), 'check this')).toBe(true);
  await settle();
  expect(uploadFile).toHaveBeenCalledOnce();
  await whenFirstDraftSettles(first);
  bindFirstPrompt(first, 'image-session');
  sessionsStore().activeSessionId = 'image-session';
  await settle();
  settleFirstPrompt(first, 'accepted');
  await settle();
  await pressKey('Enter');
  expect(page.on.submit.mock.lastCall?.[0].attachments.map(a => a.fileId)).toEqual(['file-shot.png']);
});

it('clears attachments from the submitted draft before switching the editor to the follow-up', async () => {
  const { draftAttachmentsStorageKey } = await import('../../../src/renderer/core/lib');
  const page = await openComposer({ session: null, props: { deferSubmitReset: true }, api: {
    uploadFile: async ({ file, name }) => ({ id: 'first-file', name: name ?? '', mediaType: file.type, size: file.size }),
    getFileUrl: id => '/files/' + id, getFileBlob: async () => new Blob(['image']),
  } });
  page.composer.addFiles([new File(['a'], 'first.png', { type: 'image/png' })]);
  await settle();
  await pressKey('Enter');
  const sent = page.on.submit.mock.lastCall![0];
  expect(sent.attachments.map(file => file.fileId)).toEqual(['first-file']);
  const first = beginFirstPrompt(WORKSPACE, promptStore().draftEntryNonce, { text: sent.text, snapshot: sent.snapshot },
    () => page.composer.clearAfterDispatch(sent.snapshot))!;
  await settle();
  expect(localStorage.getItem(draftAttachmentsStorageKey(undefined))).toBeNull();
  bindFirstPrompt(first, 'done');
  sessionsStore().activeSessionId = 'done';
  settleFirstPrompt(first, 'accepted');
  await settle();
  sessionsStore().activeSessionId = undefined;
  await settle();
  expect(page.composer.isEmpty()).toBe(true);
});

it('does not let an unfinished draft handoff in another workspace unlock a direct session start', async () => {
  const tab = await openComposer();
  const other = beginFirstPrompt('another-project', 1, { text: 'a question' })!;
  const store = promptStore();
  try {
    expect(store.tryBeginStartingFirstPrompt(WORKSPACE)).toBe(true);
    await settle();
    expect(field().getAttribute('contenteditable')).toBe('false');
    await pressKey('Enter');
    expect(tab.on.submit).not.toHaveBeenCalled();
  } finally {
    store.endStartingFirstPrompt(WORKSPACE);
    settleFirstPrompt(other, 'accepted');
  }
  await settle();
  expect(field().getAttribute('contenteditable')).toBe('true');
});
