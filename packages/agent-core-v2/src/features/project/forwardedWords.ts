import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart } from '@moonshot-ai/core/utils/code-points';

import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { contextFromHistoryEntry } from '#/agent/loop/history';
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
  const replyTo = replyTarget(history, found[first]!.index, found[first]!.words.text);
  return {
    messages: found.slice(first).map((item) => item.words),
    ...(replyTo === undefined ? {} : { replyTo }),
    earlier: found.slice(0, first).map((item) => item.words),
  };
}

/** Whether the running turn had a message of the user before this tool call; a report of a thread is none. */
export function userWroteInTurn(loop: LoopView, turnId: number, toolCallId: string): boolean {
  const history = loop.history();
  const call = history.findLastIndex((message) => message.role === 'assistant' && message.toolCalls.some(({ id }) => id === toolCallId));
  const before = call < 0 ? history : history.slice(0, call);
  return userMessagesOfTurn(loop, before, turnId).some((index) => {
    const { text, attachments } = userWordsOf(before[index]!, index);
    return text !== '' || attachments.length > 0;
  });
}

/** Whether a message of the user has come in that no step has read yet. */
export function userMessageWaits(loop: Pick<IAgentLoopService, 'snapshot' | 'loop'>): boolean {
  const waiting = [...loop.loop.state.inbox.notify, ...loop.loop.state.inbox.normal, ...loop.snapshot().queue];
  return waiting.some((entry) => isFromUser(contextFromHistoryEntry(entry)));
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

/** Whether the agent has written to the user since the last message that came in. */
export function hasWrittenAnswer(history: readonly ContextMessage[]): boolean {
  return lastProse(history.slice(history.findLastIndex(cameIn) + 1)) !== undefined;
}

function cameIn(message: ContextMessage): boolean {
  return message.role === 'user' && message.origin?.kind !== 'injection';
}

/**
 * What the user had before them: the last text, and the question with buttons if one stood there, in the order they appeared.
 * A click on a button answers the question alone, whatever was said since.
 */
export function replyTarget(history: readonly ContextMessage[], index: number, answer: string): string | undefined {
  const before = history.slice(0, index);
  const messages = before.slice(before.findLastIndex(isFromUser) + 1);
  const question = standingQuestion(messages);
  if (question === undefined) {
    const ask = plainQuestion(messages);
    const text = endOf(lastProse(messages), REPLY_TO_MAX_CHARS - (ask?.length ?? 0));
    return ask === undefined || text?.includes(ask) === true ? text : [text, ask].filter(Boolean).join('\n\n');
  }
  const { ask } = question;
  const room = REPLY_TO_MAX_CHARS - ask.length;
  const next = messages.findIndex((message, at) => at > question.index && cameIn(message));
  const since = next < 0 || isClick(answer, question) ? undefined : lastProse(messages.slice(next));
  if (since !== undefined) return `${ask}\n\n${endOf(since, room)!}`;
  const turn = messages.slice(0, next < 0 ? undefined : next);
  const text = endOf(lastProse(turn.slice(turn.findLastIndex(cameIn) + 1)), room);
  return text === undefined || text.includes(ask) ? (text ?? ask) : `${text}\n\n${ask}`;
}

interface StandingQuestion {
  readonly index: number;
  readonly ask: string;
  readonly options: readonly string[];
  readonly items: readonly string[];
}

/** A click sends the option, or with ticked items `<option>: <item>, <item>` in the order of the list. */
function isClick(answer: string, { options, items }: StandingQuestion): boolean {
  const listed = (rest: string, from: readonly string[]): boolean =>
    from.some((item, index) => rest === item || (rest.startsWith(`${item}, `) && listed(rest.slice(item.length + 2), from.slice(index + 1))));
  return options.some((option) => answer === option || (answer.startsWith(`${option}: `) && listed(answer.slice(option.length + 2), items)));
}

/** The question without options that the last turn closed with; the user reads it under the recap. */
function plainQuestion(messages: readonly ContextMessage[]): string | undefined {
  const turn = messages.slice(messages.findLastIndex(cameIn) + 1);
  const calls = wrapUpCalls(turn);
  const last = turn.findLast((message) => message.role === 'tool' && calls.has(message.toolCallId) && acceptedWrapUp(message) !== undefined);
  return last === undefined ? undefined : acceptedWrapUp(last)?.ask;
}

function wrapUpCalls(messages: readonly ContextMessage[]): ReadonlySet<string> {
  return new Set(
    messages.flatMap((message) =>
      message.role === 'assistant' ? message.toolCalls.flatMap((call) => (call.name === 'WrapUp' ? [call.id] : [])) : [],
    ),
  );
}

/** The last question with options, unless a later WrapUp of the same turn left it out. */
function standingQuestion(messages: readonly ContextMessage[]): StandingQuestion | undefined {
  const calls = wrapUpCalls(messages);
  let leftOut = false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (cameIn(message)) leftOut = false;
    if (leftOut || message.role !== 'tool' || message.toolCallId === undefined || !calls.has(message.toolCallId)) continue;
    const wrapUp = acceptedWrapUp(message);
    if (wrapUp?.ask !== undefined && wrapUp.options !== undefined) {
      return { index, ask: wrapUp.ask, options: wrapUp.options, items: wrapUp.items ?? [] };
    }
    leftOut = wrapUp !== undefined;
  }
  return undefined;
}

interface AcceptedWrapUp {
  readonly ok?: boolean;
  readonly ask?: string;
  readonly options?: readonly string[];
  readonly items?: readonly string[];
}

function acceptedWrapUp(message: ContextMessage): AcceptedWrapUp | undefined {
  try {
    const result = JSON.parse(message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')) as AcceptedWrapUp | null;
    return result?.ok === true ? result : undefined;
  } catch {
    return undefined;
  }
}

function lastProse(messages: readonly ContextMessage[]): string | undefined {
  for (const message of messages.toReversed()) {
    if (message.role !== 'assistant') continue;
    const text = message.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('\n')
      .trim();
    if (text !== '') return text;
  }
  return undefined;
}

function endOf(text: string | undefined, maxChars: number): string | undefined {
  if (text === undefined || text.length <= maxChars) return text;
  return `…${text.slice(codePointBoundaryStart(text, text.length - maxChars))}`;
}
