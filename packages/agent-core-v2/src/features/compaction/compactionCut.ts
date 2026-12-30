import { estimateMessageTokens, estimateMessagesTokens } from '@moonshot-ai/core/llm/context-usage';
import {
  createToolMessage,
  readToolLifecycleMeta,
  type Message,
  type ToolDescription,
  type ToolMessage,
} from '@moonshot-ai/core/llm/message';
import {
  COMPACTION_CONTINUATION_VARIANT,
  createCompactionContinuationMessage,
  isRealUserInput,
} from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';

import {
  findLatestCommittedAssistantIndex,
  findLatestPostCompactionUsageIndex,
  isPartialAssistant,
  projectPreservedCompactionMessage,
} from './compactionBoundary';

export const COMPACTION_TOOL_RESULT_STUB = '[Tool result omitted for compaction]';

const LOADABLE_TOOLS_VARIANT = 'loadable-tools';
const TOOLS_REMOVED_BLOCK = /<tools_removed>\n?([\s\S]*?)\n?<\/tools_removed>/g;

interface PlanCompactionCutOptions {
  readonly postCompactionBudget?: number;
  readonly keepThinking?: boolean;
  readonly hasDanglingToolCalls?: boolean;
  readonly requiresSignedToolThinking?: boolean;
  readonly hasUnloadedDynamicToolCall?: boolean;
}

export interface CompactionCut {
  readonly anchorIndex: number;
  readonly latestUsageIndex: number;
  readonly summaryPrefix: readonly Message[];
  readonly toolStubs: readonly ToolMessage[];
  readonly compactedCount: number;
  readonly preserveLatestStep: boolean;
}

export function planCompactionCut(
  messages: readonly Message[],
  options?: PlanCompactionCutOptions,
): CompactionCut {
  const { index: latestUsageIndex, summaryIndex } = findLatestPostCompactionUsageIndex(messages);
  const stepStart = findLatestCommittedAssistantIndex(messages);
  const stepEnd = stepStart < 0 ? messages.length : findAssistantStepEnd(messages, stepStart);
  const closed =
    stepStart >= 0 &&
    !options?.hasDanglingToolCalls &&
    isStepToolExchangeClosed(messages, stepStart, stepEnd);
  const anchorIndex = closed ? stepStart : latestUsageIndex;
  const anchor = messages[anchorIndex];
  if (anchor?.role !== 'assistant') {
    // A second compaction before the next reply must leave unanswered input after the summary.
    const pending = stepStart < 0 && summaryIndex >= 0 && messages.slice(summaryIndex + 1).some(isRealUserInput);
    const compactedCount = pending ? summaryIndex + 1 : messages.length;
    return {
      anchorIndex: -1,
      latestUsageIndex,
      summaryPrefix: messages.slice(0, compactedCount),
      toolStubs: [],
      compactedCount,
      preserveLatestStep: false,
    };
  }

  if (
    closed &&
    !options?.hasUnloadedDynamicToolCall &&
    canPreserveLatestStep(messages, stepStart, stepEnd, options)
  ) {
    return {
      anchorIndex,
      latestUsageIndex,
      summaryPrefix: messages.slice(0, stepStart),
      toolStubs: [],
      compactedCount: stepStart,
      preserveLatestStep: true,
    };
  }

  return {
    anchorIndex,
    latestUsageIndex,
    summaryPrefix: messages.slice(0, anchorIndex + 1),
    toolStubs: anchor.toolCalls.map((call) => createToolMessage(call.id, COMPACTION_TOOL_RESULT_STUB)),
    compactedCount: closed ? stepEnd : findAssistantStepEnd(messages, anchorIndex),
    preserveLatestStep: false,
  };
}

function collectCarriedPrefixToolSchemas(
  prefix: readonly Message[],
  suffix: readonly Message[],
): ToolDescription[] {
  if (prefix.length === 0 || suffix.length === 0) return [];
  const declaredInSuffix = new Set<string>();
  const neededNames = new Set<string>();
  for (const message of suffix) {
    for (const name of collectRemovedDynamicToolNames(message)) declaredInSuffix.delete(name);
    if (isDynamicToolSchemaMessage(message)) {
      for (const tool of message.tools ?? []) declaredInSuffix.add(tool.name);
    }
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        if (call.name !== SELECT_TOOLS_TOOL_NAME && !declaredInSuffix.has(call.name)) {
          neededNames.add(call.name);
        }
      }
    }
  }
  if (neededNames.size === 0) return [];
  const visibleInPrefix = new Map<string, ToolDescription>();
  for (const message of prefix) {
    for (const name of collectRemovedDynamicToolNames(message)) visibleInPrefix.delete(name);
    if (isDynamicToolSchemaMessage(message)) {
      for (const tool of message.tools ?? []) visibleInPrefix.set(tool.name, tool);
    }
  }
  return [...visibleInPrefix.values()].filter((tool) => neededNames.has(tool.name));
}

export function estimateCarriedPrefixToolTokens(
  prefix: readonly Message[],
  suffix: readonly Message[],
): number {
  const tools = collectCarriedPrefixToolSchemas(prefix, suffix);
  if (tools.length === 0) return 0;
  return estimateMessageTokens({ role: 'system', content: [], tools });
}

function canPreserveLatestStep(
  messages: readonly Message[],
  stepStart: number,
  stepEnd: number,
  options?: PlanCompactionCutOptions,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || isPartialAssistant(stepAnchor)) return false;
  const prefix = messages.slice(0, stepStart);
  const hasEarlierAssistant = prefix.some((message) => message.role === 'assistant' && !isPartialAssistant(message));
  if (!hasEarlierAssistant) return false;

  if (
    options?.requiresSignedToolThinking === true &&
    stepAnchor.toolCalls.length > 0 &&
    stepAnchor.content.some(
      (part) => part.type === 'think' && (part.encrypted !== undefined || part.redacted === true),
    )
  ) {
    return false;
  }

  if (messages.slice(stepEnd).some((message) => message.role === 'assistant' || message.role === 'tool')) return false;

  const budget = options?.postCompactionBudget;
  if (budget === undefined || !Number.isFinite(budget)) return true;

  const firstUser = prefix.find(isRealUserInput);
  const tail = messages.slice(stepStart);
  tail[0] = projectPreservedCompactionMessage(stepAnchor);
  const required =
    (firstUser === undefined ? 0 : estimateMessageTokens(firstUser)) +
    estimateMessagesTokens(tail, { keepThinking: options?.keepThinking }) +
    estimateCarriedPrefixToolTokens(prefix, tail) +
    (tail.some(isRealUserInput) ? 0 : estimateMessageTokens(createCompactionContinuationMessage()));
  return required <= budget;
}

function findAssistantStepEnd(messages: readonly Message[], stepStart: number): number {
  const anchor = messages[stepStart]!;
  let stepEnd = stepStart + 1;
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    while (stepEnd < messages.length && messages[stepEnd]!.role === 'tool') stepEnd += 1;
    while (stepEnd < messages.length && isDynamicToolSchemaMessage(messages[stepEnd]!)) stepEnd += 1;
  }
  const next = messages[stepEnd] as ContextMessage | undefined;
  const origin = (next?.attributes?.origin as PromptOrigin | undefined) ?? next?.origin;
  if (origin?.kind === 'injection' && origin.variant === COMPACTION_CONTINUATION_VARIANT) stepEnd += 1;
  return stepEnd;
}

function isStepToolExchangeClosed(
  messages: readonly Message[],
  stepStart: number,
  stepEnd: number,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || stepAnchor.toolCalls.length === 0) return true;
  const answeredIds = new Set<string>();
  for (let i = stepStart + 1; i < stepEnd; i++) {
    const entry = messages[i]!;
    if (entry.role === 'tool') answeredIds.add(entry.toolCallId);
  }
  return stepAnchor.toolCalls.every((call) => answeredIds.has(call.id));
}

function isDynamicToolSchemaMessage(
  message: Message,
): message is Extract<Message, { readonly role: 'system' }> {
  return message.role === 'system' && message.tools !== undefined && message.tools.length > 0;
}

function collectRemovedDynamicToolNames(message: Message): string[] {
  const removed = new Set<string>();
  for (const part of message.content) {
    const lifecycle = readToolLifecycleMeta(part);
    if (lifecycle !== undefined) {
      for (const name of lifecycle.removed) removed.add(name);
    }
  }
  const origin =
    (message.attributes?.origin as PromptOrigin | undefined) ?? (message as ContextMessage).origin;
  const isAnnouncement =
    (origin?.kind === 'injection' && origin.variant === LOADABLE_TOOLS_VARIANT) ||
    (origin?.kind === 'system_trigger' && origin.name === LOADABLE_TOOLS_VARIANT);
  if (isAnnouncement) {
    const disclosure =
      origin?.kind === 'injection' && typeof origin.disclosure === 'object' && origin.disclosure !== null
        ? (origin.disclosure as { readonly kind?: unknown; readonly removed?: unknown })
        : undefined;
    if (disclosure?.kind === 'delta' && Array.isArray(disclosure.removed)) {
      for (const tool of disclosure.removed as readonly unknown[]) {
        const name = (tool as { readonly name?: unknown } | null | undefined)?.name;
        if (typeof name === 'string') removed.add(name);
      }
    } else {
      const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      TOOLS_REMOVED_BLOCK.lastIndex = 0;
      for (const match of text.matchAll(TOOLS_REMOVED_BLOCK)) {
        for (const line of (match[1] ?? '').split('\n')) {
          const name = line.trim();
          if (name.length > 0) removed.add(name);
        }
      }
    }
  }
  return [...removed];
}
