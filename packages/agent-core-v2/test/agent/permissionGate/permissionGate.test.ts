import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import type { TestInstantiationService } from '#/_base/di/test';
import { BugIndicatingError } from '@moonshot-ai/core/hook';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { AgentPermissionGate } from '#/agent/permissionGate/permissionGateService';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type {
  PermissionPolicyEvaluateOptions,
  PermissionPolicyEvaluation,
} from '#/agent/permissionPolicy/permissionPolicy';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionMode,
  PermissionPolicyContext,
  PermissionPolicyResolution,
  ToolAuthorizationDecision,
} from '#/agent/permissionPolicy/types';
import {
  IAgentPermissionRulesService,
  type PermissionRule,
} from '#/agent/permissionRules/permissionRules';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  createAutoReviewReviewer,
  resolveAutoReview,
} from '#/features/autoReview/autoReviewGate';
import type {
  AutoReviewOutcome,
  IAutoReviewService,
} from '#/features/autoReview/review';
import type { ToolCall } from '#human/message';

import { stubFlag } from '../../app/flag/stubs';
import { stubPermissionModeService } from '../permissionMode/stubs';
import { stubPermissionRulesService } from '../permissionRules/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../toolExecutor/stubs';

function makeContext(
  toolName: string,
  args: Record<string, unknown> = {},
): PermissionPolicyContext {
  const toolCall: ToolCall = {
    type: 'function',
    id: `call-${toolName}`,
    name: toolName,
    arguments: JSON.stringify(args),
  };
  return {
    origin: 'loop',
    turnId: 1,
    signal: new AbortController().signal,
    toolCall,
    args,
    execution: {
      description: `Approve ${toolName}`,
      approvalRule: toolName,
    },
  };
}

describe('AgentPermissionGate', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let mode: PermissionMode;
  let rules: readonly PermissionRule[];
  let policyResult: PermissionPolicyEvaluation | undefined;
  let manualPolicyResult: PermissionPolicyEvaluation | undefined;
  let autoReviewEnabled: boolean;
  let autoReviewOutcome: AutoReviewOutcome;
  let review: ReturnType<typeof vi.fn<IAutoReviewService['review']>>;
  let records: TelemetryRecord[];
  let executorEvents: ToolExecutorEventStubs;
  let resolvePermissionResolution: ReturnType<
    typeof vi.fn<IAgentToolApprovalService['resolvePermissionResolution']>
  >;
  let requestToolApproval: ReturnType<
    typeof vi.fn<IAgentToolApprovalService['requestToolApproval']>
  >;

  beforeEach(() => {
    disposables = new DisposableStore();
    mode = 'auto';
    rules = [];
    policyResult = undefined;
    manualPolicyResult = undefined;
    autoReviewEnabled = false;
    autoReviewOutcome = { decision: 'allow', risk: 'low' };
    review = vi.fn(async () => autoReviewOutcome);
    records = [];
    executorEvents = stubToolExecutorEvents();
    resolvePermissionResolution = vi.fn(async () => undefined);
    requestToolApproval = vi.fn(async () => undefined);
    const toolApproval: IAgentToolApprovalService = {
      _serviceBrand: undefined,
      resolvePermissionResolution,
      requestToolApproval,
      formatDenyMessage: (message) => message,
      formatApprovalRejectionMessage: () => '',
    };
    const policyService: IAgentPermissionPolicyService = {
      _serviceBrand: undefined,
      evaluate: async (_ctx, options?: PermissionPolicyEvaluateOptions) =>
        options?.mode === 'manual' ? manualPolicyResult : policyResult,
    };
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IAgentPermissionModeService, stubPermissionModeService(() => mode));
        reg.defineInstance(IAgentPermissionRulesService, stubPermissionRulesService(() => rules));
        reg.defineInstance(IAgentPermissionPolicyService, policyService);
        reg.defineInstance(IAgentToolApprovalService, toolApproval);
        reg.defineInstance(ITelemetryService, recordingTelemetry(records));
        reg.defineInstance(IAgentToolExecutorService, executorEvents.executor);
        reg.define(IAgentPermissionGate, AgentPermissionGate);
      },
      strict: true,
    });
  });
  afterEach(() => {
    disposables.dispose();
  });

  function make(options: { readonly review?: boolean } = {}): IAgentPermissionGate {
    const gate = ix.get(IAgentPermissionGate);
    if (options.review !== false) {
      disposables.add(
        gate.registerReviewer(
          createAutoReviewReviewer(
            stubFlag(() => autoReviewEnabled),
            stubPermissionModeService(() => mode),
            ix.get(IAgentPermissionPolicyService),
            { review },
          ),
        ),
      );
    }
    return gate;
  }

  it('registers the single permitting implementer and rejects a duplicate registration', () => {
    make();
    expect(() => executorEvents.executor.registerPermitting(() => undefined)).toThrow(
      BugIndicatingError,
    );
  });

  it('tracks the policy decision with the reason payload through the permitting hook', async () => {
    policyResult = {
      policyName: 'user-configured-deny',
      result: {
        kind: 'deny',
        message: 'nope',
        reason: { matched_rule: 'Bash', match_strategy: 'literal' },
      },
    };
    make();

    await executorEvents.fireBeforeExecute(makeContext('Bash'));

    expect(records).toContainEqual({
      event: 'permission_policy_decision',
      properties: {
        turn_id: 1,
        tool_call_id: 'call-Bash',
        policy_name: 'user-configured-deny',
        tool_name: 'Bash',
        permission_mode: 'auto',
        decision: 'deny',
        matched_rule: 'Bash',
        match_strategy: 'literal',
      },
    });
  });

  it('vetoes with the resolved denial and ends adjudication on a deny resolution', async () => {
    const blocked: ToolAuthorizationDecision = {
      kind: 'deny',
      result: { output: 'nope', isError: true },
    };
    policyResult = { policyName: 'p', result: { kind: 'deny', message: 'nope' } };
    resolvePermissionResolution.mockResolvedValue(blocked);
    make();
    const later = vi.fn();
    executorEvents.executor.registerHook({ starting: later });

    const decision = await executorEvents.fireBeforeExecute(makeContext('bash'));

    expect(decision).toEqual(blocked);
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('defers an ask resolution to toolApproval without calling resolvePermissionResolution', async () => {
    const synthetic: ToolAuthorizationDecision = {
      kind: 'deny',
      result: { output: 'Plan review handled.' },
    };
    const ask: PermissionPolicyResolution = { kind: 'ask', reviewable: 'never' };
    policyResult = { policyName: 'p', result: ask };
    requestToolApproval.mockResolvedValue(synthetic);
    make();
    const ctx = makeContext('ExitPlanMode');

    const decision = await executorEvents.fireBeforeExecute(ctx);

    expect(decision).toEqual(synthetic);
    expect(requestToolApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolCall: ctx.toolCall }),
      ask,
      'p',
    );
    expect(resolvePermissionResolution).not.toHaveBeenCalled();
  });

  it('makes no decision without a policy evaluation', async () => {
    make();

    const decision = await executorEvents.fireBeforeExecute(makeContext('bash'));

    expect(decision).toBeUndefined();
    expect(resolvePermissionResolution).not.toHaveBeenCalled();
    expect(requestToolApproval).not.toHaveBeenCalled();
  });

  it('passes an approve resolution with its executionMetadata', async () => {
    const executionMetadata = { marker: true };
    policyResult = { policyName: 'p', result: { kind: 'approve', executionMetadata } };
    make();

    const decision = await executorEvents.fireBeforeExecute(makeContext('bash'));

    expect(decision).toEqual({ kind: 'approve', executionMetadata });
    expect(resolvePermissionResolution).not.toHaveBeenCalled();
  });

  it('makes no decision on a bare approve resolution', async () => {
    policyResult = { policyName: 'p', result: { kind: 'approve' } };
    make();

    const decision = await executorEvents.fireBeforeExecute(makeContext('bash'));

    expect(decision).toBeUndefined();
  });

  it('data() reflects the mode and rules services', () => {
    mode = 'yolo';
    rules = [{ decision: 'allow', scope: 'user', pattern: 'Bash(*)' }];
    const svc = make();
    expect(svc.data()).toEqual({ mode: 'yolo', rules });
  });

  describe('registerAuthorization', () => {
    it('denies before policy evaluation without policy telemetry', async () => {
      policyResult = { policyName: 'p', result: { kind: 'approve' } };
      const svc = make();
      svc.registerAuthorization(() => ({
        kind: 'deny',
        result: { output: 'blocked by rule', isError: true },
      }));

      const decision = await executorEvents.fireBeforeExecute(makeContext('Write'));

      expect(decision).toEqual({
        kind: 'deny',
        result: { output: 'blocked by rule', isError: true },
      });
      expect(records).toEqual([]);
      expect(resolvePermissionResolution).not.toHaveBeenCalled();
      expect(requestToolApproval).not.toHaveBeenCalled();
    });

    it('approves finally with executionMetadata and skips policy evaluation', async () => {
      policyResult = { policyName: 'p', result: { kind: 'deny', message: 'should not run' } };
      const svc = make();
      svc.registerAuthorization(() => ({
        kind: 'approve',
        final: true,
        executionMetadata: { planReview: {} },
      }));

      const decision = await executorEvents.fireBeforeExecute(makeContext('ExitPlanMode'));

      expect(decision).toEqual({ kind: 'approve', executionMetadata: { planReview: {} } });
      expect(records).toEqual([]);
      expect(resolvePermissionResolution).not.toHaveBeenCalled();
    });

    it('continues to policy evaluation after a non-final approve and stops consulting disposed rules', async () => {
      policyResult = { policyName: 'p', result: { kind: 'deny', message: 'nope' } };
      const blocked: ToolAuthorizationDecision = {
        kind: 'deny',
        result: { output: 'nope', isError: true },
      };
      resolvePermissionResolution.mockResolvedValue(blocked);
      const svc = make();
      const rule = vi.fn(() => ({ kind: 'approve' as const }));
      const registration = svc.registerAuthorization(rule);

      expect(await executorEvents.fireBeforeExecute(makeContext('CreateGoal'))).toEqual(blocked);
      expect(rule).toHaveBeenCalledTimes(1);
      expect(resolvePermissionResolution).toHaveBeenCalledTimes(1);
      expect(records.filter((record) => record.event === 'permission_policy_decision')).toHaveLength(1);

      registration.dispose();
      policyResult = undefined;
      resolvePermissionResolution.mockClear();
      expect(await executorEvents.fireBeforeExecute(makeContext('CreateGoal'))).toBeUndefined();
      expect(rule).toHaveBeenCalledTimes(1);
      expect(resolvePermissionResolution).not.toHaveBeenCalled();
    });
  });

  const fallbackAsk: PermissionPolicyEvaluation = { policyName: 'fallback-ask', result: { kind: 'ask', reviewable: 'always' } };
  const configuredAsk: PermissionPolicyEvaluation = { policyName: 'user-configured-ask', result: { kind: 'ask', reviewable: 'auto' } };
  const modeApproval: PermissionPolicyEvaluation = { policyName: 'auto-mode-approve', result: { kind: 'approve', unconditional: true } };
  const allowPolicy = (policyName: string): PermissionPolicyEvaluation => ({ policyName, result: { kind: 'approve' } });
  const denyPolicy: PermissionPolicyEvaluation = { policyName: 'user-configured-deny', result: { kind: 'deny', message: 'no' } };

  function reviewModeApprovals(): void {
    autoReviewEnabled = true;
    policyResult = modeApproval;
    manualPolicyResult = fallbackAsk;
  }

  it.each([
    [false, 'yolo', 'Bash', fallbackAsk, undefined, false, 1],
    [true, 'manual', 'Bash', fallbackAsk, undefined, false, 1],
    [true, 'yolo', 'Write', fallbackAsk, undefined, false, 1],
    [true, 'yolo', 'Edit', modeApproval, fallbackAsk, false, 0],
    [true, 'yolo', 'Bash', denyPolicy, undefined, false, 0],
    [true, 'auto', 'Bash', modeApproval, allowPolicy('default-tool-approve'), false, 0],
    [true, 'yolo', 'Bash', fallbackAsk, undefined, true, 0],
    [true, 'yolo', 'Bash', configuredAsk, undefined, false, 1],
    [true, 'auto', 'Bash', modeApproval, configuredAsk, true, 0],
    [true, 'auto', 'Bash', modeApproval, fallbackAsk, true, 0],
    [true, 'yolo', 'mcp__fs__write_file', modeApproval, fallbackAsk, true, 0],
  ] satisfies Array<[boolean, PermissionMode, string, PermissionPolicyEvaluation, PermissionPolicyEvaluation | undefined, boolean, number]>)(
    'reviews tool=%s mode=%s policy=%s -> %s',
    async (enabled, nextMode, tool, policy, manualPolicy, expected, expectedHumanAsks) => {
      autoReviewEnabled = enabled;
      mode = nextMode;
      policyResult = policy;
      manualPolicyResult = manualPolicy;
      make();

      await executorEvents.fireBeforeExecute(makeContext(tool));

      expect(review).toHaveBeenCalledTimes(expected ? 1 : 0);
      expect(requestToolApproval).toHaveBeenCalledTimes(expectedHumanAsks);
    },
  );

  it('passes the asking policy name, denies clear denials directly, and routes escalations to approval in Ask When Needed', async () => {
    policyResult = { policyName: 'sensitive-file-access-ask', result: { kind: 'ask', reviewable: 'always' } };
    autoReviewOutcome = { decision: 'deny', risk: 'high', reason: 'Exfiltrates private key.' };
    autoReviewEnabled = true;
    mode = 'yolo';
    make();

    await executorEvents.fireBeforeExecute(makeContext('Bash'));

    expect(review).toHaveBeenCalledWith(expect.anything(), 'sensitive-file-access-ask');
    expect(resolvePermissionResolution).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'deny' }),
      expect.anything(),
      'auto-review',
    );
    expect(requestToolApproval).not.toHaveBeenCalled();

    resolvePermissionResolution.mockClear();
    autoReviewOutcome = { decision: 'escalate', risk: 'medium', reason: 'Cleanup scope is ambiguous.' };
    await executorEvents.fireBeforeExecute(makeContext('Bash'));

    expect(resolvePermissionResolution).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'ask',
        approvalDetail: {
          outcome: 'escalated',
          risk: 'medium',
          reason: 'Cleanup scope is ambiguous.',
        },
      }),
      expect.anything(),
      'auto-review',
    );
  });

  it('skips review when pre-authorization denies or finally approves', async () => {
    reviewModeApprovals();
    const gate = make();
    let outcome: 'deny' | 'allow' = 'deny';
    gate.registerAuthorization((): ToolAuthorizationDecision =>
      outcome === 'deny'
        ? { kind: 'deny', result: { output: 'hook denied', isError: true } }
        : { kind: 'approve', final: true },
    );

    expect((await executorEvents.fireBeforeExecute(makeContext('Bash')))?.kind).toBe('deny');
    outcome = 'allow';
    expect(await executorEvents.fireBeforeExecute(makeContext('Bash'))).toBeUndefined();
    expect(review).not.toHaveBeenCalled();
    expect(requestToolApproval).not.toHaveBeenCalled();

    policyResult = fallbackAsk;
    expect((await executorEvents.fireBeforeExecute(makeContext('Bash')))?.kind).toBeUndefined();
    outcome = 'deny';
    expect((await executorEvents.fireBeforeExecute(makeContext('Bash')))?.kind).toBe('deny');
    expect(review).not.toHaveBeenCalled();
    expect(requestToolApproval).not.toHaveBeenCalled();
  });

  it.each([
    ['yolo', 'yolo', 'failed', 'ask'],
    ['auto', 'auto', 'failed', 'deny'],
    ['auto', 'yolo', 'deny', 'deny'],
    ['auto', 'yolo', 'escalate', 'ask'],
    ['yolo', 'auto', 'escalate', 'deny'],
    ['yolo', 'auto', 'deny', 'deny'],
    ['auto', 'manual', 'deny', 'ask'],
    ['auto', 'manual', 'escalate', 'ask'],
    ['auto', 'manual', 'allow', 'ask'],
  ] as const)('resolves a %s review started in %s and finished in %s as %s', async (from, to, outcome, expected) => {
    reviewModeApprovals();
    mode = from;
    review.mockImplementation(async () => {
      mode = to;
      if (outcome === 'failed') return { decision: 'failed', kind: 'config', reason: 'HTTP 401' };
      if (outcome === 'escalate') return { decision: 'escalate', risk: 'medium', reason: 'Scope ambiguous.' };
      return outcome === 'allow' ? { decision: 'allow', risk: 'low' } : { decision: 'deny', risk: 'high' };
    });
    make();

    await executorEvents.fireBeforeExecute(makeContext('Bash'));

    expect(resolvePermissionResolution).toHaveBeenCalledWith(
      expect.objectContaining({ kind: expected }),
      expect.anything(),
      'auto-review',
    );
  });

  it('still asks when the reviewer is unavailable after switching to Always Ask', async () => {
    reviewModeApprovals();
    mode = 'auto';
    review.mockImplementation(async () => {
      mode = 'manual';
      return { decision: 'failed', kind: 'unavailable', reason: 'Review timed out.' };
    });
    make();

    await executorEvents.fireBeforeExecute(makeContext('Bash'));

    expect(resolvePermissionResolution).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'ask', approvalDetail: { outcome: 'failed', reason: 'Review timed out.' } }),
      expect.anything(),
      'auto-review',
    );
  });

  it.each(['allow', 'unavailable'] as const)(
    'requires human approval when a user-ask review started in Never Ask finishes in Ask When Needed with %s',
    async (outcome) => {
      autoReviewEnabled = true;
      policyResult = modeApproval;
      manualPolicyResult = configuredAsk;
      mode = 'auto';
      review.mockImplementation(async () => {
        mode = 'yolo';
        return outcome === 'allow'
          ? { decision: 'allow', risk: 'low' }
          : { decision: 'failed', kind: 'unavailable', reason: 'Review timed out.' };
      });
      make();

      await executorEvents.fireBeforeExecute(makeContext('Bash'));

      expect(review).toHaveBeenCalledTimes(1);
      expect(resolvePermissionResolution).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'ask' }),
        expect.anything(),
        'auto-review',
      );
    },
  );

  it('prompts the user on an escalated review in Ask When Needed and soft-blocks in Never Ask or non-interactive fallback', () => {
    const risk = 'medium';
    const reason = 'git clean -fdx removes untracked files while "clean up" did not specify scope.';
    const onUnderlyingApproved = vi.fn(() => undefined);
    const { result } = resolveAutoReview(
      makeContext('Bash'),
      modeApproval,
      { kind: 'ask', reviewable: 'always', reason: { executable_name: 'git' }, resolveApproval: onUnderlyingApproved },
      { decision: 'escalate', risk, reason },
      'yolo',
    );

    expect(result).toMatchObject({
      kind: 'ask',
      approvalDetail: { outcome: 'escalated', risk, reason },
      reason: { executable_name: 'git', review_risk: risk },
    });
    if (result.kind !== 'ask') return;
    expect(result.resolveApproval?.({ decision: 'approved' })).toBeUndefined();
    expect(onUnderlyingApproved).toHaveBeenCalledWith({ decision: 'approved' });
    expect(result.resolveApproval?.({ decision: 'rejected' })).toEqual({
      kind: 'deny',
      message:
        `Tool "Bash" was not run because the user rejected the approval request.\nAuto Review had escalated this action for confirmation (medium risk): ${reason}`,
    });
    expect(result.resolveApproval?.({ decision: 'rejected', feedback: 'Only delete generated/.' })).toEqual({
      kind: 'deny',
      message:
        `Tool "Bash" was not run because the user rejected the approval request. User feedback: Only delete generated/.\nAuto Review had escalated this action for confirmation (medium risk): ${reason}`,
    });
    expect(result.resolveApproval?.({ decision: 'cancelled' })).toEqual({
      kind: 'deny',
      message:
        `Tool "Bash" was not run because the approval request was cancelled.\nAuto Review had escalated this action for confirmation (medium risk): ${reason}`,
    });

    const autoEscalated = resolveAutoReview(
      makeContext('Bash'),
      modeApproval,
      { kind: 'ask', reviewable: 'always', reason: { executable_name: 'git' } },
      { decision: 'escalate', risk, reason },
      'auto',
    ).result;
    expect(autoEscalated).toEqual({
      kind: 'deny',
      reason: { executable_name: 'git', review_risk: risk },
      message:
        `Auto Review did not auto-run tool "Bash" because user authorization is ambiguous. ${reason} Do not retry the same broad or irreversible action. Prefer a reversible or narrower alternative and continue autonomously; only stop to ask the user in your reply if this exact action and target are strictly required.`,
    });
    expect(result.resolveNonInteractive?.()).toEqual(autoEscalated);
  });

  it.each([
    ['yolo', 'low', 'Do not retry it or work around the review; continue without this action if possible, or end your reply by stating the exact action and its target and asking the user to confirm.'],
    ['yolo', 'medium', 'Do not retry it or work around the review; continue without this action if possible, or end your reply by stating the exact action and its target and asking the user to confirm.'],
    ['yolo', 'high', 'High-risk actions cannot be authorized through Auto Review. Do not retry it or work around the review; tell the user it was blocked.'],
    ['auto', 'low', 'Do not retry it or work around the review; continue without this action if possible, or end your reply by stating the exact action and its target and asking the user to confirm.'],
    ['auto', 'high', 'High-risk actions cannot be authorized through Auto Review. Do not retry it or work around the review; tell the user it was blocked.'],
  ] as const)('directly denies in %s mode after a %s-risk denial and tells the main model how to proceed', (targetMode, risk, guidance) => {
    const { result } = resolveAutoReview(
      makeContext('Bash'),
      modeApproval,
      { kind: 'ask', reviewable: 'always', reason: { executable_name: 'git' } },
      { decision: 'deny', risk, reason: 'Pushing tags was not requested.' },
      targetMode,
    );

    expect(result).toEqual({
      kind: 'deny',
      reason: { executable_name: 'git', review_risk: risk },
      message: `Auto Review denied tool "Bash"; it was not executed. Pushing tags was not requested. ${guidance}`,
    });
  });

  it('surfaces review failure details to the main model in Never Ask and rejected Ask When Needed fallbacks', () => {
    const failure = { decision: 'failed', kind: 'config', reason: 'Review timed out.' } as const;
    const autoResult = resolveAutoReview(
      makeContext('Bash'),
      modeApproval,
      { kind: 'ask', reviewable: 'always', reason: { dangerous_command: 'rm -rf' } },
      failure,
      'auto',
    ).result;

    expect(autoResult).toEqual({
      kind: 'deny',
      reason: { dangerous_command: 'rm -rf', review_error: true },
      message:
        'Auto Review could not complete; the tool was not executed: Review timed out. Do not retry the same action or attempt to fix the review configuration yourself; inform the user in your response that Auto Review failed and include this reason.',
    });

    const onUnderlyingApproved = vi.fn(() => undefined);
    const yoloResult = resolveAutoReview(
      makeContext('Bash'),
      modeApproval,
      { kind: 'ask', reviewable: 'always', reason: { dangerous_command: 'rm -rf' }, resolveApproval: onUnderlyingApproved },
      failure,
      'yolo',
    ).result;

    expect(yoloResult).toMatchObject({
      kind: 'ask',
      approvalDetail: { outcome: 'failed', reason: 'Review timed out.' },
      reason: { dangerous_command: 'rm -rf', review_error: true },
    });
    if (yoloResult.kind !== 'ask') return;
    expect(yoloResult.resolveApproval?.({ decision: 'approved' })).toBeUndefined();
    expect(onUnderlyingApproved).toHaveBeenCalledWith({ decision: 'approved' });
    expect(yoloResult.resolveApproval?.({ decision: 'rejected', feedback: 'Wait for service recovery.' })).toEqual({
      kind: 'deny',
      message:
        'Tool "Bash" was not run because the user rejected the approval request (Auto Review failed: Review timed out.). Reason: Wait for service recovery.',
    });
    expect(yoloResult.resolveApproval?.({ decision: 'cancelled' })).toEqual({
      kind: 'deny',
      message:
        'Tool "Bash" was not run because the approval request was cancelled (Auto Review failed: Review timed out.).',
    });
    expect(yoloResult.resolveNonInteractive?.()).toEqual(autoResult);
  });
});
