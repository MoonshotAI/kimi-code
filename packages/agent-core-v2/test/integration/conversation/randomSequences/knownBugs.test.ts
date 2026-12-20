import { describe, expect, it } from 'vitest';

import {
  CompactCommand,
  initialState,
  InterruptedPromptCommand,
  McpToolsCommand,
  PermissionCommand,
  PlanModeCommand,
  PromptCommand,
  RestartCommand,
  SELECT_CALL,
  ToolResultCommand,
  UndoCommand,
  UndoResubmitCommand,
  type ReplyPlan,
} from './grammar';
import { KNOWN_BUGS, type KnownBug } from './knownBugs';
import { runSequence, type SequenceConfig } from './runner';

const PLAIN: SequenceConfig = { provider: 'kimi', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: false };
const LOADING: SequenceConfig = { ...PLAIN, toolLoading: true };
const THINKING: SequenceConfig = { ...PLAIN, thinking: true };
const ANSWER: ReplyPlan = { toolSteps: [], thinking: false, answers: [] };
const ONE_CALL: ReplyPlan = { toolSteps: [['text+noNote']], thinking: false, answers: [] };
const SELECT: ReplyPlan = { toolSteps: [[SELECT_CALL]], thinking: false, answers: [] };

describe('undo restores the request before the removed input', () => {
  it('preserves the request on resubmission both before and after a replacement', async () => {
    expect(await runSequence(PLAIN, initialState(PLAIN), [
      new PromptCommand(ANSWER), new UndoResubmitCommand(), new UndoCommand(), new PromptCommand(ANSWER), new UndoResubmitCommand(),
    ])).toEqual([]);
  });

  it('resubmits the prompt before its auto permission reminder', async () => {
    expect(await runSequence(
      PLAIN,
      initialState(PLAIN),
      [new PromptCommand(ANSWER), new PermissionCommand('auto'), new PromptCommand(ANSWER), new UndoResubmitCommand()],
      { knownBugs: 'checked' },
    )).toEqual([]);
  });

  it('replays the transition out of plan mode after undo', async () => {
    const prompt = new PromptCommand(ANSWER);
    expect(await runSequence(PLAIN, initialState(PLAIN), [
      new PlanModeCommand(), prompt, new PlanModeCommand(), prompt, new UndoResubmitCommand(),
    ])).toEqual([]);
  });

  it('replays changes in both directions between manual and auto', async () => {
    const prompt = new PromptCommand(ANSWER);
    expect(await runSequence(PLAIN, initialState(PLAIN), [
      new PermissionCommand('auto'), prompt, new PermissionCommand('manual'), prompt, new UndoResubmitCommand(),
      new PermissionCommand('auto'), prompt, new UndoResubmitCommand(),
    ])).toEqual([]);
  });

  it('uses the surviving plan file only for the latest plan notice', async () => {
    const config: SequenceConfig = { ...LOADING, provider: 'google-genai' };
    expect(await runSequence(config, initialState(config), [
      new PlanModeCommand(), new PromptCommand(ANSWER),
      new PromptCommand({ ...ANSWER, toolSteps: [['exit plan mode', 'text+noNote']] }, 'skill'),
      new UndoResubmitCommand(),
    ])).toEqual([]);
  });

  it.each(['kimi', 'google-genai'] as const)('keeps the resubmitted prompt before a new running task notice on %s', async provider => {
    const config = { ...LOADING, provider };
    expect(await runSequence(config, initialState(config), [
      new ToolResultCommand('read after write', 0), new CompactCommand(false),
      new PromptCommand({ ...ANSWER, toolSteps: [['background', 'exit plan mode']] }),
      new UndoResubmitCommand(),
    ])).toEqual([]);
  });

  it('drops the reminder for a withdrawn steer before another prompt', async () => {
    expect(await runSequence(
      PLAIN,
      initialState(PLAIN),
      [
        new PlanModeCommand(),
        new InterruptedPromptCommand(ANSWER, { interruption: 'steer', step: 0, partial: false }),
        new UndoCommand(),
        new PromptCommand(ANSWER),
      ],
      { knownBugs: 'checked' },
    )).toEqual([]);
  });

  it('drops the reminder even when the sequence ends with undo', async () => {
    expect(await runSequence(
      PLAIN,
      initialState(PLAIN),
      [new PlanModeCommand(), new InterruptedPromptCommand(ANSWER, { interruption: 'steer', step: 0, partial: false }), new UndoCommand()],
      { knownBugs: 'checked' },
    )).toEqual([]);
  });

  it('resubmits the prompt before any schemas its tool call loaded', async () => {
    expect(await runSequence(LOADING, initialState(LOADING), [new PromptCommand(ANSWER), new PromptCommand(SELECT), new UndoResubmitCommand()], {
      knownBugs: 'checked',
    })).toEqual([]);
  });
});

interface Sentinel {
  readonly symptom: string;
  readonly shows: RegExp;
  readonly run: () => Promise<readonly string[]>;
}

const SENTINELS: Readonly<Record<string, readonly Sentinel[]>> = {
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
