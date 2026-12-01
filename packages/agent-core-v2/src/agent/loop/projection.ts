import { ErrorCodes, Error2 } from '#/errors';
import { renderToolResultForModel, shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { isVacuousContentPart } from '#/agent/contextMemory/vacuousContent';
import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';

export type ProjectionAnomaly =
  | { readonly kind: 'tool_result_reordered'; readonly toolCallId: string }
  | { readonly kind: 'tool_result_synthesized'; readonly toolCallId: string; readonly trailing: boolean }
  | { readonly kind: 'orphan_tool_result_dropped'; readonly toolCallId: string }
  | { readonly kind: 'duplicate_tool_call_dropped'; readonly toolCallId: string }
  | { readonly kind: 'duplicate_tool_result_dropped'; readonly toolCallId: string }
  | { readonly kind: 'leading_non_user_dropped'; readonly role: string }
  | { readonly kind: 'consecutive_assistants_merged' }
  | { readonly kind: 'whitespace_text_dropped'; readonly role: string }
  | { readonly kind: 'vacuous_message_dropped'; readonly role: string };

export type OnAnomaly = (anomaly: ProjectionAnomaly) => void;

export type CompactHistory = (history: readonly ContextMessage[]) => readonly ContextMessage[];

export interface ProjectionRepairSummary {
  readonly reordered: number;
  readonly synthesized: number;
  readonly droppedOrphan: number;
  readonly duplicateCallsDropped: number;
  readonly duplicateResultsDropped: number;
  readonly leadingDropped: number;
  readonly assistantsMerged: number;
  readonly whitespaceDropped: number;
  readonly vacuousDropped: number;
}

export function summarizeProjectionRepairs(
  anomalies: readonly ProjectionAnomaly[],
): ProjectionRepairSummary {
  const summary = {
    reordered: 0,
    synthesized: 0,
    droppedOrphan: 0,
    duplicateCallsDropped: 0,
    duplicateResultsDropped: 0,
    leadingDropped: 0,
    assistantsMerged: 0,
    whitespaceDropped: 0,
    vacuousDropped: 0,
  };
  for (const anomaly of anomalies) {
    if (anomaly.kind === 'tool_result_reordered') summary.reordered += 1;
    else if (anomaly.kind === 'tool_result_synthesized') summary.synthesized += 1;
    else if (anomaly.kind === 'orphan_tool_result_dropped') summary.droppedOrphan += 1;
    else if (anomaly.kind === 'duplicate_tool_call_dropped') summary.duplicateCallsDropped += 1;
    else if (anomaly.kind === 'duplicate_tool_result_dropped') summary.duplicateResultsDropped += 1;
    else if (anomaly.kind === 'leading_non_user_dropped') summary.leadingDropped += 1;
    else if (anomaly.kind === 'consecutive_assistants_merged') summary.assistantsMerged += 1;
    else if (anomaly.kind === 'vacuous_message_dropped') summary.vacuousDropped += 1;
    else summary.whitespaceDropped += 1;
  }
  return summary;
}

export function project(
  history: readonly ContextMessage[],
  onAnomaly?: OnAnomaly,
  compact?: CompactHistory,
): Message[] {
  const source = compact === undefined ? history : compact(history);
  const layout = sliceLayout(source);
  return flattenBlocks(pairBlocks(source, layout, onAnomaly), layout, onAnomaly);
}

export function projectStrict(
  history: readonly ContextMessage[],
  onAnomaly?: OnAnomaly,
  compact?: CompactHistory,
): Message[] {
  const projected = project(history, onAnomaly, compact);
  return dropLeadingNonUserMessages(
    mergeConsecutiveAssistantMessages(dedupeDuplicateToolCalls(projected, onAnomaly), onAnomaly),
    onAnomaly,
  );
}

interface SliceLayout {
  readonly sizing: boolean;
  readonly lastNonToolIndex: number;
}

function sliceLayout(history: readonly ContextMessage[]): SliceLayout {
  let sizing = true;
  let lastNonToolIndex = -1;
  for (let index = 0; index < history.length; index++) {
    const message = history[index]!;
    if (message.partial === true || message.attributes?.partial === true || message.role === 'tool') continue;
    lastNonToolIndex = index;
    if (message.role === 'assistant') sizing = false;
  }
  return { sizing, lastNonToolIndex };
}

interface AttachedResult {
  readonly source: ContextMessage;
  readonly content: ContentPart[];
}

const INTERRUPTED_RESULT = Symbol('interruptedResult');

interface PendingCall {
  readonly callId: string;
  result: AttachedResult | typeof INTERRUPTED_RESULT | undefined;
  foreignBetween: boolean;
}

interface Exchange {
  readonly source: ContextMessage;
  readonly content: ContentPart[];
  readonly ownerIndex: number;
  readonly pending: PendingCall[];
}

type Block =
  | {
      readonly kind: 'message';
      readonly source: ContextMessage;
      readonly content: ContentPart[];
    }
  | { readonly kind: 'exchange'; readonly exchange: Exchange };

function allVacuousParts(content: readonly ContentPart[]): boolean {
  for (let i = 0; i < content.length; i++) {
    if (!isVacuousContentPart(content[i]!)) return false;
  }
  return true;
}

function pairBlocks(
  history: readonly ContextMessage[],
  layout: SliceLayout,
  onAnomaly?: OnAnomaly,
): Block[] {
  const blocks: Block[] = [];
  let openCalls: Map<string, { exchange: Exchange; pending: PendingCall }> | undefined;
  let toolNames: Map<string, string> | undefined;

  const markForeignBetween = (): void => {
    if (openCalls === undefined) return;
    for (const { pending } of openCalls.values()) pending.foreignBetween = true;
  };

  for (let index = 0; index < history.length; index++) {
    const message = history[index]!;
    if (message.partial === true || message.attributes?.partial === true) {
      if (message.role !== 'assistant' || message.toolCalls.length > 0 || message.content.length === 0) continue;
    }
    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      toolNames ??= new Map();
      for (const call of message.toolCalls) toolNames.set(call.id, call.name);
    }
    if (message.role === 'tool' && !layout.sizing) {
      if (message.toolCallId === undefined) continue;
      const open = openCalls?.get(message.toolCallId);
      if (open === undefined) {
        markForeignBetween();
        onAnomaly?.({ kind: 'orphan_tool_result_dropped', toolCallId: message.toolCallId });
        continue;
      }
      openCalls!.delete(message.toolCallId);
      open.pending.result = { source: message, content: projectedContent(message, toolNames, onAnomaly) };
      if (open.pending.foreignBetween) {
        onAnomaly?.({ kind: 'tool_result_reordered', toolCallId: message.toolCallId });
      }
      continue;
    }

    const content = projectedContent(message, toolNames, onAnomaly);
    const toolCalls = message.role === 'assistant' ? message.toolCalls : [];
    if (toolCalls.length === 0 && !hasDeclaredTools(message)) {
      if (content.length === 0) continue;
      if (allVacuousParts(content)) {
        onAnomaly?.({ kind: 'vacuous_message_dropped', role: message.role });
        continue;
      }
    }
    markForeignBetween();
    if (toolCalls.length === 0) {
      blocks.push({ kind: 'message', source: message, content });
      continue;
    }

    openCalls ??= new Map();
    const exchange: Exchange = { source: message, content, ownerIndex: index, pending: [] };
    blocks.push({ kind: 'exchange', exchange });
    for (const call of toolCalls) {
      const superseded = openCalls.get(call.id);
      if (superseded !== undefined) {
        superseded.pending.result = INTERRUPTED_RESULT;
        onAnomaly?.({
          kind: 'tool_result_synthesized',
          toolCallId: call.id,
          trailing: superseded.exchange.ownerIndex >= layout.lastNonToolIndex,
        });
      }
      const pending: PendingCall = { callId: call.id, result: undefined, foreignBetween: false };
      exchange.pending.push(pending);
      openCalls.set(call.id, { exchange, pending });
    }
  }
  return blocks;
}

interface MergeState {
  single: { readonly source: ContextMessage; readonly content: ContentPart[] } | undefined;
  readonly texts: string[];
  readonly parts: ContentPart[];
}

function flattenBlocks(
  blocks: readonly Block[],
  layout: SliceLayout,
  onAnomaly?: OnAnomaly,
): Message[] {
  const out: Message[] = [];
  let merge: MergeState | undefined;

  const flushMerge = (): void => {
    if (merge === undefined) return;
    if (merge.single !== undefined) {
      out.push(toWireMessage(merge.single.source, merge.single.content));
    } else {
      const text = merge.texts.join('\n\n');
      const content: ContentPart[] = text === '' ? [] : [{ type: 'text', text }];
      content.push(...merge.parts);
      out.push({ role: 'user', content });
    }
    merge = undefined;
  };

  for (const block of blocks) {
    if (block.kind === 'message') {
      if (canMergeUserMessage(block.source)) {
        if (merge === undefined) {
          merge = { single: block, texts: [], parts: [] };
        } else {
          if (merge.single !== undefined) {
            appendMergeContent(merge, merge.single.content);
            merge.single = undefined;
          }
          appendMergeContent(merge, block.content);
        }
        continue;
      }
      flushMerge();
      out.push(toWireMessage(block.source, block.content));
      continue;
    }
    flushMerge();
    const { exchange } = block;
    out.push(toWireMessage(exchange.source, exchange.content));
    for (const pending of exchange.pending) {
      if (pending.result === undefined) {
        out.push(createInterruptedToolResult(pending.callId));
        onAnomaly?.({
          kind: 'tool_result_synthesized',
          toolCallId: pending.callId,
          trailing: exchange.ownerIndex >= layout.lastNonToolIndex,
        });
      } else if (pending.result === INTERRUPTED_RESULT) {
        out.push(createInterruptedToolResult(pending.callId));
      } else {
        out.push(toWireMessage(pending.result.source, pending.result.content));
      }
    }
  }
  flushMerge();
  return out;
}

function appendMergeContent(group: MergeState, content: readonly ContentPart[]): void {
  if (content.length === 1 && content[0]!.type === 'text') {
    if (content[0]!.text.length > 0) group.texts.push(content[0]!.text);
    return;
  }
  let text = '';
  for (let i = 0; i < content.length; i++) {
    const part = content[i]!;
    if (part.type === 'text') text += part.text;
    else group.parts.push(part);
  }
  if (text.length > 0) group.texts.push(text);
}

function canMergeUserMessage(message: ContextMessage): boolean {
  const origin = message.origin ?? (message.attributes as { readonly origin?: ContextMessage['origin'] } | undefined)?.origin;
  return message.role === 'user' && origin?.kind === 'user' && origin.inTurn !== true;
}

function dedupeDuplicateToolCalls(messages: readonly Message[], onAnomaly?: OnAnomaly): Message[] {
  const seenToolCallIds = new Set<string>();
  const keptToolResultIndexes = new Map<string, number>();
  const out: Message[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      const kept = message.toolCalls.filter((toolCall) => {
        if (seenToolCallIds.has(toolCall.id)) {
          onAnomaly?.({ kind: 'duplicate_tool_call_dropped', toolCallId: toolCall.id });
          return false;
        }
        seenToolCallIds.add(toolCall.id);
        return true;
      });
      if (kept.length === message.toolCalls.length) {
        out.push(message);
      } else if (kept.length > 0 || !message.content.every(isVacuousContentPart)) {
        out.push({ ...message, toolCalls: kept });
      } else if (message.content.length > 0) {
        onAnomaly?.({ kind: 'vacuous_message_dropped', role: message.role });
      }
      continue;
    }
    if (message.role === 'tool' && message.toolCallId !== undefined) {
      const previousIndex = keptToolResultIndexes.get(message.toolCallId);
      if (previousIndex !== undefined) {
        if (isInterruptedToolResult(out[previousIndex]) && !isInterruptedToolResult(message)) {
          out[previousIndex] = message;
        } else {
          onAnomaly?.({ kind: 'duplicate_tool_result_dropped', toolCallId: message.toolCallId });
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
  onAnomaly?: OnAnomaly,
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
      onAnomaly?.({ kind: 'consecutive_assistants_merged' });
      continue;
    }
    out.push(message);
  }
  return out;
}

function dropLeadingNonUserMessages(messages: readonly Message[], onAnomaly?: OnAnomaly): Message[] {
  let start = 0;
  while (start < messages.length && messages[start]?.role !== 'user') {
    onAnomaly?.({ kind: 'leading_non_user_dropped', role: messages[start]!.role });
    start += 1;
  }
  return start === 0 ? [...messages] : messages.slice(start);
}

function projectedContent(
  source: ContextMessage,
  toolNames: ReadonlyMap<string, string> | undefined,
  onAnomaly?: OnAnomaly,
): ContentPart[] {
  if (source.role !== 'tool') {
    return cleanContent(source, source.content, onAnomaly);
  }
  const toolName =
    source.toolCallId !== undefined ? toolNames?.get(source.toolCallId) : undefined;
  const toolAttributes = source.attributes;
  const durationMs = source.durationMs ?? toolAttributes?.durationMs;
  const rawNote = source.note ?? toolAttributes?.note;
  const lastPart = source.content.at(-1);
  const noteRendered =
    rawNote !== undefined &&
    rawNote.length > 0 &&
    lastPart?.type === 'text' &&
    (lastPart.text === rawNote || lastPart.text.endsWith(`\n${rawNote}`));
  const content = renderToolResultForModel({
    output: outputFromToolContent(source.content),
    isError: source.isError ?? toolAttributes?.isError,
    note: noteRendered ? undefined : rawNote,
    durationMs: toolName !== undefined && shouldRenderWallTime(toolName) ? durationMs : undefined,
  });
  return cleanContent(source, content, onAnomaly);
}

function cleanContent(
  source: ContextMessage,
  rawContent: readonly ContentPart[],
  onAnomaly?: OnAnomaly,
): ContentPart[] {
  let hasBlank = false;
  for (let i = 0; i < rawContent.length; i++) {
    if (isBlankText(rawContent[i]!)) {
      hasBlank = true;
      break;
    }
  }
  let content: readonly ContentPart[] = rawContent;
  if (hasBlank) {
    const filtered: ContentPart[] = [];
    for (let i = 0; i < rawContent.length; i++) {
      const part = rawContent[i]!;
      if (isBlankText(part)) {
        if (part.type === 'text' && part.text.length > 0) {
          onAnomaly?.({ kind: 'whitespace_text_dropped', role: source.role });
        }
      } else {
        filtered.push(part);
      }
    }
    content = filtered;
  }
  if (source.role === 'tool' && content.length === 0) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      'Tool result message content cannot be empty after removing empty text blocks.',
      { details: { toolCallId: source.toolCallId } },
    );
  }
  return content === rawContent ? [...rawContent] : (content as ContentPart[]);
}

function outputFromToolContent(content: readonly ContentPart[]): string | readonly ContentPart[] {
  const only = content[0];
  return content.length === 1 && only?.type === 'text' ? only.text : content;
}

const TOOL_INTERRUPTED_TEXT =
  'Tool result is not available in the current context. Do not assume the tool completed successfully.';

function createInterruptedToolResult(toolCallId: string): Message {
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

function isBlankText(part: ContentPart): boolean {
  return part.type === 'text' &&
    part.meta?.['thought_signature_b64'] === undefined &&
    part.text.trim().length === 0;
}

function hasDeclaredTools(message: ContextMessage): boolean {
  return message.role === 'system' && message.tools !== undefined && message.tools.length > 0;
}

function toWireMessage(message: ContextMessage, content: ContentPart[]): Message {
  switch (message.role) {
    case 'system':
      return {
        role: 'system',
        content,
        tools: message.tools === undefined ? undefined : [...message.tools],
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'user':
      return {
        role: 'user',
        content,
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'assistant':
      return {
        role: 'assistant',
        content,
        toolCalls: message.toolCalls,
        ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
      };
    case 'tool': {
      if (message.attributes === undefined) {
        return { role: 'tool', content, toolCallId: message.toolCallId ?? '' };
      }
      const { isError: _isError, note: _note, durationMs: _durationMs, ...rest } = message.attributes;
      const attributes = Object.values(rest).some((value) => value !== undefined) ? rest : undefined;
      return {
        role: 'tool',
        content,
        toolCallId: message.toolCallId ?? '',
        ...(attributes === undefined ? {} : { attributes }),
      };
    }
  }
}
