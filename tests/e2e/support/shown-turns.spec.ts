import { expect, test } from '@playwright/test';

import { reopenedProblem, saidIn, toolsUsed, withoutBrokenReplies, type ShownEntry } from './shown-turns';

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

test('accepts that a call the user stopped is gone, because the product does not save one the model had not finished writing', () => {
  const stopped = [user('Edit both.'), tools('Read 1 file'), tools('Edit b.txt · interrupted')];
  expect(problem(stopped, stopped)).toBeUndefined();
  expect(problem(stopped, stopped.slice(0, 2))).toBeUndefined();
  expect(problem([...stopped.slice(0, 1), ...stopped.slice(2)], stopped.slice(0, 1))).toBeUndefined();
  expect(problem(stopped, stopped.slice(0, 1))).toContain('and now the prompt "Edit both." is in its place');
});

test('has nothing to compare when the user saw no conversation before closing', () => {
  expect(problem([], CONVERSATION)).toBeUndefined();
});

test('leaves out what a reply had said when it broke off', () => {
  const shown = { entries: [user('Leave at?'), model('LeavingLeavingAt nine.'), model('Leaving')], whole: true };
  expect(withoutBrokenReplies(shown, ['Leaving'])).toEqual({ entries: [user('Leave at?'), model('At nine.')], whole: true });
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
