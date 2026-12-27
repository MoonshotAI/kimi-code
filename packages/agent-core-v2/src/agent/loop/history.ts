import type { ContextMessage } from '#/agent/contextMemory/types';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type {
  AssistantMessageAttributes,
  Message,
  MessageAttributes,
  ToolMessageAttributes,
  UserMessage,
  UserMessageAttributes,
} from '@moonshot-ai/core/llm/message';
import { emptyUsage, toPublicUsage } from '@moonshot-ai/core/llm/usage';

export const EMPTY_LOOP_PROMPT: UserMessage = { role: 'user', content: [] };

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
      const content = entry.note === undefined
        ? entry.content
        : [...entry.content, { type: 'text' as const, text: entry.note }];
      return {
        role: 'tool',
        content,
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
  let content = entry.content;
  if (entry.role === 'tool' && note !== undefined) {
    const last = content.at(-1);
    if (last?.type === 'text' && last.text === note) {
      content = content.slice(0, -1);
    } else if (note.length > 0 && last?.type === 'text' && last.text.endsWith(`\n${note}`)) {
      const text = last.text.slice(0, -(note.length + 1));
      content = text.length === 0 ? content.slice(0, -1) : [...content.slice(0, -1), { ...last, text }];
    }
  }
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
