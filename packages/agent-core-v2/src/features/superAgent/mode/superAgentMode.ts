import { createDecorator } from '#/_base/di/instantiation';

export type SuperAgentModeRefusal =
  | 'not-main-agent'
  | 'experiment-off'
  | 'feature-not-assembled'
  | 'tools-disabled'
  | 'mode-conflict'
  | 'runtime-unavailable';

export interface SuperAgentModeEnterResult {
  readonly entered: boolean;
  readonly reason?: SuperAgentModeRefusal;
}

export interface IAgentSuperAgentModeService {
  readonly _serviceBrand: undefined;
  readonly isActive: boolean;
  enter(): Promise<SuperAgentModeEnterResult>;
  exit(): Promise<void>;
}

export const IAgentSuperAgentModeService = createDecorator<IAgentSuperAgentModeService>(
  'agentSuperAgentModeService',
);
