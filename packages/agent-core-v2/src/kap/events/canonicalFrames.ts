import type { PromptOrigin } from '#/agent/contextMemory/types';
import type {
  CanonicalReplayFrame,
  CompactionLifecycleFrame,
  LlmPartSealedFrame,
  StepObservedFrame,
  TurnAttributionSettledFrame,
} from '#/wire/v1x/index';
import type { ContentPart, Message, ToolCall } from '@moonshot-ai/core/llm/message';
import type { LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopEmitted, LoopLlmSettlement, RawToolOutcome, StepOutcome } from '@moonshot-ai/core/loop/index';
import { isUserCancellation } from '@moonshot-ai/core/utils/abort';

export type FoldOrigin = PromptOrigin;

interface FoldMessageBase {
  readonly content: readonly ContentPart[];
  readonly id?: string;
  readonly origin?: PromptOrigin;
  readonly tools?: readonly unknown[];
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallDisplays?: Readonly<Record<string, unknown>>;
  readonly toolCallId?: string;
  readonly isError?: boolean;
  readonly note?: string;
  readonly durationMs?: number;
}

export type FoldMessage = FoldMessageBase & (
  | { readonly role: 'user' | 'system' }
  | { readonly role: 'assistant'; readonly toolCalls?: readonly ToolCall[] }
  | { readonly role: 'tool'; readonly toolCallId?: string }
);

export type FoldDomainEvent =
  | { readonly type: 'profile.bind' | 'config.update'; readonly systemPrompt?: unknown }
  | { readonly type: 'llm.tools_snapshot'; readonly tools?: unknown }
  | { readonly type: 'prompt.steered'; readonly messageId?: unknown; readonly promptIds?: unknown }
  | { readonly type: 'prompt.completed'; readonly promptId?: unknown; readonly reason?: unknown }
  | { readonly type: 'prompt.aborted'; readonly promptId?: unknown }
  | { readonly type: 'interaction.request'; readonly id?: unknown; readonly toolCallId?: unknown; readonly kind?: unknown; readonly request?: unknown }
  | { readonly type: 'interaction.resolved'; readonly id?: unknown; readonly response?: unknown }
  | { readonly type: 'subagent.spawned'; readonly parentToolCallId?: unknown; readonly subagentId?: unknown; readonly swarmIndex?: unknown; readonly taskId?: unknown }
  | { readonly type: 'agent.opened'; readonly agentId?: unknown; readonly parentToolCallId?: unknown; readonly swarmIndex?: unknown }
  | { readonly type: 'task.started'; readonly info?: unknown };

export type FoldCanonicalEvent =
  | LoopEmitted
  | TurnAttributionSettledFrame
  | CompactionLifecycleFrame
  | LlmPartSealedFrame
  | StepObservedFrame
  | FoldDomainEvent;

export interface FoldStepEnd {
  readonly finishReason?: string;
  readonly usage?: TokenUsage;
  readonly provider?: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly requestId?: string;
  readonly thinkingEffort?: string;
  readonly llmFirstTokenLatencyMs?: number;
  readonly llmStreamDurationMs?: number;
  readonly llmRequestBuildMs?: number;
  readonly llmServerFirstTokenMs?: number;
  readonly llmServerDecodeMs?: number;
  readonly llmClientConsumeMs?: number;
  readonly llmClientBlockedMs?: number;
}

export interface TurnReplyModel {
  readonly provider: string;
  readonly model: string;
  readonly isKfc?: boolean;
}

export interface TurnModelStep {
  readonly step: number;
  readonly role: 'step' | 'subagent';
  readonly model: string;
  readonly provider: string;
  readonly isKfc: boolean;
  readonly requestId?: string;
}

const TIMING_TO_STEP_FIELDS = {
  firstTokenLatencyMs: 'llmFirstTokenLatencyMs',
  streamDurationMs: 'llmStreamDurationMs',
  requestBuildMs: 'llmRequestBuildMs',
  serverFirstTokenMs: 'llmServerFirstTokenMs',
  serverDecodeMs: 'llmServerDecodeMs',
  clientConsumeMs: 'llmClientConsumeMs',
  clientBlockedMs: 'llmClientBlockedMs',
} as const satisfies Record<string, keyof FoldStepEnd>;

export function isValidUndoCount(count: number): boolean {
  return Number.isSafeInteger(count) && count > 0;
}

export function isUndoAnchorOrigin(origin: FoldOrigin | undefined): boolean {
  if (origin === undefined || origin.kind === 'user') return true;
  return (
    (origin.kind === 'skill_activation' || origin.kind === 'plugin_command') &&
    origin['trigger'] === 'user-slash'
  );
}

export function isUserPromptSubmitHookPart(part: ContentPart): boolean {
  return part.type === 'text' && part.meta?.['source'] === 'user prompt submit hook';
}

export function messageToFold(message: Message, fallbackPromptId?: string): FoldMessage {
  const attributes = (message.attributes ?? {}) as Record<string, unknown>;
  const origin = attributes['origin'] as PromptOrigin | undefined;
  const id = message.role === 'user'
    ? (typeof attributes['promptId'] === 'string' ? attributes['promptId'] : fallbackPromptId)
    : typeof attributes['messageId'] === 'string' ? attributes['messageId'] : undefined;
  const isError = attributes['isError'] === true ? true : undefined;
  const base = {
    content: message.content,
    ...(id === undefined ? {} : { id }),
    ...(origin === undefined ? {} : { origin }),
    ...(message.role === 'system' && message.tools !== undefined ? { tools: message.tools } : {}),
    ...(isRecord(attributes['toolCallDisplays']) ? { toolCallDisplays: attributes['toolCallDisplays'] as Record<string, unknown> } : {}),
    ...(isError === undefined ? {} : { isError }),
    ...(typeof attributes['note'] === 'string' ? { note: attributes['note'] } : {}),
    ...(typeof attributes['durationMs'] === 'number' ? { durationMs: attributes['durationMs'] } : {}),
  };
  if (message.role === 'assistant') return { ...base, role: 'assistant', toolCalls: message.toolCalls };
  if (message.role === 'tool') return { ...base, role: 'tool', toolCallId: message.toolCallId };
  return { ...base, role: message.role };
}

export function timingToStepFields(timing: LlmTiming | undefined): Partial<FoldStepEnd> {
  if (timing === undefined) return {};
  const source = timing as unknown as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [from, to] of Object.entries(TIMING_TO_STEP_FIELDS)) {
    const value = source[from];
    if (typeof value === 'number' && Number.isFinite(value)) out[to] = value;
  }
  return out;
}

export function stepFinishReason(outcome: StepOutcome): string {
  if (outcome.type === 'failed') return 'error';
  if (outcome.type === 'aborted') return 'interrupted';
  if (outcome.type === 'continue') return 'tool_use';
  return 'end_turn';
}

function isSyntheticEmptyUsage(settlement: LoopLlmSettlement | undefined): boolean {
  if (settlement?.type !== 'done') return false;
  const usage = settlement.usage;
  return Object.keys(usage).length === 3 && usage.inputOther === 0 && usage.output === 0 && usage.inputCacheCreation === 0;
}

export function stepEndFromCanonical(
  outcome: StepOutcome,
  settlement: LoopLlmSettlement | undefined,
  observed: StepObservedFrame | undefined,
): FoldStepEnd {
  const usage = settlement?.usage !== undefined && !isSyntheticEmptyUsage(settlement) ? settlement.usage : undefined;
  return {
    finishReason: stepFinishReason(outcome),
    ...(usage === undefined ? {} : { usage }),
    ...timingToStepFields(settlement?.timing ?? observed?.timing),
    ...(settlement?.requestId === undefined ? {} : { requestId: settlement.requestId }),
    ...(observed?.provider === undefined ? {} : { provider: observed.provider }),
    ...(observed?.protocol === undefined ? {} : { protocol: observed.protocol }),
    ...(observed?.model === undefined ? {} : { model: observed.model }),
    ...(observed?.thinkingEffort === undefined ? {} : { thinkingEffort: observed.thinkingEffort }),
  };
}

export function toolResultParts(outcome: RawToolOutcome): {
  readonly content: readonly ContentPart[];
  readonly isError: boolean;
  readonly note?: string;
} {
  const raw = outcome.output;
  const content: readonly ContentPart[] = typeof raw === 'string' ? [{ type: 'text', text: raw }] : raw;
  const failed = outcome.type === 'failed' || outcome.type === 'blocked' || outcome.isError === true;
  return {
    content,
    isError: failed,
    ...(typeof outcome.note === 'string' ? { note: outcome.note } : {}),
  };
}

export function parseModelSteps(value: unknown): readonly TurnModelStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: TurnModelStep[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return undefined;
    const { step, role, model, provider, isKfc, requestId } = entry;
    if (!Number.isInteger(step) || (role !== 'step' && role !== 'subagent')) return undefined;
    if (typeof model !== 'string' || typeof provider !== 'string' || typeof isKfc !== 'boolean') return undefined;
    if (requestId !== undefined && typeof requestId !== 'string') return undefined;
    steps.push({
      step: step as number,
      role,
      model,
      provider,
      isKfc,
      ...(typeof requestId === 'string' ? { requestId } : {}),
    });
  }
  return steps;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const TOOL_INTERRUPTED_ON_RESUME_OUTPUT =
  'Tool execution was interrupted before its result was recorded. Do not assume the tool completed successfully.';

export function isInterruptedOnResumeContent(content: readonly ContentPart[]): boolean {
  return content.length === 1 && content[0]!.type === 'text' && content[0]!.text === TOOL_INTERRUPTED_ON_RESUME_OUTPUT;
}

export function isUserCancelReason(reason: unknown): boolean {
  return reason === 'user_cancelled' || reason === 'cancelled' || isUserCancellation(reason);
}

export function isUserInterruptedToolContent(content: readonly ContentPart[]): boolean {
  if (isInterruptedOnResumeContent(content)) return true;
  const last = content.at(-1);
  if (last?.type !== 'text') return false;
  const text = last.text.trim();
  return text === 'Interrupted by user' || text.endsWith('\nInterrupted by user') || text.startsWith('The user manually interrupted "');
}

export function isCrashedReason(reason: unknown): boolean {
  return isRecord(reason) && reason['reason'] === 'crashed';
}

export function isCrashedTurnEnd(frame: CanonicalReplayFrame): boolean {
  const event = frame.event;
  return event.type === 'turn.ended' &&
    'outcome' in event &&
    isRecord(event.outcome) &&
    event.outcome['type'] === 'aborted' &&
    isCrashedReason(event.outcome['reason']);
}
