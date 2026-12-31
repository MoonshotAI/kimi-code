import { bash, exitPlanMode, say, updateGoal, write, writePlan } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import type { ApprovalResponse, Session } from '#/index';

import { harnessFixtures, MODEL_CONFIG, nextEvent, runTurn, type HarnessFixtures } from './harness-fixtures';

const test = base.extend<HarnessFixtures & { reopen: (session: Session) => Promise<Session> }>({
  ...harnessFixtures(),
  // A new harness opens the session, so everything it shows comes from what was saved.
  reopen: async ({ openHarness, harness, testHome }, use) => {
    await use(async ({ id }) => {
      await harness.close();
      const next = openHarness({ homeDir: testHome.dataDir });
      await next.setConfig({ ...MODEL_CONFIG, promptPrediction: { enabled: false } });
      return next.resumeSession({ id });
    });
  },
});

/** What a reopened session gives its host to draw, one line for each thing the user sees. */
function shownBy(session: Session): string[] {
  const tools = new Map<string, string>();
  return session.getResumeState()!.agents['main']!.replay.flatMap((record): string[] => {
    switch (record.type) {
      case 'message': {
        const { message } = record;
        if (message.origin?.kind === 'injection') return [];
        if (message.role === 'tool') return [`${tools.get(message.toolCallId!)} ${message.isError === true ? 'failed' : 'done'}`];
        const text = message.content.map((part) => (part.type === 'text' ? part.text : `[${part.type}]`)).join('').trim();
        const said = text === '' ? [] : [`${message.role}: ${text}`];
        return [...said, ...message.toolCalls.map(({ id, name }) => {
          tools.set(id, name);
          const display = message.toolCallDisplays?.[id];
          if (display?.kind === 'command') return `${name} runs ${display.command}`;
          if (display?.kind === 'plan_review') return `${name} shows ${display.plan.trim()}`;
          return display === undefined ? `${name} without a preview` : `${name} starts`;
        })];
      }
      case 'approval_result': {
        const { action, result, toolName } = record.record;
        // The answer to a plan has its own look, every other answer names what was asked.
        const asked = toolName === 'ExitPlanMode' ? toolName : action;
        const scope = result.scope === undefined ? '' : ` for the ${result.scope}`;
        const feedback = result.feedback === undefined ? '' : ` because: ${result.feedback}`;
        return [`${asked} ${result.decision}${scope}${feedback}`];
      }
      case 'permission_updated':
        return [`permission ${record.mode}`];
      case 'plan_updated':
        return [`plan mode ${record.enabled ? 'on' : 'off'}`];
      case 'goal_updated': {
        const { change, snapshot } = record;
        if (change.kind === 'completion') return [`goal complete after ${snapshot.turnsUsed} turns: ${snapshot.objective}`];
        return [`goal ${change.kind}: ${snapshot.objective}`];
      }
      case 'compaction': {
        const { instruction, result } = record;
        if (result === undefined || result === 'cancelled') return [`compaction ${result ?? 'running'}`];
        const sizes = result.tokensBefore > 0 && result.tokensAfter! > 0 ? 'with sizes' : 'without sizes';
        return [`compaction (${instruction}) ${sizes}: ${result.summary}`];
      }
      case 'turn_ended':
        return [`turn ${record.reason}`];
      case 'config_updated':
      default:
        return [];
    }
  });
}

test('shows which tools the user allowed or refused, next to the calls they were about', async ({ harness, model, reopen, testHome }) => {
  model.script(bash('echo hi > a.txt'), say('Made it.'), write({ path: 'b.txt', content: 'x' }), say('Left it.'));
  const session = await harness.createSession({ workDir: testHome.workspace, permission: 'manual' });
  const answers: ApprovalResponse[] = [{ decision: 'approved', scope: 'session' }, { decision: 'rejected', feedback: 'Not now.' }];
  session.setApprovalHandler(() => answers.shift()!);
  await runTurn(session, 'make a file');
  await runTurn(session, 'make another');
  await session.setPermission('yolo');

  expect(shownBy(await reopen(session))).toEqual([
    'permission manual',
    'user: make a file',
    'assistant: [think]',
    'Bash runs echo hi > a.txt',
    'Running: echo hi > a.txt approved for the session',
    'Bash done',
    'assistant: [think]Made it.',
    'turn completed',
    'user: make another',
    'assistant: [think]',
    'Write starts',
    'Writing b.txt rejected because: Not now.',
    'Write failed',
    'assistant: [think]Left it.',
    'turn completed',
    'permission yolo',
  ]);
});

test('shows when plan mode was on, whether a plan or the user ended it', async ({ harness, model, reopen, testHome }) => {
  model.script(writePlan('# Plan\n'), exitPlanMode(), say('Planned.'), say('Looked around.'));
  const session = await harness.createSession({ workDir: testHome.workspace, permission: 'manual' });
  session.setApprovalHandler(() => ({ decision: 'approved' }));
  await session.setPlanMode(true);
  await runTurn(session, 'plan it');
  await session.setPlanMode(true);
  await runTurn(session, 'plan more');
  await session.setPlanMode(false);

  expect(shownBy(await reopen(session))).toEqual([
    'permission manual',
    'plan mode on',
    'user: plan it',
    'assistant: [think]',
    'Write starts',
    'Write done',
    'assistant: [think]',
    'ExitPlanMode shows # Plan',
    'ExitPlanMode approved',
    'plan mode off',
    'ExitPlanMode done',
    'assistant: [think]Planned.',
    'turn completed',
    'plan mode on',
    'user: plan more',
    'assistant: [think]Looked around.',
    'turn completed',
    'plan mode off',
  ]);
});

test('shows the goal the user set and that it was completed', async ({ harness, model, reopen, testHome }) => {
  model.script(say('Started.'), updateGoal('complete'), say('All done.'));
  const session = await harness.createSession({ workDir: testHome.workspace, permission: 'yolo' });
  await session.createGoal({ objective: 'Ship it' });
  // One turn starts on the goal; the continuation completes it and says so in the same turn.
  let turns = 0;
  const finished = new Promise<void>((resolve) => {
    session.onEvent((event) => {
      if (event.type === 'turn.ended' && ++turns === 2) resolve();
    });
  });
  await session.prompt('Ship it');
  await finished;

  expect(shownBy(await reopen(session)).filter((line) => line.startsWith('goal'))).toEqual([
    'goal created: Ship it',
    'goal complete after 2 turns: Ship it',
  ]);
});

test('shows where the conversation was compacted, with the summary', async ({ harness, model, reopen, testHome }) => {
  model.script(say('First answer.'), say('Second answer.'));
  model.lane('compaction').script(say('The summary.'));
  const session = await harness.createSession({ workDir: testHome.workspace, permission: 'yolo' });
  await runTurn(session, 'first question');
  const completed = nextEvent(session, 'compaction.completed');
  await session.compact({ instruction: 'keep the names' });
  await completed;
  await runTurn(session, 'second question');

  expect(shownBy(await reopen(session))).toEqual([
    'permission yolo',
    'user: first question',
    'assistant: [think]First answer.',
    'turn completed',
    'compaction (keep the names) with sizes: The summary.',
    'user: second question',
    'assistant: [think]Second answer.',
    'turn completed',
  ]);
});
