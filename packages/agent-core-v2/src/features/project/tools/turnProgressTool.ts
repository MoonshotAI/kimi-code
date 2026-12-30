import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

const TurnProgressItemSchema = z.object({
  content: z
    .string()
    .min(1)
    .max(60, 'Too long for a step: write an imperative phrase of at most 7 plain words, under 60 characters.')
    .describe('An imperative phrase of at most 7 plain words in the user\'s language, such as "Measure runtime test coverage".'),
  status: z.enum(['pending', 'in_progress', 'completed']).describe('Step status in the current turn.'),
});

export const TurnProgressInputSchema = z.object({
  intro: z
    .string()
    .min(1)
    .max(140, 'Too long for the intro: write one short plain sentence, under 140 characters.')
    .optional()
    .describe(
      'One short plain sentence above the steps on what you are doing, such as "I\'m measuring the runtime tests and will list the biggest gaps." Required on the first call of a turn; leave it out later to keep it.',
    ),
  items: z
    .array(TurnProgressItemSchema)
    .min(1)
    .max(7, 'Too many steps: give 3 to 6, at most 7.')
    .describe('Ordered steps of the current turn: 3 to 6, at most 7.'),
});

export type TurnProgressInput = z.infer<typeof TurnProgressInputSchema>;

export interface ITurnProgressTool extends NativeAgentTool<TurnProgressInput> {
  readonly _serviceBrand: undefined;
}

export const ITurnProgressTool = createDecorator<ITurnProgressTool>('projectTurnProgressTool');

const DESCRIPTION = [
  'Show the user the steps of your current turn. The user reads them to follow the work, so write them for a person, in the user\'s language.',
  'Give 3 to 6 steps, at most 7. Each step is an imperative phrase of at most 7 plain words: no paths, commands, tool names, brackets or lists of things; the details belong in the work itself. Reporting to the coordinator is not a step.',
  'For example, not "Run runtime-related Vitest suites and coverage (if provider installed), using /tmp for output" but "Measure runtime test coverage".',
  'Keep exactly one step in_progress while you work and call again when a step changes; mark the last one completed when you finish.',
  'On the first call of a turn, give `intro`: one short sentence on what you are doing. Later calls in the turn may leave it out.',
].join(' ');

export class TurnProgressTool implements ITurnProgressTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'TurnProgress' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TurnProgressInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({ args }: ToolPrepareContext<TurnProgressInput>): ToolPreparation<AgentToolPrepared> {
    const completed = args.items.filter((item) => item.status === 'completed').length;
    return {
      type: 'execute',
      prepared: {
        description: `Updating progress (${String(completed)}/${String(args.items.length)})`,
        concurrencySafe: true,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<TurnProgressInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    const { agentId } = this.scopeContext;
    if (agentId !== MAIN_AGENT_ID) {
      if (args.intro === undefined && (await this.threads.get(agentId))?.turnIntro === undefined) {
        return failedToolReturn('Give `intro` on the first call of a turn: one short plain sentence on what you are doing.');
      }
      await this.threads.updateTurnProgress(agentId, args.items, args.intro);
    }
    const completed = args.items.filter((item) => item.status === 'completed').length;
    return textToolReturn(
      JSON.stringify({
        ok: true,
        items: args.items,
        completed_count: completed,
        total_count: args.items.length,
      }),
    );
  }
}
