import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentGoalService } from '#/features/goal/goalService';
import { specRunKey } from '#/features/spec/run/specRunOps';

import { createTestAgent, execEnvServices, type TestAgentContext } from '../../harness';

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('goal and spec-goal isolation', () => {
  let ctx: TestAgentContext;

  beforeEach(async () => {
    ctx = createTestAgent(execEnvServices({}));
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('refuses to create a goal while a spec-goal is implementing', async () => {
    ctx.get(IAgentStateService).set(specRunKey, {
      phase: 'implementing',
      round: 0,
      turns: 1,
      verifierErrors: 0,
    });

    expect(
      await captureRejection(ctx.get(IAgentGoalService).createGoal({ objective: 'do work' })),
    ).toMatchObject({ code: 'goal.status_invalid' });
  });

  it('refuses to create a goal while a spec-goal is verifying', async () => {
    ctx.get(IAgentStateService).set(specRunKey, {
      phase: 'verifying',
      round: 1,
      turns: 2,
      verifierErrors: 0,
    });

    expect(
      await captureRejection(ctx.get(IAgentGoalService).createGoal({ objective: 'do work' })),
    ).toMatchObject({ code: 'goal.status_invalid' });
  });
});