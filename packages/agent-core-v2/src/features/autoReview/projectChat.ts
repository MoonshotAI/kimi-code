import { decodeTime, isValid } from 'ulid';

import type { Message, TextPart, UserMessage } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart, sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import {
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
} from '#/agent/contextMemory/compactionRetention';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage, ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { contextFromHistoryEntry } from '#/agent/loop/history';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IBashParserService } from '#/app/bashParser/bashParser';
import { userTextWithoutThreadReferences } from '#/features/project/threadMentions';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import {
  authorizationRole,
  endOfReply,
  historyEntries,
  messageText,
  questionEntries,
  reviewPart,
  shownQuestion,
  toolResultsOf,
  type ReviewCallDecisions,
} from './context';

export const CHAT_MESSAGE_MAX_CHARS = 8000;
export const CHAT_MAX_CHARS = 40_000;
const CLOSING_QUESTION_MAX_CHARS = 1000;

/** A conversation as its agent holds it now; `times` has the prompt ids whose time is still known. */
export interface Conversation {
  readonly messages: readonly ContextMessage[];
  readonly times: ReadonlyMap<string, number>;
  /** Accepted, but not taken up by a turn yet. */
  readonly waiting: readonly ContextMessage[];
}

/** The time an entry was written lies between the two; both are the same when it is known. */
interface Span {
  readonly from: number;
  readonly to: number;
}

interface Placed extends Span {
  readonly entry: Readonly<Record<string, unknown>>;
}

interface ChatItem extends Placed {
  /** What ForwardMessage would copy of it; unset for what the user did not write as a message. */
  readonly forwardable?: string;
}

export function conversationOf(loop: Pick<IAgentLoopService, 'history' | 'rawHistory' | 'snapshot' | 'loop'>): Conversation {
  const messages = loop.history();
  const taken = new Set(messages.flatMap((message) => message.id ?? []));
  const waiting = new Map<string, UserMessage>();
  for (const entry of [...loop.loop.state.inbox.notify, ...loop.snapshot().queue]) {
    const id = entry.attributes?.promptId;
    if (id !== undefined && !taken.has(id)) waiting.set(id, entry);
  }
  return {
    messages,
    times: timesOf([...loop.rawHistory(), ...waiting.values()]),
    waiting: [...waiting.values()].map((entry) => contextFromHistoryEntry(entry)),
  };
}

function timesOf(entries: readonly Message[]): ReadonlyMap<string, number> {
  const times = new Map<string, number>();
  for (const entry of entries) {
    if (entry.role !== 'user') continue;
    const { promptId, createdAt } = entry.attributes ?? {};
    if (promptId === undefined) continue;
    const time = createdAt === undefined ? timeOfId(promptId) : Date.parse(createdAt);
    if (time !== undefined && Number.isFinite(time)) times.set(promptId, time);
  }
  return times;
}

/** A restart and a compaction drop `createdAt` but keep the id, and `newMessageId` writes the time into it. */
function timeOfId(id: string): number | undefined {
  const value = id.startsWith('msg_') ? id.slice('msg_'.length) : '';
  return isValid(value) ? decodeTime(value) : undefined;
}

/**
 * The history for a review in a project thread: its own conversation, and what the user wrote in the project chat at
 * the place in time where it was written. `chat` is undefined when the project chat cannot be read.
 */
export function projectThreadHistory(
  thread: Pick<Conversation, 'messages' | 'times'> & { readonly threadId: string },
  chat: Conversation | undefined,
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
): unknown[] {
  const { threadId } = thread;
  const chatItems = chat === undefined ? [unreadableChat()] : capped(chatItemsOf(chat));
  const forwarded = new Set<ChatItem>();
  const coordinatorAnswered = chat === undefined ? new Set<string>() : questionsAnsweredByCoordinator(chat.messages, threadId);
  const spans = spansOf(thread);
  const own = historyEntries(thread.messages, bashParser, callDecisions).flatMap((entries, index): Placed[] => {
    const message = thread.messages[index]!;
    const span = spans[index]!;
    const relayed = projectMessageOf(message);
    const added = relayed === undefined ? [] : coordinatorEntries(message, relayed, span, chatItems, forwarded);
    return [...added, ...entries].map((entry) => ({
      ...span,
      entry: withoutCoordinatorAnswer(entry as Readonly<Record<string, unknown>>, coordinatorAnswered),
    }));
  });
  return merge(own, chatItems.map((item) => (forwarded.has(item) ? { ...item, entry: { ...item.entry, forwardedHere: true } } : item)));
}

function spansOf({ messages, times }: Pick<Conversation, 'messages' | 'times'>): Span[] {
  let latest = Number.NEGATIVE_INFINITY;
  return messages.map(({ id }) => {
    const time = id === undefined ? undefined : times.get(id);
    if (time === undefined) return { from: latest, to: Number.POSITIVE_INFINITY };
    // What waited in the queue is older than its place in the conversation.
    latest = Math.max(latest, time);
    return { from: time, to: time };
  });
}

function chatItemsOf(chat: Conversation): ChatItem[] {
  const { messages, waiting } = chat;
  const toolResults = toolResultsOf(messages);
  const questions = questionEntries(messages);
  const spans = spansOf(chat);
  const items = messages.flatMap((message, index): ChatItem[] => {
    const span = spans[index]!;
    if (isOmissionNote(message)) return [{ ...span, entry: omission('Compaction left out user messages here.') }];
    return [
      ...questions[index]!.map((entry) => ({ ...span, entry: { source: 'project-chat', ...(entry as object) } })),
      ...userItem(message, span, () => chatReplyTarget(messages, index, toolResults)),
    ];
  });
  const waitingSpans = spansOf({ messages: waiting, times: chat.times });
  return [...items, ...waiting.flatMap((message, index) => userItem(message, waitingSpans[index]!, () => undefined))]
    .toSorted((a, b) => (a.from === b.from ? 0 : a.from - b.from));
}

function userItem(message: ContextMessage, span: Span, replyTarget: () => string | undefined): ChatItem[] {
  if (message.role !== 'user') return [];
  const role = authorizationRole(message);
  if (role !== 'human-instruction' && role !== 'constraint') return [];
  const parts = message.content.flatMap(reviewPart);
  if (parts.length === 0) return [];
  const content = shortened(parts);
  const replyTo = role === 'human-instruction' ? replyTarget() : undefined;
  return [{
    ...span,
    entry: {
      kind: 'instruction',
      source: 'project-chat',
      role,
      ...(replyTo === undefined ? {} : { replyTo }),
      content: content ?? parts,
      ...(content === undefined ? {} : { truncated: true }),
    },
    ...(role === 'human-instruction' ? { forwardable: forwardableText(message) } : {}),
  }];
}

function shortened(parts: readonly TextPart[]): TextPart[] | undefined {
  const text = parts.map((part) => part.text).join('\n');
  if (text.length <= CHAT_MESSAGE_MAX_CHARS) return undefined;
  const head = sliceOnCodePointBoundary(text, CHAT_MESSAGE_MAX_CHARS / 2);
  const tail = text.slice(codePointBoundaryStart(text, text.length - CHAT_MESSAGE_MAX_CHARS / 2));
  return [{ type: 'text', text: `${head}\n[… ${String(text.length - head.length - tail.length)} characters left out …]\n${tail}` }];
}

/** The end of what the coordinator last wrote before this message, with the question its WrapUp closed with. */
function chatReplyTarget(
  messages: readonly ContextMessage[],
  index: number,
  toolResults: ReturnType<typeof toolResultsOf>,
): string | undefined {
  let prose: string | undefined;
  let question: string | undefined;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor]!;
    if (message.role === 'assistant') {
      const text = messageText(message).trim();
      if (text.length > 0) prose ??= text;
      question ??= closingQuestion(message, toolResults);
    } else if (message.role === 'user') {
      if (authorizationRole(message) !== undefined) break;
      if (startsTurn(message) && (prose !== undefined || question !== undefined)) break;
    }
  }
  const parts = [
    ...(prose === undefined ? [] : [endOfReply(prose)]),
    ...(question === undefined ? [] : [`Closing question: ${question}`]),
  ];
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

function startsTurn({ origin }: ContextMessage): boolean {
  return origin !== undefined && !['injection', 'hook_result', 'skill_activation'].includes(origin.kind);
}

function closingQuestion(
  message: Extract<ContextMessage, { role: 'assistant' }>,
  toolResults: ReturnType<typeof toolResultsOf>,
): string | undefined {
  for (const call of message.toolCalls.toReversed()) {
    if (call.name !== 'WrapUp' || !succeeded(toolResults.get(call.id))) continue;
    const ask = recordFrom(call.arguments)?.['ask'];
    if (typeof ask === 'string' && ask.trim().length > 0) {
      return sliceOnCodePointBoundary(ask.trim(), CLOSING_QUESTION_MAX_CHARS);
    }
  }
  return undefined;
}

/** Keeps the newest entries, so nothing newer than a kept permission is ever missing, and says what is missing. */
function capped(items: readonly ChatItem[]): ChatItem[] {
  let used = 0;
  let start = items.length;
  while (start > 0) {
    used += JSON.stringify(items[start - 1]!.entry).length;
    if (used > CHAT_MAX_CHARS) break;
    start -= 1;
  }
  if (start === 0) return [...items];
  const dropped = items.slice(0, start);
  return [
    {
      from: Math.max(...dropped.map((item) => item.from)),
      to: Math.max(...dropped.map((item) => item.to)),
      entry: omission(`${String(start)} older entries of the project chat are not shown.`),
    },
    ...items.slice(start),
  ];
}

function omission(text: string): ChatItem['entry'] {
  return { kind: 'omission', source: 'project-chat', role: 'constraint', content: [{ type: 'text', text }] };
}

function unreadableChat(): ChatItem {
  return { from: Number.NEGATIVE_INFINITY, to: Number.POSITIVE_INFINITY, entry: omission('The project chat could not be read.') };
}

function isOmissionNote({ origin }: ContextMessage): boolean {
  return origin?.kind === 'injection' &&
    (origin.variant === COMPACTION_ELISION_VARIANT || origin.variant === COMPACTION_SUFFIX_ELISION_VARIANT);
}

function projectMessageOf(message: ContextMessage): ProjectMessageOrigin | undefined {
  const { origin } = message;
  if (message.role !== 'user' || origin?.kind !== 'project_message') return undefined;
  return origin.fromAgentId === MAIN_AGENT_ID ? origin : undefined;
}

/**
 * What the coordinator sent is background. The words of a message that says it was forwarded count only as the entry
 * of the project chat they were copied from.
 */
function coordinatorEntries(
  message: ContextMessage,
  origin: ProjectMessageOrigin,
  span: Span,
  chatItems: readonly ChatItem[],
  forwarded: Set<ChatItem>,
): unknown[] {
  const role = 'direct-parent-instruction';
  if (origin.forwarded === true) {
    const original = originalOf(message, origin, span, chatItems);
    if (original !== undefined) {
      forwarded.add(original);
      if (origin.note === undefined) return [];
      return [{ kind: 'instruction', role, content: [{ type: 'text', text: `Note from Coordinator: ${origin.note}` }] }];
    }
  }
  const content = message.content.flatMap(reviewPart);
  if (content.length === 0) return [];
  return [{ kind: 'instruction', role, ...(origin.forwarded === true ? { unverifiedForward: true } : {}), content }];
}

function originalOf(
  message: ContextMessage,
  origin: ProjectMessageOrigin,
  span: Span,
  chatItems: readonly ChatItem[],
): ChatItem | undefined {
  const text = ownText(message);
  const note = origin.note === undefined ? '' : ` — Note from Coordinator: ${origin.note}`;
  const prefix = `[Forwarded from User via ${origin.fromLabel}${note}]\n\n`;
  if (!text.startsWith(prefix)) return undefined;
  const copied = text.slice(prefix.length);
  const same = chatItems.filter((item) => item.forwardable === copied && item.from <= span.to);
  if (same.length <= 1) return same[0];
  // The same words more than once: the newest one, if the times tell which that is.
  return span.from === span.to && same.every((item) => item.from === item.to) ? same.at(-1) : undefined;
}

function forwardableText(message: ContextMessage): string {
  return userTextWithoutThreadReferences(ownText(message));
}

function ownText(message: ContextMessage): string {
  return message.content
    .flatMap((part) => (part.type === 'text' && !isUserPromptSubmitHookPart(part) ? [part.text] : []))
    .join('\n');
}

/** Questions of the thread that the coordinator answered; in the thread they look like answers of the user. */
function questionsAnsweredByCoordinator(messages: readonly ContextMessage[], threadId: string): ReadonlySet<string> {
  const toolResults = toolResultsOf(messages);
  return new Set(messages.flatMap((message) => {
    if (message.role !== 'assistant') return [];
    return message.toolCalls.flatMap((call) => {
      const result = call.name === 'ResolveThreadInteraction' ? toolResults.get(call.id) : undefined;
      const outcome = result === undefined ? undefined : recordFrom(messageText(result));
      if (outcome?.['resolved'] !== true || outcome['thread_id'] !== threadId) return [];
      const answers = recordFrom(call.arguments)?.['answers'];
      return isRecord(answers) ? Object.keys(answers).map(shownQuestion) : [];
    });
  }));
}

function withoutCoordinatorAnswer(
  entry: Readonly<Record<string, unknown>>,
  coordinatorAnswered: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  if (entry['kind'] !== 'question') return entry;
  const questions = entry['questions'] as readonly { readonly question: string }[];
  return questions.some(({ question }) => coordinatorAnswered.has(question))
    ? { ...entry, role: 'direct-parent-instruction', answeredBy: 'coordinator' }
    : entry;
}

function merge(own: readonly Placed[], chat: readonly Placed[]): unknown[] {
  const merged: unknown[] = [];
  let next = 0;
  for (const item of chat) {
    const place = own.findLastIndex((entry) => entry.from <= item.from) + 1;
    while (next < place) merged.push(own[next++]!.entry);
    const known = own.every((entry, index) =>
      !isUserDecision(entry.entry) || (index < next ? entry.to < item.from : item.to < entry.from));
    merged.push(known ? item.entry : { ...item.entry, order: 'unknown' });
  }
  return [...merged, ...own.slice(next).map(({ entry }) => entry)];
}

function isUserDecision(entry: Readonly<Record<string, unknown>>): boolean {
  return entry['role'] === 'human-instruction' || entry['outcome'] === 'approved' || entry['outcome'] === 'rejected';
}

function succeeded(result: { readonly isError?: boolean; readonly attributes?: { readonly isError?: true } } | undefined): boolean {
  return result !== undefined && result.isError !== true && result.attributes?.isError !== true;
}

function recordFrom(json: string | null): Readonly<Record<string, unknown>> | undefined {
  if (json === null) return undefined;
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
