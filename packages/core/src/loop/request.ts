import { estimateMessageTokens } from '#/llm/context-usage';
import type { AssistantMessage, Message, SettledAssistantMessage } from '#/llm/message';
import type { LlmPolicy } from '#/llm/policy/policy';
import type { LlmRecoveryRecord } from '#/llm/policy/recovery';
import { isAbortError, toLlmErrorMessage } from '#/llm/protocol/errors';
import type { LlmRequest, LlmRequestProfile } from '#/llm/request';
import type { LlmDimension, LlmRequester } from '#/llm/requester';
import type { LlmOutcome, LlmRunEvent } from '#/llm/response';
import { emptyUsage, grandTotal, type TokenUsage } from '#/llm/usage';
import { completeTokenUsage } from '#/llm/usage-completion';
import type { LoopProfile } from './contract/profile';
import { isLlmOutcome } from './guards';

export type FullLoopLlmRequester = LlmRequester<LlmDimension>;

export interface LoopRequestRuntime {
  readonly historyRevision: () => number;
}

export interface LoopLlmRunObservation {
  attempt?(
    request: LlmRequest,
    info: { readonly appliedRecoveries: readonly LlmRecoveryRecord[] },
  ): void;
  event?(event: LlmRunEvent): void;
  settle?(outcome: LlmOutcome, signal: AbortSignal): void;
}

export interface LoopLlmRunObserver {
  start?(request: LlmRequest): LoopLlmRunObservation | undefined;
}

export interface LoopRequestInput {
  readonly turnId: number;
  readonly step: number;
  readonly messages: readonly Message[];
  readonly profile: LoopProfile;
  readonly policy?: LlmPolicy;
  readonly signal: AbortSignal;
  readonly observer?: LoopLlmRunObserver;
}

export type LoopRequestProgress = Exclude<LlmRunEvent, { type: 'llm.ended' }>;

export function requestProfileOf(profile: LoopProfile): LlmRequestProfile {
  const { systemPrompt, tools } = profile;
  return {
    ...(systemPrompt === undefined || systemPrompt === '' ? {} : { systemPrompt }),
    ...(tools === undefined ? {} : { tools }),
  };
}

export function pairedRequestMessages(
  messages: readonly Message[],
  danglingToolCallIds?: ReadonlySet<string>,
): readonly Message[] {
  if (danglingToolCallIds !== undefined && danglingToolCallIds.size === 0) return messages;
  let edits: Map<number, Message> | undefined;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role !== 'assistant' || message.toolCalls.length === 0) continue;
    const answered = new Set<string>();
    for (let cursor = index + 1; cursor < messages.length; cursor += 1) {
      const next = messages[cursor]!;
      if (next.role === 'assistant') break;
      if (next.role === 'tool') answered.add(next.toolCallId);
    }
    const dangling = (id: string): boolean =>
      !answered.has(id) && (danglingToolCallIds === undefined || danglingToolCallIds.has(id));
    if (!message.toolCalls.some((call) => dangling(call.id))) continue;
    edits ??= new Map();
    edits.set(index, {
      ...message,
      toolCalls: message.toolCalls.filter((call) => !dangling(call.id)),
    });
  }
  if (edits === undefined) return messages;
  return messages.map((message, index) => edits.get(index) ?? message);
}

export function normalizeLlmOutcome(value: unknown, request?: LlmRequest): LlmOutcome {
  if (!isLlmOutcome(value)) return failedOutcome(new Error('invalid llm outcome'));
  const current = value.message;
  if (current === undefined || current === null) return value;
  const existing = current.attributes?.usage ?? value.usage;
  const settledUsage = existing !== undefined && grandTotal(existing) > 0 && current.attributes?.usage !== undefined
    ? current.attributes.usage
    : undefined;
  const salvaged = value.type !== 'done' &&
    (current.attributes?.partial !== undefined || current.attributes?.source === 'salvaged');
  if (settledUsage !== undefined && !salvaged) return value;
  const { partial: _partial, ...currentAttributes } = current.attributes ?? {};
  const message: SettledAssistantMessage = {
    ...current,
    attributes: {
      ...currentAttributes,
      ...(salvaged ? { source: 'llm' } : {}),
      usage: settledUsage ?? completeOutcomeUsage(request, current, existing),
    },
  };
  if (value.type === 'done') return { ...value, message, usage: message.attributes.usage };
  return { ...value, message };
}

function completeOutcomeUsage(
  request: LlmRequest | undefined,
  message: AssistantMessage,
  streamed: TokenUsage | undefined,
): TokenUsage {
  const canEstimateRequest =
    request !== undefined &&
    request.model?.spec !== undefined &&
    request.content?.messages !== undefined &&
    request.protocol?.base !== undefined;
  if (canEstimateRequest) return completeTokenUsage(request, message, streamed);
  const estimatedOutput = estimateMessageTokens(message, { keepThinking: true });
  return {
    ...(streamed ?? emptyUsage()),
    inputOther: streamed?.inputOther ?? 0,
    output: streamed !== undefined && streamed.output > 0 ? streamed.output : estimatedOutput,
    source: 'estimated',
  };
}

export function outcomeForError(signal: AbortSignal, error: unknown): LlmOutcome {
  if (signal.aborted || isAbortErrorSafe(error)) {
    return { type: 'aborted', message: null, usage: undefined, reason: signal.reason };
  }
  return failedOutcome(error);
}

function failedOutcome(error: unknown): LlmOutcome {
  return { type: 'failed', error: toLlmErrorMessage(error), rawError: error };
}

function isAbortErrorSafe(error: unknown): boolean {
  try {
    return isAbortError(error);
  } catch {
    return false;
  }
}

export function runLoopRequest(
  requester: FullLoopLlmRequester,
  input: LoopRequestInput,
  onProgress: (event: LoopRequestProgress) => void,
): Promise<LlmOutcome> {
  let resolve: (outcome: LlmOutcome) => void = () => undefined;
  const promise = new Promise<LlmOutcome>((reply) => {
    resolve = reply;
  });
  let ended = false;
  let activeRequest: LlmRequest | undefined;
  const end = (value: unknown): void => {
    if (ended) return;
    ended = true;
    resolve(normalizeLlmOutcome(value, activeRequest));
  };
  void (async () => {
    let observation: LoopLlmRunObservation | undefined;
    let outcome: LlmOutcome;
    try {
      const prepared = requester.with({
        content: { messages: pairedRequestMessages(input.messages) },
        profile: requestProfileOf(input.profile),
        policy: input.policy,
        attributes: { kind: 'loop', turnId: input.turnId, step: input.step },
      });
      if (input.observer?.start !== undefined) {
        activeRequest = prepared.request({});
        observation = input.observer.start(activeRequest);
      }
      outcome = normalizeLlmOutcome(await prepared.generate(
        {},
        {
          signal: input.signal,
          onAttempt: (attemptRequest, info) => {
            activeRequest = attemptRequest;
            observation?.attempt?.(attemptRequest, info);
          },
          onEvent: (event) => {
            observation?.event?.(event);
            if (event.type === 'llm.ended') end(event.outcome);
            else onProgress(event);
          },
        },
      ), activeRequest);
    } catch (error) {
      outcome = outcomeForError(input.signal, error);
    }
    observation?.settle?.(outcome, input.signal);
    end(outcome);
  })();
  return promise;
}
