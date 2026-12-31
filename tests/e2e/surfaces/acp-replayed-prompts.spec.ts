import { expect, test } from '@playwright/test';

import { reopenedProblem } from '../support/shown-turns';
import { mentionedFile, userTextsOf } from './acp';

test('keeps adjacent replayed prompts distinct when compaction removed the reply between them', () => {
  const prompts = userTextsOf([
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Plan the trip.' } },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Book the ferry.' } },
  ]);
  expect(prompts).not.toContain('Plan the trip.Book the ferry.');
  expect(prompts).toEqual(['Plan the trip.', 'Book the ferry.']);
});

test('only the Windows file reference changes separators, and the file and prompt must still match', () => {
  const prompt = String.raw`Keep a\b as written.`;
  const shown = (text: string) => ({ entries: [{ from: 'user' as const, text }], whole: true });
  const before = shown(mentionedFile('file:///C:/work/src/beta.ts', true) + prompt);
  expect(reopenedProblem(before, shown('C:/work/src/beta.ts' + prompt))).toBeUndefined();
  expect(reopenedProblem(before, shown('C:/work/src/alpha.ts' + prompt))).toBeDefined();
  expect(reopenedProblem(before, shown('C:/work/src/beta.tsKeep a/b as written.'))).toBeDefined();
  expect(mentionedFile('file://host/share/a%20b.ts', true)).toBe('//host/share/a b.ts');
  expect(mentionedFile('file:///work/a%5Cb', false)).toBe(String.raw`/work/a\b`);
});
