import { Service } from '#/_base/di/service';
import type { RequestModel, TurnModelStep } from '#/agent/loop/turnOps';

import {
  type AgentRequestAttribution,
  type RecordLateModel,
  type SubagentDispatch,
  ISessionRequestAttributionService,
} from './requestAttribution';

interface ObservedStep {
  agentId: string;
  turnId: number;
  recordLate?: RecordLateModel;
  request: TurnModelStep;
  subagents: TurnModelStep[];
  providerName?: string;
  thinkingEffort?: string;
}

export class SessionRequestAttributionService
  extends Service
  implements ISessionRequestAttributionService
{
  declare readonly _serviceBrand: undefined;

  private readonly agents = new Map<string, AgentRequestAttribution>();
  private readonly modelTurns = new Map<string, {
    turnId: number;
    steps: Map<number, ObservedStep>;
    parentStep?: ObservedStep;
    currentStep?: ObservedStep;
  }>();

  of(agentId: string): AgentRequestAttribution {
    return this.agents.get(agentId) ?? {};
  }

  noteUserInput(agentId: string, userInputId: string): void {
    this.agents.set(agentId, { ...this.of(agentId), userInputId });
  }

  noteActiveRequest(agentId: string, requestId: string | undefined, active = true, source?: { turnId: number; step?: number }): void {
    const current = this.of(agentId);
    const trimmed = requestId?.trim();
    const valid = trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
    const turn = this.modelTurns.get(agentId);
    const step = turn?.currentStep?.request;
    if (source !== undefined && turn?.turnId === source.turnId && step !== undefined && step.step === source.step) {
      step.requestId = valid;
    }
    this.agents.set(agentId, {
      ...current,
      activeRequestId: active ? valid : undefined,
      lastRequestId: valid ?? current.lastRequestId,
    });
  }

  captureSubagentDispatch(agentId: string, parentAgentId: string): SubagentDispatch {
    const parent = this.of(parentAgentId);
    const parentTurn = this.modelTurns.get(parentAgentId);
    const parentStep = parentTurn?.parentStep ?? parentTurn?.currentStep;
    return (turnId) => {
      const current = this.of(agentId);
      if (turnId !== undefined && parentStep !== undefined) this.modelTurns.set(agentId, { turnId, steps: new Map(), parentStep });
      const next: AgentRequestAttribution = {
        ...current,
        userInputId: parent.userInputId ?? current.userInputId,
        parentRequestId: parent.activeRequestId ?? current.parentRequestId,
      };
      this.agents.set(agentId, next);
      return next;
    };
  }

  noteModel(agentId: string, turnId: number, step: number, model: RequestModel): void {
    let turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) {
      turn = { turnId, steps: new Map() };
      this.modelTurns.set(agentId, turn);
    }
    const current: ObservedStep = {
      agentId,
      turnId,
      request: { model: model.model, provider: model.provider, isKfc: model.isKfc, step, role: 'step' },
      subagents: [],
      providerName: model.providerName,
      thinkingEffort: model.thinkingEffort,
    };
    turn.steps.set(step, current);
    turn.currentStep = current;
    const parent = turn.parentStep;
    if (parent !== undefined && !parent.subagents.some(other => other.model === model.model && other.provider === model.provider && other.isKfc === model.isKfc)) {
      const modelStep = {
        model: model.model,
        provider: model.provider,
        isKfc: model.isKfc,
        role: 'subagent',
        step: parent.request.step,
      } satisfies TurnModelStep;
      parent.subagents.push(modelStep);
      parent.recordLate?.({
        agentId: parent.agentId,
        turnId: parent.turnId,
        parentRequestId: parent.request.requestId,
        modelStep,
      });
    }
  }

  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    const observed = turn.steps.get(step);
    return observed === undefined ? undefined : { ...observed.request, providerName: observed.providerName, thinkingEffort: observed.thinkingEffort };
  }

  finishModelSteps(agentId: string, turnId: number, recordLate?: RecordLateModel): TurnModelStep[] | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    this.modelTurns.delete(agentId);
    if (!turn.steps.size) return undefined;
    return Array.from(turn.steps.values()).flatMap(step => {
      step.recordLate = recordLate;
      return [step.request, ...step.subagents];
    });
  }
}
