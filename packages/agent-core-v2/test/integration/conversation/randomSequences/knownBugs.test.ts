import { describe, expect, it } from 'vitest';

import {
  initialState,
  InterruptedPromptCommand,
  McpToolsCommand,
  PermissionCommand,
  PlanModeCommand,
  PromptCommand,
  RestartCommand,
  SELECT_CALL,
  TIMED_CRASH_CALL,
  UndoCommand,
  UndoResubmitCommand,
  type ReplyPlan,
} from './grammar';
import { KNOWN_BUGS, type KnownBug } from './knownBugs';
import { runSequence, WALL_TIME_ON_RESUMED_ERROR, type SequenceConfig } from './runner';

const PLAIN: SequenceConfig = { provider: 'kimi', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: false };
const LOADING: SequenceConfig = { ...PLAIN, toolLoading: true };
const THINKING: SequenceConfig = { ...PLAIN, thinking: true };
const GOOGLE: SequenceConfig = { ...PLAIN, provider: 'google-genai' };
const ANSWER: ReplyPlan = { toolSteps: [], thinking: false, answers: [] };
const ONE_CALL: ReplyPlan = { toolSteps: [['text+noNote']], thinking: false, answers: [] };
const SELECT: ReplyPlan = { toolSteps: [[SELECT_CALL]], thinking: false, answers: [] };
const TIMED_CRASH: ReplyPlan = { toolSteps: [[TIMED_CRASH_CALL]], thinking: false, answers: [] };

interface Sentinel {
  readonly symptom: string;
  readonly shows: RegExp;
  readonly run: () => Promise<readonly string[]>;
}

const SENTINELS: Readonly<Record<string, readonly Sentinel[]>> = {
  '084': [
    {
      symptom: 'the prompt sent again lands after the reminders its turn injected',
      shows: /does the undone turn again, but differs from that turn's first request/,
      run: () =>
        runSequence(
          PLAIN,
          initialState(PLAIN),
          [new PromptCommand(ANSWER), new PermissionCommand('auto'), new PromptCommand(ANSWER), new UndoResubmitCommand()],
          { knownBugs: 'checked' },
        ),
    },
    {
      symptom: 'a reminder kept by undo repeats the reminder before it',
      shows: /duplicates the previous user message/,
      run: () =>
        runSequence(
          PLAIN,
          initialState(PLAIN),
          [
            new PlanModeCommand(),
            new InterruptedPromptCommand(ANSWER, { interruption: 'steer', step: 0, partial: false }),
            new UndoCommand(),
            new PromptCommand(ANSWER),
          ],
          { knownBugs: 'checked' },
        ),
    },
    {
      symptom: 'a reminder kept by an undo that ends the sequence repeats the reminder before it',
      shows: /duplicates the previous user message/,
      run: () =>
        runSequence(
          PLAIN,
          initialState(PLAIN),
          [new PlanModeCommand(), new InterruptedPromptCommand(ANSWER, { interruption: 'steer', step: 0, partial: false }), new UndoCommand()],
          { knownBugs: 'checked' },
        ),
    },
    {
      symptom: 'the prompt sent again lands after the tool definition its turn loaded',
      shows: /differs from that turn's first request #\d+: messages\[\d+\] user became messages\[\d+\] system/,
      run: () =>
        runSequence(LOADING, initialState(LOADING), [new PromptCommand(ANSWER), new PromptCommand(SELECT), new UndoResubmitCommand()], {
          knownBugs: 'checked',
        }),
    },
  ],
  '091': [
    {
      symptom: 'the agent resumed after undoing the turn that settled the tool list sends other tools',
      shows: /resumed from the wire breaks the prompt cache that the live agent keeps: tools\[/,
      run: () =>
        runSequence(
          THINKING,
          initialState(THINKING),
          [new McpToolsCommand('add'), new PromptCommand(ANSWER), new UndoCommand(), new RestartCommand()],
          { knownBugs: 'checked' },
        ),
    },
  ],
  '094': [
    {
      symptom: 'a steer after the tool results of the held request goes in front of them',
      shows: /contents\[\d+\] user parts\[0\] changed from \{"functionResponse".* to \{"text":"\[turn 1\] Also look at the error shapes\."\}/,
      run: () =>
        runSequence(GOOGLE, initialState(GOOGLE), [new InterruptedPromptCommand(ONE_CALL, { interruption: 'steer', step: 1, partial: false })], {
          knownBugs: 'checked',
        }),
    },
    {
      symptom: 'the next prompt after a stop goes in front of the tool results the stopped request ended with',
      shows: /contents\[\d+\] user parts\[0\] changed from \{"functionResponse".* to \{"text":"<system-reminder>/,
      run: () =>
        runSequence(
          GOOGLE,
          initialState(GOOGLE),
          [new InterruptedPromptCommand(ONE_CALL, { interruption: 'stop', step: 1, partial: false }), new PromptCommand(ANSWER)],
          { knownBugs: 'checked' },
        ),
    },
  ],
  '097': [
    {
      symptom: 'a steer at the retry of a reply that streamed tool calls lets the retry run its tool calls',
      shows: /the steer did not interrupt request #\d+, the retry of a reply that streamed tool calls/,
      run: () =>
        runSequence(
          PLAIN,
          initialState(PLAIN),
          [new InterruptedPromptCommand({ ...ONE_CALL, retry: { step: 0, cause: 'stream error' } }, { interruption: 'steer', step: 1, partial: false })],
          { knownBugs: 'checked' },
        ),
    },
  ],
  '100': [
    {
      symptom: 'the result of a timed tool that threw gains a wall time line in the agent resumed from the wire',
      shows: WALL_TIME_ON_RESUMED_ERROR,
      run: () => runSequence(PLAIN, initialState(PLAIN), [new PromptCommand(TIMED_CRASH)], { knownBugs: 'checked' }),
    },
  ],
};

const CASES = KNOWN_BUGS.flatMap((bug): [string, string, KnownBug, Sentinel | undefined][] => {
  const sentinels = SENTINELS[bug.issue] ?? [];
  if (sentinels.length === 0) return [[bug.issue, 'no sentinel', bug, undefined]];
  return sentinels.map((sentinel) => [bug.issue, sentinel.symptom, bug, sentinel]);
});

describe('known bugs the random sequences exclude', () => {
  it.each(CASES)('issue %s still shows up: %s', async (issue, symptom, bug, sentinel) => {
    expect(sentinel, `issue ${issue} (${bug.title}) has no sentinel sequence`).toBeDefined();
    const problems = await sentinel!.run();
    expect(
      problems.some((problem) => sentinel!.shows.test(problem)),
      `issue ${issue} (${bug.title}) no longer shows up as: ${symptom}. Remove the exclusion this sentinel covers. The sentinel reported: ${JSON.stringify(problems)}`,
    ).toBe(true);
  });
});
