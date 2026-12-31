import { createDecorator } from '#/_base/di/instantiation';
import type {
  ApprovalResponse,
  PermissionPolicyContext,
  PermissionPolicyResolution,
  PermissionPolicyResult,
  ToolAuthorizationDecision,
} from '#/features/permission/agent/permissionPolicy/types';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';

export function denyToolExecution(reason: string): AgentToolResultData {
  return { output: reason, isError: true };
}

export interface IAgentToolApprovalService {
  readonly _serviceBrand: undefined;

  resolvePermissionResolution(
    result: PermissionPolicyResolution,
    context: PermissionPolicyContext,
    origin: string,
  ): Promise<ToolAuthorizationDecision | undefined>;

  requestToolApproval(
    context: PermissionPolicyContext,
    result: Extract<PermissionPolicyResult, { kind: 'ask' }>,
    origin: string,
  ): Promise<ToolAuthorizationDecision | undefined>;

  formatDenyMessage(message: string): string;

  formatApprovalRejectionMessage(
    toolName: string,
    result: Pick<ApprovalResponse, 'decision' | 'feedback'>,
  ): string;
}

export const IAgentToolApprovalService = createDecorator<IAgentToolApprovalService>(
  'agentToolApprovalService',
);
