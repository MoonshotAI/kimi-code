/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { randomUUID } from 'node:crypto';

import { Service } from '#/_base/di/service';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { abortable, isUserCancellation } from '#/_base/utils/abort';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/permissionPolicy';
import type {
  ApprovalResponse,
  PermissionPolicyContext,
  PermissionPolicyResolution,
  PermissionPolicyResult,
  ToolAuthorizationDecision,
} from '#/features/permission/agent/permissionPolicy/types';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { PermissionRecordApprovalResult } from '#/features/permission/agent/permissionRules/permissionRulesOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { AgentEvent2 } from '#/app/event/event2';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  INTERACTION_TAG_TURN_ID,
  type InteractionTags,
} from '#/human/interaction/interaction';
import type { ApprovalResult } from '#/features/interaction/approval';
import { interactions } from '#/human/interaction/facade';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { denyToolExecution, IAgentToolApprovalService } from './toolApproval';

export interface PermissionApprovalRequestedPayload {
  readonly id?: string;
  readonly sessionId?: string;
  readonly agentId: string;
  readonly turnId: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly action: string;
  readonly display: ToolInputDisplay;
  readonly toolInput: unknown;
}

export class PermissionApprovalRequested extends AgentEvent2<PermissionApprovalRequestedPayload> {
  static override readonly type = 'permission.approval.requested';
  static override readonly observable = true;
}
export interface PermissionApprovalRequested extends PermissionApprovalRequestedPayload {}

export interface PermissionApprovalResolvedPayload extends PermissionApprovalRequestedPayload {
  readonly decision: 'approved' | 'rejected' | 'cancelled' | 'error';
  readonly scope?: 'session';
  readonly feedback?: string;
  readonly selectedLabel?: string;
  readonly error?: string;
}

export class PermissionApprovalResolved extends AgentEvent2<PermissionApprovalResolvedPayload> {
  static override readonly type = 'permission.approval.resolved';
  static override readonly observable = true;
}
export interface PermissionApprovalResolved extends PermissionApprovalResolvedPayload {}

export class AgentToolApprovalService extends Service implements IAgentToolApprovalService {
  declare readonly _serviceBrand: undefined;

  private readonly waiting = new Map<string, { context: PermissionPolicyContext; approvedByRule: boolean }>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
    @ISessionContext private readonly session: ISessionContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IAgentPermissionPolicyService private readonly policyService: IAgentPermissionPolicyService,
  ) {
    super();
    this._register(dispatcher.onDidCommit(PermissionRecordApprovalResult, (record) => {
      if (record.sessionApprovalRule !== undefined) void this.settleWaitingApprovals(record.sessionApprovalRule);
    }));
  }

  async resolvePermissionResolution(
    result: PermissionPolicyResolution,
    context: PermissionPolicyContext,
    origin: string,
  ): Promise<ToolAuthorizationDecision | undefined> {
    switch (result.kind) {
      case 'approve':
        return result.executionMetadata === undefined
          ? undefined
          : { kind: 'approve', executionMetadata: result.executionMetadata };
      case 'deny':
        return {
          kind: 'deny',
          result: denyToolExecution(
            this.formatDenyMessage(
              result.message ?? `Tool "${context.toolCall.name}" was denied by permission policy.`,
            ),
          ),
        };
      case 'ask':
        return this.requestToolApproval(context, result, origin);
      case 'result':
        return { kind: 'deny', result: result.result };
    }
  }

  async requestToolApproval(
    context: PermissionPolicyContext,
    result: Extract<PermissionPolicyResult, { kind: 'ask' }>,
    origin: string,
  ): Promise<ToolAuthorizationDecision | undefined> {
    const name = context.toolCall.name;
    if (this.bootstrap.args.nonInteractive === true) {
      return this.resolvePermissionResolution(
        result.resolveNonInteractive?.() ?? {
          kind: 'deny',
          message: `Tool "${name}" needs approval, but nobody can approve it in a non-interactive run.`,
        },
        context,
        origin,
      );
    }
    const action = context.execution.description ?? `Approve ${name}`;
    const display =
      context.execution.display ??
      ({
        kind: 'generic',
        summary: action,
        detail: context.args,
      } as ToolInputDisplay);
    const approvalRequest = {
      id: `approval_${randomUUID()}`,
      sessionId: this.session.sessionId,
      agentId: this.scopeContext.agentId,
      turnId: context.turnId,
      toolCallId: context.toolCall.id,
      toolName: name,
      action,
      display,
      approvalDetail: result.approvalDetail,
    };
    const approvalContext = {
      ...approvalRequest,
      toolInput: context.args,
    } satisfies PermissionApprovalRequestedPayload;
    const startedAt = Date.now();

    const tags: InteractionTags = {
      [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId,
      [INTERACTION_TAG_SESSION_ID]: this.session.sessionId,
      [INTERACTION_TAG_TURN_ID]: context.turnId,
      [INTERACTION_TAG_TOOL_CALL_ID]: context.toolCall.id,
    };
    const recordError = (error: string): void => {
      this.telemetry.track2('permission_approval_result', {
        turn_id: context.turnId,
        tool_call_id: context.toolCall.id,
        policy_name: origin,
        tool_name: name,
        permission_mode: this.modeService.mode,
        result: 'error',
        approval_surface: display.kind,
        duration_ms: Date.now() - startedAt,
        session_cache_written: false,
        has_feedback: false,
        request_id: context.trace?.requestId,
      });
      void this.dispatcher.dispatch(
        new PermissionApprovalResolved({
          ...approvalContext,
          decision: 'error',
          error,
        }),
      );
    };

    let response: ApprovalResult;
    void this.dispatcher.dispatch(new PermissionApprovalRequested(approvalContext));
    const pending = { context, approvedByRule: false };
    if (result.allowSessionApproval !== false) this.waiting.set(approvalRequest.id, pending);
    try {
      response = await abortable(
        interactions.request<typeof approvalRequest, ApprovalResult>({
          id: approvalRequest.id,
          kind: 'approval',
          payload: approvalRequest,
          tags,
        }),
        context.signal,
      );
      context.signal.throwIfAborted();
    } catch (error) {
      if (isUserCancellation(error)) throw error;
      recordError(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.waiting.delete(approvalRequest.id);
    }

    // Only actual decisions may update permission rules or reach a policy's approval callback.
    if (response.decision === 'error') {
      recordError(response.error);
      const message = `Tool "${name}" was not run because approval failed.`;
      return {
        kind: 'deny',
        result: result.resolveApprovalError?.() ?? denyToolExecution(this.formatDenyMessage(message)),
      };
    }

    const sessionApprovalRule =
      response.decision === 'approved' && response.scope === 'session' &&
      result.allowSessionApproval !== false && !pending.approvedByRule
        ? context.execution.approvalRule
        : undefined;
    void this.dispatcher.dispatch(
      new PermissionApprovalResolved({
        ...approvalContext,
        ...response,
      }),
    );
    this.rulesService.recordApprovalResult({
      turnId: context.turnId,
      toolCallId: context.toolCall.id,
      toolName: name,
      action,
      sessionApprovalRule,
      result: response,
    });
    this.telemetry.track2('permission_approval_result', {
      turn_id: context.turnId,
      tool_call_id: context.toolCall.id,
      policy_name: origin,
      tool_name: name,
      permission_mode: this.modeService.mode,
      result:
        response.decision === 'approved' && response.scope === 'session'
          ? 'approved_for_session'
          : response.decision,
      approval_surface: display.kind,
      duration_ms: Date.now() - startedAt,
      session_cache_written: sessionApprovalRule !== undefined,
      has_feedback: response.feedback !== undefined && response.feedback.length > 0,
      request_id: context.trace?.requestId,
    });

    const resolved = result.resolveApproval?.(response);
    if (resolved !== undefined) {
      return this.resolvePermissionResolution(resolved, context, origin);
    }

    if (response.decision === 'approved') return undefined;
    return {
      kind: 'deny',
      result: denyToolExecution(this.formatApprovalRejectionMessage(name, response)),
    };
  }

  formatApprovalRejectionMessage(
    toolName: string,
    result: Pick<ApprovalResponse, 'decision' | 'feedback'>,
  ): string {
    const suffix =
      result.feedback !== undefined && result.feedback.length > 0
        ? ` Reason: ${result.feedback}`
        : '';
    const prefix =
      result.decision === 'cancelled'
        ? `Tool "${toolName}" was not run because the approval request was cancelled.`
        : `Tool "${toolName}" was not run because the user rejected the approval request.`;
    if (this.usesWorkerRejectionGuidance()) {
      return `${prefix}${suffix} Try a different approach — don't retry the same call, don't attempt to bypass the restriction.`;
    }
    return `${prefix}${suffix}`;
  }

  formatDenyMessage(message: string): string {
    if (this.usesWorkerRejectionGuidance()) {
      return `${message} Try a different approach — don't retry the same call, don't attempt to bypass the restriction.`;
    }
    return message;
  }

  private async settleWaitingApprovals(rule: string): Promise<void> {
    for (const [id, pending] of this.waiting) {
      const { context } = pending;
      if (context.signal.aborted) continue;
      try {
        const evaluation = await this.policyService.evaluate(context);
        if (evaluation?.result.kind !== 'approve' || evaluation.result.sessionApprovalRule !== rule) continue;
        if (context.signal.aborted || !this.waiting.has(id)) continue;
        if (interactions.respond(id, { decision: 'approved', scope: 'session' } satisfies ApprovalResponse)) {
          pending.approvedByRule = true;
        }
      } catch (error) {
        onUnexpectedError(error);
      }
    }
  }

  private usesWorkerRejectionGuidance(): boolean {
    return this.scopeContext.agentId !== 'main';
  }
}
