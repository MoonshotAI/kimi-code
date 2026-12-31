import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { SubagentSpawnPlan } from '#/features/subagent/session/spawn';

type SessionSwarmTaskBase<T> = {
  readonly data: T;
  readonly profileName: string;
  readonly parentToolCallId: string;
  readonly parentToolCallUuid?: string;
  readonly prompt: string;
  readonly description: string;
  readonly swarmIndex?: number;
  readonly swarmItem?: string;
  readonly runInBackground: boolean;
  readonly timeout?: number;
  readonly signal?: AbortSignal;
};

export type SessionSwarmSpawnTask<T = unknown> = SessionSwarmTaskBase<T> & {
  readonly kind: 'spawn';
  readonly resumeAgentId?: undefined;
  readonly plan: SubagentSpawnPlan;
};

export type SessionSwarmResumeTask<T = unknown> = SessionSwarmTaskBase<T> & {
  readonly kind: 'resume';
  readonly resumeAgentId: string;
};

export type SessionSwarmTask<T = unknown> = SessionSwarmSpawnTask<T> | SessionSwarmResumeTask<T>;

export type SwarmMemberStateChange =
  | { readonly state: 'started'; readonly agentId: string; readonly swarmIndex?: number }
  | {
      readonly state: 'suspended';
      readonly agentId: string;
      readonly swarmIndex?: number;
      readonly reason: string;
    };

export interface SessionSwarmRunArgs<T = unknown> {
  readonly callerAgentId: string;
  readonly tasks: readonly SessionSwarmTask<T>[];
  readonly onMemberStateChange?: (change: SwarmMemberStateChange) => void;
}

export interface SessionSwarmRunResult<T = unknown> {
  readonly task: SessionSwarmTask<T>;
  readonly agentId?: string;
  readonly status: 'completed' | 'failed' | 'aborted';
  readonly state?: 'started' | 'not_started';
  readonly result?: string;
  readonly usage?: TokenUsage;
  readonly stopReason?: string;
  readonly error?: string;
}

export interface ISessionSwarmService {
  readonly _serviceBrand: undefined;

  getSwarmItem(args: {
    readonly callerAgentId: string;
    readonly agentId: string;
  }): Promise<string | undefined>;
  run<T>(args: SessionSwarmRunArgs<T>): Promise<readonly SessionSwarmRunResult<T>[]>;
  cancel(args: { readonly callerAgentId: string }): void;
}

export const ISessionSwarmService: ServiceIdentifier<ISessionSwarmService> =
  createDecorator<ISessionSwarmService>('sessionSwarmService');
