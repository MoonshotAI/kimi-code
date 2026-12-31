import { say } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { reopenedProblem, saidIn } from '../support/shown-turns';
import { expandedGroup, screenOf, shownEntries, toolGroupsFolded } from './tui';

test('an interrupted tool preview in scrollback is not a completed call to restore', () => {
  const entries = (rows: string[]) => shownEntries(screenOf(rows, rows), () => false);
  const done = [' ❯ Fix it.', ' ● Used Read (a.txt)'];
  const preview = [...done, ' ● Using Edit (b.txt)', '   Preparing changes for b.txt...'];
  expect(entries([...preview, ' Interrupted by user'])).toEqual(entries(done));
  expect(entries([...done, ' Interrupted by user'])).toEqual([{ from: 'user', text: 'Fix it.' }, { from: 'tools', text: 'Used Read (a.txt)' }]);
  expect(entries(preview).at(-1)).toEqual({ from: 'tools', text: 'Using Edit (b.txt)' });
});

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

test('keeps a new reply with its own marker and leaves out the terminal status line', () => {
  const rows = [' ❯ Check it.', ' ● Checked.', '   Plan mode: ON', ' ● An unexpected answer.'];
  expect(shownEntries(screenOf(rows, rows), (line) => line === 'Checked.')).toEqual([
    { from: 'user', text: 'Check it.' }, { from: 'model', text: 'Checked.' }, { from: 'model', text: 'An unexpected answer.' },
  ]);
});

test('keeps an unexpected continuation in the same reply block without taking in a status notice', () => {
  const rows = [' ❯ Ready?', ' ● Yes.', '   Leave through the side door.', '   Resumed session (session_123).'];
  const entries = shownEntries(screenOf(rows, rows), saidIn(['Ready?', 'Yes.']));
  expect(entries).toEqual([{ from: 'user', text: 'Ready?' }, { from: 'model', text: 'Yes.\nLeave through the side door.' }]);
});

test('the mode marker and its notice are not a reply, but a reply can have the same words', () => {
  const rows = [' ❯ Ready?', ' ● Yes.', '', ' ● Swarm activated', '   High usage: extra context.'];
  expect(shownEntries(screenOf(rows, rows), saidIn(['Ready?', 'Yes.']))).toEqual([{ from: 'user', text: 'Ready?' }, { from: 'model', text: 'Yes.' }]);
  const answer = [' ❯ What did it say?', ' ● Swarm activated'];
  expect(shownEntries(screenOf(answer, answer), saidIn(['Swarm activated'])).at(-1)).toEqual({ from: 'model', text: 'Swarm activated' });
});

test('the terminal’s goal detail marker and elapsed time do not extend a reply', () => {
  const rows = [' ● Reported goal blocked', '   ◦ Goal blocked', ' ● ✓ Goal complete.', '   Worked 4 turns over 2s, using 122 tokens.'];
  expect(shownEntries(screenOf(rows, rows), () => false).map((entry) => entry.text)).toEqual(['Reported goal blocked', '✓ Goal complete.']);
});

test('a stopped prompt can disappear only before it reached the model, and cannot be added on replay', () => {
  const rows = [' ❯ Cancel this.', '   Interrupted by user', ' ❯ Instead.', ' ● Okay.'];
  const before = shownEntries(screenOf(rows, rows), saidIn(['Instead.', 'Okay.']), [], true);
  expect(before).toEqual([{ from: 'user', text: 'Instead.' }, { from: 'model', text: 'Okay.' }]);
  expect(shownEntries(screenOf(rows, rows), saidIn(['Cancel this.', 'Instead.', 'Okay.']), [], true)[0]?.text).toBe('Cancel this.');
  expect(shownEntries(screenOf(rows, rows), () => false)[0]?.text).toBe('Cancel this.');
});

test('an answer folded into a one-message step must return with its own text', () => {
  const rows = [' ❯ Draft it.', ' … 1 messages', ' ● Goal paused by the user.'];
  const before = shownEntries(screenOf(rows, rows), saidIn(['Draft it.', 'Drafted.']), [{ userTextsSinceReply: ['Draft it.'], step: say('Drafted.') }]);
  const compare = (...reply: string[]) => {
    const restored = [' ❯ Draft it.', ...reply, ' ● Goal paused'];
    return reopenedProblem({ entries: before, whole: true }, { entries: shownEntries(screenOf(restored, restored), () => false), whole: true });
  };
  expect(compare(' ● Drafted.')).toBeUndefined();
  expect(compare()).toContain('Drafted.');
  expect(compare(' ● Another answer.')).toContain('Drafted.');
  expect(compare(' ● Drafted.', ' ● Drafted.')).toBeDefined();
});

test('a clipped command still has to match the visible prefix, and a read still counts its files', () => {
  const snapshot = (...rows: string[]) => ({ entries: shownEntries(screenOf(rows, rows), () => false), whole: true });
  const before = snapshot(' ● Read 2 files · 17 lines', ' ● Ran a command · $ bash watch.sh');
  const compare = (...rows: string[]) => reopenedProblem(before, snapshot(...rows));
  expect(compare(' ● Read 2 files · 2 lines', ' ● Ran a command · $ bash wat… · 7 more lines')).toBeUndefined();
  expect(compare(' ● Read 1 file · 2 lines', ' ● Ran a command · $ bash watch.sh')).toBeDefined();
  expect(compare(' ● Read 2 files · 17 lines', ' ● Ran a command · $ bash oth… · 7 more lines')).toBeDefined();
  expect(compare(' ● Read 2 files · 17 lines')).toBeDefined();
});
