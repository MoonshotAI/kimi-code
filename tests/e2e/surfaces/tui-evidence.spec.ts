import { expect, test } from '@playwright/test';

import { lastEntryStopsTheTurn, pinnedProvesSent, promptBlockedSince, rowsSince, taskDetails, worktreeForm, worktreeLayer, worktreePanel } from './tui-evidence';

test('starts a new detail block when a terminal redraw repeats the task ID', () => {
  const rows = [
    '│❯ bash-1  running Watch … ││Task ID:      bash-1',
    '│  bash-2  running Compil… ││Task ID:      bash-1',
    '│❯ bash-1  killed Watch t… ││Status:       killed',
    '│                          ││Command:      watch',
  ];
  expect(taskDetails(rows)).toEqual({ id: 'bash-1', status: 'killed', description: undefined });
});

test('does not reuse another task’s status while the new detail block is incomplete', () => {
  const rows = [
    '│  bash-1  killed Watch t… ││Task ID:      bash-1',
    '│❯ bash-2  running Compil… ││Status:       killed',
    '│                          ││Task ID:      bash-2',
  ];
  expect(taskDetails(rows)).toEqual({ id: 'bash-2', status: undefined, description: undefined });
});

test('reads the status attached to the selected task ID after a partial terminal redraw', () => {
  const rows = [
    '│  bash-2  running Compil… ││Status:      running',
    '│  bash-2  running Compil… ││Task ID:     bash-1',
    '│❯ bash-1  killed Watch t… ││Status:      killed',
    '│                          ││Time:        finished just now',
  ];
  expect(taskDetails(rows)).toEqual({ id: 'bash-1', status: 'killed', description: undefined });
  expect(taskDetails(rows.slice(0, 2)).status).toBeUndefined();
});

const LONG_PROMPT = `Answer me, and ${'take your time over every part of it, '.repeat(5)}then answer.`;
const PINNED_LONG_PROMPT = 'Answer me, and take your time over every part of it, take your time over every part of it, take…';
const RULE = '─'.repeat(72);
const WELCOME = [`╭${'─'.repeat(70)}╮`, `│  Directory: /tmp/e2e-tui/workspace${' '.repeat(35)}│`, `╰${'─'.repeat(70)}╯`, '  No session yet — one will be created on your first message.'];
const COMPOSER = [`╭${'─'.repeat(70)}╮`, `│ >${' '.repeat(68)}│`, `╰${'─'.repeat(70)}╯`];
const FOOTER = [' testkit-model  /tmp/e2e-tui/workspace  main', `${' '.repeat(50)}context: 0% (0/256k)`];
const PANEL_HEAD = [RULE, ' Worktrees  workspace  (type to search)', ' ↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X delete · Esc cancel'];
const SOURCE_ROW = '  ❯ workspace   main ← current';
const WORKTREE_ROW = '    feature-x   kimi/feature-x';
const FORM_TOP = [`╭─ New worktree ${'─'.repeat(55)}╮`, `│ Name     generated if empty${' '.repeat(42)}│`, `│ Base     HEAD${' '.repeat(56)}│`];
const SESSION_FIELD = `│ Session  [ Move this session ]  Start new${' '.repeat(28)}│`;
const FORM_BOTTOM = [`╰${'─'.repeat(70)}╯`, ' Tab next field · Enter create · Esc cancel', ' Leave Name empty for a generated name. Base takes a branch, tag, or commit.'];

function panelScreen(rows: readonly string[], notice?: string): readonly string[] {
  return [...WELCOME, ...PANEL_HEAD, ...(notice === undefined ? [] : [` ${notice}`]), '', ...rows, '', ' /tmp/e2e-tui/workspace', RULE, ...FOOTER];
}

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

const BLOCKED = [' ● UserPromptSubmit hook blocked', '', '   Keep the logs.', '   Turn stopped: prompt hook blocked the request.'];

test('recognizes a fresh hook result even if the temporary user echo was never observed', () => {
  expect(promptBlockedSince(WELCOME, [...WELCOME, ...BLOCKED, ''])).toBe(true);
  expect(promptBlockedSince(WELCOME, [...WELCOME, ...BLOCKED.slice(0, -1)])).toBe(false);
  expect(promptBlockedSince(WELCOME, [...WELCOME, ...BLOCKED.slice(2)])).toBe(false);
  expect(promptBlockedSince(WELCOME, [...WELCOME, BLOCKED[0]!, BLOCKED[3]!])).toBe(false);
  expect(promptBlockedSince(BLOCKED, BLOCKED.map((row) => row.padEnd(80)))).toBe(false);
  expect(promptBlockedSince(BLOCKED, [...BLOCKED, ...BLOCKED])).toBe(true);
  expect(promptBlockedSince([], [...BLOCKED, '', '  Kimi Code now starts in fullscreen by default.', ''])).toBe(true);
});

test('keeps a quoted hook result and an earlier refusal out of the current turn outcome', () => {
  expect(promptBlockedSince(WELCOME, [...WELCOME, ' ❯ Quote the notice.', ...BLOCKED])).toBe(false);
  expect(promptBlockedSince(WELCOME, [...WELCOME, ...BLOCKED, ' ❯ Answer this.', ' ● Still writing.'])).toBe(false);
  expect(promptBlockedSince(BLOCKED, [...BLOCKED, ' ● A quote follows.', ...BLOCKED.slice(2)])).toBe(false);
});

test('takes a stopped turn as stopped when the one-time fullscreen notice lands after the stop notice', () => {
  const transcript = [
    '❯ Watch the logs in the background.',
    '',
    "  $ while true; do printf 'tick\\n'; sleep 1; done · interrupted",
    '',
    '● Watching the logs',
    '  Interrupted by user',
    '',
    '  Kimi Code now starts in fullscreen by default.',
    "  To keep the conversation in your terminal's scrollback, choose Regular in /settings → TUI mode.",
    '',
  ];
  expect(lastEntryStopsTheTurn(transcript)).toBe(true);
  expect(lastEntryStopsTheTurn(transcript.slice(0, 5))).toBe(false);
  expect(lastEntryStopsTheTurn([...transcript, '● The log watcher was stopped.'])).toBe(false);
});

test('reads the rows of the worktree panel only once it is drawn down to its bottom rule', () => {
  expect(worktreePanel(panelScreen([SOURCE_ROW, WORKTREE_ROW]))).toEqual({
    rows: [
      { name: 'workspace', selected: true },
      { name: 'feature-x', selected: false },
    ],
    notice: undefined,
  });
  expect(worktreePanel([...WELCOME, ...PANEL_HEAD, '', ...COMPOSER, ...FOOTER])).toBeUndefined();
  expect(worktreePanel([...WELCOME, ...PANEL_HEAD, '', SOURCE_ROW, ...COMPOSER, ...FOOTER])).toBeUndefined();
});

test('does not read a worktree panel caught halfway through moving the selection', () => {
  expect(worktreePanel(panelScreen(['    workspace   main ← current', WORKTREE_ROW]))).toBeUndefined();
  expect(worktreePanel(panelScreen([SOURCE_ROW, '  ❯ feature-x   kimi/feature-x']))).toBeUndefined();
});

test('reads a worktree panel with no checkout to list as having no rows', () => {
  expect(worktreePanel(panelScreen(['  No worktrees yet.', '', '  ❯ + Create new worktree  from HEAD']))).toEqual({ rows: [], notice: undefined });
});

test('reads the notice under the hint of the worktree panel', () => {
  expect(worktreePanel(panelScreen([SOURCE_ROW, WORKTREE_ROW], 'Checking feature-x…'))?.notice).toBe('Checking feature-x…');
});

test('tells which worktree layer is on top, and takes a half-drawn panel for the panel', () => {
  const confirmation = [...WELCOME, RULE, ' Delete worktree feature-x?', ' ↑↓ navigate · Enter select · Esc cancel', '', ' /tmp/e2e-tui/worktrees/feature-x', '', '  ❯ Keep it', '    Delete worktree', RULE, ...FOOTER];
  const form = [...WELCOME, ...FORM_TOP, ...FORM_BOTTOM, ...FOOTER];
  expect(worktreeLayer(confirmation)).toBe('confirmation');
  expect(worktreeLayer(form)).toBe('form');
  expect(worktreeLayer(panelScreen([SOURCE_ROW, WORKTREE_ROW]))).toBe('panel');
  expect(worktreeLayer([...WELCOME, ...PANEL_HEAD, '', ...COMPOSER, ...FOOTER])).toBe('panel');
  expect(worktreeLayer([...WELCOME, ...PANEL_HEAD, '', '  ❯ Keep it', '    Delete worktree', RULE, ...FOOTER])).toBe('panel');
  expect(worktreeLayer([...WELCOME, ...COMPOSER, ...FOOTER])).toBeUndefined();
});

test('reads the New worktree form only once it is drawn down to its hint', () => {
  expect(worktreeForm([...WELCOME, ...FORM_TOP, SESSION_FIELD, ...FORM_BOTTOM, ...FOOTER])).toEqual({ sessionField: true });
  expect(worktreeForm([...WELCOME, ...FORM_TOP, ...FORM_BOTTOM, ...FOOTER])).toEqual({ sessionField: false });
  expect(worktreeForm([...WELCOME, ...FORM_TOP, SOURCE_ROW, '', ' /tmp/e2e-tui/workspace', RULE, ...FOOTER])).toBeUndefined();
  expect(worktreeForm([...WELCOME, ...FORM_TOP, SESSION_FIELD, ...COMPOSER, ...FOOTER])).toBeUndefined();
});
