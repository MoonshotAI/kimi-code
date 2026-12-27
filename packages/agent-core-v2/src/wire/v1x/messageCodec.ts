import type {
  AssistantMessageAttributes,
  ContentPart,
  Message,
  MessageAttributes,
  ToolMessageAttributes,
  UserMessageAttributes,
} from '@moonshot-ai/core/llm/message';
import { emptyUsage, toPublicUsage } from '@moonshot-ai/core/llm/usage';

import type { ContextMessage } from '#/agent/contextMemory/types';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import {
  fromCoreMessage,
  fromCorePart,
  historyRecordFromPersistent,
  historyRecordToPersistent,
  toCoreMessage,
  toCorePart,
  type ContentPart as LegacyContentPart,
} from '#human/message';
import { HUMAN_AGENT_DOMAIN, humanEventType } from '../human';
import {
  fromLlmMessage,
  toLlmMessage,
  type Message as LegacyContractMessage,
} from '../message';
import type { WireRecord } from '../record';

type UnknownRecord = Record<string, unknown>;

const CONTEXT_MESSAGE_FIELDS = [
  'id',
  'providerMessageId',
  'name',
  'origin',
  'isError',
  'partial',
  'toolCallDisplays',
  'note',
  'usage',
  'llmTiming',
  'durationMs',
] as const;

function isUnknownRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fromPersistentPart(part: unknown): ContentPart {
  return toCorePart(part as LegacyContentPart);
}

export function toPersistentContextMessage(message: Message): UnknownRecord {
  const legacy = fromLlmMessage(fromCoreMessage(message));
  const output: UnknownRecord = { ...legacy };
  const source = message as unknown as UnknownRecord;
  for (const key of CONTEXT_MESSAGE_FIELDS) {
    if (source[key] !== undefined) output[key] = source[key];
  }
  return output;
}

export type LegacyContextMessage = LegacyContractMessage & Partial<Omit<ContextMessage, 'role' | 'content'>>;

export function contextMessageFromLegacy(message: LegacyContextMessage): ContextMessage {
  return fromPersistentContextMessage(message) as unknown as ContextMessage;
}

export function fromPersistentContextMessage(message: unknown): UnknownRecord {
  const source = message as LegacyContractMessage & UnknownRecord;
  const output: UnknownRecord = { ...toCoreMessage(toLlmMessage(source)) };
  for (const key of CONTEXT_MESSAGE_FIELDS) {
    if (source[key] !== undefined) output[key] = source[key];
  }
  return output;
}

function toPersistentLoopEvent(event: unknown): unknown {
  if (!isUnknownRecord(event)) return event;
  if (event['type'] === 'content.part') {
    return { ...event, part: fromCorePart(event['part'] as ContentPart) };
  }
  if (event['type'] === 'tool.result' && isUnknownRecord(event['result'])) {
    const result = event['result'];
    const output = result['output'];
    if (Array.isArray(output)) {
      return {
        ...event,
        result: { ...result, output: output.map((part) => fromCorePart(part as ContentPart)) },
      };
    }
  }
  return event;
}

function fromPersistentLoopEvent(event: unknown): unknown {
  if (!isUnknownRecord(event)) return event;
  if (event['type'] === 'content.part') {
    return { ...event, part: fromPersistentPart(event['part']) };
  }
  if (event['type'] === 'tool.result' && isUnknownRecord(event['result'])) {
    const result = event['result'];
    const output = result['output'];
    if (Array.isArray(output)) {
      return { ...event, result: { ...result, output: output.map(fromPersistentPart) } };
    }
  }
  return event;
}

function toPersistentHistoryMessage(message: Message): UnknownRecord {
  const output = toPersistentContextMessage(message);
  if (!Array.isArray(output['content'])) return output;
  output['content'] = message.content.map((part, index) => {
    const converted = (output['content'] as unknown[])[index];
    return part.type === 'text' && part.contentType !== undefined && isUnknownRecord(converted)
      ? { ...converted, contentType: part.contentType }
      : converted;
  });
  return output;
}

function fromPersistentHistoryMessage(message: unknown): UnknownRecord {
  const output = fromPersistentContextMessage(message);
  if (!isUnknownRecord(message) || !Array.isArray(message['content']) || !Array.isArray(output['content'])) {
    return output;
  }
  output['content'] = (output['content'] as unknown[]).map((part, index) => {
    const source = (message['content'] as unknown[])[index];
    return isUnknownRecord(source) && typeof source['contentType'] === 'string' && isUnknownRecord(part)
      ? { ...part, contentType: source['contentType'] }
      : part;
  });
  return output;
}

export function toPersistentWireRecord(record: WireRecord): WireRecord {
  const humanType = humanEventType(record.type, HUMAN_AGENT_DOMAIN);
  if (humanType !== undefined) {
    return historyRecordToPersistent(humanType, record) as WireRecord;
  }
  if (record.type === 'context.append_message') {
    return {
      ...record,
      message: toPersistentHistoryMessage(record['message'] as Message),
    };
  }
  if (record.type === 'context.append_loop_event') {
    return { ...record, event: toPersistentLoopEvent(record['event']) };
  }
  if (record.type === 'context.apply_compaction' && isUnknownRecord(record['summary'])) {
    return { ...record, summary: toPersistentContextMessage(record['summary'] as unknown as Message) };
  }
  return record;
}

export function fromPersistentWireRecord(record: WireRecord): WireRecord {
  const humanType = humanEventType(record.type, HUMAN_AGENT_DOMAIN);
  if (humanType !== undefined) {
    return historyRecordFromPersistent(humanType, record) as WireRecord;
  }
  if (record.type === 'context.append_message') {
    return { ...record, message: fromPersistentHistoryMessage(record['message']) };
  }
  if (record.type === 'context.append_loop_event') {
    return { ...record, event: fromPersistentLoopEvent(record['event']) };
  }
  if (record.type === 'context.apply_compaction' && isUnknownRecord(record['summary'])) {
    return { ...record, summary: fromPersistentContextMessage(record['summary']) };
  }
  return record;
}

function compactAttributes<T extends object>(attributes: T): T | undefined {
  const entries = Object.entries(attributes).filter(([, value]) => value !== undefined);
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as T);
}

function historyEntryFromContextPreservingToolNotes(entry: ContextMessage): Message {
  const base: MessageAttributes = {
    origin: entry.origin,
    partial: entry.partial === true ? true : undefined,
    llmTiming: entry.llmTiming,
    note: entry.note,
    durationMs: entry.durationMs,
  };
  switch (entry.role) {
    case 'system': {
      const attributes = compactAttributes(base);
      return {
        role: 'system',
        content: entry.content,
        ...(entry.tools === undefined ? {} : { tools: entry.tools }),
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
    case 'user': {
      const attributes = compactAttributes<UserMessageAttributes>({
        ...base,
        promptId: entry.id,
      });
      return {
        role: 'user',
        content: entry.content,
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
    case 'assistant': {
      const attributes = compactAttributes<AssistantMessageAttributes>({
        ...base,
        messageId: entry.providerMessageId,
        usage: entry.usage === undefined
          ? (entry.partial === true ? undefined : emptyUsage())
          : toPublicUsage(entry.usage),
      });
      return {
        role: 'assistant',
        content: entry.content,
        toolCalls: entry.toolCalls,
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
    case 'tool': {
      const attributes = compactAttributes<ToolMessageAttributes>({
        ...base,
        isError: entry.isError === true ? true : undefined,
      });
      return {
        role: 'tool',
        content: entry.content,
        toolCallId: entry.toolCallId,
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
  }
}

export function historyFromContextPreservingToolNotes(
  messages: readonly ContextMessage[],
): Message[] {
  return messages.map(historyEntryFromContextPreservingToolNotes);
}

export function projectionInputFromContext(messages: readonly ContextMessage[]): Message[] {
  return messages.map((entry) => {
    const partial = entry.partial === true ? { partial: true as const } : {};
    const note = entry.note === undefined ? {} : { note: entry.note };
    const durationMs = entry.durationMs === undefined ? {} : { durationMs: entry.durationMs };
    if (entry.role === 'tool') {
      if (entry.partial !== true && entry.note === undefined && entry.durationMs === undefined && entry.isError !== true) {
        return entry;
      }
      const isError = entry.isError === true ? { isError: true as const } : {};
      return { ...entry, attributes: { ...entry.attributes, ...partial, ...note, ...durationMs, ...isError } };
    }
    if (entry.partial !== true && entry.note === undefined && entry.durationMs === undefined) return entry;
    return { ...entry, attributes: { ...entry.attributes, ...partial, ...note, ...durationMs } };
  });
}

export function toLegacyContextMessage(entry: Message): LegacyContextMessage {
  const context = contextFromHistoryEntry(entry) as unknown as UnknownRecord;
  const output: UnknownRecord = { ...fromLlmMessage(fromCoreMessage(entry)) };
  for (const key of CONTEXT_MESSAGE_FIELDS) {
    if (context[key] !== undefined) output[key] = context[key];
  }
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value !== undefined)) as unknown as LegacyContextMessage;
}

export function contextFromHistoryEntry(
  entry: Message,
  toolCallDisplays?: Record<string, ToolInputDisplay>,
): ContextMessage {
  const attributes = entry.attributes as {
    readonly promptId?: string;
    readonly origin?: ContextMessage['origin'];
    readonly messageId?: string;
    readonly usage?: ContextMessage['usage'];
    readonly isError?: true;
    readonly partial?: true;
    readonly llmTiming?: ContextMessage['llmTiming'];
    readonly note?: string;
    readonly durationMs?: number;
  } | undefined;
  const legacy = entry as ContextMessage;
  const displays = toolCallDisplays !== undefined && Object.keys(toolCallDisplays).length > 0
    ? toolCallDisplays
    : undefined;
  const note = attributes?.note ?? legacy.note;
  const content = entry.content;
  const { attributes: _attributes, ...coreMessage } = entry;
  return Object.fromEntries(
    Object.entries({
      ...coreMessage,
      content,
      id: attributes?.promptId ?? legacy.id,
      origin: attributes?.origin ?? legacy.origin,
      providerMessageId: attributes?.messageId ?? legacy.providerMessageId,
      usage: attributes?.usage === undefined ? undefined : toPublicUsage(attributes.usage),
      isError: attributes?.isError ?? legacy.isError,
      partial: attributes?.partial ?? legacy.partial,
      llmTiming: attributes?.llmTiming ?? legacy.llmTiming,
      note,
      durationMs: attributes?.durationMs ?? legacy.durationMs,
      toolCallDisplays: displays,
    }).filter(([, value]) => value !== undefined),
  ) as ContextMessage;
}
