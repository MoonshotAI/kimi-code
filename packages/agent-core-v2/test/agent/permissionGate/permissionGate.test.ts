import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import type { TestInstantiationService } from '#/_base/di/test';
import { BugIndicatingError } from '@moonshot-ai/core/hook';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { AgentPermissionGate } from '#/agent/permissionGate/permissionGateService';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionMode,
  PermissionPolicyResolution,
  ToolAuthorizationDecision,
} from '#/agent/permissionPolicy/types';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import {
  IAgentPermissionRulesService,
  type PermissionRule,
} from '#/agent/permissionRules/permissionRules';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ToolCall } from '#human/message';

import { stubPermissionModeService } from '../permissionMode/stubs';
import { stubPermissionPolicyService } from '../permissionPolicy/stubs';
import { stubPermissionRulesService } from '../permissionRules/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../toolExecutor/stubs';

function makeContext(
  toolName: string,
  args: Record<string, unknown> = {},
): ResolvedToolExecutionHookContext {
  const toolCall: ToolCall = {
    type: 'function',
    id: `call-${toolName}`,
    name: toolName,
    arguments: JSON.stringify(args),
  };
  return {
    turnId: 1,
    signal: new AbortController().signal,
    toolCall,
    toolCalls: [toolCall],
    args,
    execution: {
      description: `Approve ${toolName}`,
      approvalRule: toolName,
      execute: () => Promise.resolve({ output: '' }),
    },
  };
}

describe('AgentPermissionGate', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let mode: PermissionMode;
  let rules: readonly PermissionRule[];
  let policyResult: PermissionPolicyEvaluation | undefined;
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
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IAgentPermissionModeService, stubPermissionModeService(() => mode));
        reg.defineInstance(IAgentPermissionRulesService, stubPermissionRulesService(() => rules));
        reg.defineInstance(
          IAgentPermissionPolicyService,
          stubPermissionPolicyService(() => policyResult),
        );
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

  function make(): IAgentPermissionGate {
    return ix.get(IAgentPermissionGate);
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
    const ask: PermissionPolicyResolution = { kind: 'ask' };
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
});
