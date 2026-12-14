import type { ApprovalReviewDetail } from '#/features/interaction/approval';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { ExecutableToolResult } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';

export type { ApprovalReviewDetail };
export type PermissionMode = 'manual' | 'yolo' | 'auto';
export type AskAuthority = 'managed' | 'user' | 'guard' | 'fallback';

export interface ApprovalRequest {
  id?: string;
  toolCallId: string;
  toolName: string;
  action: string;
  display: ToolInputDisplay;
  approvalDetail?: ApprovalReviewDetail;
}

export interface ApprovalResponse {
  decision: 'approved' | 'rejected' | 'cancelled';
  scope?: 'session';
  feedback?: string;
  selectedLabel?: string;
}

export interface PermissionData {
  mode: PermissionMode;
  rules: PermissionRule[];
}

export type PermissionDecision = 'approve' | 'deny' | 'ask';

export type PermissionReasonValue = string | number | boolean | null;

export type PermissionDecisionReason = Readonly<Record<string, PermissionReasonValue>>;

export type PermissionPolicyResolution =
  | PermissionPolicyResult
  | { readonly kind: 'result'; readonly result: ExecutableToolResult };

export interface PermissionPolicyContext extends ResolvedToolExecutionHookContext {}

export type PermissionPolicyResult =
  | {
      readonly kind: 'approve';
      readonly reason?: PermissionDecisionReason;
      readonly executionMetadata?: unknown;
    }
  | {
      readonly kind: 'deny';
      readonly reason?: PermissionDecisionReason;
      readonly message?: string;
    }
  | {
      readonly kind: 'ask';
      readonly reason?: PermissionDecisionReason;
      readonly approvalDetail?: ApprovalReviewDetail;
      readonly resolveApproval?: (
        result: ApprovalResponse,
      ) => PermissionPolicyResolution | undefined;
      readonly resolveError?: (error: unknown) => PermissionPolicyResolution | undefined;
      readonly resolveNonInteractive?: () => Exclude<
        PermissionPolicyResolution,
        { readonly kind: 'ask' }
      >;
    };

export type AskPermissionPolicyResult = Extract<PermissionPolicyResult, { readonly kind: 'ask' }>;

export interface PermissionPolicyAskObligation {
  readonly policyName: string;
  readonly authority: AskAuthority;
  readonly result: AskPermissionPolicyResult;
}

export interface PermissionPolicy {
  readonly name: string;
  evaluate(
    context: PermissionPolicyContext,
  ): PermissionPolicyResult | undefined | Promise<PermissionPolicyResult | undefined>;
}
