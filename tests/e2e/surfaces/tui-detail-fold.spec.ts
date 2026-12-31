import { say } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { reopenedProblem, saidIn } from '../support/shown-turns';
import { expandedGroup, joinedTranscript, screenOf, shownEntries, toolGroupsFolded, withForegrounds } from './tui';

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

test('keeps known styled text and unexpected continuations next to a terminal notice', () => {
  const rows = [' ● Ready.', '   Extra text.', '   npm test', '   npm run build', '   A status with the same indent.'];
  const foregrounds = [undefined, 'default', 'code', 'code', 'status'];
  const screen = { ...screenOf(rows, rows), foregrounds };
  expect(shownEntries(screen, saidIn(['Ready.', 'npm test']))).toEqual([{ from: 'model', text: 'Ready.\nExtra text.\nnpm test\nnpm run build' }]);
  expect(shownEntries(screen, saidIn(['Ready.', 'npm test', 'A status with the same indent.']))[0]?.text).toContain('A status with the same indent.');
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
  const before = shownEntries(screenOf(rows, rows), saidIn(['Instead.', 'Okay.']), [], [true]);
  expect(before).toEqual([{ from: 'user', text: 'Instead.' }, { from: 'model', text: 'Okay.' }]);
  expect(shownEntries(screenOf(rows, rows), saidIn(['Cancel this.', 'Instead.', 'Okay.']), [], [false])[0]?.text).toBe('Cancel this.');
  expect(shownEntries(screenOf(rows, rows), () => false)[0]?.text).toBe('Cancel this.');
});

test('a repeated prompt belongs to its own attempt when the user stops it', () => {
  const rows = [' ❯ Again?', ' ● First answer.', ' ❯ Again?', '   Interrupted by user'];
  const said = saidIn(['Again?', 'First answer.']);
  const captured = (stops: boolean[]) => shownEntries(screenOf(rows, rows), said, [], stops);
  const first = [{ from: 'user', text: 'Again?' }, { from: 'model', text: 'First answer.' }];
  expect(captured([true])).toEqual(first);
  expect(captured([false])).toEqual([...first, first[0]]);
  expect(captured([true, false])).toEqual(captured([false]));
  expect(captured([])).toEqual(captured([false]));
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

test('keeps a new reply line in scrollback even when an identical status is on screen', async () => {
  for (const height of [8, 24]) {
    const later = Array.from({ length: 6 }, (_, i) => [` ❯ Question ${i}`, ` ● Answer ${i}`]).flat();
    const rows = [' ❯ Draft?', ' ● Ready.', '   Already live.', ...later, '   Already live.'];
    const frame = screenOf(rows, rows.slice(-height));
    const colored = withForegrounds(frame, (_, y) => ({ fgMode: y === rows.length - 1 ? 1 : 0, fg: 0 }));
    const entries = shownEntries(colored, saidIn(['Draft?', 'Ready.', ...later]));
    expect(entries[1]?.text).toBe('Ready.\nAlready live.');
    expect(entries.at(-1)?.text).toBe('Answer 5');
  }
});

test('joining overlapping pages keeps each line paired with its own foreground', () => {
  const top = ['', ' ❯ Earlier?', ' ● Ready.', '   More.', ' ❯ Later?', '↓ Jump to bottom'];
  const bottom = ['', ' ❯ Later?', ' ● Ready.', '   More.'];
  const joined = joinedTranscript([
    { ...screenOf(top, top), foregrounds: [undefined, undefined, undefined, 'default', undefined] },
    { ...screenOf(bottom, bottom), foregrounds: [undefined, undefined, undefined, 'status'] },
  ]);
  const entries = shownEntries({ ...screenOf(joined.transcript, bottom), ...joined }, saidIn(['Earlier?', 'Later?', 'Ready.']));
  expect(entries.map(({ text }) => text)).toEqual(['Earlier?', 'Ready.\nMore.', 'Later?', 'Ready.']);
});

test('keeps parentheses and separators inside an Agent description', () => {
  const shown = (line: string) => ({ entries: shownEntries(screenOf([line], [line]), () => false), whole: true });
  const live = shown(' ● Coder Agent Completed (Review (API · v2) (0)) · k3.1-pro · high · 0 tools · 0s · 10k tok');
  expect(reopenedProblem(live, shown(' ● Used Agent (Review (API · v2) (0))'))).toBeUndefined();
  expect(reopenedProblem(live, shown(' ● Used Agent (Review (CLI · v2) (0))'))).toBeDefined();
  expect(reopenedProblem(live, shown(' ● Used Agent (Review (API · v2) (1))'))).toBeDefined();
});

test('only shortens the terminal placeholder on a prompt that included an image', () => {
  const question = 'Describe it.';
  const placeholder = '[image #1 (16×12)]';
  const view = { system: '', stream: true, tools: [], messages: [
    { role: 'user' as const, text: question, calls: [], parts: [{ type: 'text' as const, text: question }, { type: 'image' as const, url: 'test' }] },
  ] };
  const shown = (line: string, attached = false) => ({
    entries: shownEntries(screenOf([line], [line]), () => false, attached ? [{ userTextsSinceReply: [question], step: say('Done.'), view }] : []),
    whole: true,
  });
  const pasted = shown(` ❯ ${question} ${placeholder}`, true);
  expect(reopenedProblem(pasted, shown(` ❯ ${question} [image]`, true))).toBeUndefined();
  expect(reopenedProblem(pasted, shown(` ❯ ${question}`, true))).toBeDefined();
  expect(reopenedProblem(shown(` ❯ ${question} ${placeholder}`), shown(` ❯ ${question} [image]`))).toBeDefined();
  expect(reopenedProblem(shown(` ● ${question} ${placeholder}`, true), shown(` ● ${question} [image]`, true))).toBeDefined();
  for (const mark of ['❯', '●']) {
    expect(reopenedProblem(shown(` ${mark} Show [image unavailable] instead.`), shown(` ${mark} Show instead.`))).toBeDefined();
    expect(reopenedProblem(shown(` ${mark} Other ${placeholder}`, true), shown(` ${mark} Other [image]`, true))).toBeDefined();
  }
});

test('digits in standalone cards identify calls and never count them', () => {
  const shown = (rows: string[]) => ({ entries: shownEntries(screenOf(rows, rows), () => false), whole: true });
  const live = shown([' ● Coder Agent Completed (Review 0) · k3.1-pro · high · 0 tools · 0s · 10k tok', ' ● Coder Agent Completed (Review 1) · k3.1-pro · high · 0 tools · 0s · 10k tok']);
  const zero = ' ● Used Agent (Review 0)';
  const one = ' ● Used Agent (Review 1)';
  expect(reopenedProblem(live, shown([zero, one]))).toBeUndefined();
  for (const replay of [[one], [zero], [zero, zero, one], [one, one]]) expect(reopenedProblem(live, shown(replay))).toBeDefined();
});

test('compares the finished members within a parallel group without reordering the conversation', () => {
  const shown = (rows: string[]) => ({ entries: shownEntries(screenOf(rows, rows), () => false), whole: true });
  const answer = ' ● Reviews ready.';
  const live = shown([' ● 2 coder agents finished · 20k tok · 0s', '   ├─ coder · Review 1 · k3.1-pro · high · 0 tools · 0s · 10k tok · ✓ Completed', '   └─ coder · Review 0 · k3.1-pro · high · 0 tools · 0s · 10k tok · ✓ Completed', answer]);
  const title = ' ● 2 agents finished';
  const first = '   ├─ agent · Review 0 · 0 tools · ✓ Completed';
  const last = '   └─ agent · Review 1 · 0 tools · ✓ Completed';
  expect(reopenedProblem(live, shown([title, first, last, answer]))).toBeUndefined();
  expect(reopenedProblem(live, shown([title, last, answer]))).toBeDefined();
  expect(reopenedProblem(live, shown([title, first, last.replace('Review 1', 'Review 0'), answer]))).toBeDefined();
  expect(reopenedProblem(live, shown([title, first, last.replace('✓ Completed', '✗ Failed'), answer]))).toBeDefined();
  expect(reopenedProblem(live, shown([answer, title, first, last]))).toBeDefined();
  const twins = shown([title, first, last.replace('Review 1', 'Review 0')]);
  expect(reopenedProblem(twins, shown([' ● 1 agents finished', last.replace('Review 1', 'Review 0')]))).toBeDefined();
});
