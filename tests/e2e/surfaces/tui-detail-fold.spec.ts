import { expect, test } from '@playwright/test';

import { expandedGroup, screenOf, toolGroupsFolded } from './tui';

function folded(rows: string[], marked: string[] = []) {
  const frame = [' ❯ Check status', ...rows, '', ' ╭─────────────────────────╮', ' │ >                       │', ' ╰─────────────────────────╯'];
  return toolGroupsFolded(screenOf(frame, frame), expandedGroup(new Set(marked)));
}

const group = [' ● Checking 2 tasks', ' ├ Wait for any task · 1s', ' │     wait_status: timed_out', ' └ Wait for any task · 1m 0s'];

test('still sees expanded tool details when only the live timer repaints', () => {
  expect(folded([...group, '     Waiting 59s / 1m 30s · 1 background task still running'])).toBe(false);
  expect(folded([...group, '     Waiting 1m / 1m 30s · 1 background task still running'])).toBe(false);
  expect(folded(['   Checking 2 tasks', '   └ Checking any task · 1m 0s'])).toBe(true);
});

test('keeps waiting when a new tool result replaces a running row before the group folds', () => {
  expect(folded([' ● Checked 2 tasks', ' ├ Wait for any task · 1s', ' └ Wait for any task · 1m 30s', '     wait_status: timed_out'])).toBe(false);
  expect(folded(['   Checked 2 tasks'])).toBe(true);
});

test('ignores lookalike text that was already in the transcript before expansion', () => {
  expect(folded(group, ['Checking 2 tasks'])).toBe(true);
  const reply = [' ● Checking 2 tasks', '   This is only an explanation.'];
  expect(folded(reply, ['Checking 2 tasks'])).toBe(true);
  expect(folded(reply)).toBe(false);
});

test('knows a group that starts with thinking, during the turn and in a reopened session', () => {
  const steps = [' ├ Thought', ' │   The user wants the file.', ' └ Read notes.txt', '       1   Noon'];
  expect(folded([' ● Thought for 3s, read 1 file', ...steps])).toBe(false);
  expect(folded([' ● Thought, read 1 file', ...steps])).toBe(false);
  expect(folded(['   Thought, read 1 file'])).toBe(true);
});
