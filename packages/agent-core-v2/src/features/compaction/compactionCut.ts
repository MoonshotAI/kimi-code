import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import {
  createToolMessage,
  readToolLifecycleMeta,
  stripPrefixBoundSignatures,
  type Message,
  type ToolDescription,
  type ToolMessage,
} from '@moonshot-ai/core/llm/message';
import {
  collectCompactableUserMessages,
  createCompactionContinuationMessage,
  createCompactionElisionMessage,
  isRealUserInput,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';

import {
  findLatestCommittedAssistantIndex,
  findLatestPostCompactionUsageIndex,
  isPartialAssistant,
} from './compactionBoundary';

export const COMPACTION_TOOL_RESULT_STUB = '[Tool result omitted for compaction]';
export const MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS = 4_096;

const MAX_PRESERVED_TAIL_SUMMARY_RESERVE_RATIO = 0.25;
const LOADABLE_TOOLS_VARIANT = 'loadable-tools';
const TOOLS_REMOVED_BLOCK = /<tools_removed>\n?([\s\S]*?)\n?<\/tools_removed>/g;

export interface PlanCompactionCutOptions {
  readonly preserveLatestStep?: boolean;
  readonly postCompactionBudget?: number;
  readonly estimateMessage?: (message: Message) => number;
  readonly keepThinking?: boolean;
  readonly hasDanglingToolCalls?: boolean;
  readonly requiresSignedToolThinking?: boolean;
  readonly strategy?: CompactionRetentionStrategy;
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
  const { index: latestUsageIndex } = findLatestPostCompactionUsageIndex(messages);
  const stepStart = findLatestCommittedAssistantIndex(messages);
  if (stepStart < 0) {
    return {
      anchorIndex: -1,
      latestUsageIndex,
      summaryPrefix: messages,
      toolStubs: [],
      compactedCount: messages.length,
      preserveLatestStep: false,
    };
  }
  const latestStepEnd = findAssistantStepEnd(messages, stepStart);
  const stepExchangeClosed = isStepToolExchangeClosed(messages, stepStart, latestStepEnd);
  if (options?.hasDanglingToolCalls === true || !stepExchangeClosed) {
    if (latestUsageIndex < 0) {
      return {
        anchorIndex: -1,
        latestUsageIndex: -1,
        summaryPrefix: messages,
        toolStubs: [],
        compactedCount: messages.length,
        preserveLatestStep: false,
      };
    }
    return buildInclusiveCompactionCut(messages, latestUsageIndex, latestUsageIndex);
  }

  if (
    options?.preserveLatestStep !== false &&
    canPreserveLatestStep(messages, stepStart, latestStepEnd, options)
  ) {
    const summaryPrefix = messages.slice(0, stepStart);
    return {
      anchorIndex: findLatestPostCompactionUsageIndex(summaryPrefix).index,
      latestUsageIndex,
      summaryPrefix,
      toolStubs: [],
      compactedCount: stepStart,
      preserveLatestStep: true,
    };
  }

  return buildInclusiveCompactionCut(messages, stepStart, latestUsageIndex, latestStepEnd);
}

export function collectCarriedPrefixToolSchemas(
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
  estimateMessage: (message: Message) => number = estimateMessageTokens,
): number {
  const tools = collectCarriedPrefixToolSchemas(prefix, suffix);
  if (tools.length === 0) return 0;
  return estimateMessage({ role: 'system', content: [], tools });
}

function buildInclusiveCompactionCut(
  messages: readonly Message[],
  anchorIndex: number,
  latestUsageIndex: number,
  stepEnd = findAssistantStepEnd(messages, anchorIndex),
): CompactionCut {
  const anchor = messages[anchorIndex]!;
  const toolStubs: ToolMessage[] = [];
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    for (const call of anchor.toolCalls) {
      toolStubs.push(createToolMessage(call.id, COMPACTION_TOOL_RESULT_STUB));
    }
  }
  return {
    anchorIndex,
    latestUsageIndex,
    summaryPrefix: messages.slice(0, anchorIndex + 1),
    toolStubs,
    compactedCount: stepEnd,
    preserveLatestStep: false,
  };
}

function canPreserveLatestStep(
  messages: readonly Message[],
  stepStart: number,
  stepEnd: number,
  options?: PlanCompactionCutOptions,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || isPartialAssistant(stepAnchor)) return false;
  const hasEarlierAssistant = messages
    .slice(0, stepStart)
    .some((message) => message.role === 'assistant' && !isPartialAssistant(message));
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

  const noTrailingAssistantOrTool = messages
    .slice(stepEnd)
    .every((message) => message.role !== 'assistant' && message.role !== 'tool');
  if (!noTrailingAssistantOrTool) return false;

  const postBudget = options?.postCompactionBudget;
  if (postBudget === undefined || !Number.isFinite(postBudget)) return true;

  const keepThinking = options?.keepThinking ?? false;
  const baseEstimate =
    options?.estimateMessage ??
    ((message: Message) => estimateMessageTokens(message, { keepThinking }));
  const strippedStepAnchor = stripPrefixBoundSignatures(stepAnchor);
  const wireMessageTokens = (message: Message): number =>
    message === stepAnchor ? baseEstimate(strippedStepAnchor) : baseEstimate(message);
  const wireMessagesTokens = (entries: readonly Message[]): number => {
    let total = 0;
    for (const entry of entries) total += wireMessageTokens(entry);
    return total;
  };

  const prefix = messages.slice(0, stepStart);
  const suffix = dropLeadingToolResults(messages.slice(stepStart));
  const carriedToolTokens = estimateCarriedPrefixToolTokens(prefix, suffix, baseEstimate);
  const summaryReserve = Math.min(
    MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS,
    Math.floor(postBudget * MAX_PRESERVED_TAIL_SUMMARY_RESERVE_RATIO),
  );
  const continuationTokens = needsContinuationMessage(suffix)
    ? wireMessageTokens(createCompactionContinuationMessage())
    : 0;
  const summarizedUsers = collectCompactableUserMessages(prefix);
  const firstUser = summarizedUsers[0];
  const laterUsers = firstUser === undefined ? [] : summarizedUsers.slice(1);
  const firstUserTokens = firstUser === undefined ? 0 : wireMessageTokens(firstUser);
  const laterUsersTokens = wireMessagesTokens(laterUsers);
  const baseRequiredTokens =
    firstUserTokens +
    summaryReserve +
    wireMessagesTokens(suffix) +
    continuationTokens +
    carriedToolTokens;
  const elisionTokens =
    laterUsers.length > 0 && baseRequiredTokens + laterUsersTokens > postBudget
      ? wireMessageTokens(
          createCompactionElisionMessage(laterUsersTokens, {
            hasHead: firstUser !== undefined,
          }),
        )
      : 0;
  return baseRequiredTokens + elisionTokens <= postBudget;
}

function findAssistantStepEnd(messages: readonly Message[], stepStart: number): number {
  const anchor = messages[stepStart]!;
  let stepEnd = stepStart + 1;
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    while (stepEnd < messages.length && messages[stepEnd]!.role === 'tool') stepEnd += 1;
    while (stepEnd < messages.length && isDynamicToolSchemaMessage(messages[stepEnd]!)) stepEnd += 1;
  }
  return stepEnd;
}

function isStepToolExchangeClosed(
  messages: readonly Message[],
  stepStart: number,
  stepEnd = messages.length,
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

function needsContinuationMessage(suffix: readonly Message[]): boolean {
  const lateStart = suffix.findLastIndex((message) => message.role !== 'user') + 1;
  if (suffix.slice(lateStart).some(isRealUserInput)) return false;
  const assistantIndex = suffix.findLastIndex((message) => message.role === 'assistant');
  return assistantIndex < 0 || isStepToolExchangeClosed(suffix, assistantIndex, lateStart);
}

function dropLeadingToolResults(messages: readonly Message[]): Message[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'tool') start += 1;
  return messages.slice(start);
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
