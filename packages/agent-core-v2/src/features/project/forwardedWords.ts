import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart } from '@moonshot-ai/core/utils/code-points';

import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { IAgentLoopService } from '#/agent/loop/loop';
import { IMAGE_COMPRESSION_CAPTION_OPENING } from '#/agent/media/image-compress';
import { ATTACHED_FILE_NOTICE, matchSingleMediaPathTag } from '#/agent/media/mediaRef';

import { userTextWithoutThreadReferences } from './threadMentions';

const REPLY_TO_MAX_CHARS = 2000;

/** One message the user wrote, without what hooks and the client added to it. */
export interface UserWords {
  readonly id: string;
  readonly text: string;
  /** Images, other media and the notices that name attached files, in the order given. */
  readonly attachments: readonly ContentPart[];
}

export interface WordsToForward {
  readonly messages: readonly UserWords[];
  /** The end of what the agent had last said when the user wrote the first of `messages`. */
  readonly replyTo?: string;
  /** Older messages of the same turn: the agent spoke or passed something on in between. */
  readonly earlier: readonly UserWords[];
}

type LoopView = Pick<IAgentLoopService, 'history' | 'promptSnapshot'>;

/** The user's latest message of the running turn, with those right before it; undefined when the user wrote nothing in this turn. */
export function wordsToForward(
  loop: LoopView,
  turnId: number,
  alreadyForwarded: (messageId: string) => boolean,
): WordsToForward | undefined {
  const history = loop.history();
  const found = userMessagesOfTurn(loop, history, turnId).flatMap((index) => {
    const words = userWordsOf(history[index]!, index);
    return words.text === '' && words.attachments.length === 0 ? [] : [{ index, words }];
  });
  if (found.length === 0) return undefined;
  let first = found.length - 1;
  while (
    first > 0 &&
    !alreadyForwarded(found[first - 1]!.words.id) &&
    lastProse(history.slice(found[first - 1]!.index, found[first]!.index)) === undefined
  ) {
    first -= 1;
  }
  const replyTo = replyTarget(history, found[first]!.index);
  return {
    messages: found.slice(first).map((item) => item.words),
    ...(replyTo === undefined ? {} : { replyTo }),
    earlier: found.slice(0, first).map((item) => item.words),
  };
}

/** Only what the user wrote or started; a message without an origin is of unknown source and does not count. */
export function isFromUser(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
  const { origin } = message;
  return (
    origin?.kind === 'user' ||
    origin?.kind === 'plugin_command' ||
    (origin?.kind === 'skill_activation' && origin.trigger === 'user-slash')
  );
}

/**
 * Each turn starts with a new message, or goes on with the last one after a retry or a restart.
 * So the newest message belongs to the running turn, and an older one only if the loop says so.
 */
function userMessagesOfTurn(loop: LoopView, history: readonly ContextMessage[], turnId: number): number[] {
  const found: number[] = [];
  let newest = true;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index]!;
    if (message.role !== 'user') continue;
    const prompt = message.id === undefined ? undefined : loop.promptSnapshot(message.id);
    if (message.origin?.kind === 'injection' && prompt === undefined) continue;
    const inTurn = newest || prompt?.turnId === turnId;
    newest = false;
    if (!isFromUser(message)) continue;
    if (!inTurn) break;
    found.unshift(index);
  }
  return found;
}

/** The text is what ForwardMessage delivers, so a forwarded text can be compared with a message of the user by equality. */
export function userWordsOf(message: ContextMessage, index = 0): UserWords {
  const text: string[] = [];
  const attachments: ContentPart[] = [];
  for (const part of message.content) {
    if (part.type === 'think' || isUserPromptSubmitHookPart(part)) continue;
    if (part.type === 'text' && !isAttachmentText(part.text)) text.push(part.text);
    else attachments.push(part);
  }
  return { id: message.id ?? `#${String(index)}`, text: userTextWithoutThreadReferences(text.join('\n')), attachments };
}

function isAttachmentText(text: string): boolean {
  return (
    ATTACHED_FILE_NOTICE.test(text) ||
    matchSingleMediaPathTag(text) !== undefined ||
    (text.startsWith(IMAGE_COMPRESSION_CAPTION_OPENING) && text.endsWith('</system>'))
  );
}

function replyTarget(history: readonly ContextMessage[], index: number): string | undefined {
  const before = history.slice(0, index);
  return lastProse(before.slice(before.findLastIndex(isFromUser) + 1));
}

function lastProse(messages: readonly ContextMessage[]): string | undefined {
  for (const message of messages.toReversed()) {
    if (message.role !== 'assistant') continue;
    const text = message.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('\n')
      .trim();
    if (text === '') continue;
    return text.length > REPLY_TO_MAX_CHARS
      ? `…${text.slice(codePointBoundaryStart(text, text.length - REPLY_TO_MAX_CHARS))}`
      : text;
  }
  return undefined;
}
