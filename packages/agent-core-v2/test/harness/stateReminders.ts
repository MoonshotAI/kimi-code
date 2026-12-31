import { say, type FakeModel } from '@moonshot-ai/testkit/model';

import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { waitForPrompt } from '../agent/loop/stubs';
import type { TestAgentContext } from './agent';

export function reminderMessages(ctx: TestAgentContext, variant: string): ContextMessage[] {
  return ctx
    .get(IAgentLoopService)
    .messages()
    .filter(
      (message) => {
        const origin = message.attributes?.origin;
        return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === variant;
      },
    );
}

export function reminderTexts(ctx: TestAgentContext, variant: string): string[] {
  return reminderMessages(ctx, variant).map((message) =>
    message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
  );
}

export async function runReminderTurn(
  ctx: TestAgentContext,
  model: FakeModel,
  input = 'continue',
): Promise<void> {
  model.script(say('ok'));
  await ctx.rpc.prompt({ input: [{ type: 'text', text: input }] });
  await ctx.untilTurnEnd();
}

export async function compactForReminderTest(
  ctx: TestAgentContext,
  model: FakeModel,
): Promise<void> {
  const completed = ctx.once('compaction.completed');
  model.lane('compaction').script(say('Compacted summary.'));
  await ctx.rpc.beginCompaction({});
  await completed;
}

export async function runSubagentReminderTurn(
  ctx: TestAgentContext,
  model: FakeModel,
  agentId = 'agent-child',
  profile = 'coder',
): Promise<IAgentLoopService> {
  const lifecycle = ctx.get(IAgentLifecycleService);
  if (lifecycle.handleOf(agentId) === undefined) {
    await lifecycle.create({
      agentId,
      binding: { profile, model: 'mock-model' },
    });
  }
  const loop = lifecycle.handleOf(agentId)!.accessor.get(IAgentLoopService);
  model.lane('subagent').script(say('child ok'));
  const { id } = await loop.submit({
    role: 'user',
    content: [{ type: 'text', text: 'inspect workspace' }],
    attributes: { origin: { kind: 'user' } },
  });
  await waitForPrompt(loop, id, 'completed');
  return loop;
}

export function loopReminderTexts(
  loop: IAgentLoopService,
  variant: string,
): string[] {
  return loop.messages()
    .filter(
      (message) => {
        const origin = message.attributes?.origin;
        return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === variant;
      },
    )
    .map((message) =>
      message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    );
}
