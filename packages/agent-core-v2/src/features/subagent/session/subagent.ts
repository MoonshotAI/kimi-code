import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { AgentContext } from '#/agent/agentContext/agentContext';

import type {
  SpawnSubagentOptions,
  SpawnedSubagent,
  SubagentSpawnPlan,
  SubagentSpawnPlanInput,
} from './spawn';

export type AgentRunRequest =
  | { readonly kind: 'prompt'; readonly prompt: string }
  | { readonly kind: 'retry'; readonly trigger?: string };

export interface RunAgentOptions {
  readonly signal: AbortSignal;
  readonly onReady?: () => void;
}

export interface AgentRunCompletion {
  readonly summary: string;
  readonly usage?: TokenUsage;
  readonly stopReason?: string;
}

export interface AgentRunHandle {
  readonly agentId: string;
  readonly completion: Promise<AgentRunCompletion>;
  readonly partialOutput: () => string;
}

export interface AgentTaskStartHookContext {
  readonly agentName: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
}

export interface AgentTaskStopHookContext {
  readonly agentName: string;
  readonly response: string;
}

export type AgentRunOutcome = 'completed' | 'failed' | 'cancelled';

export type AgentRunStateChange =
  | { readonly agentId: string; readonly state: 'started' | 'suspended' }
  | { readonly agentId: string; readonly state: 'settled'; readonly outcome: AgentRunOutcome };

export interface ISessionSubagentService {
  readonly _serviceBrand: undefined;

  onWillStartAgentTask(listener: (context: AgentTaskStartHookContext) => void | Promise<void>): IDisposable;

  runWillStartAgentTask(context: AgentTaskStartHookContext): Promise<void>;

  readonly onDidStopAgentTask: Event<AgentTaskStopHookContext>;

  readonly onDidChangeAgentRunState: Event<AgentRunStateChange>;

  notifyAgentRunState(change: AgentRunStateChange): void;

  run(agent: AgentContext, request: AgentRunRequest, opts: RunAgentOptions): Promise<AgentRunHandle>;

  planSpawn(input: SubagentSpawnPlanInput): Promise<SubagentSpawnPlan>;

  spawn(opts: SpawnSubagentOptions): Promise<SpawnedSubagent>;

  notifyAgentTaskStopped(context: AgentTaskStopHookContext): void;
}

export const ISessionSubagentService: ServiceIdentifier<ISessionSubagentService> =
  createDecorator<ISessionSubagentService>('sessionSubagentService');
