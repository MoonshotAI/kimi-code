import type { ContentPart } from '@moonshot-ai/core/llm/message';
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

import { wordsToForward, type UserWords } from '../forwardedWords';
import { ISessionMessagingService, type SendProjectMessageResult } from '../sessionMessaging';
import { deliveryReceipt, receiversText } from './sendMessageTool';

export const ForwardMessageInputSchema = z.object({
  to: z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .describe('Receiver: a thread_id, or an array of thread_ids to forward the same user message to several threads.'),
  note: z
    .string()
    .max(240)
    .optional()
    .describe('Optional note of one sentence in your own words, shown apart from the user message: context the thread lacks, or which part of the message is meant for it.'),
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
  "Forward the user's message of this turn, word for word and with its attachments, to one or more existing Project Threads. Use it by default when the user gives instructions, feedback, an answer or an approval about work a thread has: only forwarded words count as said by the user. The thread also sees the end of your last message before it and the question you asked with WrapUp, so a click on an option or a short answer such as \"yes\" keeps its question. Your turn goes on: deal with what is left of the message, then finish with at most one short line. Do not repeat the forwarded text, do the work yourself or poll.";

const NOTHING_TO_FORWARD =
  'The user wrote nothing in this turn, and only messages of the current turn can be forwarded. Use SendMessage for your own words, and do not say that the user approved something.';

export class ForwardMessageTool implements IForwardMessageTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ForwardMessage' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ForwardMessageInputSchema);

  /** Receivers by the id of the user's message. */
  private readonly forwarded = new Map<string, Set<string>>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionMessagingService private readonly messaging: ISessionMessagingService,
  ) {}

  prepare({ args }: ToolPrepareContext<ForwardMessageInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Forwarding user message to ${receiversText(args.to)}`,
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
      const to = (typeof args.to === 'string' ? [args.to] : args.to).map((id) => id.trim());
      const receiversOf = (messageId: string): string[] => to.filter((id) => this.forwarded.get(messageId)?.has(id) === true);
      const words = wordsToForward(this.loop, context.turnId, (id) => receiversOf(id).length > 0);
      if (words === undefined) return failedToolReturn(NOTHING_TO_FORWARD);
      const repeated = receiversOf(words.messages.at(-1)!.id);
      if (repeated.length > 0) {
        return failedToolReturn(`This message was already forwarded to ${repeated.join(', ')}. Nothing was sent.`);
      }

      // One message each, so that every forwarded text equals a message of the user.
      let sent: SendProjectMessageResult | undefined;
      for (const { id, text, attachments } of words.messages) {
        sent = await this.messaging.sendMessage({
          fromAgentId: this.scopeContext.agentId,
          to: args.to,
          summary: headlineOf({ text, attachments }),
          content: text,
          delivery: args.delivery,
          turnId: context.turnId,
          forwarded: true,
          note: args.note,
          replyTo: words.replyTo,
          attachments,
        });
        this.forwarded.set(id, new Set([...(this.forwarded.get(id) ?? []), ...to]));
      }
      const attachments = words.messages.flatMap((message) => message.attachments);
      const left = words.earlier.filter((message) => receiversOf(message.id).length < to.length);
      return textToolReturn(
        JSON.stringify({
          ...deliveryReceipt(sent!),
          forwarded: true,
          note: sent!.message.note ?? null,
          ...(attachments.length === 0 ? {} : { attachments: attachmentNames(attachments) }),
          ...(words.messages.length === 1 ? {} : { user_messages: words.messages.length }),
          ...(left.length === 0
            ? {}
            : {
                not_forwarded: `These were left out. The user also wrote earlier in this turn: ${left
                  .map((message) => JSON.stringify(headlineOf(message)))
                  .join(', ')}. If these receivers need it, tell them with SendMessage, as your own words.`,
              }),
          next: 'Deal with what is left of the user message, if anything, then finish with at most one short line. The thread reports back by itself; do not poll ThreadList.',
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}

/** One entry per thing the user attached; a compression caption belongs to the image after it. */
function attachmentNames(parts: readonly ContentPart[]): string[] {
  return parts.flatMap((part) => {
    if (part.type === 'image_url') return [part.imageUrl.name ?? 'image'];
    if (part.type === 'video_url') return [part.videoUrl.name ?? 'video'];
    if (part.type === 'audio_url') return ['audio'];
    return part.type === 'text' && !part.text.startsWith('<system>') ? ['file'] : [];
  });
}

function headlineOf({ text, attachments }: Pick<UserWords, 'text' | 'attachments'>): string {
  return text === '' ? attachmentNames(attachments).join(', ') : summarizeForwardedText(text);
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
