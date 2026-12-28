import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { Event } from '#/_base/event';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { AgentContext } from '#/agent/agentContext/agentContext';

import type {
  SpawnSubagentOptions,
  SpawnedSubagent,
  SubagentSpawnPlan,
  SubagentSpawnPlanInput,
} from './spawn';

export interface ResolveResumeTargetInput {
  readonly callerAgentId: string;
  readonly agentId: string;
  readonly signal: AbortSignal;
}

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

export interface ISessionSubagentService {
  readonly _serviceBrand: undefined;

  onWillStartAgentTask(listener: (context: AgentTaskStartHookContext) => void | Promise<void>): IDisposable;

  runWillStartAgentTask(context: AgentTaskStartHookContext): Promise<void>;

  readonly onDidStopAgentTask: Event<AgentTaskStopHookContext>;

  run(agent: AgentContext, request: AgentRunRequest, opts: RunAgentOptions): Promise<AgentRunHandle>;

  planSpawn(input: SubagentSpawnPlanInput): Promise<SubagentSpawnPlan>;

  spawn(opts: SpawnSubagentOptions): Promise<SpawnedSubagent>;

  resolveResumeTarget(input: ResolveResumeTargetInput): Promise<IAgentScopeHandle>;

  notifyAgentTaskStopped(context: AgentTaskStopHookContext): void;
}

export const ISessionSubagentService: ServiceIdentifier<ISessionSubagentService> =
  createDecorator<ISessionSubagentService>('sessionSubagentService');
