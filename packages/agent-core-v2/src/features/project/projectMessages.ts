import { randomUUID } from 'node:crypto';

import type { ContentPart, TextPart, UserMessage } from '@moonshot-ai/core/llm/message';

import type { ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { historyEntryFromContext } from '#/agent/loop/history';

import type { PendingProjectMessage } from './projectTypes';

const REPLY_CONTEXT_PART_SOURCE = 'project reply context';

/** The part of a forwarded message that quotes the coordinator; not the user's words. */
export function isReplyContextPart(part: ContentPart): boolean {
  return part.type === 'text' && part.meta?.['source'] === REPLY_CONTEXT_PART_SOURCE;
}

function replyContextPart(message: PendingProjectMessage): TextPart[] {
  if (message.forwarded !== true || message.replyTo === undefined) return [];
  const quoted = message.replyTo.replaceAll(/<(?=\/?coordinator_message\b)/gi, '&lt;');
  return [{
    type: 'text',
    text: `[Context, not from the User: the ${message.fromLabel} had last written this to the User before the User's words above.]\n<coordinator_message>\n${quoted}\n</coordinator_message>`,
    meta: { source: REPLY_CONTEXT_PART_SOURCE },
  }];
}

export function newProjectMessageId(): string {
  return `msg_${randomUUID().slice(0, 12)}`;
}

export function projectMessageEntry(
  message: PendingProjectMessage,
  opts: { readonly steer: boolean },
): UserMessage {
  const delivery = opts.steer ? 'steer' : message.delivery;
  const origin: ProjectMessageOrigin = {
    kind: 'project_message',
    messageId: message.id,
    fromAgentId: message.from,
    fromLabel: message.fromLabel,
    summary: message.summary,
    delivery,
    ...(message.forwarded === true ? { forwarded: true } : {}),
    ...(message.note === undefined ? {} : { note: message.note }),
    ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    ...(message.report === undefined ? {} : { report: message.report }),
    ...(message.recipients === undefined ? {} : { recipients: message.recipients }),
    ...(opts.steer ? { inTurn: true } : {}),
  };
  return historyEntryFromContext({
    id: message.id,
    role: 'user',
    content: [
      { type: 'text', text: formatProjectMessageContent(message, opts.steer) },
      ...(message.attachments ?? []),
      ...replyContextPart(message),
    ],
    origin,
  }) as UserMessage;
}

function formatProjectMessageContent(message: PendingProjectMessage, steer: boolean): string {
  if (message.forwarded === true) {
    const note = message.note === undefined ? '' : ` — Note from Coordinator: ${message.note}`;
    return `[Forwarded from User via ${message.fromLabel}${note}]\n\n${message.content}`;
  }
  const kind = steer ? 'Steer' : 'Message';
  return `[${kind} from ${message.fromLabel} — ${message.summary}]\n\n${message.content}`;
}
