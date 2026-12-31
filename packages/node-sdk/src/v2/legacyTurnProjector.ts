import { retryErrorFields } from '@moonshot-ai/agent-core-v2/_base/utils/retry';
import type { AssistantMessage, ContentPart, UserMessage } from '@moonshot-ai/core/llm/message';
import { USER_PROMPT_ORIGIN } from '@moonshot-ai/core/llm/origin';
import type { FinishReason, LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import { emptyUsage, mergeUsagePatch, toPublicUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopEmitted, StepOutcome, TurnOutcome, TurnTrigger } from '@moonshot-ai/core/loop/index';
import {
  turnPromptAttachments,
  turnPromptText,
  type IDisposable,
  type IEventBus,
  type TurnAttributionSummary,
} from '@moonshot-ai/agent-core-v2';
import { LOOP_EMITTED_TYPES, type AgentLoopBusEvent } from '#/v2-host';

import { isUserPromptSubmitHookPart } from '@moonshot-ai/agent-core-v2/agent/contextMemory/hookParts';
import { isTurnStartingBlocked, turnStartingBlockedError } from '@moonshot-ai/agent-core-v2/agent/loop/outcome';
import { abortError, isUserCancellation } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import { toErrorMessage } from '@moonshot-ai/agent-core-v2/_base/errors/errorMessage';
import {
  ErrorCodes,
  Error2,
  fromErrorPayload,
  isCodedError,
  isError2,
  toKimiErrorPayload,
} from '@moonshot-ai/agent-core-v2/errors';

import type {
  EnginePromptOrigin,
  TurnContinuation,
  TurnErrorPayload,
  TurnInterruptReason,
} from '../v1-dto';

type Stamped<P, T extends string> = P & { readonly type: T; readonly time: number; readonly agentId: string };

export interface ProjectedTurnPromptPayload {
  readonly input: readonly ContentPart[];
  readonly origin: EnginePromptOrigin;
  readonly promptId?: string;
  readonly turnId: number;
  readonly trigger: 'normal' | 'notify' | 'continue';
}

export interface ProjectedTurnStartedPayload {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: EnginePromptOrigin;
  readonly prompt?: string;
  readonly promptAttachments?: ReturnType<typeof turnPromptAttachments>;
}

export interface ProjectedTurnEndedPayload {
  readonly turnId: number;
  readonly reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
  readonly error?: TurnErrorPayload;
  readonly durationMs?: number;
  readonly interruptReason?: TurnInterruptReason;
  readonly requestId?: string;
  readonly continuation?: TurnContinuation;
  readonly promptIds?: readonly string[];
  readonly stopReason?: string;
  readonly replyModel?: TurnAttributionSummary['replyModel'];
  readonly modelSteps?: TurnAttributionSummary['modelSteps'];
}

export type ProjectedTurnEvent =
  | Stamped<ProjectedTurnPromptPayload, 'turn.prompt'>
  | Stamped<ProjectedTurnStartedPayload, 'turn.started'>
  | Stamped<ProjectedTurnEndedPayload, 'turn.ended'>
  | Stamped<{ turnId: number; step: number; stepId?: string }, 'turn.step.started'>
  | Stamped<{
      turnId: number;
      step: number;
      stepId?: string;
      usage: TokenUsage;
      finishReason: string;
      llmFirstTokenLatencyMs?: number;
      llmStreamDurationMs?: number;
      llmRequestBuildMs?: number;
      llmServerFirstTokenMs?: number;
      llmServerDecodeMs?: number;
      llmClientConsumeMs?: number;
      llmClientBlockedMs?: number;
      providerFinishReason?: FinishReason;
      rawFinishReason?: string;
    }, 'turn.step.completed'>
  | Stamped<{
      turnId: number;
      step: number;
      stepId?: string;
      failedAttempt: number;
      nextAttempt: number;
      maxAttempts: number;
      delayMs: number;
      errorName: string;
      errorMessage: string;
      statusCode?: number;
    }, 'turn.step.retrying'>
  | Stamped<{ turnId: number; step: number; stepId?: string; reason: string; message?: string }, 'turn.step.interrupted'>
  | Stamped<{ turnId: number; step: number; stepId: string }, 'turn.step.stream_reset'>
  | Stamped<{ turnId: number; delta: string; block?: number }, 'assistant.delta'>
  | Stamped<{ turnId: number; delta: string; block?: number }, 'thinking.delta'>
  | Stamped<{ turnId: number; toolCallId: string; name?: string; argumentsPart?: string }, 'tool.call.delta'>;

export interface ProjectorTurnSeed {
  readonly turnId: number;
  readonly phase: string;
  readonly step: number;
  readonly stepId?: string;
  readonly usage?: TokenUsage;
  readonly timing?: LlmTiming;
  readonly providerFinishReason?: FinishReason;
  readonly rawFinishReason?: string;
  readonly retry?: unknown;
  readonly activeToolCalls: readonly { readonly toolCallId: string }[];
}

export interface LegacyTurnProjectorOptions {
  readonly agentId: string;
  readonly snapshot?: () => { readonly turn?: ProjectorTurnSeed } | undefined;
  readonly resumedMessage?: (turnId: number, promptIds: readonly string[]) => UserMessage | undefined;
  readonly turnSummary?: (turnId: number) => TurnAttributionSummary | undefined;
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
  interrupted?: boolean;
  pendingToolIds: Set<string>;
}

export function subscribeLegacyTurnEvents(
  bus: IEventBus,
  options: LegacyTurnProjectorOptions,
): IDisposable {
  const { agentId } = options;
  let activeTurnId: number | undefined;
  let pendingTurnId: number | undefined;
  let turnMessage: UserMessage | undefined;
  let turnTrigger: TurnTrigger | undefined;
  let turnOrigin: EnginePromptOrigin | undefined;
  let turnPromptId: string | undefined;
  let pendingPromptIds: readonly string[] = [];
  let promptOnlyPending = false;
  let startedAnnounced = false;
  let startingCanceled = false;
  const committedTurnIds = new Set<number>();
  const stepIds = new Map<number, string>();
  let current: StepStreamState | undefined;
  let retryPending = false;
  let lastStep: { readonly number: number; readonly outcome: StepOutcome } | undefined;
  let lastStepStopReason: string | undefined;

  const initialTurn = options.snapshot?.()?.turn;
  if (initialTurn !== undefined) {
    activeTurnId = initialTurn.turnId;
    committedTurnIds.add(initialTurn.turnId);
    if (initialTurn.stepId !== undefined) stepIds.set(initialTurn.step, initialTurn.stepId);
    if (initialTurn.phase === 'retrying' || initialTurn.retry !== undefined) {
      retryPending = true;
    } else if (initialTurn.step > 0) {
      current = {
        number: initialTurn.step,
        ...(initialTurn.stepId === undefined ? {} : { uuid: initialTurn.stepId }),
        ...(initialTurn.usage === undefined ? {} : { usage: initialTurn.usage }),
        ...(initialTurn.timing === undefined ? {} : { timing: initialTurn.timing }),
        ...(initialTurn.providerFinishReason === undefined ? {} : { providerFinishReason: initialTurn.providerFinishReason }),
        ...(initialTurn.rawFinishReason === undefined ? {} : { rawFinishReason: initialTurn.rawFinishReason }),
        pendingToolIds: new Set(initialTurn.activeToolCalls.map((call) => call.toolCallId)),
      };
    }
  }

  const emitPrompt = (
    event: AgentLoopBusEvent,
    turnId: number,
    trigger: TurnTrigger,
    message?: UserMessage,
  ): void => {
    const origin = (message?.attributes?.origin as EnginePromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
    const promptId = message?.attributes?.promptId;
    options.onEvent({
      type: 'turn.prompt',
      time: event.time,
      agentId,
      input: message?.content ?? [],
      origin,
      ...(promptId === undefined ? {} : { promptId }),
      turnId,
      trigger: trigger === 'notify' || trigger === 'continue' ? trigger : 'normal',
    });
  };

  const emitStart = (
    event: AgentLoopBusEvent,
    turnId: number,
    message?: UserMessage,
    origin?: EnginePromptOrigin,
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
      time: event.time,
      agentId,
      ...started,
      ...(promptAttachments === undefined ? {} : { promptAttachments }),
    });
  };

  const completeStep = (event: AgentLoopBusEvent, step: StepStreamState, finishReason: FinishReason): void => {
    if (activeTurnId === undefined || step.interrupted === true) return;
    options.onEvent({
      type: 'turn.step.completed',
      time: event.time,
      agentId,
      turnId: activeTurnId,
      step: step.number,
      ...(step.uuid === undefined ? {} : { stepId: step.uuid }),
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

  const clearPendingTurn = (): void => {
    pendingTurnId = undefined;
    turnMessage = undefined;
    turnTrigger = undefined;
    turnOrigin = undefined;
    turnPromptId = undefined;
    pendingPromptIds = [];
    promptOnlyPending = false;
    startedAnnounced = false;
    startingCanceled = false;
  };

  const onLoopEvent = (event: AgentLoopBusEvent): void => {
    switch (event.type) {
      case 'turn.starting': {
        pendingTurnId = event.turnId;
        turnMessage = undefined;
        turnTrigger = event.trigger;
        turnOrigin = event.origin as EnginePromptOrigin | undefined;
        turnPromptId = event.promptIds[0];
        pendingPromptIds = event.promptIds;
        promptOnlyPending = false;
        startedAnnounced = false;
        startingCanceled = false;
        return;
      }
      case 'turn.started': {
        if (pendingTurnId !== event.turnId) {
          pendingTurnId = event.turnId;
          turnMessage = undefined;
          turnOrigin = undefined;
          startingCanceled = false;
        }
        startedAnnounced = true;
        turnTrigger = event.trigger;
        turnOrigin = (event.origin as EnginePromptOrigin | undefined) ?? turnOrigin;
        turnPromptId = event.promptIds[0];
        pendingPromptIds = event.promptIds;
        promptOnlyPending = event.promptOnly === true;
        return;
      }
      case 'turn.resumed': {
        committedTurnIds.add(event.turnId);
        pendingTurnId = event.turnId;
        turnTrigger = event.trigger;
        promptOnlyPending = false;
        startedAnnounced = true;
        startingCanceled = false;
        if (activeTurnId === event.turnId) return;
        const resumed = event.trigger === 'continue' ? undefined : options.resumedMessage?.(event.turnId, event.promptIds);
        turnMessage = resumed;
        turnOrigin = (event.origin as EnginePromptOrigin | undefined)
          ?? (resumed?.attributes?.origin as EnginePromptOrigin | undefined);
        turnPromptId = resumed?.attributes?.promptId ?? event.promptIds[0];
        emitStart(event, event.turnId, turnMessage, turnOrigin, turnPromptId);
        return;
      }
      case 'prompt.canceled': {
        if (
          event.canceled &&
          pendingTurnId !== undefined &&
          !startedAnnounced &&
          pendingPromptIds.includes(event.promptId)
        ) {
          startingCanceled = true;
        }
        return;
      }
      case 'message.appended': {
        if (event.blocked === true) return;
        if (
          (event.source === 'normal' || event.source === 'notify') &&
          event.message?.role === 'user'
        ) {
          committedTurnIds.add(event.turnId);
          turnMessage = event.message;
          if (activeTurnId !== undefined || (!promptOnlyPending && pendingTurnId !== event.turnId)) return;
          promptOnlyPending = false;
          const trigger = turnTrigger ?? (event.source === 'notify' ? 'notify' : 'normal');
          emitPrompt(event, event.turnId, trigger, turnMessage);
          emitStart(event, event.turnId, turnMessage);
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
        completeStep(event, current, current.providerFinishReason ?? 'completed');
        return;
      }
      case 'step.started': {
        committedTurnIds.add(event.turnId);
        if (activeTurnId === undefined) {
          const trigger = turnTrigger ?? 'continue';
          emitPrompt(event, event.turnId, trigger, trigger === 'continue' ? undefined : turnMessage);
          emitStart(event, event.turnId, turnMessage, turnOrigin, turnPromptId);
        }
        if (activeTurnId !== event.turnId) return;
        stepIds.set(event.step, event.stepId);
        current = { number: event.step, ...(event.stepId === undefined ? {} : { uuid: event.stepId }), pendingToolIds: new Set() };
        retryPending = false;
        options.onEvent({
          type: 'turn.step.started',
          time: event.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
        });
        return;
      }
      case 'llm.requested': {
        if (activeTurnId !== event.turnId) return;
        if (!retryPending && current !== undefined) return;
        retryPending = false;
        const stepId = stepIds.get(event.step);
        current = { number: event.step, ...(stepId === undefined ? {} : { uuid: stepId }), pendingToolIds: new Set() };
        options.onEvent({
          type: 'turn.step.started',
          time: event.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          ...(stepId === undefined ? {} : { stepId }),
        });
        return;
      }
      case 'llm.delta.part': {
        if (activeTurnId !== event.turnId) return;
        const part = event.part;
        switch (part.type) {
          case 'text':
            options.onEvent({ type: 'assistant.delta', time: event.time, agentId, turnId: event.turnId, delta: part.text, ...(event.block === undefined ? {} : { block: event.block }) });
            return;
          case 'think':
            if (part.hidden === true) return;
            options.onEvent({ type: 'thinking.delta', time: event.time, agentId, turnId: event.turnId, delta: part.think, ...(event.block === undefined ? {} : { block: event.block }) });
            return;
          case 'function':
            options.onEvent({
              type: 'tool.call.delta',
              time: event.time,
              agentId,
              turnId: event.turnId,
              toolCallId: part.id,
              ...(part.name === undefined ? {} : { name: part.name }),
              ...(part.arguments === undefined || part.arguments === null ? {} : { argumentsPart: part.arguments }),
            });
            return;
          case 'tool_call_part': {
            const toolCallId = part.toolCallId;
            if (toolCallId === undefined) return;
            options.onEvent({
              type: 'tool.call.delta',
              time: event.time,
              agentId,
              turnId: event.turnId,
              toolCallId,
              ...(part.argumentsPart === undefined || part.argumentsPart === null ? {} : { argumentsPart: part.argumentsPart }),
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
        if (event.outcome.type !== 'done') current.interrupted = true;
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
            time: event.time,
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
          time: event.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          ...(stepIds.get(event.step) === undefined ? {} : { stepId: stepIds.get(event.step) }),
          failedAttempt: event.failedAttempt,
          nextAttempt: event.nextAttempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          errorName: fields.errorName,
          errorMessage: fields.errorMessage,
          ...(fields.statusCode === undefined ? {} : { statusCode: fields.statusCode }),
        });
        return;
      }
      case 'tool.ended': {
        if (activeTurnId !== event.turnId || current === undefined || current.number !== event.step) return;
        if (event.outcome.type === 'aborted' || event.outcome.type === 'blocked') current.interrupted = true;
        current.pendingToolIds.delete(event.toolCallId);
        if (current.pendingToolIds.size > 0) return;
        completeStep(event, current, 'tool_calls');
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
          time: event.time,
          agentId,
          turnId: event.turnId,
          step: event.step,
          ...(stepIds.get(event.step) === undefined ? {} : { stepId: stepIds.get(event.step) }),
          reason: 'steered',
        });
        return;
      }
      case 'turn.ended': {
        const committed = committedTurnIds.delete(event.turnId);
        if (pendingTurnId === event.turnId && activeTurnId === undefined) {
          const blockedAtStart = isTurnStartingBlocked(event.outcome);
          const gatedPromptOnly = promptOnlyPending && !startingCanceled;
          if (!blockedAtStart && !committed && !gatedPromptOnly) {
            clearPendingTurn();
            return;
          }
          if (gatedPromptOnly || !blockedAtStart) {
            const trigger = turnTrigger ?? 'normal';
            emitPrompt(event, event.turnId, trigger, trigger === 'continue' ? undefined : turnMessage);
          }
          emitStart(
            event,
            event.turnId,
            gatedPromptOnly || !blockedAtStart ? turnMessage : undefined,
            blockedAtStart ? undefined : turnOrigin,
            blockedAtStart ? (event.promptIds !== undefined ? event.promptIds[0] : turnPromptId) : turnPromptId,
          );
        }
        if (pendingTurnId === event.turnId) {
          clearPendingTurn();
        }
        if (activeTurnId !== event.turnId) return;
        retryPending = false;
        current = undefined;
        stepIds.clear();
        activeTurnId = undefined;
        const step = lastStep;
        lastStep = undefined;
        const payload = fallbackTurnEnded(event, event.promptIds ?? [], lastStepStopReason);
        lastStepStopReason = undefined;
        const summary = options.turnSummary?.(event.turnId);
        if (step !== undefined && isInterruptedStepOutcome(step.outcome)) {
          options.onEvent({
            type: 'turn.step.interrupted',
            time: event.time,
            agentId,
            turnId: event.turnId,
            step: step.number,
            ...stepInterruptionDetail(event.outcome, payload.interruptReason),
          });
        }
        options.onEvent({
          type: 'turn.ended',
          time: event.time,
          agentId,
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
      case 'prompt.notified':
      case 'prompt.reminded':
      case 'prompt.steered':
      case 'prompt.submitted':
      case 'step.starting':
      case 'system_prompt.settled':
      case 'tool.async_ended':
      case 'tool.delta':
      case 'tool.started':
      case 'tools.settled':
        return;
    }
  };

  // Subscribe per Core event type so v1 projections dispatch in `perType` after
  // the engine's own turn lifecycle subscribers (matching pre-flattening order).
  const subscriptions = LOOP_EMITTED_TYPES.map((type) =>
    bus.subscribe(type, (event) => {
      if (event.agentId === agentId) onLoopEvent(event);
    }),
  );
  return {
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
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
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  promptIds: readonly string[],
  stepStopReason?: string,
): Omit<ProjectedTurnEndedPayload, 'requestId' | 'replyModel' | 'modelSteps'> {
  const { outcome } = event;
  const shared = {
    turnId: event.turnId,
    ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
    ...(event.continuation === undefined ? {} : { continuation: event.continuation }),
  };
  if (outcome.type === 'aborted') {
    return {
      ...shared,
      reason: 'cancelled',
      interruptReason: isUserCancellation(outcome.reason) ? 'user_cancelled' : 'aborted',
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
      error: toKimiErrorPayload(failure) as TurnErrorPayload,
      interruptReason: blocked ? 'blocked' : turnInterruptReasonOf(failure),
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
    error: error as TurnErrorPayload,
    interruptReason: turnInterruptReasonOf(fromErrorPayload(error)),
  };
}

function turnInterruptReasonOf(error: unknown): TurnInterruptReason {
  if (isMaxStepsExceededError(error)) return 'max_steps';
  if (isError2(error) && error.code === ErrorCodes.PROVIDER_FILTERED) return 'filtered';
  return 'error';
}

function isMaxStepsExceededError(error: unknown): boolean {
  return isError2(error) && error.code === 'loop.max_steps_exceeded';
}

function coreTurnStart(
  turnId: number,
  message?: UserMessage,
  originOverride?: EnginePromptOrigin,
  promptIdOverride?: string,
): ProjectedTurnStartedPayload {
  const origin = originOverride ?? (message?.attributes?.origin as EnginePromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const promptId = promptIdOverride ?? message?.attributes?.promptId;
  const base = promptId === undefined ? { turnId, origin } : { turnId, promptId, origin };
  if (message === undefined) return base;
  const prompt = turnPromptText(
    message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}
