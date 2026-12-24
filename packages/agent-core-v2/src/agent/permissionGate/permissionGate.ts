import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionData,
  PermissionPolicyContext,
  ToolAuthorizationDecision,
} from '#/agent/permissionPolicy/types';
import type { AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';

export type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';

export type ToolAuthorizationRule = (
  context: AgentToolDecisionContext,
) => ToolAuthorizationDecision | void | Promise<ToolAuthorizationDecision | void>;

export type PermissionGateReviewer = (
  context: PermissionPolicyContext,
  evaluation: PermissionPolicyEvaluation,
) => PermissionPolicyEvaluation | undefined | Promise<PermissionPolicyEvaluation | undefined>;

export interface IAgentPermissionGate {
  readonly _serviceBrand: undefined;

  data(): PermissionData;
  registerAuthorization(
    rule: ToolAuthorizationRule,
    options?: { readonly repeatBeforeExecution?: boolean },
  ): IDisposable;
  registerReviewer(reviewer: PermissionGateReviewer): IDisposable;
}

export const IAgentPermissionGate =
  createDecorator<IAgentPermissionGate>('agentPermissionGate');
