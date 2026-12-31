import { createDecorator } from '#/_base/di/instantiation';

import type { PermissionMode, PermissionPolicyContext, PermissionPolicyResult } from './types';

export interface PermissionPolicyEvaluation {
  readonly policyName: string;
  readonly result: PermissionPolicyResult;
}

export interface PermissionPolicyEvaluateOptions {
  readonly mode?: PermissionMode;
}

export interface IAgentPermissionPolicyService {
  readonly _serviceBrand: undefined;

  evaluate(
    context: PermissionPolicyContext,
    options?: PermissionPolicyEvaluateOptions,
  ): Promise<PermissionPolicyEvaluation | undefined>;
}

export const IAgentPermissionPolicyService =
  createDecorator<IAgentPermissionPolicyService>('agentPermissionPolicyService');
