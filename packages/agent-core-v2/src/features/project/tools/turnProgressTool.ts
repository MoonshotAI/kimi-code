import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

const TurnProgressItemSchema = z.object({
  content: z.string().min(1).max(160).describe('Short step label.'),
  status: z.enum(['pending', 'in_progress', 'completed']).describe('Step status in the current turn.'),
});

export const TurnProgressInputSchema = z.object({
  items: z
    .array(TurnProgressItemSchema)
    .min(1)
    .max(12)
    .describe('Ordered list of concrete steps for the current turn.'),
});

export type TurnProgressInput = z.infer<typeof TurnProgressInputSchema>;

export interface ITurnProgressTool extends NativeAgentTool<TurnProgressInput> {
  readonly _serviceBrand: undefined;
}

export const ITurnProgressTool = createDecorator<ITurnProgressTool>('projectTurnProgressTool');

const DESCRIPTION =
  'Publish a live step-by-step progress checklist scoped to the current turn. Updates the inline progress bar and (for Threads) the Overview card; naturally folds away once the turn ends.';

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
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      await this.threads.updateTurnProgress(this.scopeContext.agentId, args.items);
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
