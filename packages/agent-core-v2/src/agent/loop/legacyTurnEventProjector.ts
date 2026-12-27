import type { AssistantMessage, UserMessage } from '@moonshot-ai/core/llm/message';
import type { FinishReason, LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import {
  emptyUsage,
  mergeUsagePatch,
  toPublicUsage,
  type TokenUsage,
} from '@moonshot-ai/core/llm/usage';
import type { LoopEmitted, StepOutcome, TurnOutcome, TurnTrigger } from '@moonshot-ai/core/loop/index';

import type { IDisposable } from '#/_base/di/lifecycle';
import { abortError, isUserCancellation } from '#/_base/utils/abort';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { retryErrorFields } from '#/_base/utils/retry';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import type { IEventBus } from '#/app/event/eventBus';
import type { TurnAttributionSummary } from '#/session/requestAttribution/requestAttribution';
import type { TurnGateView,
} from '#/agent/prompt/promptService';
import { ErrorCodes, Error2, fromErrorPayload, isCodedError, isError2, toKimiErrorPayload } from '#/errors';
import {
  isTurnStartingBlocked,
  turnStartingBlockedError,
} from '#/agent/loop/outcome';

import { AgentLoopEvent } from './agentLoopEvent';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { isMaxStepsExceededError, type LoopSnapshot } from './loop';
import {
  turnPromptAttachments,
  turnPromptText,
  type AssistantDeltaPayload,
  type ThinkingDeltaPayload,
  type ToolCallDeltaPayload,
  type TurnStartedPayload,
  type TurnStepCompletedPayload,
  type TurnStepInterruptedPayload,
  type TurnStepRetryingPayload,
  type TurnStepStartedPayload,
  type TurnStepStreamResetPayload,
} from './turnEvents';
import { turnInterruptReason, type TurnEndedPayload, type TurnInterruptReason, type TurnPrompt } from './turnOps';

type Stamped<P, T extends string> = P & { readonly type: T; readonly time: number };

export type ProjectedTurnEvent =
  | Stamped<Omit<TurnPrompt, 'serialize'>, 'turn.prompt'>
  | Stamped<TurnStartedPayload, 'turn.started'>
  | Stamped<TurnEndedPayload, 'turn.ended'>
  | Stamped<TurnStepStartedPayload, 'turn.step.started'>
  | Stamped<TurnStepCompletedPayload, 'turn.step.completed'>
  | Stamped<TurnStepRetryingPayload, 'turn.step.retrying'>
  | Stamped<TurnStepInterruptedPayload, 'turn.step.interrupted'>
  | Stamped<TurnStepStreamResetPayload, 'turn.step.stream_reset'>
  | Stamped<AssistantDeltaPayload, 'assistant.delta'>
  | Stamped<ThinkingDeltaPayload, 'thinking.delta'>
  | Stamped<ToolCallDeltaPayload, 'tool.call.delta'>;

export interface LegacyTurnEventProjectorOptions {
  readonly agentId: string;
  readonly isTurnEnding?: () => boolean;
  readonly snapshot?: () => LoopSnapshot | undefined;
  readonly turnSummary?: (turnId: number) => TurnAttributionSummary | undefined;
  readonly turnView?: (turnId: number) => TurnGateView | undefined;
  readonly onEvent: (event: ProjectedTurnEvent) => void;
}

interface StepStreamState {
  readonly number: number;
  readonly uuid?: string;
  usage?: TokenUsage;
  timing?: LlmTiming;
  providerFinishReason?: FinishReason;
  rawFinishReason?: string;
  llmOutcomeType?: LlmOutcome['type'];
  pendingToolIds: Set<string>;
}

export function subscribeLegacyTurnEvents(
  bus: IEventBus,
  options: LegacyTurnEventProjectorOptions,
): IDisposable {
  const { agentId } = options;
  let activeTurnId: number | undefined;
  let pendingTurnId: number | undefined;
  let turnMessage: UserMessage | undefined;
  let turnTrigger: TurnTrigger | undefined;
  let turnOrigin: PromptOrigin | undefined;
  let turnPromptId: string | undefined;
  let promptOnlyPending = false;
  const stepIds = new Map<number, string>();
  let current: StepStreamState | undefined;
  let retryPending = false;
  let lastStep: { readonly number: number; readonly outcome: StepOutcome } | undefined;
  let lastStepStopReason: string | undefined;

  const initialTurn = options.snapshot?.()?.turn;
  if (initialTurn !== undefined) {
    activeTurnId = initialTurn.turnId;
    if (initialTurn.stepId !== undefined) stepIds.set(initialTurn.step, initialTurn.stepId);
    if (initialTurn.phase === 'retrying' || initialTurn.retry !== undefined) {
      retryPending = true;
    } else if (initialTurn.step > 0) {
      current = {
        number: initialTurn.step,
        uuid: initialTurn.stepId,
        usage: initialTurn.usage,
        timing: initialTurn.timing,
        providerFinishReason: initialTurn.providerFinishReason,
        rawFinishReason: initialTurn.rawFinishReason,
        pendingToolIds: new Set(initialTurn.activeToolCalls.map((call) => call.toolCallId)),
      };
    }
  }

  const emitPrompt = (
    envelope: AgentLoopEvent,
    turnId: number,
    trigger: TurnTrigger,
    message?: UserMessage,
  ): void => {
    const origin = (message?.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
    const promptId = message?.attributes?.promptId;
    options.onEvent({
      type: 'turn.prompt',
      time: envelope.time,
      agentId,
      input: message?.content ?? [],
      origin,
      ...(promptId === undefined ? {} : { promptId }),
      turnId,
      trigger: trigger === 'notify' || trigger === 'continue' ? trigger : 'normal',
    });
  };

  const emitStart = (
    envelope: AgentLoopEvent,
    turnId: number,
    message?: UserMessage,
    origin?: PromptOrigin,
    promptId?: string,
  ): void => {
    activeTurnId = turnId;
    lastStep = undefined;
    const started = coreTurnStart(turnId, message, origin, promptId);
    const promptAttachments = message === undefined
      ? undefined
      : turnPromptAttachments(message.content, started.origin);
    options.onEvent({
      type: 'turn.started',
      time: envelope.time,
      agentId,
      ...started,
      ...(promptAttachments === undefined ? {} : { promptAttachments }),
    });
  };

  const completeStep = (envelope: AgentLoopEvent, step: StepStreamState, finishReason: FinishReason): void => {
    if (activeTurnId === undefined || options.isTurnEnding?.() === true) return;
    options.onEvent({
      type: 'turn.step.completed',
      time: envelope.time,
      agentId,
      turnId: activeTurnId,
      step: step.number,
      stepId: step.uuid,
      usage: step.usage ?? emptyUsage(),
      finishReason,
      llmFirstTokenLatencyMs: step.timing?.firstTokenLatencyMs,
      llmStreamDurationMs: step.timing?.streamDurationMs,
      llmRequestBuildMs: step.timing?.requestBuildMs,
      llmServerFirstTokenMs: step.timing?.serverFirstTokenMs,
      llmServerDecodeMs: step.timing?.serverDecodeMs,
      llmClientConsumeMs: step.timing?.clientConsumeMs,
      llmClientBlockedMs: step.timing?.clientBlockedMs,
      providerFinishReason: step.providerFinishReason,
      rawFinishReason: step.rawFinishReason,
    });
  };

  return bus.subscribe(AgentLoopEvent, (envelope) => {
    if (envelope.agentId !== agentId) return;
    const { event } = envelope;
    switch (event.type) {
      case 'turn.started': {
        if (event.startBlocked === true) {
          pendingTurnId = event.turnId;
          turnMessage = undefined;
          turnOrigin = undefined;
          turnPromptId = event.promptIds[0];
          promptOnlyPending = false;
          return;
        }
        pendingTurnId = event.turnId;
        const view = options.turnView?.(event.turnId);
        turnMessage = view?.message;
        turnTrigger = event.trigger;
        turnOrigin = view?.origin;
        turnPromptId = view?.promptId;
        promptOnlyPending = event.promptOnly === true;
        if (promptOnlyPending || event.trigger !== 'continue' || activeTurnId === event.turnId) return;
        emitPrompt(envelope, event.turnId, event.trigger, event.trigger === 'continue' ? undefined : turnMessage);
        emitStart(envelope, event.turnId, turnMessage, turnOrigin, turnPromptId);
        return;
      }
      case 'turn.resumed': {
        pendingTurnId = event.turnId;
        const view = options.turnView?.(event.turnId);
        turnMessage = view?.message;
        turnOrigin = view?.origin;
        turnPromptId = view?.promptId;
        turnTrigger = event.trigger;
        promptOnlyPending = false;
        if (activeTurnId === event.turnId) return;
        emitStart(envelope, event.turnId, turnMessage, turnOrigin, turnPromptId);
        return;
      }
      case 'message.appended': {
        if (
          (event.source === 'normal' || event.source === 'notify') &&
          event.message?.role === 'user'
        ) {
          turnMessage = event.message;
          if (activeTurnId !== undefined || (!promptOnlyPending && pendingTurnId !== event.turnId)) return;
          promptOnlyPending = false;
          const trigger = turnTrigger ?? (event.source === 'notify' ? 'notify' : 'normal');
          emitPrompt(envelope, event.turnId, trigger, turnMessage);
          emitStart(envelope, event.turnId, turnMessage);
          return;
        }
        if (event.source !== 'llm' || activeTurnId !== event.turnId || current === undefined) return;
        if (current.llmOutcomeType === 'failed') return;
        const entry = event.message as AssistantMessage;
        const attributes = entry.attributes;
        current.usage = attributes?.usage ?? current.usage;
        current.providerFinishReason = attributes?.finish?.finishReason ?? current.providerFinishReason;
        current.rawFinishReason = attributes?.finish?.rawFinishReason ?? current.rawFinishReason;
        const toolCalls = entry.toolCalls;
        if (toolCalls.length > 0) {
          current.pendingToolIds = new Set(toolCalls.map((call) => call.id));
          return;
        }
        if (attributes?.partial === true) return;
        completeStep(envelope, current, current.providerFinishReason ?? 'completed');
        return;
      }
      case 'step.started': {
        if (activeTurnId === undefined) {
          const trigger = turnTrigger ?? 'continue';
          emitPrompt(envelope, event.turnId, trigger, trigger === 'continue' ? undefined : turnMessage);
          emitStart(envelope, event.turnId, turnMessage);
        }
        if (activeTurnId !== event.turnId) return;
        stepIds.set(event.step, event.stepId);
        current = { number: event.step, uuid: event.stepId, pendingToolIds: new Set() };
        retryPending = false;
        options.onEvent({
          type: 'turn.step.started',
          time: envelope.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          stepId: event.stepId,
        });
        return;
      }
      case 'llm.requested': {
        if (activeTurnId !== event.turnId) return;
        if (!retryPending && current !== undefined) return;
        retryPending = false;
        const stepId = stepIds.get(event.step);
        current = { number: event.step, uuid: stepId, pendingToolIds: new Set() };
        options.onEvent({
          type: 'turn.step.started',
          time: envelope.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          stepId,
        });
        return;
      }
      case 'llm.delta.part': {
        if (activeTurnId !== event.turnId) return;
        const part = event.part;
        switch (part.type) {
          case 'text':
            options.onEvent({
              type: 'assistant.delta',
              time: envelope.time,
              agentId,
              turnId: event.turnId,
              delta: part.text,
              block: event.block,
            });
            return;
          case 'think':
            if (part.hidden === true) return;
            options.onEvent({
              type: 'thinking.delta',
              time: envelope.time,
              agentId,
              turnId: event.turnId,
              delta: part.think,
              block: event.block,
            });
            return;
          case 'function':
            options.onEvent({
              type: 'tool.call.delta',
              time: envelope.time,
              agentId,
              turnId: event.turnId,
              toolCallId: part.id,
              name: part.name,
              argumentsPart: part.arguments ?? undefined,
            });
            return;
          case 'tool_call_part': {
            const toolCallId = part.toolCallId;
            if (toolCallId === undefined) return;
            options.onEvent({
              type: 'tool.call.delta',
              time: envelope.time,
              agentId,
              turnId: event.turnId,
              toolCallId,
              argumentsPart: part.argumentsPart ?? undefined,
            });
            return;
          }
          case 'audio_url':
          case 'image_url':
          case 'video_url':
            return;
        }
        return;
      }
      case 'llm.delta.usage': {
        if (activeTurnId !== event.turnId || current === undefined) return;
        current.usage = toPublicUsage(mergeUsagePatch(current.usage, event.usage));
        return;
      }
      case 'llm.delta.finish': {
        if (activeTurnId !== event.turnId || current === undefined) return;
        current.providerFinishReason = event.finish.finishReason ?? undefined;
        current.rawFinishReason = event.finish.rawFinishReason ?? undefined;
        return;
      }
      case 'llm.ended': {
        if (activeTurnId !== event.turnId || current === undefined) return;
        current.llmOutcomeType = event.outcome.type;
        if (event.outcome.type === 'done') {
          current.timing = event.outcome.timing;
          current.usage = toPublicUsage(event.outcome.usage);
        }
        return;
      }
      case 'llm.retry': {
        if (activeTurnId !== event.turnId) return;
        if (current?.uuid !== undefined) {
          options.onEvent({
            type: 'turn.step.stream_reset',
            time: envelope.time,
            agentId,
            turnId: event.turnId,
            step: current.number,
            stepId: current.uuid,
          });
        }
        current = undefined;
        retryPending = true;
        if (event.reason === 'recovery') return;
        const fields = retryErrorFields(event.error);
        options.onEvent({
          type: 'turn.step.retrying',
          time: envelope.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          stepId: stepIds.get(event.step),
          failedAttempt: event.failedAttempt,
          nextAttempt: event.nextAttempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          errorName: fields.errorName,
          errorMessage: fields.errorMessage,
          statusCode: fields.statusCode,
        });
        return;
      }
      case 'tool.ended': {
        if (activeTurnId !== event.turnId || current === undefined || current.number !== event.step) return;
        current.pendingToolIds.delete(event.toolCallId);
        if (current.pendingToolIds.size > 0) return;
        completeStep(envelope, current, 'tool_calls');
        return;
      }
      case 'step.ended': {
        retryPending = false;
        if (activeTurnId !== event.turnId) return;
        current = undefined;
        lastStep = { number: event.step, outcome: event.outcome };
        const doneCause = event.outcome.type === 'done' ? event.outcome.cause : undefined;
        if (doneCause?.reason === 'stop_turn') lastStepStopReason = doneCause.message;
        else if (doneCause?.by === 'toolDedupe') lastStepStopReason = doneCause.message ?? doneCause.reason;
        if (event.outcome.type !== 'done' || event.outcome.cause?.reason !== 'steered') return;
        lastStep = undefined;
        options.onEvent({
          type: 'turn.step.interrupted',
          time: envelope.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          stepId: stepIds.get(event.step),
          reason: 'steered',
        });
        return;
      }
      case 'turn.ended': {
        if (pendingTurnId === event.turnId && activeTurnId === undefined) {
          if (promptOnlyPending) {
            const trigger = turnTrigger ?? 'normal';
            emitPrompt(envelope, event.turnId, trigger, trigger === 'continue' ? undefined : turnMessage);
          }
          const blockedAtStart = isTurnStartingBlocked(event.outcome);
          emitStart(
            envelope,
            event.turnId,
            promptOnlyPending || !blockedAtStart ? turnMessage : undefined,
            turnOrigin,
            turnPromptId,
          );
        }
        if (pendingTurnId === event.turnId) {
          pendingTurnId = undefined;
          turnMessage = undefined;
          turnTrigger = undefined;
          turnOrigin = undefined;
          turnPromptId = undefined;
          promptOnlyPending = false;
        }
        if (activeTurnId !== event.turnId) return;
        retryPending = false;
        current = undefined;
        stepIds.clear();
        activeTurnId = undefined;
        const step = lastStep;
        lastStep = undefined;
        const payload = fallbackTurnEnded(agentId, event, options.turnView?.(event.turnId)?.promptIds ?? [], lastStepStopReason);
        lastStepStopReason = undefined;
        const summary = options.turnSummary?.(event.turnId);
        if (step !== undefined && isInterruptedStepOutcome(step.outcome)) {
          options.onEvent({
            type: 'turn.step.interrupted',
            time: envelope.time,
            agentId,
            turnId: event.turnId,
            step: step.number,
            ...stepInterruptionDetail(event.outcome, payload.interruptReason),
          });
        }
        options.onEvent({
          type: 'turn.ended',
          time: envelope.time,
          ...payload,
          ...summary,
          requestId: summary?.requestId,
          replyModel: payload.reason === 'cancelled' ? undefined : summary?.replyModel,
        });
        return;
      }
      case 'context.rejected':
      case 'context.settled':
      case 'hook.failed':
      case 'llm.delta.message_id':
      case 'llm.delta.request_id':
      case 'llm.delta.response_header':
      case 'llm.delta.timing':
      case 'llm.delta.tool_call_end':
      case 'llm.notice':
      case 'llm.started':
      case 'prompt.canceled':
      case 'prompt.notified':
      case 'prompt.reminded':
      case 'prompt.steered':
      case 'prompt.submitted':
      case 'system_prompt.settled':
      case 'tool.async_ended':
      case 'tool.delta':
      case 'tool.started':
      case 'tools.settled':
        return;
    }
  });
}

function isInterruptedStepOutcome(outcome: StepOutcome): boolean {
  if (outcome.type === 'aborted' || outcome.type === 'failed') return true;
  return outcome.type === 'blocked' && outcome.at === 'step.starting';
}

function stepInterruptionDetail(
  outcome: TurnOutcome,
  interruptReason?: TurnInterruptReason,
): { readonly reason: string; readonly message?: string } {
  if (outcome.type === 'aborted' || interruptReason === 'user_cancelled' || interruptReason === 'aborted') {
    const reason = (outcome.type === 'aborted' ? outcome.reason : undefined) ?? abortError('Turn aborted');
    if (isUserCancellation(reason) || interruptReason === 'user_cancelled') return { reason: 'aborted' };
    return { reason: 'aborted', message: toErrorMessage(reason) };
  }
  const failure = outcome.type === 'failed' ? outcome.error : undefined;
  const error = (isError2(failure) ? failure : undefined)
    ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
    ?? failure
    ?? (outcome.type === 'blocked'
      ? new Error2(ErrorCodes.INTERNAL, outcome.cause.message ?? outcome.cause.reason)
      : new Error('Turn failed'));
  const interruptedError = isError2(error) && error.code === ErrorCodes.INTERNAL && error.cause !== undefined
    ? error.cause
    : error;
  return {
    reason: isMaxStepsExceededError(error) || interruptReason === 'max_steps' ? 'max_steps' : 'error',
    message: toErrorMessage(interruptedError),
  };
}

function fallbackTurnEnded(
  agentId: string,
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  promptIds: readonly string[],
  stepStopReason?: string,
): TurnEndedPayload {
  const { outcome } = event;
  const shared = {
    agentId,
    turnId: event.turnId,
    ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
    ...(event.continuation === undefined ? {} : { continuation: event.continuation }),
  };
  if (outcome.type === 'aborted') {
    return {
      ...shared,
      reason: 'cancelled',
      interruptReason: turnInterruptReason({ type: 'cancelled', steps: 0, reason: outcome.reason }),
    };
  }
  if (outcome.type === 'done') {
    const stopReason = outcome.cause?.reason === 'prompt_only' ? 'prompt_only' : stepStopReason;
    return {
      ...shared,
      reason: 'completed',
      ...(stopReason === undefined ? {} : { stopReason }),
    };
  }
  if (outcome.type === 'blocked' && outcome.at === 'turn.starting') {
    const blocked = outcome.cause.reason === 'blocked';
    const failure = turnStartingBlockedError(outcome.cause);
    return {
      ...shared,
      reason: blocked ? 'blocked' : 'failed',
      error: toKimiErrorPayload(failure),
      interruptReason: blocked ? 'blocked' : turnInterruptReason({ type: 'failed', steps: 0, error: failure }),
      promptIds: [...promptIds],
    };
  }
  const failure = outcome.type === 'failed'
    ? (outcome.error ?? new Error('Turn failed'))
    : new Error2(ErrorCodes.INTERNAL, outcome.cause.message ?? outcome.cause.reason);
  const error = toKimiErrorPayload(failure);
  return {
    ...shared,
    reason: 'failed',
    error,
    interruptReason: turnInterruptReason({ type: 'failed', steps: 0, error: fromErrorPayload(error) }),
  };
}

interface LegacyTurnStart {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
}

function coreTurnStart(
  turnId: number,
  message?: UserMessage,
  originOverride?: PromptOrigin,
  promptIdOverride?: string,
): LegacyTurnStart {
  const origin = originOverride ?? (message?.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const promptId = promptIdOverride ?? message?.attributes?.promptId;
  const base = promptId === undefined ? { turnId, origin } : { turnId, promptId, origin };
  if (message === undefined) return base;
  const prompt = turnPromptText(
    message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}
