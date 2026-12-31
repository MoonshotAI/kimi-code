import { expect, test } from '@playwright/test';

import { reopenedProblem, saidIn, toolsUsed, type ShownEntry } from './shown-turns';

const user = (text: string): ShownEntry => ({ from: 'user', text });
const model = (text: string): ShownEntry => ({ from: 'model', text });
const tools = (text: string): ShownEntry => ({ from: 'tools', text });

const CONVERSATION = [user('Run the check.'), tools('Ran 1 command'), model('The check passed.'), user('Thank you.'), model('Glad to help.')];

function problem(before: readonly ShownEntry[], after: readonly ShownEntry[], whole = { before: true, after: true }): string | undefined {
  return reopenedProblem({ entries: before, whole: whole.before }, { entries: after, whole: whole.after });
}

test('accepts a conversation that comes back as it was, wrapped differently or not', () => {
  expect(problem(CONVERSATION, CONVERSATION)).toBeUndefined();
  expect(problem([model('The check\npassed.')], [model('The check passed.')])).toBeUndefined();
  expect(problem([], [])).toBeUndefined();
});

test('reports a message that is gone, repeated, changed or in another place', () => {
  expect(problem(CONVERSATION, CONVERSATION.slice(0, -1))).toContain('the user saw the reply "Glad to help." before closing');
  expect(problem(CONVERSATION, [...CONVERSATION, model('Glad to help.')])).toContain('the user saw the prompt "Thank you." before closing');
  expect(problem(CONVERSATION, CONVERSATION.slice(3))).toContain('the user saw the reply "The check passed." before closing, and now nothing');
  expect(problem(CONVERSATION, [])).toContain('and now nothing is in its place');
  expect(problem(CONVERSATION, [user('Hello.'), ...CONVERSATION])).toContain('the prompt "Hello." was not there before');
  expect(problem([model('It has 12 files.')], [model('It has 21 files.')])).toContain('and now the reply "It has 21 files." is in its place');
  expect(problem([user('One.'), user('Two.')], [user('Two.'), user('One.')])).toContain('the user saw the prompt "Two." before closing');
});

test('reports tools that are gone or ended differently, however the summaries group them', () => {
  expect(problem(CONVERSATION, CONVERSATION.filter(({ from }) => from !== 'tools'))).toContain('the user saw the tools "ran command: 1" before closing');
  expect(problem([tools('Ran 1 command · 1 interrupted')], [tools('Ran 1 command · 1 failed')])).toContain('interrupted: 1');
  expect(problem([tools('Edited 2 files +2 -1'), tools('Read 1 file, ran 1 command · 1 failed')], [tools('Ran 1 command, edited 2 files +2 -1 · 1 failed'), tools('Read 1 file')])).toBeUndefined();
  expect(problem([tools('Ran 2 commands')], [tools('Ran 1 command')])).toContain('now the tools "ran command: 1" is in its place');
});

test('keeps each action and outcome when a restart splits a mixed summary differently', () => {
  const edits = tools('Edited 2 files +2 -1');
  const combined = 'Ran 1 command, edited 2 files +2 -1 · 1 interrupted';
  const before = [edits, tools('Read 1 file, searched 2 patterns, updated todos, ran 1 command · 3 failed · 1 interrupted')];
  const after = [combined, 'Read 1 file, searched 2 patterns, updated todos · 3 failed'];
  expect(problem(before, after.map(tools))).toBeUndefined();
  const leading = [edits, tools('Updated todos, ran 1 command · 1 interrupted')];
  expect(problem(leading, [tools(combined), tools('Updated todos')])).toBeUndefined();
  expect(problem(leading, [tools(combined)])).toBeDefined();
  for (const [was, now] of [['2 patterns', '1 pattern'], [', updated todos', ''], ['updated todos', 'updated notes'], ['updated todos', 'updated todos, updated todos'], ['3 failed', '2 failed'], ['1 interrupted', '1 failed']] as const) {
    expect(problem(before, after.map(line => tools(line.replace(was, now)))), was).toBeDefined();
  }
});

test('only the fixed todo action changes capitalization at the start of a summary', () => {
  const combined = [tools('Read 1 file, searched 2 patterns, updated todos, ran 1 command')];
  expect(problem(combined, [tools('Read 1 file, searched 2 patterns'), tools('Updated todos, ran 1 command')])).toBeUndefined();
  expect(problem(combined, [tools('Read 1 file, searched 2 patterns'), tools('Updated todos'), tools('Ran 1 command')])).toBeUndefined();
  expect(problem([tools('Read 1 file, custom label')], [tools('Read 1 file, Custom label')])).toBeDefined();
  expect(problem([tools('Agent (Review 0)')], [tools('Agent (review 0)')])).toBeDefined();
});

test('keeps added and removed lines when the same edits move between summaries', () => {
  const before = [tools('Updated todos, edited 2 files +2 -1'), tools('Ran 1 command · 1 interrupted')];
  const reopened = (diff: string) => [tools(`Updated todos, ran 1 command, edited 2 files ${diff} · 1 interrupted`)];
  expect(problem(before, reopened('+2 -1'))).toBeUndefined();
  expect(problem(before, reopened('+1 -1'))).toBeDefined();
  expect(problem(before, reopened('+2'))).toBeDefined();
  expect(problem(before, reopened('+3 -2'))).toBeDefined();
  expect(problem(before, [tools('Updated todos, edited 1 file +1'), tools('Ran 1 command, edited 1 file +1 -1 · 1 interrupted')])).toBeUndefined();
});

test('keeps failures with their kind of tool and summaries between the same messages', () => {
  const before = [tools('Read 2 files · Ran 1 command (1 failed)')];
  expect(problem(before, [tools('Ran 1 command (1 failed) · Read 2 files')])).toBeUndefined();
  expect(problem(before, [tools('Ran 1 command · Read 2 files (1 failed)')])).toBeDefined();
  expect(problem(before, [tools('Ran 1 command · Read 2 files')])).toBeDefined();
  for (const between of [model('Read both.'), user('Continue.')]) {
    const read = tools('Read 2 files');
    const ran = tools('Ran 1 command (1 failed)');
    expect(problem([read, between, ran], [ran, between, read])).toBeDefined();
  }
});

test('still requires calls in a summary that includes an interruption', () => {
  const mixed = [user('Check both.'), tools('Ran 2 commands · 1 interrupted')];
  expect(problem(mixed, mixed.slice(0, 1))).toContain('ran command: 2');
  expect(problem(mixed, [user('Check both.'), tools('Ran 1 command · 1 interrupted')])).toContain('ran command: 2');
});

test('allows an interrupted edit preview to disappear without dropping completed work', () => {
  const stopped = [user('Edit both.'), tools('Read 1 file'), tools('Edit b.txt · interrupted')];
  expect(problem(stopped, stopped)).toBeUndefined();
  expect(problem(stopped, stopped.slice(0, 2))).toBeUndefined();
  expect(problem([...stopped.slice(0, 1), ...stopped.slice(2)], stopped.slice(0, 1))).toBeUndefined();
  expect(problem(stopped, stopped.slice(0, 1))).toContain('and now the prompt "Edit both." is in its place');
});

test('has nothing to compare when the user saw no conversation before closing', () => {
  expect(problem([], CONVERSATION)).toBeUndefined();
});

test('compares only the latest turns when the surface shows no more of them', () => {
  expect(problem(CONVERSATION, CONVERSATION.slice(2), { before: true, after: false })).toBeUndefined();
  expect(problem(CONVERSATION.slice(2), CONVERSATION, { before: false, after: true })).toBeUndefined();
  expect(problem(CONVERSATION, [], { before: true, after: false })).toBeDefined();
  expect(problem(CONVERSATION, CONVERSATION.slice(2, -1), { before: true, after: false })).toBeDefined();
});

test('tells words of the conversation from a notice, whatever the marks and the line breaks around them', () => {
  const said = saidIn(['Read notes.txt.', '**Done.** The notes say:\n- launch on friday']);
  expect(['Read notes.txt.', 'Done. The notes', 'say:', '• launch on friday'].every(said)).toBe(true);
  expect(['Kimi Code now starts in fullscreen by default.', 'launch on monday'].some(said)).toBe(false);
});

test('keeps what a summary says about tools, and leaves out the thinking and the time', () => {
  expect(['Thought for 1s, ran 2 commands · 1 failed', 'Thought, ran 2 commands · 1 failed', 'Ran 2 commands · 1 failed · 12s'].map(toolsUsed)).toEqual(Array.from({ length: 3 }, () => 'Ran 2 commands · 1 failed'));
  expect(['Thought', 'Thought for 3m', 'Thinking'].map(toolsUsed)).toEqual(['', '', '']);
});

test('does not split a standalone description into numeric summary clauses', () => {
  const card = tools('Agent (Review 0, read 2 files)');
  expect(problem([card], [card, card])).toBeDefined();
  expect(problem([card], [tools('Agent (Review 1, read 1 file)')])).toBeDefined();
  expect(problem([tools('Used Edit (part0.txt)'), tools('Used Edit (part1.txt)')], [tools('Used Edit (part1.txt)')])).toBeDefined();
  expect(problem([tools('Ran 2 commands')], [tools('Ran 1 command'), tools('Ran 1 command')])).toBeUndefined();
});
