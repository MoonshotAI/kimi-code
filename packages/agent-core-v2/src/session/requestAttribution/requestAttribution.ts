import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { RequestModel, TurnModelStep, TurnSubagentModelPayload } from '#/agent/loop/turnOps';

export interface AgentRequestAttribution {
  readonly userInputId?: string;
  readonly parentRequestId?: string;
  readonly activeRequestId?: string;
  readonly lastRequestId?: string;
}

export type SubagentDispatch = (turnId?: number) => AgentRequestAttribution;
export type RecordLateModel = (payload: TurnSubagentModelPayload) => void;

export interface ISessionRequestAttributionService {
  readonly _serviceBrand: undefined;

  of(agentId: string): AgentRequestAttribution;
  noteUserInput(agentId: string, userInputId: string): void;
  noteActiveRequest(agentId: string, requestId: string | undefined, active?: boolean, source?: { turnId: number; step?: number }): void;
  captureSubagentDispatch(agentId: string, parentAgentId: string): SubagentDispatch;
  noteModel(agentId: string, turnId: number, step: number, model: RequestModel): void;
  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined;
  finishModelSteps(agentId: string, turnId: number, recordLate?: RecordLateModel): TurnModelStep[] | undefined;
}

export const ISessionRequestAttributionService: ServiceIdentifier<ISessionRequestAttributionService> =
  createDecorator<ISessionRequestAttributionService>('sessionRequestAttributionService');
