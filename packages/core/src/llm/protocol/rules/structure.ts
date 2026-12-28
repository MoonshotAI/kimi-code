import {
  hasPassthrough,
  isVacuousContentPart,
  renderToolResultForModel,
  type ContentPart,
  type Message,
  type ToolMessage,
} from '#/llm/message';
import type { LlmNoticeSink } from '#/llm/response';
import { SyntaxRequestFormatError } from '../errors';

export interface StructureRepairOptions {
  readonly report?: LlmNoticeSink;
  readonly renderWallTime?: (toolName: string) => boolean;
}

interface LegacyMessageFields {
  readonly partial?: boolean;
  readonly isError?: boolean;
  readonly note?: string;
  readonly durationMs?: number;
}

function legacyFieldsOf(message: Message): LegacyMessageFields {
  return message as Message & LegacyMessageFields;
}

function isPartialMessage(message: Message): boolean {
  return legacyFieldsOf(message).partial === true || message.attributes?.partial === true;
}

function sameMessages(left: readonly Message[], right: readonly Message[]): boolean {
  return left.length === right.length && left.every((message, index) => message === right[index]);
}

function isBlankText(
  part: ContentPart,
  preserveSignedBlankText = true,
  passthroughKey?: string | null,
): boolean {
  if (part.type !== 'text') return false;
  const signedByPassthrough = passthroughKey === null
    ? false
    : hasPassthrough(part.passthrough, passthroughKey);
  return !signedByPassthrough &&
    (!preserveSignedBlankText || part.meta?.['thought_signature_b64'] === undefined) &&
    part.text.trim().length === 0;
}

function dropBlankText(
  message: Message,
  report: LlmNoticeSink | undefined,
  preserveSignedBlankText: boolean,
  passthroughKey?: string | null,
): readonly ContentPart[] {
  const blank = (part: ContentPart): boolean => isBlankText(part, preserveSignedBlankText, passthroughKey);
  if (!message.content.some(blank)) return message.content;
  const kept: ContentPart[] = [];
  for (const part of message.content) {
    if (!blank(part)) {
      kept.push(part);
      continue;
    }
    if (part.type === 'text' && part.text.length > 0) {
      report?.({
        code: 'whitespace_text_dropped',
        message: `Dropped a whitespace-only text part from a ${message.role} message.`,
        data: { role: message.role },
      });
    }
  }
  return kept;
}

function carriesStructure(message: Message): boolean {
  if (message.role === 'assistant') return message.toolCalls.length > 0;
  if (message.role === 'system') return (message.tools?.length ?? 0) > 0;
  return message.role === 'tool';
}

export function cleanMessages(
  messages: readonly Message[],
  report: LlmNoticeSink,
  preserveSignedBlankText: boolean,
  passthroughKey?: string | null,
): readonly Message[] {
  const out: Message[] = [];
  for (const message of messages) {
    const content = dropBlankText(message, report, preserveSignedBlankText, passthroughKey);
    if (!carriesStructure(message)) {
      if (content.length === 0) continue;
      if (content.every(isVacuousContentPart)) {
        report({
          code: 'vacuous_message_dropped',
          message: `Dropped a ${message.role} message without meaningful content.`,
          data: { role: message.role },
        });
        continue;
      }
    }
    out.push(content === message.content ? message : { ...message, content: [...content] });
  }
  return sameMessages(out, messages) ? messages : out;
}

interface SliceLayout {
  readonly sizing: boolean;
  readonly lastNonToolIndex: number;
}

interface AttachedResult {
  readonly source: ToolMessage;
  readonly content: readonly ContentPart[];
}

const INTERRUPTED_RESULT = Symbol('interruptedResult');

interface PendingCall {
  readonly callId: string;
  result: AttachedResult | typeof INTERRUPTED_RESULT | undefined;
  foreignBetween: boolean;
}

interface Exchange {
  readonly source: Message;
  readonly content: readonly ContentPart[];
  readonly ownerIndex: number;
  readonly pending: PendingCall[];
}

type Block =
  | {
      readonly kind: 'message';
      readonly source: Message;
      readonly content: readonly ContentPart[];
    }
  | { readonly kind: 'exchange'; readonly exchange: Exchange };

export function projectMessages(
  messages: readonly Message[],
  options: StructureRepairOptions = {},
): readonly Message[] {
  const layout = sliceLayout(messages);
  return flattenBlocks(pairBlocks(messages, layout, options), layout, options);
}

export function projectMessagesStrict(
  messages: readonly Message[],
  options: StructureRepairOptions = {},
): readonly Message[] {
  const projected = projectMessages(messages, options);
  return dropLeadingNonUserMessages(
    mergeConsecutiveAssistantMessages(dedupeDuplicateToolCalls(projected, options), options),
    options,
  );
}

function sliceLayout(messages: readonly Message[]): SliceLayout {
  let sizing = true;
  let lastNonToolIndex = -1;
  for (const [index, message] of messages.entries()) {
    if (isPartialMessage(message) || message.role === 'tool') continue;
    lastNonToolIndex = index;
    if (message.role === 'assistant') sizing = false;
  }
  return { sizing, lastNonToolIndex };
}

function pairBlocks(
  messages: readonly Message[],
  layout: SliceLayout,
  options: StructureRepairOptions,
): Block[] {
  const blocks: Block[] = [];
  const openCalls = new Map<string, { exchange: Exchange; pending: PendingCall }>();
  const toolNames = new Map<string, string>();
  const report = options.report;

  const markForeignBetween = (): void => {
    for (const { pending } of openCalls.values()) pending.foreignBetween = true;
  };

  for (const [index, message] of messages.entries()) {
    if (isPartialMessage(message)) continue;
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) toolNames.set(call.id, call.name);
    }
    if (message.role === 'tool' && !layout.sizing) {
      if (message.toolCallId === undefined) continue;
      const open = openCalls.get(message.toolCallId);
      if (open === undefined) {
        markForeignBetween();
        report?.({
          code: 'orphan_tool_result_dropped',
          message: `Dropped an orphan result for unknown tool call '${message.toolCallId}'.`,
          data: { toolCallId: message.toolCallId },
        });
        continue;
      }
      openCalls.delete(message.toolCallId);
      open.pending.result = { source: message, content: projectedContent(message, toolNames, options) };
      if (open.pending.foreignBetween) {
        report?.({
          code: 'tool_result_reordered',
          message: `Moved the result of tool call '${message.toolCallId}' next to its call.`,
          data: { toolCallId: message.toolCallId },
        });
      }
      continue;
    }

    const content = projectedContent(message, toolNames, options);
    const toolCalls = message.role === 'assistant' ? message.toolCalls : [];
    if (toolCalls.length === 0 && !hasDeclaredTools(message)) {
      if (content.length === 0) continue;
      if (content.every(isVacuousContentPart)) {
        report?.({
          code: 'vacuous_message_dropped',
          message: `Dropped a ${message.role} message without meaningful content.`,
          data: { role: message.role },
        });
        continue;
      }
    }
    markForeignBetween();
    if (toolCalls.length === 0) {
      blocks.push({ kind: 'message', source: message, content });
      continue;
    }

    const exchange: Exchange = { source: message, content, ownerIndex: index, pending: [] };
    blocks.push({ kind: 'exchange', exchange });
    for (const call of toolCalls) {
      const superseded = openCalls.get(call.id);
      if (superseded !== undefined) {
        superseded.pending.result = INTERRUPTED_RESULT;
        report?.({
          code: 'tool_result_synthesized',
          message: `Synthesized an interrupted result for superseded tool call '${call.id}'.`,
          data: {
            toolCallId: call.id,
            trailing: superseded.exchange.ownerIndex >= layout.lastNonToolIndex,
          },
        });
      }
      const pending: PendingCall = { callId: call.id, result: undefined, foreignBetween: false };
      exchange.pending.push(pending);
      openCalls.set(call.id, { exchange, pending });
    }
  }
  return blocks;
}

function flattenBlocks(
  blocks: readonly Block[],
  layout: SliceLayout,
  options: StructureRepairOptions,
): Message[] {
  const out: Message[] = [];
  for (const block of blocks) {
    if (block.kind === 'message') {
      out.push(toCoreMessage(block.source, block.content));
      continue;
    }
    const { exchange } = block;
    out.push(toCoreMessage(exchange.source, exchange.content));
    for (const pending of exchange.pending) {
      if (pending.result === undefined) {
        out.push(createInterruptedToolResult(pending.callId));
        options.report?.({
          code: 'tool_result_synthesized',
          message: `Synthesized an interrupted result for unanswered tool call '${pending.callId}'.`,
          data: {
            toolCallId: pending.callId,
            trailing: exchange.ownerIndex >= layout.lastNonToolIndex,
          },
        });
      } else if (pending.result === INTERRUPTED_RESULT) {
        out.push(createInterruptedToolResult(pending.callId));
      } else {
        out.push(toCoreMessage(pending.result.source, pending.result.content));
      }
    }
  }
  return out;
}

function dedupeDuplicateToolCalls(
  messages: readonly Message[],
  options: StructureRepairOptions,
): Message[] {
  const seenToolCallIds = new Set<string>();
  const keptToolResultIndexes = new Map<string, number>();
  const out: Message[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      const kept = message.toolCalls.filter((toolCall) => {
        if (!seenToolCallIds.has(toolCall.id)) {
          seenToolCallIds.add(toolCall.id);
          return true;
        }
        options.report?.({
          code: 'duplicate_tool_call_dropped',
          message: `Dropped duplicate tool call '${toolCall.id}'.`,
          data: { toolCallId: toolCall.id },
        });
        return false;
      });
      if (kept.length === message.toolCalls.length) {
        out.push(message);
      } else if (kept.length > 0 || !message.content.every(isVacuousContentPart)) {
        out.push({ ...message, toolCalls: kept });
      } else if (message.content.length > 0) {
        options.report?.({
          code: 'vacuous_message_dropped',
          message: `Dropped a ${message.role} message without meaningful content.`,
          data: { role: message.role },
        });
      }
      continue;
    }
    if (message.role === 'tool' && message.toolCallId !== undefined) {
      const previousIndex = keptToolResultIndexes.get(message.toolCallId);
      if (previousIndex !== undefined) {
        if (isInterruptedToolResult(out[previousIndex]) && !isInterruptedToolResult(message)) {
          out[previousIndex] = message;
        } else {
          options.report?.({
            code: 'duplicate_tool_result_dropped',
            message: `Dropped duplicate result for tool call '${message.toolCallId}'.`,
            data: { toolCallId: message.toolCallId },
          });
        }
        continue;
      }
      keptToolResultIndexes.set(message.toolCallId, out.length);
    }
    out.push(message);
  }
  return out;
}

function mergeConsecutiveAssistantMessages(
  messages: readonly Message[],
  options: StructureRepairOptions,
): Message[] {
  const out: Message[] = [];
  for (const message of messages) {
    const previous = out.at(-1);
    if (previous !== undefined && previous.role === 'assistant' && message.role === 'assistant') {
      out[out.length - 1] = {
        ...previous,
        content: [...previous.content, ...message.content],
        toolCalls: [...previous.toolCalls, ...message.toolCalls],
      };
      options.report?.({
        code: 'consecutive_assistants_merged',
        message: 'Merged consecutive assistant messages.',
      });
      continue;
    }
    out.push(message);
  }
  return out;
}

function dropLeadingNonUserMessages(
  messages: readonly Message[],
  options: StructureRepairOptions,
): readonly Message[] {
  let start = 0;
  while (start < messages.length && messages[start]?.role !== 'user') {
    options.report?.({
      code: 'leading_non_user_dropped',
      message: `Dropped a leading ${messages[start]!.role} message before the first user message.`,
      data: { role: messages[start]!.role },
    });
    start += 1;
  }
  return start === 0 ? [...messages] : messages.slice(start);
}

function projectedContent(
  source: Message,
  toolNames: ReadonlyMap<string, string>,
  options: StructureRepairOptions,
): readonly ContentPart[] {
  if (source.role !== 'tool') {
    return [...dropBlankText(source, options.report, true)];
  }
  const toolAttributes = source.attributes;
  const legacy = legacyFieldsOf(source);
  const toolName = source.toolCallId !== undefined
    ? toolNames.get(source.toolCallId)
    : undefined;
  const durationMs = legacy.durationMs ?? toolAttributes?.durationMs;
  const rawNote = legacy.note ?? toolAttributes?.note;
  const lastPart = source.content.at(-1);
  const noteRendered =
    rawNote !== undefined &&
    rawNote.length > 0 &&
    lastPart?.type === 'text' &&
    (lastPart.text === rawNote || lastPart.text.endsWith(`\n${rawNote}`));
  const rendered = renderToolResultForModel({
    output: source.content,
    isError: legacy.isError ?? toolAttributes?.isError,
    note: noteRendered ? undefined : rawNote,
    durationMs: toolName !== undefined && options.renderWallTime?.(toolName) === true
      ? durationMs
      : undefined,
  });
  const content = dropBlankText({ ...source, content: rendered }, options.report, true);
  if (content.length === 0) {
    throw new SyntaxRequestFormatError(
      'Tool result message content cannot be empty after removing empty text blocks.',
    );
  }
  return [...content];
}

const TOOL_INTERRUPTED_TEXT =
  'Tool result is not available in the current context. Do not assume the tool completed successfully.';

function createInterruptedToolResult(toolCallId: string): ToolMessage {
  return {
    role: 'tool',
    content: [{ type: 'text', text: TOOL_INTERRUPTED_TEXT }],
    toolCallId,
  };
}

function isInterruptedToolResult(message: Message | undefined): boolean {
  if (message?.role !== 'tool') return false;
  const [part] = message.content;
  return part?.type === 'text' && part.text === TOOL_INTERRUPTED_TEXT;
}

function hasDeclaredTools(message: Message): boolean {
  return message.role === 'system' && message.tools !== undefined && message.tools.length > 0;
}

function toCoreMessage(message: Message, content: readonly ContentPart[]): Message {
  switch (message.role) {
    case 'system':
      return {
        role: 'system',
        content: [...content],
        tools: message.tools,
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'user':
      return {
        role: 'user',
        content: [...content],
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'assistant':
      return {
        role: 'assistant',
        content: [...content],
        toolCalls: message.toolCalls,
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'tool': {
      if (message.attributes === undefined) {
        return { role: 'tool', content: [...content], toolCallId: message.toolCallId };
      }
      const { isError: _isError, note: _note, durationMs: _durationMs, ...rest } = message.attributes;
      const attributes = Object.values(rest).some((value) => value !== undefined) ? rest : undefined;
      return {
        role: 'tool',
        content: [...content],
        toolCallId: message.toolCallId,
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
  }
}
