import { createDecorator } from "#/_base/di/instantiation";
import type { ApprovalResponse } from "#/features/interaction/approval";

export interface PermissionApprovalResultRecord {
  readonly turnId: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly action: string;
  readonly sessionApprovalRule?: string;
  readonly result: ApprovalResponse;
}

export type PermissionRuleDecision = 'allow' | 'deny' | 'ask';

export type ConfiguredPermissionRuleScope = 'turn-override' | 'session-runtime' | 'project' | 'user';

export type PermissionRuleScope = 'managed' | ConfiguredPermissionRuleScope;

export interface ConfiguredPermissionRule {
  readonly decision: PermissionRuleDecision;
  readonly scope: ConfiguredPermissionRuleScope;
  readonly pattern: string;
  readonly reason?: string;
}

export interface PermissionRule extends Omit<ConfiguredPermissionRule, 'scope'> {
  readonly scope: PermissionRuleScope;
}

export interface IAgentPermissionRulesService {
  readonly _serviceBrand: undefined;

  readonly rules: readonly PermissionRule[];
  readonly sessionApprovalRulePatterns: readonly string[];
  addRules(rules: readonly PermissionRule[]): Promise<void>;
  recordApprovalResult(record: PermissionApprovalResultRecord): void;
}

export const IAgentPermissionRulesService =
  createDecorator<IAgentPermissionRulesService>('agentPermissionRulesService');
