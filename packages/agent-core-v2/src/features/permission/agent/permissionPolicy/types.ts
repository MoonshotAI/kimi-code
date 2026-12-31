import type { ToolCall } from '@moonshot-ai/core/llm/message';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { PermissionRule } from '#/features/permission/agent/permissionRules/permissionRules';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { AgentToolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import type { ToolExecutionOrigin } from '#/tool/toolContract';
import type { ApprovalReviewDetail } from '#/features/interaction/approval';

export type { ApprovalReviewDetail };
export type PermissionMode = 'manual' | 'yolo' | 'auto';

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

export interface PermissionPolicyContext {
  readonly origin: ToolExecutionOrigin;
  readonly turnId: number;
  readonly signal: AbortSignal;
  readonly trace?: LLMRequestTrace;
  readonly toolCall: ToolCall;
  readonly args: unknown;
  readonly execution: AgentToolExecutionMetadata;
}

export type ToolAuthorizationDecision =
  | { readonly kind: 'approve'; readonly final?: boolean; readonly executionMetadata?: unknown }
  | { readonly kind: 'deny'; readonly result: AgentToolResultData };

export type PermissionPolicyResolution =
  | PermissionPolicyResult
  | { readonly kind: 'result'; readonly result: AgentToolResultData };

export type AskReviewable = 'never' | 'auto' | 'always';

export type PermissionPolicyResult =
  | {
      readonly kind: 'approve';
      readonly reason?: PermissionDecisionReason;
      readonly executionMetadata?: unknown;
      readonly unconditional?: boolean;
      readonly sessionApprovalRule?: string;
    }
  | {
      readonly kind: 'deny';
      readonly reason?: PermissionDecisionReason;
      readonly message?: string;
    }
  | {
      readonly kind: 'ask';
      readonly reviewable: AskReviewable;
      readonly allowSessionApproval?: boolean;
      readonly reason?: PermissionDecisionReason;
      readonly approvalDetail?: ApprovalReviewDetail;
      readonly resolveApproval?: (
        result: ApprovalResponse,
      ) => PermissionPolicyResolution | undefined;
      readonly resolveApprovalError?: () => AgentToolResultData;
      readonly resolveNonInteractive?: () => Exclude<
        PermissionPolicyResolution,
        { readonly kind: 'ask' }
      >;
    };

export interface PermissionPolicyPass {
  readonly kind: 'pass';
  readonly fallbackReason?: PermissionDecisionReason;
}

export type PermissionPolicyDecision = PermissionPolicyResult | PermissionPolicyPass;

export interface PermissionPolicyEvaluationState {
  readonly fallbackReason?: PermissionDecisionReason;
  readonly mode?: PermissionMode;
}

export interface PermissionPolicy {
  readonly name: string;
  evaluate(
    context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyDecision | undefined | Promise<PermissionPolicyDecision | undefined>;
}
