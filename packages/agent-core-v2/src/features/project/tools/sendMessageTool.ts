import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionMessagingService, type SendProjectMessageResult } from '../sessionMessaging';

export const SendMessageInputSchema = z.object({
  to: z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .describe('Recipient: a thread_id, or an array of thread_ids to send the same message to several threads (Coordinator only); "coordinator" when called by a Thread.'),
  summary: z
    .string()
    .min(1)
    .max(120)
    .describe('Concise 5–10 word headline summarizing the message (displayed in UI cards).'),
  content: z.string().min(1).describe('Full Markdown message body.'),
  delivery: z
    .enum(['turn', 'steer'])
    .optional()
    .describe('"steer" reaches a working thread at its next step and keeps its work: use it to correct, add to or redirect what it is doing. "turn" (default) waits until its turn ends: use it for a separate follow-up.'),
});

export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

export interface ISendMessageTool extends NativeAgentTool<SendMessageInput> {
  readonly _serviceBrand: undefined;
}

export const ISendMessageTool = createDecorator<ISendMessageTool>('projectSendMessageTool');

const DESCRIPTION =
  'Send a synthesized Markdown message between the Project Coordinator and a Project Thread. For Coordinator: this is for your own words. What the user said about the work of an existing Thread goes there with ForwardMessage; never write here that the user approved something. After messaging a Thread, do NOT poll ThreadList—the Thread runs asynchronously and will message you back when done.';

export class SendMessageTool implements ISendMessageTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'SendMessage' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SendMessageInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionMessagingService private readonly messaging: ISessionMessagingService,
  ) {}

  prepare({ args }: ToolPrepareContext<SendMessageInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Sending message to ${receiversText(args.to)}: ${args.summary}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<SendMessageInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, context } = ctx;
    try {
      const sent = await this.messaging.sendMessage({
        fromAgentId: this.scopeContext.agentId,
        to: args.to,
        summary: args.summary,
        content: args.content,
        delivery: args.delivery,
        turnId: context.turnId,
      });
      return textToolReturn(
        JSON.stringify({
          ...deliveryReceipt(sent),
          note:
            sent.targetAgentId !== 'main'
              ? 'Thread will process this asynchronously and report back automatically. Do not poll ThreadList.'
              : undefined,
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}

export function receiversText(to: string | readonly string[]): string {
  return typeof to === 'string' ? to : `${String(to.length)} threads`;
}

/** What SendMessage and ForwardMessage tell the agent about a message that was sent. */
export function deliveryReceipt(sent: SendProjectMessageResult) {
  return {
    ok: true,
    message_id: sent.message.id,
    to: sent.message.recipients ?? sent.targetAgentId,
    target_label: sent.deliveries.map((item) => item.targetLabel).join(', '),
    summary: sent.message.summary,
    delivery: sent.message.delivery,
    accepted_as: sent.acceptedAs,
    ...(sent.deliveries.length > 1
      ? {
          deliveries: sent.deliveries.map((item) => ({
            thread_id: item.targetAgentId,
            accepted_as: item.acceptedAs,
          })),
        }
      : {}),
  };
}
