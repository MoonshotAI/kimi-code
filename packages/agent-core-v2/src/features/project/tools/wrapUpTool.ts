import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

export const WrapUpInputSchema = z.object({
  recap: z
    .string()
    .min(1)
    .max(500)
    .describe('Concise 2–3 sentence summary of what was accomplished this turn (used for the end-of-turn recap card and Overview preview).'),
  ask: z
    .string()
    .max(240)
    .optional()
    .describe('Optional concise next-step question or follow-up suggestion.'),
  status: z
    .enum(['idle', 'waiting_on_you', 'done'])
    .optional()
    .describe('Optional thread status transition when called by a Project Thread.'),
});

export type WrapUpInput = z.infer<typeof WrapUpInputSchema>;

export interface IWrapUpTool extends NativeAgentTool<WrapUpInput> {
  readonly _serviceBrand: undefined;
}

export const IWrapUpTool = createDecorator<IWrapUpTool>('projectWrapUpTool');

const DESCRIPTION =
  'Conclude a substantive turn with a concise 2–3 sentence recap, an optional next-step ask/suggestion, and (for Project Threads) an optional status update (idle, waiting_on_you, or done).';

export class WrapUpTool implements IWrapUpTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'WrapUp' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(WrapUpInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare(_ctx: ToolPrepareContext<WrapUpInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: 'Wrapping up turn',
        concurrencySafe: true,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<WrapUpInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    const recap = args.recap.trim();
    const ask = args.ask?.trim();
    const status = this.scopeContext.agentId !== MAIN_AGENT_ID ? args.status : undefined;

    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      await this.threads.recordWrapUp(
        this.scopeContext.agentId,
        {
          recap,
          ...(ask !== undefined && ask.length > 0 ? { ask } : {}),
          updatedAt: Date.now(),
        },
        status,
      );
    }

    return textToolReturn(
      JSON.stringify({
        ok: true,
        recap,
        ...(ask !== undefined && ask.length > 0 ? { ask } : {}),
        ...(status === undefined ? {} : { status }),
      }),
    );
  }
}
