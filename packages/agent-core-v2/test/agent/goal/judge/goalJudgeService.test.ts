import { describe, expect, it } from 'bun:test';

import { requesterContents } from '@moonshot-ai/core/llm/requester';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/index';

import { AgentGoalJudgeService } from '#/agent/goal/judge/goalJudgeService';
import type { GoalSnapshot } from '#/features/goal/types';

import { stubLog } from '../../../_base/log/stubs';

type GenerateBehavior = () => unknown;

function makeService(behaviors: readonly GenerateBehavior[]): {
  readonly service: AgentGoalJudgeService;
  readonly retryFailures: Array<Record<string, unknown> | undefined>;
} {
  const queue = [...behaviors];
  const retryFailures: Array<Record<string, unknown> | undefined> = [];
  const requester = {
    [requesterContents]: {},
    with: () => requester,
    request: () => {
      throw new Error('request() is not used by the judge');
    },
    generate: () => {
      const next = queue.shift();
      if (next === undefined) throw new Error('unexpected judge request');
      return Promise.resolve(next());
    },
  } as unknown as FullLoopLlmRequester;

  const log = stubLog();
  log.warn = (message: string, fields?: Record<string, unknown>) => {
    if (message === 'goal.judge.transcript.retryFailed') retryFailures.push(fields);
  };

  const service = new AgentGoalJudgeService(
    { requester, resolveMaxOutputTokens: () => 512 } as never,
    { get: () => [] } as never,
    { resolveModelContext: () => ({ maxOutputSize: 4096 }) } as never,
    { agentId: 'main' } as never,
    log,
    {} as never,
    {} as never,
  );
  return { service, retryFailures };
}

function doneOutcome(text: string): unknown {
  return {
    type: 'done',
    message: { role: 'assistant', content: [{ type: 'text', text }], toolCalls: [] },
    usage: { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 },
    requestId: 'judge-request',
    finish: { finishReason: 'completed', rawFinishReason: 'stop' },
  };
}

const goal = {
  goalId: 'goal-1',
  objective: 'ship the fix',
  status: 'active',
} as unknown as GoalSnapshot;

describe('AgentGoalJudgeService', () => {
  it('reports a retry request failure instead of blaming the response format', async () => {
    const { service, retryFailures } = makeService([
      () => doneOutcome('not a verdict'),
      () => {
        throw new Error('provider connection reset');
      },
    ]);

    const verdict = await service.evaluate(goal);

    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe(
      'The judge could not evaluate the goal because its retry request failed; ' +
        'continue working toward the condition.',
    );
    expect(verdict.reason).not.toContain('could not be parsed');
    expect(verdict.reason).not.toContain('provider connection reset');
    expect(retryFailures).toEqual([{ goalId: 'goal-1', error: 'provider connection reset' }]);
  });

  it('still reports a parse failure when the retry answered with unusable text', async () => {
    const { service, retryFailures } = makeService([
      () => doneOutcome('not a verdict'),
      () => doneOutcome('still not a verdict'),
    ]);

    const verdict = await service.evaluate(goal);

    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain('could not be parsed after retry');
    expect(retryFailures).toEqual([{ goalId: 'goal-1' }]);
  });

  it('returns the retry verdict when the retry answers with valid JSON', async () => {
    const { service } = makeService([
      () => doneOutcome('not a verdict'),
      () => doneOutcome('{"ok": true, "reason": "done"}'),
    ]);

    expect(await service.evaluate(goal)).toEqual({ ok: true, impossible: undefined, reason: 'done' });
  });
});
