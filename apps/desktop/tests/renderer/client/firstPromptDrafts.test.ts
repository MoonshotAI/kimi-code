// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { createComposerSnapshot, textToDoc } from '../../../src/renderer/editor/model';

const openTab = () => import('../../../src/renderer/client/lib/firstPromptDrafts');

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  vi.resetModules();
});

it('keeps the two documents separate on reload and never promotes them into another conversation', async () => {
  const tab = await openTab();
  const first = tab.beginFirstPrompt('project', 1, { text: 'first', snapshot: createComposerSnapshot(textToDoc('first'), [], []) })!;
  expect(tab.beginFirstPrompt('project', 1, { text: 'second send' })).toBeUndefined();
  const next = { text: 'next', snapshot: createComposerSnapshot(textToDoc('next'), [], []) };
  tab.writeFollowUp(first, next);
  expect(tab.firstPromptsFor('project', '', 2)).toHaveLength(0);
  expect(tab.firstPromptsFor('other', '', 1)).toHaveLength(0);
  tab.bindFirstPrompt(first, 's1');
  tab.noteFirstSubmission(first, 'msg_one');
  expect(tab.firstPromptsFor('project', 's2', 1)).toHaveLength(0);
  vi.resetModules();
  const reopened = await openTab();
  const [record] = reopened.firstPromptsFor('project', 's1', 2);
  expect(record).toMatchObject({
    original: { text: 'first' }, followUp: next, status: 'unknown', promptId: 'msg_one',
  });
  expect(record!.entry).toBeUndefined();
  expect(reopened.pendingFirstPrompt(record!.id)).toBeUndefined();
  reopened.takeFirstDraft(record!, 'original');
  vi.resetModules();
  const again = await openTab();
  const [draft] = again.firstPromptsFor('project', 's1', 3);
  expect(draft!.original).toBeUndefined();
  expect(draft!.followUp).toEqual(next);
  again.takeFirstDraft(draft!, 'followUp');
  expect(again.firstPromptsFor('project', 's1', 3)).toHaveLength(0);
});

it('does not finish transferring the input until composition ends', async () => {
  const tab = await openTab();
  const first = tab.beginFirstPrompt('project', 1, { text: 'first' })!;
  tab.setFirstPromptComposition(first.id, true);
  const done = vi.fn();
  const handingOff = tab.whenFirstDraftSettles(first).then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  tab.writeFollowUp(first, { text: '继续' });
  tab.setFirstPromptComposition(first.id, false);
  await handingOff;
  tab.settleFirstPrompt(first, 'accepted');
  expect(first.original).toBeUndefined();
  expect(first.followUp?.text).toBe('继续');
});

it('keeps both drafts in the tab when browser storage is full', async () => {
  const tab = await openTab();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('No space'); });
  const first = tab.beginFirstPrompt('project', 1, { text: 'first' })!;
  tab.writeFollowUp(first, { text: 'typed during startup' });
  tab.settleFirstPrompt(first, 'failed');
  expect(tab.firstPromptsFor('project', '', 1)).toMatchObject([{
    storageError: true, original: { text: 'first' }, followUp: { text: 'typed during startup' },
  }]);
});
