import { createUserMessage, type Message, type UserMessage } from '@moonshot-ai/core/llm/message';
import { grandTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { renderPrompt } from '#/_base/utils/render-prompt';
import {
  isRealUserInput,
  messagePromptOrigin,
  type PromptOrigin,
} from '#/agent/contextMemory/types';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { renderTodoList, type TodoItem } from '#/features/todo/todoItem';
import type { WireLineRange } from '#/wire/record';

import { assistantUsageOf } from './compactionBudget';
import {
  defaultTokenEstimate,
  retainCompactionMessages,
  type TokenEstimate,
} from './compactionRetention';
import summaryPrefixTemplate from './compaction-summary-prefix.md?raw';
import contextRecoveryTemplate from './context-recovery-footer.md?raw';

export const COMPACTION_SUMMARY_PREFIX = summaryPrefixTemplate.trimEnd();
export const COMPACTION_CONTINUATION_VARIANT = 'compaction_continuation';

export interface ContextCompactionShapeInput {
  readonly summary: string;
  readonly legacySummaryMessage?: Message;
  readonly contextSummary?: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter?: number;
  readonly anchorInputTokens?: number;
  readonly keptUserMessageCount?: number;
  readonly keptHeadUserMessageCount?: number;
  readonly droppedCount?: number;
  readonly legacyTail?: boolean;
  readonly postCompactionBudget?: number;
  readonly protectedTailStart?: number;
  readonly retentionStrategy?: string;
}

export interface ContextCompactionShape {
  readonly summary: string;
  readonly contextSummary: string;
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly anchorInputTokens?: number;
  readonly keptUserMessageCount: number;
  readonly keptHeadUserMessageCount?: number;
  readonly appendedInjectionCount: number;
  readonly droppedCount?: number;
  readonly postCompactionBudget?: number;
  readonly protectedTailStart?: number;
  readonly retentionStrategy?: string;
  readonly messages: readonly Message[];
}

export function buildContextCompactionShape(
  history: readonly Message[],
  input: ContextCompactionShapeInput,
  estimate: TokenEstimate = defaultTokenEstimate,
): ContextCompactionShape {
  const contextSummary = input.contextSummary ?? input.summary;
  if (input.legacyTail === true) {
    const messages = [
      input.legacySummaryMessage ?? createCompactionSummaryMessage(contextSummary),
      ...history.slice(input.compactedCount),
    ];
    return {
      summary: input.summary,
      contextSummary,
      compactedCount: input.compactedCount,
      tokensBefore: input.tokensBefore,
      tokensAfter: input.tokensAfter ?? estimate.messages(messages),
      keptUserMessageCount: 0,
      appendedInjectionCount: 0,
      droppedCount: input.droppedCount,
      messages,
    };
  }

  const committed = history.filter((message) => !isAssistantPlaceholder(message));
  const protectedStart = Math.min(
    Math.max(input.protectedTailStart ?? committed.length, input.compactedCount),
    committed.length,
  );
  const summaryMessage = createCompactionSummaryMessage(contextSummary);
  const retained = retainCompactionMessages({
    history: committed.slice(0, protectedStart),
    compactedCount: input.compactedCount,
    droppedCount: input.droppedCount,
    summaryMessage,
    maxTokens: input.postCompactionBudget ?? Number.POSITIVE_INFINITY,
    estimate,
    strategyId: input.retentionStrategy,
  });
  const suffix = [...retained.afterSummary, ...committed.slice(protectedStart)];
  const refreshedAnchor =
    input.anchorInputTokens === undefined
      ? undefined
      : refreshRetainedAnchor(suffix[0], input.anchorInputTokens);
  const retainedSuffix =
    refreshedAnchor === undefined ? suffix : [refreshedAnchor, ...suffix.slice(1)];
  const messages = [
    ...retained.beforeSummary,
    summaryMessage,
    ...withContinuationReminder(retainedSuffix),
  ];

  return {
    summary: input.summary,
    contextSummary,
    compactedCount: input.compactedCount,
    tokensBefore: input.tokensBefore,
    tokensAfter: input.tokensAfter ?? projectCompactedTokens(messages, estimate),
    ...(refreshedAnchor === undefined ? {} : { anchorInputTokens: input.anchorInputTokens }),
    keptUserMessageCount: input.keptUserMessageCount ?? retained.keptUserMessageCount,
    keptHeadUserMessageCount: input.keptHeadUserMessageCount ?? retained.keptHeadUserMessageCount,
    appendedInjectionCount: suffix.filter(
      (message) => messagePromptOrigin(message)?.kind === 'injection',
    ).length,
    droppedCount: input.droppedCount,
    postCompactionBudget: input.postCompactionBudget,
    protectedTailStart: input.protectedTailStart,
    retentionStrategy: input.retentionStrategy,
    messages,
  };
}

export function decorateCompactionSummary(input: {
  readonly rawSummary: string;
  readonly rawSummaryOutputTokens?: number;
  readonly todos: readonly TodoItem[];
  readonly wireLines?: WireLineRange;
  readonly journalPath?: string;
  readonly previousWireRanges: readonly WireLineRange[];
  readonly estimateText: (text: string) => number;
}): {
  readonly summary: string;
  readonly contextSummary: string;
  readonly summaryOutputTokens?: number;
} {
  const summary =
    input.todos.length === 0
      ? input.rawSummary
      : `${input.rawSummary.trim()}\n\n${renderTodoList(input.todos, '## TODO List')}`;
  const recoveryFooter =
    input.wireLines !== undefined && input.journalPath !== undefined
      ? renderContextRecoveryPointer(input.journalPath, [
          ...input.previousWireRanges,
          input.wireLines,
        ])
      : undefined;
  const summaryText = buildCompactionSummaryText(summary);
  const contextSummary =
    recoveryFooter === undefined ? summaryText : `${summaryText}\n\n${recoveryFooter}`;
  const summaryOutputTokens =
    input.rawSummaryOutputTokens === undefined
      ? undefined
      : input.rawSummaryOutputTokens +
        (recoveryFooter === undefined ? 0 : input.estimateText(recoveryFooter));
  return { summary, contextSummary, summaryOutputTokens };
}

export function compactionProtectedTailStart(
  history: readonly Message[],
  originalLength: number,
): number {
  let count = 0;
  const limit = Math.min(Math.max(originalLength, 0), history.length);
  for (let index = 0; index < limit; index++) {
    if (!isAssistantPlaceholder(history[index]!)) count += 1;
  }
  return count;
}

export function buildCompactionSummaryText(summary: string): string {
  const suffix = summary.trim();
  return `${COMPACTION_SUMMARY_PREFIX}\n${suffix.length > 0 ? suffix : '(no summary available)'}`;
}

export function createCompactionSummaryMessage(text: string): UserMessage {
  return createUserMessage(text, { origin: { kind: 'compaction_summary' } });
}

export function createCompactionContinuationMessage(): UserMessage {
  return createUserMessage(buildCompactionContinuationText(), {
    origin: { kind: 'injection', variant: COMPACTION_CONTINUATION_VARIANT } as PromptOrigin,
  });
}

export function buildCompactionContinuationText(): string {
  return wrapSystemReminder(
    'Context compaction is complete — continue the work that was in progress when it began.',
  );
}

function renderContextRecoveryPointer(
  journalPath: string,
  windows: readonly WireLineRange[],
): string {
  const summarized = windows.length - 1;
  const lines = windows.map((range, index) => {
    const label = `window ${String(index + 1)}: lines ${String(range.start)}–${String(range.end)}`;
    return index === summarized ? `${label}   ← the conversation this note summarizes` : label;
  });
  const nextStart = windows[summarized]!.end + 1;
  lines.push(
    `window ${String(windows.length + 1)} (the one you are in now) starts at line ${String(nextStart)} with the \`context.apply_compaction\` record that carries this note — it is already in your context; no need to read it.`,
  );
  return renderPrompt(contextRecoveryTemplate, {
    wire_path: journalPath,
    window_lines: lines.map((line) => `  ${line}`).join('\n'),
  }).trimEnd();
}

function projectCompactedTokens(messages: readonly Message[], estimate: TokenEstimate): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const usage = assistantUsageOf(messages[i]!);
    if (usage === undefined) continue;
    const total = grandTotal(usage);
    if (!Number.isFinite(total) || total <= 0) continue;
    return total + estimate.messages(messages.slice(i + 1));
  }
  return estimate.messages(messages);
}

function isAssistantPlaceholder(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    message.attributes?.partial === true &&
    message.content.length === 0 &&
    message.toolCalls.length === 0
  );
}

function refreshRetainedAnchor(
  message: Message | undefined,
  inputTokens: number,
): Message | undefined {
  const currentUsage = assistantUsageOf(message);
  if (message?.role !== 'assistant' || currentUsage === undefined) return undefined;
  const usage: TokenUsage = {
    inputOther: inputTokens,
    output: currentUsage.output,
    inputCacheCreation: 0,
    source: usageSourceOf(currentUsage) === 'estimated' ? 'estimated' : 'partial',
  };
  return { ...message, attributes: { ...message.attributes, usage } };
}

function withContinuationReminder(suffix: readonly Message[]): Message[] {
  const lateStart = suffix.findLastIndex((message) => message.role !== 'user') + 1;
  const exchange = suffix.slice(0, lateStart);
  const late = suffix.slice(lateStart);
  if (late.some(isRealUserInput)) return [...suffix];
  if (!isToolExchangeClosed(exchange)) return [...suffix];
  return [...exchange, createCompactionContinuationMessage(), ...late];
}

function isToolExchangeClosed(messages: readonly Message[]): boolean {
  const index = messages.findLastIndex((message) => message.role === 'assistant');
  const assistant = messages[index];
  if (assistant?.role !== 'assistant') return true;
  const answered = messages.slice(index + 1).filter((message) => message.role === 'tool').length;
  return assistant.toolCalls.length <= answered;
}
