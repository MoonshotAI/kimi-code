import { expect, test } from '@playwright/test';

import { pinnedProvesSent, rowsSince } from './tui-evidence';

const LONG_PROMPT = `Answer me, and ${'take your time over every part of it, '.repeat(5)}then answer.`;
const PINNED_LONG_PROMPT = 'Answer me, and take your time over every part of it, take your time over every part of it, take…';

test('returns the rows that came after the earlier screen, once it scrolled up', () => {
  const before = ['❯ Draft the notes.', '', '● Drafting now.', '', 'Approved: Running: true'];
  const now = ['● Drafting now.', '', 'Approved: Running: true', '', '❯ Draft them again.', '', '● Drafting again.'];
  expect(rowsSince(before, now)).toEqual(['', '❯ Draft them again.', '', '● Drafting again.']);
});

test('finds the earlier screen at the copy that matches further up, not at a later repeat of its last rows', () => {
  const before = ['❯ First prompt.', '', 'Approved: Running: true', '', '● Done.'];
  const now = ['❯ First prompt.', '', 'Approved: Running: true', '', '● Done.', '', '❯ Second prompt.', '', 'Approved: Running: true', '', '● Done.'];
  expect(rowsSince(before, now)).toEqual(['', '❯ Second prompt.', '', 'Approved: Running: true', '', '● Done.']);
});

test('does not take a note of the earlier screen for a new one after a row above it changed in place', () => {
  const before = ['❯ Run it.', '', '  Running 1 command', '  └ Running true · 2s', '', '  Approved: Running: true'];
  const now = ['❯ Run it.', '', '  Ran 1 command', '', '  Approved: Running: true', '', '● It ran.'];
  expect(rowsSince(before, now).filter((row) => row.includes('Approved:'))).toEqual([]);
  expect(rowsSince(before, now)).toContain('● It ran.');
});

test('takes every row after the overlap as new once the earlier screen scrolled off', () => {
  const before = ['● Paragraph one.', '', '❯ Use the release profile.'];
  const now = ['❯ Use the release profile.', '', 'Paragraph two.', '', '❯ Use the release profile.'];
  expect(rowsSince(before, now)).toEqual(['', 'Paragraph two.', '', '❯ Use the release profile.']);
});

test('takes the pinned prompt as proof of a new message only when the latest earlier message was another one', () => {
  expect(pinnedProvesSent('Use the release profile.', 'Draft the notes.', 'Use the release profile.')).toBe(true);
  expect(pinnedProvesSent('Use the release profile.', 'Use the release profile.', 'Use the release profile.')).toBe(false);
  expect(pinnedProvesSent(undefined, 'Draft the notes.', 'Use the release profile.')).toBe(false);
  expect(pinnedProvesSent('Draft the notes.', 'Draft the notes.', 'Use the release profile.')).toBe(false);
});

test('takes the pinned prompt as proof when the earlier prompt was only the start of it, written out in full', () => {
  expect(pinnedProvesSent('Answer again.', 'Answer', 'Answer again.')).toBe(true);
  expect(pinnedProvesSent('Answer again.', 'Answer again.', 'Answer again.')).toBe(false);
});

test('does not take a pinned prompt cut short for a new message when the earlier one was the same prompt cut short', () => {
  expect(pinnedProvesSent(PINNED_LONG_PROMPT, 'Draft the notes.', LONG_PROMPT)).toBe(true);
  expect(pinnedProvesSent(PINNED_LONG_PROMPT, PINNED_LONG_PROMPT, LONG_PROMPT)).toBe(false);
});
