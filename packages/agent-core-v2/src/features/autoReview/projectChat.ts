import type { Message, TextPart, UserMessage } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart, sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import {
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
} from '#/agent/contextMemory/compactionRetention';
import type { ContextMessage, ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { contextFromHistoryEntry } from '#/agent/loop/history';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IBashParserService } from '#/app/bashParser/bashParser';
import { isFromUser, replyTarget, userWordsOf } from '#/features/project/forwardedWords';
import type { ProjectThreadRecord } from '#/features/project/projectTypes';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import type { ReviewedInstructions } from '#/features/project/projectStore';
import type { IWireService } from '#/wire/wire';

import {
  authorizationRole,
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
export const INSTRUCTIONS_MAX_CHARS = 16_000;
const MAX_BRANCHES = 50;
const COORDINATOR_ROLE = 'direct-parent-instruction';

/** Something was written or decided between the two; both are the same when the time is known. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** A conversation as its agent holds it now. */
export interface Conversation {
  readonly messages: readonly ContextMessage[];
  /** Accepted, but not taken up by a turn yet. */
  readonly waiting: readonly ContextMessage[];
  /** By the id of a message or a tool call. */
  readonly times: ReadonlyMap<string, Span>;
}

interface PlacedSpan extends Span {
  /** Where it goes among the others: the best guess when the time is not known. */
  readonly at: number;
}

interface Placed extends PlacedSpan {
  readonly entry: Readonly<Record<string, unknown>>;
}

interface ChatItem extends Placed {
  /** What ForwardMessage would copy of it; unset for what the user did not write as a message. */
  readonly forwardable?: string;
}

export function conversationOf(
  loop: Pick<IAgentLoopService, 'history' | 'rawHistory' | 'snapshot' | 'loop'>,
  wire: Pick<IWireService, 'readJournalChain'>,
): Conversation {
  const messages = loop.history();
  const taken = new Set(messages.flatMap((message) => message.id ?? []));
  const waiting = new Map<string, UserMessage>();
  for (const entry of [...loop.loop.state.inbox.notify, ...loop.snapshot().queue]) {
    const id = entry.attributes?.promptId;
    if (id !== undefined && !taken.has(id)) waiting.set(id, entry);
  }
  return {
    messages,
    waiting: [...waiting.values()].map((entry) => contextFromHistoryEntry(entry)),
    times: new Map([...journalTimes(wire), ...writingTimes([...loop.rawHistory(), ...waiting.values()])]),
  };
}

/** When the user sent each message. A restart and a compaction drop these times. */
function writingTimes(entries: readonly Message[]): (readonly [string, Span])[] {
  return entries.flatMap((entry) => {
    if (entry.role !== 'user') return [];
    const { promptId, createdAt } = entry.attributes ?? {};
    const time = createdAt === undefined ? Number.NaN : Date.parse(createdAt);
    return promptId === undefined || !Number.isFinite(time) ? [] : [[promptId, { from: time, to: time }] as const];
  });
}

/** What the journal still knows: when a turn took a message, which may have waited before, and when a tool call ran. */
function journalTimes(wire: Pick<IWireService, 'readJournalChain'>): ReadonlyMap<string, Span> {
  const times = new Map<string, Span>();
  for (const { type, time, message, event } of wire.readJournalChain()) {
    if (time === undefined) continue;
    if (type === 'context.append_message' && isRecord(message) && typeof message['id'] === 'string') {
      if (!times.has(message['id'])) times.set(message['id'], { from: Number.NEGATIVE_INFINITY, to: time });
    } else if (type === 'context.append_loop_event' && isRecord(event) && typeof event['toolCallId'] === 'string') {
      const id = event['toolCallId'];
      if (event['type'] === 'tool.call') times.set(id, { from: time, to: Number.POSITIVE_INFINITY });
      if (event['type'] === 'tool.result') times.set(id, { from: times.get(id)?.from ?? Number.NEGATIVE_INFINITY, to: time });
    }
  }
  return times;
}

/**
 * Messages that hold the brief of the thread but are stored as messages of the user, as earlier versions did when a
 * thread started without its first message. The journal has the whole text, also when compaction shortened it.
 */
export function briefMessageIds(wire: Pick<IWireService, 'readJournalChain'>, brief: string): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const { type, message } of wire.readJournalChain()) {
    if (type !== 'context.append_message' || !isRecord(message) || typeof message['id'] !== 'string') continue;
    const { origin, content } = message;
    if (!isRecord(origin) || origin['kind'] !== 'user' || !Array.isArray(content) || !isRecord(content[0])) continue;
    const text = content[0]['text'];
    if (typeof text !== 'string' || !text.endsWith(`\n\n${brief}`)) continue;
    const heading = text.slice(0, -brief.length).trimEnd().split('\n').at(-1);
    if (heading?.startsWith('# ') === true) ids.add(message['id']);
  }
  return ids;
}

/**
 * The history for a review in a project thread: its own conversation, and what the user wrote in the project chat at
 * the place in time where it was written. `chat` is undefined when the project chat cannot be read.
 */
export function projectThreadHistory(
  thread: Pick<Conversation, 'messages' | 'times'> & { readonly threadId: string; readonly briefIds?: ReadonlySet<string> },
  chat: Conversation | undefined,
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
): unknown[] {
  const { threadId, briefIds } = thread;
  const chatItems = chat === undefined ? [unreadableChat()] : capped(chatItemsOf(chat));
  const forwarded = new Set<ChatItem>();
  const coordinatorAnswered = chat === undefined ? new Set<string>() : questionsAnsweredByCoordinator(chat.messages, threadId);
  const spans = spansOf(thread.messages, thread.times);
  const own = historyEntries(thread.messages, bashParser, callDecisions).flatMap((entries, index): Placed[] => {
    const message = thread.messages[index]!;
    const span = spans[index]!;
    const relayed = projectMessageOf(message);
    const added = relayed === undefined ? [] : coordinatorEntries(message, relayed, span, chatItems, forwarded);
    return [...added, ...entries].map((entry) => ({
      ...span,
      entry: briefIds?.has(message.id ?? '') === true
        ? { kind: 'instruction', role: COORDINATOR_ROLE, content: (entry as Placed['entry'])['content'] }
        : withoutCoordinatorAnswer(entry as Placed['entry'], coordinatorAnswered),
    }));
  });
  return merge(own, chatItems.map((item) => (forwarded.has(item) ? { ...item, entry: { ...item.entry, forwardedHere: true } } : item)));
}

export interface SubSessionWords {
  readonly title: string;
  /** Undefined when it cannot be read. */
  readonly conversation: Conversation | undefined;
  readonly briefIds: ReadonlySet<string>;
}

/**
 * The coordinator's own conversation, with the question that each message of the user answers and with what waits to be
 * read, and what the user wrote in the sub-sessions at the place in time where it was written.
 */
export function coordinatorHistory(
  { messages, waiting, times }: Conversation,
  subSessions: readonly SubSessionWords[],
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
): unknown[] {
  const all = [...messages, ...waiting];
  const spans = spansOf(all, times);
  const own = historyEntries(all, bashParser, callDecisions).flatMap((entries, index): Placed[] => {
    const message = all[index]!;
    const span = spans[index]!;
    if (isOmissionNote(message)) return [{ ...span, entry: { ...omission('Compaction left out user messages here.'), source: 'conversation' } }];
    const replyTo = isFromUser(message) && index < messages.length ? replyTarget(messages, index, userWordsOf(message).text) : undefined;
    return entries.map((entry) => ({ ...span, entry: { ...(entry as Placed['entry']), ...(replyTo === undefined ? {} : { replyTo }) } }));
  });
  const elsewhere = subSessions.flatMap(({ title, conversation, briefIds }) => {
    const unread = { ...unreadableChat(), entry: omission('What the user wrote in this sub-session could not be read.') };
    const items =
      conversation === undefined
        ? [unread]
        : capped(chatItemsOf({ ...conversation, messages: conversation.messages.filter(({ id }) => id === undefined || !briefIds.has(id)) }));
    return items.map((item) => ({ ...item, entry: { ...item.entry, source: 'sub-session', subSession: title } }));
  });
  return merge(own, elsewhere.toSorted((a, b) => (a.at === b.at ? 0 : a.at - b.at)));
}

/**
 * The user's standing Instructions of the project. They count as the user's words only when the app recorded that the
 * user saved exactly this text and the reviewer sees all of it; otherwise only as a constraint. `undefined` when they
 * cannot be read.
 */
export function projectInstructionsEntries(instructions: ReviewedInstructions | undefined): unknown[] {
  if (instructions?.text.trim() === '') return [];
  const full: TextPart[] = [{ type: 'text', text: instructions?.text ?? 'The Instructions of the project could not be read.' }];
  const cut = shortened(full, INSTRUCTIONS_MAX_CHARS);
  const verified = instructions?.verified === true;
  return [{
    kind: 'instruction',
    source: 'project-instructions',
    role: verified && cut === undefined ? 'human-instruction' : 'constraint',
    ...(verified ? {} : { unverified: true }),
    content: cut ?? full,
    ...(cut === undefined ? {} : { truncated: true }),
  }];
}

/** Which branches the app gave to the sub-sessions of the project, so that "your own branch" can be checked. */
export function branchEntries(threads: readonly ProjectThreadRecord[], threadId: string): unknown[] {
  const branches = threads.flatMap(({ id, workspace }) =>
    workspace?.kind === 'worktree' && workspace.branch !== undefined ? [{ id, branch: workspace.branch }] : []);
  if (branches.length === 0) return [];
  const own = branches.find(({ id }) => id === threadId)?.branch;
  const others = branches.flatMap(({ id, branch }) => (id === threadId ? [] : [branch])).slice(-MAX_BRANCHES);
  return [{
    kind: 'branches',
    role: 'fact',
    ...(own === undefined ? {} : { thisSubSession: own }),
    ...(others.length === 0 ? {} : { otherSubSessions: others }),
  }];
}

function spansOf(messages: readonly ContextMessage[], times: Conversation['times']): PlacedSpan[] {
  let latest = Number.NEGATIVE_INFINITY;
  return messages.map((message) => {
    const span = timeOf(message, times) ?? {
      // A message of the user may have waited while the agent worked, so it can be older than what stands before it.
      from: message.role === 'user' ? Number.NEGATIVE_INFINITY : latest,
      to: Number.POSITIVE_INFINITY,
    };
    const at = Number.isFinite(span.to) ? span.to : latest;
    latest = Math.max(latest, at);
    return { ...span, at };
  });
}

function timeOf(message: ContextMessage, times: Conversation['times']): Span | undefined {
  if (message.role !== 'assistant') return message.id === undefined ? undefined : times.get(message.id);
  const calls = message.toolCalls.map((call) => times.get(call.id));
  if (calls.length === 0 || calls.includes(undefined)) return undefined;
  return { from: Math.min(...calls.map((call) => call!.from)), to: Math.max(...calls.map((call) => call!.to)) };
}

function chatItemsOf(chat: Conversation): ChatItem[] {
  const { messages, waiting } = chat;
  const questions = questionEntries(messages);
  const spans = spansOf(messages, chat.times);
  const items = messages.flatMap((message, index): ChatItem[] => {
    const span = spans[index]!;
    if (isOmissionNote(message)) return [{ ...span, entry: omission('Compaction left out user messages here.') }];
    return [
      ...questions[index]!.map((entry) => ({ ...span, entry: { source: 'project-chat', ...(entry as object) } })),
      ...userItem(message, span, (text) => replyTarget(messages, index, text)),
    ];
  });
  const waitingSpans = spansOf(waiting, chat.times);
  return [...items, ...waiting.flatMap((message, index) => userItem(message, waitingSpans[index]!, () => undefined))]
    .toSorted((a, b) => (a.at === b.at ? 0 : a.at - b.at));
}

function userItem(message: ContextMessage, span: PlacedSpan, answered: (text: string) => string | undefined): ChatItem[] {
  if (message.role !== 'user') return [];
  const role = authorizationRole(message);
  if (role !== 'human-instruction' && role !== 'constraint') return [];
  const parts = message.content.flatMap(reviewPart);
  if (parts.length === 0) return [];
  const content = shortened(parts);
  const text = isFromUser(message) ? userWordsOf(message).text : undefined;
  const replyTo = text === undefined ? undefined : answered(text);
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
    ...(text === undefined ? {} : { forwardable: text }),
  }];
}

function shortened(parts: readonly TextPart[], max = CHAT_MESSAGE_MAX_CHARS): TextPart[] | undefined {
  const text = parts.map((part) => part.text).join('\n');
  if (text.length <= max) return undefined;
  const head = sliceOnCodePointBoundary(text, max / 2);
  const tail = text.slice(codePointBoundaryStart(text, text.length - max / 2));
  return [{ type: 'text', text: `${head}\n[… ${String(text.length - head.length - tail.length)} characters left out …]\n${tail}` }];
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
      at: Math.max(...dropped.map((item) => item.at)),
      entry: omission(`${String(start)} older entries of the project chat are not shown.`),
    },
    ...items.slice(start),
  ];
}

function omission(text: string): ChatItem['entry'] {
  return { kind: 'omission', source: 'project-chat', role: 'constraint', content: [{ type: 'text', text }] };
}

function unreadableChat(): ChatItem {
  const entry = omission('The project chat could not be read.');
  return { from: Number.NEGATIVE_INFINITY, to: Number.POSITIVE_INFINITY, at: Number.NEGATIVE_INFINITY, entry };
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
  if (origin.forwarded === true) {
    const original = originalOf(message, origin, span, chatItems);
    if (original !== undefined) {
      forwarded.add(original);
      if (origin.note === undefined) return [];
      return [{ kind: 'instruction', role: COORDINATOR_ROLE, content: [{ type: 'text', text: `Note from Coordinator: ${origin.note}` }] }];
    }
  }
  const content = message.content.flatMap(reviewPart);
  if (content.length === 0) return [];
  return [{ kind: 'instruction', role: COORDINATOR_ROLE, ...(origin.forwarded === true ? { unverifiedForward: true } : {}), content }];
}

function originalOf(
  message: ContextMessage,
  origin: ProjectMessageOrigin,
  span: Span,
  chatItems: readonly ChatItem[],
): ChatItem | undefined {
  // Attachments and the quoted question of the coordinator are parts of their own.
  const [first] = message.content;
  const text = first?.type === 'text' ? first.text : '';
  const note = origin.note === undefined ? '' : ` — Note from Coordinator: ${origin.note}`;
  const prefix = `[Forwarded from User via ${origin.fromLabel}${note}]\n\n`;
  if (!text.startsWith(prefix) || text.length === prefix.length) return undefined;
  const copied = text.slice(prefix.length);
  const same = chatItems.filter((item) => item.forwardable === copied && item.from <= span.to);
  if (same.length <= 1) return same[0];
  // The same words more than once: the newest one, if the times tell which that is.
  return span.from === span.to && same.every((item) => item.from === item.to) ? same.at(-1) : undefined;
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
    ? { ...entry, role: COORDINATOR_ROLE, answeredBy: 'coordinator' }
    : entry;
}

function merge(own: readonly Placed[], chat: readonly Placed[]): unknown[] {
  const merged: unknown[] = [];
  let next = 0;
  for (const item of chat) {
    const place = own.findLastIndex((entry) => entry.at <= item.at) + 1;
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
