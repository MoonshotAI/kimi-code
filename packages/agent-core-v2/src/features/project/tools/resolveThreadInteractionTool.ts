import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionInteractionBridge } from '../sessionInteractionBridge';
import { ISessionThreadsService } from '../sessionThreads';

export const ResolveThreadInteractionInputSchema = z.object({
  interaction_id: z.string().min(1).describe('The exact interaction_id forwarded from a pending Thread question or approval.'),
  answers: z
    .record(z.string(), z.union([z.string(), z.literal(true)]))
    .optional()
    .describe('For question interactions: map from exact question text to selected option label (or custom answer text).'),
  decision: z
    .enum(['approved', 'rejected'])
    .optional()
    .describe('For high-risk approval interactions: "approved" or "rejected".'),
  feedback: z
    .string()
    .optional()
    .describe('Optional concise rationale or alternative guidance when rejecting an approval.'),
});

export type ResolveThreadInteractionToolInput = z.infer<typeof ResolveThreadInteractionInputSchema>;

export interface IResolveThreadInteractionTool
  extends NativeAgentTool<ResolveThreadInteractionToolInput> {
  readonly _serviceBrand: undefined;
}

export const IResolveThreadInteractionTool = createDecorator<IResolveThreadInteractionTool>(
  'projectResolveThreadInteractionTool',
);

const DESCRIPTION =
  'Resolve a pending Thread question or high-risk approval interaction by its exact interaction_id. Atomically settles the interaction shared with the Thread view.';

export class ResolveThreadInteractionTool implements IResolveThreadInteractionTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ResolveThreadInteraction' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(
    ResolveThreadInteractionInputSchema,
  );

  constructor(
    @ISessionInteractionBridge private readonly bridge: ISessionInteractionBridge,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({
    args,
  }: ToolPrepareContext<ResolveThreadInteractionToolInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Resolving thread interaction ${args.interaction_id}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<
      ResolveThreadInteractionToolInput,
      AgentToolContext,
      AgentToolFields,
      AgentToolPrepared
    >,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    try {
      const result = await this.bridge.resolveInteraction({
        interactionId: args.interaction_id,
        answers: args.answers,
        decision: args.decision,
        feedback: args.feedback,
      });
      const thread =
        result.threadId !== undefined ? this.threads.getSync(result.threadId) : undefined;
      return textToolReturn(
        JSON.stringify({
          resolved: result.resolved,
          already_resolved: result.alreadyResolved,
          interaction_id: result.interactionId,
          thread_id: result.threadId ?? null,
          thread_title: thread?.title ?? null,
          kind: result.kind ?? null,
          message: result.message,
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
