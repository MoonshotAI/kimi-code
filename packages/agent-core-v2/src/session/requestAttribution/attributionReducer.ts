import type { AssistantMessage, UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, TurnTrigger as CoreTurnTrigger } from '@moonshot-ai/core/loop/index';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { TurnModelStep, TurnReplyModel } from '#/agent/loop/turnOps';
import { TURN_ATTRIBUTION_SETTLED_TYPE } from '#/wire/v1x/index';

import {
  apiRequestId,
  normalizeRequestId,
  STEP_MODEL_ATTRIBUTION_TYPE,
  turnTriggerOf,
  userInputIdOf,
  type StepReason,
  type TurnTrigger,
} from './attributionFacts';

export { STEP_MODEL_ATTRIBUTION_TYPE } from './attributionFacts';
export { TURN_ATTRIBUTION_SETTLED_TYPE } from '#/wire/v1x/index';

export interface StepModelAttribution {
  readonly type: typeof STEP_MODEL_ATTRIBUTION_TYPE;
  readonly agentId: string;
  readonly turnId: number;
  readonly step: number;
  readonly model: string;
  readonly provider: string;
  readonly isKfc: boolean;
  readonly providerName?: string;
  readonly thinkingEffort?: string;
}

export interface TurnAttributionSettled {
  readonly type: typeof TURN_ATTRIBUTION_SETTLED_TYPE;
  readonly agentId: string;
  readonly turnId: number;
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly modelSteps?: readonly TurnModelStep[];
}

export type AttributionFrame =
  | { readonly kind: 'loop'; readonly agentId: string; readonly event: LoopEmitted }
  | { readonly kind: 'fact'; readonly agentId: string; readonly event: StepModelAttribution | TurnAttributionSettled };

export interface TurnSummary {
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly modelSteps?: TurnModelStep[];
}

export interface AgentAttributionMeta {
  readonly userInputId?: string;
  readonly parentRequestId?: string;
  readonly activeRequestId?: string;
  readonly lastRequestId?: string;
  readonly activeTurn?: {
    readonly turnId: number;
    readonly turnTrigger: TurnTrigger;
    readonly stepReason: StepReason;
  };
}

interface ObservedStep {
  request: TurnModelStep;
  subagents: TurnModelStep[];
  providerName?: string;
  thinkingEffort?: string;
  streamRequestId?: string;
  llmOutcomeType?: 'done' | 'failed' | 'aborted';
}

interface OpenTurn {
  readonly turnId: number;
  trigger: CoreTurnTrigger;
  promptOnly: boolean;
  startBlocked: boolean;
  readonly steps: Map<number, ObservedStep>;
  currentStep?: ObservedStep;
  parentStep?: ObservedStep;
  projectionRequestId?: string;
  maxStepWithLlmEnded?: { readonly step: number; readonly requestId?: string };
  replyCandidate?: { readonly requestId?: string; readonly model: TurnReplyModel };
}

interface SettledTurn {
  readonly turn?: OpenTurn;
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly replayModelSteps?: TurnModelStep[];
}

export interface AttributionState {
  readonly agents: Map<string, AgentAttributionMeta>;
  readonly openTurns: Map<string, OpenTurn>;
  readonly settledTurns: Map<string, Map<number, SettledTurn>>;
}

export interface ReduceAttributionOptions {
  readonly silent?: boolean;
  readonly parentAgentId?: string;
}

export function createAttributionState(): AttributionState {
  return { agents: new Map(), openTurns: new Map(), settledTurns: new Map() };
}

export function clearAgentAttribution(state: AttributionState, agentId: string): void {
  state.agents.delete(agentId);
  state.openTurns.delete(agentId);
  state.settledTurns.delete(agentId);
}

function agentMeta(state: AttributionState, agentId: string): AgentAttributionMeta {
  return state.agents.get(agentId) ?? {};
}

function patchAgent(state: AttributionState, agentId: string, patch: Partial<AgentAttributionMeta>): void {
  state.agents.set(agentId, { ...agentMeta(state, agentId), ...patch });
}

function openTurnOf(state: AttributionState, agentId: string, turnId: number): OpenTurn {
  const existing = state.openTurns.get(agentId);
  if (existing !== undefined && existing.turnId === turnId) return existing;
  const created: OpenTurn = {
    turnId,
    trigger: 'normal',
    promptOnly: false,
    startBlocked: false,
    steps: new Map(),
  };
  state.openTurns.set(agentId, created);
  return created;
}

function settledByTurn(state: AttributionState, agentId: string): Map<number, SettledTurn> {
  let byTurn = state.settledTurns.get(agentId);
  if (byTurn === undefined) {
    byTurn = new Map();
    state.settledTurns.set(agentId, byTurn);
  }
  return byTurn;
}

function promptFactsOf(message: UserMessage | undefined): { origin?: PromptOrigin; promptId?: string } {
  const attrs = message?.attributes as { origin?: PromptOrigin; promptId?: string } | undefined;
  return { origin: attrs?.origin, promptId: attrs?.promptId };
}

export function reduceAttribution(
  state: AttributionState,
  frame: AttributionFrame,
  options: ReduceAttributionOptions = {},
): void {
  const { agentId } = frame;
  const silent = options.silent === true;
  if (frame.kind === 'fact') {
    const fact = frame.event;
    if (fact.type === STEP_MODEL_ATTRIBUTION_TYPE) {
      const turn = openTurnOf(state, agentId, fact.turnId);
      const existing = turn.steps.get(fact.step);
      const current: ObservedStep = existing ?? {
        request: { model: fact.model, provider: fact.provider, isKfc: fact.isKfc, step: fact.step, role: 'step' },
        subagents: [],
      };
      current.request.model = fact.model;
      current.request.provider = fact.provider;
      current.request.isKfc = fact.isKfc;
      if (fact.providerName !== undefined) current.providerName = fact.providerName;
      if (fact.thinkingEffort !== undefined) current.thinkingEffort = fact.thinkingEffort;
      turn.steps.set(fact.step, current);
      turn.currentStep = current;
      const parent = turn.parentStep;
      if (parent !== undefined && !parent.subagents.some(
        (other) => other.model === fact.model && other.provider === fact.provider && other.isKfc === fact.isKfc,
      )) {
        parent.subagents.push({
          model: fact.model,
          provider: fact.provider,
          isKfc: fact.isKfc,
          role: 'subagent',
          step: parent.request.step,
        });
      }
      return;
    }
    settledByTurn(state, agentId).set(fact.turnId, {
      ...(fact.requestId === undefined ? {} : { requestId: fact.requestId }),
      ...(fact.replyModel === undefined ? {} : { replyModel: fact.replyModel }),
      ...(fact.modelSteps === undefined ? {} : { replayModelSteps: [...fact.modelSteps] }),
    });
    const meta = agentMeta(state, agentId);
    patchAgent(state, agentId, {
      lastRequestId: normalizeRequestId(fact.requestId) ?? meta.lastRequestId,
      activeRequestId: undefined,
      ...(meta.activeTurn?.turnId === fact.turnId ? { activeTurn: undefined } : {}),
    });
    if (state.openTurns.get(agentId)?.turnId === fact.turnId) state.openTurns.delete(agentId);
    return;
  }

  const event = frame.event;
  switch (event.type) {
    case 'turn.started':
    case 'turn.resumed': {
      const turn = openTurnOf(state, agentId, event.turnId);
      turn.trigger = event.trigger;
      turn.promptOnly = event.type === 'turn.started' && event.promptOnly === true;
      turn.startBlocked = false;
      return;
    }
    case 'step.started': {
      const meta = agentMeta(state, agentId);
      if (meta.activeTurn?.turnId !== event.turnId) {
        applyTurnPromptFacts(state, agentId, event.turnId, { kind: 'user' }, undefined, silent, options.parentAgentId);
      }
      const turn = state.openTurns.get(agentId);
      if (turn !== undefined && turn.turnId === event.turnId) {
        turn.projectionRequestId = undefined;
        turn.maxStepWithLlmEnded = undefined;
      }
      return;
    }
    case 'message.appended': {
      if (event.source === 'normal' || event.source === 'notify') {
        const msg = event.message as UserMessage | undefined;
        if (msg === undefined) return;
        const { origin, promptId } = promptFactsOf(msg);
        const turn = state.openTurns.get(agentId);
        if (turn !== undefined && turn.turnId === event.turnId) {
          applyTurnPromptFacts(state, agentId, event.turnId, origin ?? { kind: 'user' }, promptId, silent, options.parentAgentId);
        }
        return;
      }
      if (event.source === 'llm') {
        const turn = state.openTurns.get(agentId);
        if (turn === undefined || turn.turnId !== event.turnId) return;
        const observed = event.step === undefined ? undefined : turn.steps.get(event.step);
        if (observed?.llmOutcomeType === 'failed') return;
        const model = (event.message as AssistantMessage | undefined)?.attributes?.model;
        if (model !== undefined) {
          turn.replyCandidate = {
            requestId: turn.projectionRequestId,
            model: { provider: model.provider, model: model.model },
          };
        }
      }
      return;
    }
    case 'llm.requested': {
      const turn = state.openTurns.get(agentId);
      if (turn !== undefined && turn.turnId === event.turnId) {
        const step = turn.steps.get(event.step);
        if (step !== undefined) step.streamRequestId = undefined;
        turn.projectionRequestId = undefined;
        patchAgent(state, agentId, { activeRequestId: undefined });
      }
      return;
    }
    case 'llm.delta.request_id': {
      const turn = state.openTurns.get(agentId);
      if (turn === undefined || turn.turnId !== event.turnId) return;
      const valid = normalizeRequestId(event.requestId);
      turn.projectionRequestId = event.requestId;
      const step = turn.steps.get(event.step);
      if (step !== undefined) {
        step.streamRequestId = valid;
        step.request.requestId = valid;
      }
      const meta = agentMeta(state, agentId);
      patchAgent(state, agentId, { activeRequestId: valid, lastRequestId: valid ?? meta.lastRequestId });
      return;
    }
    case 'llm.ended': {
      const turn = openTurnOf(state, agentId, event.turnId);
      const outcome = event.outcome;
      const observed = turn.steps.get(event.step);
      if (observed !== undefined) observed.llmOutcomeType = outcome.type;
      const errorRequestId = outcome.type === 'failed' ? apiRequestId(outcome.error) : undefined;
      turn.projectionRequestId = outcome.requestId ?? errorRequestId ?? turn.projectionRequestId;
      const settledRequestId = outcome.type === 'done'
        ? normalizeRequestId(outcome.requestId)
        : outcome.type === 'failed'
          ? normalizeRequestId(outcome.requestId ?? errorRequestId ?? observed?.streamRequestId)
          : undefined;
      if (observed !== undefined) observed.request.requestId = settledRequestId;
      const outcomeRequestId = normalizeRequestId(outcome.requestId);
      turn.maxStepWithLlmEnded = {
        step: event.step,
        ...(outcomeRequestId === undefined ? {} : { requestId: outcomeRequestId }),
      };
      const meta = agentMeta(state, agentId);
      patchAgent(state, agentId, {
        activeRequestId: outcome.type === 'done' ? settledRequestId : undefined,
        lastRequestId: settledRequestId ?? meta.lastRequestId,
      });
      return;
    }
    case 'step.ended': {
      const open = state.openTurns.get(agentId);
      if (
        open !== undefined &&
        open.turnId === event.turnId &&
        open.maxStepWithLlmEnded !== undefined &&
        open.maxStepWithLlmEnded.step < event.step
      ) {
        open.maxStepWithLlmEnded = undefined;
      }
      const meta = agentMeta(state, agentId);
      const active = meta.activeTurn;
      if (active === undefined || active.turnId !== event.turnId || active.stepReason === 'tool_results') return;
      const outcome = event.outcome;
      if (outcome.type !== 'continue' && outcome.type !== 'done') return;
      const reason = outcome.cause?.reason;
      if (reason === 'retry' || reason === 'crashed' || reason === 'steered') return;
      patchAgent(state, agentId, { activeTurn: { ...active, stepReason: 'tool_results' } });
      return;
    }
    case 'turn.ended': {
      const existing = state.openTurns.get(agentId);
      const turn = existing !== undefined && existing.turnId === event.turnId ? existing : undefined;
      const aborted = event.outcome.type === 'aborted';
      const startBlocked = event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting';
      if (turn !== undefined && startBlocked) turn.startBlocked = true;
      const summary = summarizeTurn(turn, aborted, turn?.promptOnly === true, startBlocked);
      const byTurn = settledByTurn(state, agentId);
      if (!byTurn.has(event.turnId)) {
        byTurn.set(event.turnId, {
          ...(turn === undefined ? {} : { turn }),
          ...(summary.requestId === undefined ? {} : { requestId: summary.requestId }),
          ...(summary.replyModel === undefined ? {} : { replyModel: summary.replyModel }),
        });
      }
      if (existing === turn) state.openTurns.delete(agentId);
      const meta = agentMeta(state, agentId);
      const errorRequestId = event.outcome.type === 'failed' || event.outcome.type === 'blocked'
        ? normalizeRequestId(apiRequestId(event.outcome.type === 'failed' ? event.outcome.error : event.outcome.cause))
        : undefined;
      patchAgent(state, agentId, {
        activeRequestId: undefined,
        lastRequestId: summary.requestId ?? errorRequestId ?? meta.lastRequestId,
        ...(meta.activeTurn?.turnId === event.turnId ? { activeTurn: undefined } : {}),
      });
      return;
    }
    case 'context.rejected':
    case 'context.settled':
    case 'hook.failed':
    case 'llm.delta.finish':
    case 'llm.delta.message_id':
    case 'llm.delta.part':
    case 'llm.delta.response_header':
    case 'llm.delta.timing':
    case 'llm.delta.tool_call_end':
    case 'llm.delta.usage':
    case 'llm.notice':
    case 'llm.retry':
    case 'llm.started':
    case 'prompt.canceled':
    case 'prompt.notified':
    case 'prompt.reminded':
    case 'prompt.steered':
    case 'prompt.submitted':
    case 'system_prompt.settled':
    case 'tool.async_ended':
    case 'tool.delta':
    case 'tool.ended':
    case 'tool.started':
    case 'tools.settled':
      return;
  }
}

export function noteSubagentDispatchInState(
  state: AttributionState,
  agentId: string,
  parentAgentId: string,
  turnId: number | undefined,
): void {
  if (turnId === undefined) return;
  const parentTurn = latestAttributableTurn(state, parentAgentId);
  const parentStep = parentTurn?.parentStep ?? parentTurn?.currentStep;
  if (parentStep === undefined) return;
  openTurnOf(state, agentId, turnId).parentStep = parentStep;
}

function latestAttributableTurn(state: AttributionState, agentId: string): OpenTurn | undefined {
  const open = state.openTurns.get(agentId);
  if (open !== undefined) return open;
  const settled = state.settledTurns.get(agentId);
  if (settled === undefined) return undefined;
  let latest: OpenTurn | undefined;
  for (const entry of settled.values()) {
    if (entry.turn !== undefined) latest = entry.turn;
  }
  return latest;
}

function applyTurnPromptFacts(
  state: AttributionState,
  agentId: string,
  turnId: number,
  origin: PromptOrigin | undefined,
  promptId: string | undefined,
  silent: boolean,
  parentAgentId?: string,
): void {
  const meta = agentMeta(state, agentId);
  if (meta.activeTurn?.turnId === turnId) return;
  let dispatched: { userInputId?: string; parentRequestId?: string } | undefined;
  if (!silent && origin?.kind === 'system_trigger' && origin.name === 'subagent' && parentAgentId !== undefined) {
    const parentMeta = agentMeta(state, parentAgentId);
    noteSubagentDispatchInState(state, agentId, parentAgentId, turnId);
    dispatched = {
      userInputId: parentMeta.userInputId ?? meta.userInputId,
      parentRequestId: parentMeta.activeRequestId ?? meta.parentRequestId,
    };
  }
  const nextUserInputId = userInputIdOf(origin, promptId) ?? dispatched?.userInputId ?? meta.userInputId;
  patchAgent(state, agentId, {
    userInputId: nextUserInputId,
    parentRequestId: dispatched?.parentRequestId ?? meta.parentRequestId,
    lastRequestId: silent ? meta.lastRequestId : undefined,
    activeTurn: { turnId, turnTrigger: turnTriggerOf(origin), stepReason: 'turn_start' },
  });
}

export function summarizeTurn(
  turn: OpenTurn | undefined,
  aborted: boolean,
  promptOnly: boolean,
  startBlocked: boolean,
): TurnSummary {
  if (turn === undefined) return {};
  const suppressTerminal = aborted || promptOnly || startBlocked;
  const requestId = suppressTerminal ? undefined : turn.maxStepWithLlmEnded?.requestId;
  const modelSteps = expandModelSteps(turn);
  const replyModel = modelSteps !== undefined &&
    turn.replyCandidate !== undefined &&
    turn.replyCandidate.requestId === requestId
    ? turn.replyCandidate.model
    : undefined;
  return {
    ...(requestId === undefined ? {} : { requestId }),
    ...(replyModel === undefined ? {} : { replyModel }),
    ...(modelSteps === undefined ? {} : { modelSteps }),
  };
}

function expandModelSteps(turn: OpenTurn): TurnModelStep[] | undefined {
  if (turn.steps.size === 0) return undefined;
  return Array.from(turn.steps.values()).flatMap((step) => [
    { ...step.request },
    ...step.subagents,
  ]);
}

export function turnSummaryOf(state: AttributionState, agentId: string, turnId: number): TurnSummary | undefined {
  const settled = state.settledTurns.get(agentId)?.get(turnId);
  if (settled !== undefined) {
    const modelSteps = settled.turn !== undefined ? expandModelSteps(settled.turn) : settled.replayModelSteps;
    if (settled.requestId === undefined && settled.replyModel === undefined && modelSteps === undefined) {
      return undefined;
    }
    return {
      ...(settled.requestId === undefined ? {} : { requestId: settled.requestId }),
      ...(settled.replyModel === undefined ? {} : { replyModel: settled.replyModel }),
      ...(modelSteps === undefined ? {} : { modelSteps }),
    };
  }
  const open = state.openTurns.get(agentId);
  if (open === undefined || open.turnId !== turnId) return undefined;
  const summary = summarizeTurn(open, false, open.promptOnly, open.startBlocked);
  if (summary.requestId === undefined && summary.replyModel === undefined && summary.modelSteps === undefined) {
    return undefined;
  }
  return summary;
}

export function modelStepOf(
  state: AttributionState,
  agentId: string,
  turnId: number,
  step: number,
): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined {
  const open = state.openTurns.get(agentId);
  if (open?.turnId === turnId) {
    const observed = open.steps.get(step);
    if (observed !== undefined) return { ...observed.request, providerName: observed.providerName, thinkingEffort: observed.thinkingEffort };
  }
  const settled = state.settledTurns.get(agentId)?.get(turnId);
  if (settled?.turn !== undefined) {
    const observed = settled.turn.steps.get(step);
    return observed === undefined ? undefined : { ...observed.request, providerName: observed.providerName, thinkingEffort: observed.thinkingEffort };
  }
  return settled?.replayModelSteps?.find((entry) => entry.step === step);
}

export function requestMetadataOf(state: AttributionState, agentId: string): AgentAttributionMeta {
  return agentMeta(state, agentId);
}
