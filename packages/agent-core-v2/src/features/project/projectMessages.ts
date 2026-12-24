import { randomUUID } from 'node:crypto';

import type { UserMessage } from '@moonshot-ai/core/llm/message';

import type { ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { historyEntryFromContext } from '#/agent/loop/history';

import type { PendingProjectMessage } from './projectTypes';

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
    ...(message.report === undefined ? {} : { report: message.report }),
    ...(message.recipients === undefined ? {} : { recipients: message.recipients }),
    ...(opts.steer ? { inTurn: true } : {}),
  };
  return historyEntryFromContext({
    id: message.id,
    role: 'user',
    content: [{ type: 'text', text: formatProjectMessageContent(message, opts.steer) }],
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
