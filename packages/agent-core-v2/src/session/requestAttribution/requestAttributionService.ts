import { Service } from '#/_base/di/service';
import type { RequestModel, TurnModelStep } from '#/agent/loop/turnOps';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { TURN_ATTRIBUTION_SETTLED_TYPE, type CanonicalEvent } from '#/wire/v1x/index';

import { STEP_MODEL_ATTRIBUTION_TYPE } from './attributionFacts';
import {
  clearAgentAttribution,
  createAttributionState,
  modelStepOf,
  reduceAttribution,
  requestMetadataOf,
  turnSummaryOf,
  type AgentAttributionMeta,
  type AttributionState,
} from './attributionReducer';
import {
  type AgentRequestAttribution,
  type TurnAttributionSummary,
  ISessionRequestAttributionService,
} from './requestAttribution';

const LOOP_EVENT_TYPES: ReadonlySet<string> = new Set([
  'turn.started',
  'turn.resumed',
  'turn.ended',
  'step.started',
  'step.ended',
  'message.appended',
  'llm.requested',
  'llm.retry',
  'llm.ended',
  'llm.delta.request_id',
]);

export class SessionRequestAttributionService
  extends Service
  implements ISessionRequestAttributionService
{
  declare readonly _serviceBrand: undefined;

  private readonly attributionState: AttributionState = createAttributionState();

  of(agentId: string): AgentRequestAttribution {
    const meta = requestMetadataOf(this.attributionState, agentId);
    return {
      ...(meta.userInputId === undefined ? {} : { userInputId: meta.userInputId }),
      ...(meta.parentRequestId === undefined ? {} : { parentRequestId: meta.parentRequestId }),
      ...(meta.activeRequestId === undefined ? {} : { activeRequestId: meta.activeRequestId }),
      ...(meta.lastRequestId === undefined ? {} : { lastRequestId: meta.lastRequestId }),
    };
  }

  requestMetadata(agentId: string): AgentAttributionMeta {
    return requestMetadataOf(this.attributionState, agentId);
  }

  observe(
    agentId: string,
    event: LoopEmitted,
    options?: { readonly silent?: boolean; readonly parentAgentId?: string },
  ): void {
    reduceAttribution(this.attributionState, { kind: 'loop', agentId, event }, options);
  }

  restoreAgent(
    agentId: string,
    events: readonly CanonicalEvent[],
    parentAgentId: string,
    activeTurnIds?: ReadonlySet<number>,
  ): void {
    clearAgentAttribution(this.attributionState, agentId);
    for (const event of events) {
      if (event.type === TURN_ATTRIBUTION_SETTLED_TYPE || event.type === STEP_MODEL_ATTRIBUTION_TYPE) {
        reduceAttribution(this.attributionState, {
          kind: 'fact',
          agentId,
          event: { ...event, agentId } as Extract<CanonicalEvent, { type: typeof TURN_ATTRIBUTION_SETTLED_TYPE }>,
        }, { silent: true, parentAgentId });
        continue;
      }
      if (!LOOP_EVENT_TYPES.has(event.type)) continue;
      reduceAttribution(this.attributionState, {
        kind: 'loop',
        agentId,
        event: event as LoopEmitted,
      }, { silent: true, parentAgentId });
    }
    if (activeTurnIds === undefined) return;
    const settled = this.attributionState.settledTurns.get(agentId);
    if (settled !== undefined) {
      for (const turnId of settled.keys()) {
        if (!activeTurnIds.has(turnId)) settled.delete(turnId);
      }
    }
    const open = this.attributionState.openTurns.get(agentId);
    if (open !== undefined && !activeTurnIds.has(open.turnId)) {
      this.attributionState.openTurns.delete(agentId);
    }
  }

  noteModel(agentId: string, turnId: number, step: number, model: RequestModel): void {
    reduceAttribution(this.attributionState, {
      kind: 'fact',
      agentId,
      event: {
        type: STEP_MODEL_ATTRIBUTION_TYPE,
        agentId,
        turnId,
        step,
        model: model.model,
        provider: model.provider,
        isKfc: model.isKfc,
        ...(model.providerName === undefined ? {} : { providerName: model.providerName }),
        ...(model.thinkingEffort === undefined ? {} : { thinkingEffort: model.thinkingEffort }),
      },
    });
  }

  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined {
    return modelStepOf(this.attributionState, agentId, turnId, step);
  }

  turnSummary(agentId: string, turnId: number): TurnAttributionSummary | undefined {
    return turnSummaryOf(this.attributionState, agentId, turnId);
  }
}
