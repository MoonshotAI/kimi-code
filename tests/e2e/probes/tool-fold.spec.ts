import { expect, test } from '@playwright/test';

import { expandedGroup, markedHeads, screenOf, toolGroupsFolded } from '../surfaces/tui';

const prompt = ' ❯ Run the slow build and wait for it.';
const heading = 'Checking 2 tasks';
const editor = [' ╭─────────────────────────╮', ' │ >                       │', ' ╰─────────────────────────╯'];

function frame(...body: string[]) {
  const rows = [prompt, ...body, '', ...editor];
  return screenOf(rows, rows);
}

test('a background timer repaint does not acknowledge Ctrl+O before the tool group folds', () => {
  const group = expandedGroup(new Set(markedHeads(frame('   Running 1 command', '   ' + heading))));
  const expanded = (time: string) => frame(
    '   Bash build · ' + time,
    ' ● ' + heading,
    ' ├ Wait for any task · 1s',
    ' │     wait_status: timed_out',
    ' └ Wait for any task · 1m 0s',
    '     Waiting 59s / 1m 30s · 1 background task still running',
  );
  const before = expanded('1m 1s');
  const repaint = expanded('1m 2s');
  expect(before.text).not.toBe(repaint.text);
  expect(toolGroupsFolded(before, group)).toBe(false);
  expect(toolGroupsFolded(repaint, group)).toBe(false);
  expect(toolGroupsFolded(frame('   Running 1 command', '   ' + heading), group)).toBe(true);
});

test('an incomplete terminal redraw or a changing task count cannot prove a fold', () => {
  const group = expandedGroup(new Set<string>());
  expect(toolGroupsFolded(screenOf([], []), group)).toBe(false);
  expect(toolGroupsFolded(screenOf(editor, editor), group)).toBe(false);
  expect(toolGroupsFolded(frame(' ● Checking 1 task', ' └ Wait for any task'), group)).toBe(false);
  expect(toolGroupsFolded(frame(' ● Checked 2 tasks', ' └ Show less'), group)).toBe(false);
});

test('pre-existing reply headings survive the fold and cannot become tool evidence on the next expansion', () => {
  const reply = ' ● Read the notes';
  const initial = frame(reply, '   ' + heading);
  const group = expandedGroup(new Set(markedHeads(initial)));
  expect(toolGroupsFolded(frame(reply, ' ● ' + heading), group)).toBe(false);
  expect(toolGroupsFolded(initial, group)).toBe(true);
  const next = expandedGroup(new Set(markedHeads(initial)));
  expect(toolGroupsFolded(frame(reply, ' ● ' + heading), next)).toBe(false);
});
