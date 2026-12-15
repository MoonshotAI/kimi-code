import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type {
  PermissionData,
  ToolAuthorizationDecision,
} from '#/agent/permissionPolicy/types';
import type { LegacyDecisionContext } from '#/agent/toolExecutor/legacyHooks';

export type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';

export type ToolAuthorizationRule = (
  context: LegacyDecisionContext,
) => ToolAuthorizationDecision | void | Promise<ToolAuthorizationDecision | void>;

export interface IAgentPermissionGate {
  readonly _serviceBrand: undefined;

  data(): PermissionData;
  registerAuthorization(rule: ToolAuthorizationRule): IDisposable;
}

export const IAgentPermissionGate =
  createDecorator<IAgentPermissionGate>('agentPermissionGate');
