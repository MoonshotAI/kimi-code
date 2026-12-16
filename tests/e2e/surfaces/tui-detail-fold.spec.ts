import { expect, test } from '@playwright/test';

import { expandedToolGroupsVisible, screenOf } from './tui';

function visible(rows: string[], marked: string[] = []) {
  return expandedToolGroupsVisible(screenOf(rows, rows), new Set(marked));
}

const group = [' ● Checking 2 tasks', ' ├ Wait for any task · 1s', ' │     wait_status: timed_out', ' └ Wait for any task · 1m 0s'];

test('still sees expanded tool details when only the live timer repaints', () => {
  expect(visible([...group, '     Waiting 59s / 1m 30s · 1 background task still running'])).toBe(true);
  expect(visible([...group, '     Waiting 1m / 1m 30s · 1 background task still running'])).toBe(true);
  expect(visible(['   Checking 2 tasks', '   └ Checking any task · 1m 0s'])).toBe(false);
});

test('keeps waiting when a new tool result replaces a running row before the group folds', () => {
  expect(visible([' ● Checked 2 tasks', ' ├ Wait for any task · 1s', ' └ Wait for any task · 1m 30s', '     wait_status: timed_out'])).toBe(true);
  expect(visible(['   Checked 2 tasks'])).toBe(false);
});

test('ignores lookalike text that was already in the transcript before expansion', () => {
  expect(visible(group, ['Checking 2 tasks'])).toBe(false);
  expect(visible([' ● Checking 2 tasks', '   This is only an explanation.'])).toBe(false);
});
