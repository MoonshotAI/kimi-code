import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type ExclusiveReviewMode = 'hello-world' | 'plan' | 'spec' | 'swarm' | 'tower' | 'superagent';

export interface IAgentModeMutexService {
  readonly _serviceBrand: undefined;

  activeMode(): ExclusiveReviewMode | null;

  activeModes(): readonly ExclusiveReviewMode[];

  switchTo(target: ExclusiveReviewMode): Promise<void>;

  leave(target: ExclusiveReviewMode): Promise<void>;
}

export const IAgentModeMutexService: ServiceIdentifier<IAgentModeMutexService> =
  createDecorator<IAgentModeMutexService>('agentModeMutexService');
