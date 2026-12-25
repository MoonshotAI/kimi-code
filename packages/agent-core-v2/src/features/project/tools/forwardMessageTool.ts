import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type {
  AgentToolContext,
  AgentToolFields,
  NativeAgentTool,
} from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionMessagingService } from '../sessionMessaging';
import { userTextWithoutThreadReferences } from '../threadMentions';

export const ForwardMessageInputSchema = z.object({
  to: z
    .string()
    .min(1)
    .describe('Target thread_id to receive the forwarded user message verbatim.'),
  note: z
    .string()
    .max(240)
    .optional()
    .describe('Optional brief 1-sentence routing note attached alongside the forwarded user message.'),
  delivery: z
    .enum(['turn', 'steer'])
    .optional()
    .describe('"steer" reaches a working thread at its next step and keeps its work: use it to correct, add to or redirect what it is doing. "turn" (default) waits until its turn ends: use it for a separate follow-up.'),
});

export type ForwardMessageInput = z.infer<typeof ForwardMessageInputSchema>;

export interface IForwardMessageTool extends NativeAgentTool<ForwardMessageInput> {
  readonly _serviceBrand: undefined;
}

export const IForwardMessageTool = createDecorator<IForwardMessageTool>('projectForwardMessageTool');

const DESCRIPTION =
  'Forward the current user message verbatim to a target Project Thread and IMMEDIATELY end your Coordinator turn. Prefer ForwardMessage over SendMessage whenever the user sends detailed instructions, logs, feedback, or an @thread message meant directly for an existing Thread so nothing is lost or delayed by paraphrasing.';

export class ForwardMessageTool implements IForwardMessageTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ForwardMessage' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ForwardMessageInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionMessagingService private readonly messaging: ISessionMessagingService,
  ) {}

  prepare({ args }: ToolPrepareContext<ForwardMessageInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Forwarding user message to ${args.to}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ForwardMessageInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, context } = ctx;
    try {
      const userText = extractLatestUserMessageText(this.loop);
      if (userText.length === 0) {
        return failedToolReturn(
          'No user message text found in the current turn to forward. Use SendMessage instead.',
        );
      }
      const summary = summarizeForwardedText(userText);
      const sent = await this.messaging.sendMessage({
        fromAgentId: this.scopeContext.agentId,
        to: args.to,
        summary,
        content: userText,
        delivery: args.delivery,
        turnId: context.turnId,
        forwarded: true,
        note: args.note,
      });
      return textToolReturn(
        JSON.stringify({
          ok: true,
          forwarded: true,
          message_id: sent.message.id,
          to: sent.targetAgentId,
          target_label: sent.targetLabel,
          summary: sent.message.summary,
          note: sent.message.note ?? null,
          forwarded_text: userText,
          delivery: sent.message.delivery,
          accepted_as: sent.acceptedAs,
        }),
        {
          stopTurn: true,
          stopTurnReason: 'forwarded_to_thread',
        },
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}

export function extractLatestUserMessageText(loop: Pick<IAgentLoopService, 'history'>): string {
  const history = loop.history();
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const msg = history[i];
    if (msg === undefined || msg.role !== 'user') continue;
    const kind = msg.origin?.kind ?? 'user';
    if (kind !== 'user' && kind !== 'skill_activation' && kind !== 'plugin_command') continue;
    const raw = msg.content
      .filter((part): part is { readonly type: 'text'; readonly text: string } => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    const cleaned = cleanForwardedUserText(raw);
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

export function cleanForwardedUserText(raw: string): string {
  return userTextWithoutThreadReferences(raw);
}

function summarizeForwardedText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find((line) => line.length > 0) ?? text.trim();
  if (firstLine.length <= 80) return firstLine;
  return `${firstLine.slice(0, 77)}...`;
}
