import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import type { TestInstantiationService } from '#/_base/di/test';
import { UserCancellationError } from '#/_base/utils/abort';
import { type ApprovalRequest, type ApprovalResponse } from '#/agent/interaction/approval';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode, PermissionPolicyResult } from '#/agent/permissionPolicy/types';
import {
  IAgentPermissionRulesService,
  type PermissionApprovalResultRecord,
} from '#/agent/permissionRules/permissionRules';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import {
  AgentToolApprovalService,
  PermissionApprovalRequested,
  PermissionApprovalResolved,
} from '#/agent/toolApproval/toolApprovalService';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { IBootstrapService, type HostArgs } from '#/app/bootstrap/bootstrap';
import type { Event2 } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { OrderedHookSlot } from '#/hooks';
import { interactions } from '#/human/interaction/facade';
import { INTERACTION_TAG_SESSION_ID } from '#/human/interaction/interaction';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { ToolCall } from '#human/llm/message';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubPermissionModeService } from '../permissionMode/stubs';

const RETRY_GUIDANCE =
  "Try a different approach — don't retry the same call, don't attempt to bypass the restriction.";

interface ContextOptions {
  readonly display?: ToolInputDisplay;
  readonly description?: string;
  readonly approvalRule?: string;
  readonly traceId?: string;
  readonly signal?: AbortSignal;
}

function makeContext(
  toolName: string,
  args: Record<string, unknown> = {},
  options: ContextOptions = {},
): ResolvedToolExecutionHookContext {
  const toolCall: ToolCall = {
    type: 'function',
    id: `call-${toolName}`,
    name: toolName,
    arguments: JSON.stringify(args),
  };
  return {
    turnId: 1,
    signal: options.signal ?? new AbortController().signal,
    trace: options.traceId === undefined ? undefined : { requestId: options.traceId },
    toolCall,
    toolCalls: [toolCall],
    args,
    execution: {
      description: options.description ?? `Approve ${toolName}`,
      display: options.display,
      approvalRule: options.approvalRule ?? toolName,
      execute: () => Promise.resolve({ output: '' }),
    },
  };
}

function ask(
  overrides: Partial<Extract<PermissionPolicyResult, { kind: 'ask' }>> = {},
): Extract<PermissionPolicyResult, { kind: 'ask' }> {
  return { kind: 'ask', ...overrides };
}

describe('AgentToolApprovalService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let mode: PermissionMode;
  let records: TelemetryRecord[];
  let recorded: PermissionApprovalResultRecord[];
  let eventBus: IEventBus;
  let hostArgs: HostArgs;

  beforeEach(() => {
    disposables = new DisposableStore();
    eventBus = disposables.add(new EventBusService());
    mode = 'manual';
    records = [];
    recorded = [];
    hostArgs = { requestHeaders: {} };
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IBootstrapService, {
          get args() {
            return hostArgs;
          },
        });
        reg.defineInstance(
          IAgentScopeContext,
          makeAgentScopeContext({ agentId: 'main', agentScope: 'main' }),
        );
        reg.defineInstance(
          IAgentPermissionModeService,
          stubPermissionModeService(() => mode),
        );
        reg.defineInstance(IAgentPermissionRulesService, {
          _serviceBrand: undefined,
          rules: [],
          sessionApprovalRulePatterns: [],
          addRules: () => Promise.resolve(),
          recordApprovalResult: (record) => {
            recorded.push(record);
          },
        });
        reg.defineInstance(
          ISessionContext,
          makeSessionContext({
            sessionId: 'test-session',
            workspaceId: 'test-workspace',
            sessionDir: '/tmp/test-session',
            sessionScope: 'sessions/test-workspace/test-session',
            metaScope: 'sessions/test-workspace/test-session/session-meta',
            cwd: '/tmp/test-session',
          }),
        );
        reg.defineInstance(ITelemetryService, recordingTelemetry(records));
        reg.defineInstance(IEventBus, eventBus);
        const dispatcher: IEventDispatcher = {
          _serviceBrand: undefined,
          hooks: { onDidRestore: new OrderedHookSlot() },
          dispatch: async (event: Event2) => {
            eventBus.publish(event, ix.get(IAgentScopeContext).agentContext);
          },
        } as unknown as IEventDispatcher;
        reg.defineInstance(IEventDispatcher, dispatcher);
        reg.define(IAgentToolApprovalService, AgentToolApprovalService);
      },
      strict: true,
    });
    (eventBus as EventBusService).activateAgent(ix.get(IAgentScopeContext).agentContext);
  });
  afterEach(() => {
    disposables.dispose();
    interactions.purgeSession('test-session');
  });

  function make(): IAgentToolApprovalService {
    return ix.get(IAgentToolApprovalService);
  }

  function useBroker(
    request: (approval: ApprovalRequest) => Promise<ApprovalResponse>,
  ): ReturnType<typeof mock<(approval: ApprovalRequest) => Promise<ApprovalResponse>>> {
    const requestSpy = mock(request);
    const seen = new Set<string>();
    disposables.add(
      toDisposable(
        interactions.onDidChangePending(() => {
          for (const pending of interactions.findAll({
            kind: 'approval',
            resolved: false,
            tags: { [INTERACTION_TAG_SESSION_ID]: 'test-session' },
          })) {
            if (seen.has(pending.id)) continue;
            seen.add(pending.id);
            void requestSpy(pending.payload as ApprovalRequest).then((response) => {
              interactions.respond(pending.id, response);
            });
          }
        }),
      ),
    );
    return requestSpy;
  }

  function subscribeApprovalEvents(): {
    readonly requested: ReturnType<typeof mock>;
    readonly resolved: ReturnType<typeof mock>;
  } {
    const requested = mock();
    const resolved = mock();
    disposables.add(eventBus.subscribe(PermissionApprovalRequested, requested));
    disposables.add(eventBus.subscribe(PermissionApprovalResolved, resolved));
    return { requested, resolved };
  }

  function useSubagentScope(): void {
    ix.set(IAgentScopeContext, makeAgentScopeContext({ agentId: 'sub-1', agentScope: 'sub-1' }));
    (eventBus as EventBusService).activateAgent(ix.get(IAgentScopeContext).agentContext);
  }

  describe('resolvePermissionResolution', () => {
    it('maps an approve without metadata to undefined', async () => {
      const svc = make();
      await expect(
        svc.resolvePermissionResolution({ kind: 'approve' }, makeContext('Bash'), 'p'),
      ).resolves.toBeUndefined();
    });

    it('passes executionMetadata through on approve', async () => {
      const executionMetadata = { marker: true };
      const svc = make();
      await expect(
        svc.resolvePermissionResolution(
          { kind: 'approve', executionMetadata },
          makeContext('Bash'),
          'p',
        ),
      ).resolves.toEqual({ executionMetadata });
    });

    it('maps a deny to a block with the policy message', async () => {
      const svc = make();
      await expect(
        svc.resolvePermissionResolution(
          { kind: 'deny', message: 'nope' },
          makeContext('Bash'),
          'p',
        ),
      ).resolves.toEqual({ veto: { output: 'nope', isError: true } });
    });

    it('uses a default reason when a deny has no message', async () => {
      const svc = make();
      await expect(
        svc.resolvePermissionResolution({ kind: 'deny' }, makeContext('Bash'), 'p'),
      ).resolves.toEqual({
        veto: { output: 'Tool "Bash" was denied by permission policy.', isError: true },
      });
    });

    it('appends worker guidance to deny messages for subagents', async () => {
      useSubagentScope();
      const svc = make();
      await expect(
        svc.resolvePermissionResolution(
          { kind: 'deny', message: 'nope' },
          makeContext('Bash'),
          'p',
        ),
      ).resolves.toEqual({
        veto: { output: `nope ${RETRY_GUIDANCE}`, isError: true },
      });
    });

    it('strips the kind marker from result resolutions', async () => {
      const svc = make();
      await expect(
        svc.resolvePermissionResolution(
          {
            kind: 'result',
            result: { output: 'Plan review handled.' },
          },
          makeContext('ExitPlanMode'),
          'p',
        ),
      ).resolves.toEqual({
        veto: { output: 'Plan review handled.' },
      });
    });
  });

  describe('requestToolApproval', () => {
    it('publishes approval events around the broker round-trip', async () => {
      const events = subscribeApprovalEvents();
      const request = useBroker(async () => ({
        decision: 'approved',
        selectedLabel: 'Approve once',
      }));
      const svc = make();

      await expect(
        svc.requestToolApproval(
          makeContext('Bash', { command: 'printf first' }),
          ask(),
          'fallback-ask',
        ),
      ).resolves.toBeUndefined();

      expect(request).toHaveBeenCalledTimes(1);
      expect(events.requested).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'permission.approval.requested',
          id: expect.stringMatching(/^approval_/),
          sessionId: 'test-session',
          agentId: 'main',
          turnId: 1,
          toolCallId: 'call-Bash',
          toolName: 'Bash',
          action: 'Approve Bash',
          toolInput: { command: 'printf first' },
          display: {
            kind: 'generic',
            summary: 'Approve Bash',
            detail: { command: 'printf first' },
          },
        }),
      );
      expect(events.resolved).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'permission.approval.resolved',
          id: expect.stringMatching(/^approval_/),
          sessionId: 'test-session',
          agentId: 'main',
          turnId: 1,
          toolCallId: 'call-Bash',
          toolName: 'Bash',
          action: 'Approve Bash',
          toolInput: { command: 'printf first' },
          display: {
            kind: 'generic',
            summary: 'Approve Bash',
            detail: { command: 'printf first' },
          },
          decision: 'approved',
          selectedLabel: 'Approve once',
        }),
      );
    });

    it('uses the execution description and display when provided', async () => {
      const request = useBroker(async () => ({ decision: 'approved' }));
      const svc = make();
      const display: ToolInputDisplay = { kind: 'command', command: 'rm -rf build' };

      await svc.requestToolApproval(
        makeContext(
          'Bash',
          { command: 'rm -rf build' },
          { description: 'clean build output', display },
        ),
        ask(),
        'fallback-ask',
      );

      expect(request).toHaveBeenCalledWith({
        id: expect.stringMatching(/^approval_/),
        sessionId: 'test-session',
        agentId: 'main',
        turnId: 1,
        toolCallId: 'call-Bash',
        toolName: 'Bash',
        action: 'clean build output',
        display,
      });
    });

    it('mints one interaction id shared by the broker request and the events', async () => {
      const events = subscribeApprovalEvents();
      const request = useBroker(async () => ({ decision: 'approved' }));
      const svc = make();

      await svc.requestToolApproval(makeContext('Bash'), ask(), 'fallback-ask');

      const brokerId = request.mock.calls[0]![0].id;
      expect(brokerId).toMatch(/^approval_/);
      expect(events.requested.mock.calls[0]![0]).toMatchObject({ id: brokerId });
      expect(events.resolved.mock.calls[0]![0]).toMatchObject({ id: brokerId });
    });

    it('records a session-scope approval rule when approved for session', async () => {
      useBroker(async () => ({
        decision: 'approved',
        scope: 'session',
        selectedLabel: 'Approve for this session',
      }));
      const svc = make();

      await expect(
        svc.requestToolApproval(makeContext('Custom', { query: 'first' }), ask(), 'fallback-ask'),
      ).resolves.toBeUndefined();

      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        turnId: 1,
        toolCallId: 'call-Custom',
        toolName: 'Custom',
        action: 'Approve Custom',
        sessionApprovalRule: 'Custom',
        result: { decision: 'approved', scope: 'session' },
      });
      expect(records).toContainEqual({
        event: 'permission_approval_result',
        properties: expect.objectContaining({
          tool_name: 'Custom',
          result: 'approved_for_session',
          session_cache_written: true,
        }),
      });
    });

    it('keeps approved-once responses out of the session cache', async () => {
      useBroker(async () => ({ decision: 'approved' }));
      const svc = make();

      await svc.requestToolApproval(makeContext('Custom'), ask(), 'fallback-ask');

      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        sessionApprovalRule: undefined,
        result: { decision: 'approved' },
      });
      expect(records).toContainEqual({
        event: 'permission_approval_result',
        properties: expect.objectContaining({
          result: 'approved',
          session_cache_written: false,
        }),
      });
    });

    it('maps a rejected response to a block', async () => {
      useBroker(async () => ({ decision: 'rejected' }));
      const svc = make();

      await expect(
        svc.requestToolApproval(makeContext('Bash'), ask(), 'fallback-ask'),
      ).resolves.toEqual({
        veto: {
          output: 'Tool "Bash" was not run because the user rejected the approval request.',
          isError: true,
        },
      });
    });

    it('appends worker guidance to rejection messages for subagents', async () => {
      useSubagentScope();
      useBroker(async () => ({ decision: 'rejected', feedback: 'too broad' }));
      const svc = make();

      await expect(
        svc.requestToolApproval(makeContext('Bash'), ask(), 'fallback-ask'),
      ).resolves.toEqual({
        veto: {
          output:
            'Tool "Bash" was not run because the user rejected the approval request.' +
            ` Reason: too broad ${RETRY_GUIDANCE}`,
          isError: true,
        },
      });
    });

    it('tracks cancelled approval requests', async () => {
      useBroker(async () => ({ decision: 'cancelled', feedback: 'request closed' }));
      const svc = make();

      await expect(
        svc.requestToolApproval(makeContext('Bash'), ask(), 'fallback-ask'),
      ).resolves.toMatchObject({
        veto: {
          output: expect.stringContaining('approval request was cancelled'),
          isError: true,
        },
      });

      expect(records).toContainEqual({
        event: 'permission_approval_result',
        properties: expect.objectContaining({
          policy_name: 'fallback-ask',
          tool_name: 'Bash',
          permission_mode: 'manual',
          result: 'cancelled',
          has_feedback: true,
          session_cache_written: false,
        }),
      });
    });

    it.each([
      ['rejected', { decision: 'rejected' }, 'rejected', false],
      ['cancelled', { decision: 'cancelled' }, 'cancelled', false],
      [
        'revise feedback',
        { decision: 'rejected', selectedLabel: 'Revise', feedback: 'Add verification.' },
        'rejected',
        true,
      ],
    ] as const)(
      'tracks ask continuation telemetry for %s',
      async (_name, response, expectedResult, expectedHasFeedback) => {
        useBroker(async () => response);
        const svc = make();
        const display: ToolInputDisplay = {
          kind: 'plan_review',
          plan: '# Plan',
          path: '/tmp/kimi-plan.md',
        };

        await expect(
          svc.requestToolApproval(
            makeContext('ExitPlanMode', {}, { display }),
            ask({
              resolveApproval: () => ({
                kind: 'result',
                result: { output: 'Plan review handled.' },
              }),
            }),
            'exit-plan-mode-review-ask',
          ),
        ).resolves.toEqual({
          veto: { output: 'Plan review handled.' },
        });

        expect(records).toContainEqual({
          event: 'permission_approval_result',
          properties: expect.objectContaining({
            policy_name: 'exit-plan-mode-review-ask',
            tool_name: 'ExitPlanMode',
            permission_mode: 'manual',
            result: expectedResult,
            approval_surface: 'plan_review',
            duration_ms: expect.any(Number),
            session_cache_written: false,
            has_feedback: expectedHasFeedback,
          }),
        });
      },
    );

    it('tracks approval transport errors before rethrowing', async () => {
      const events = subscribeApprovalEvents();
      const error = new Error('approval transport closed');
      useBroker(() => new Promise<ApprovalResponse>(() => {}));
      const svc = make();
      const controller = new AbortController();

      const promise = svc.requestToolApproval(
        makeContext('ExitPlanMode', {}, { signal: controller.signal }),
        ask(),
        'exit-plan-mode-review-ask',
      );
      const settled = promise.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      controller.abort(error);
      const rejection = await settled;
      expect((rejection as Error).message).toBe('approval transport closed');

      expect(records).toContainEqual({
        event: 'permission_approval_result',
        properties: expect.objectContaining({
          policy_name: 'exit-plan-mode-review-ask',
          tool_name: 'ExitPlanMode',
          result: 'error',
        }),
      });
      expect(events.resolved).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'permission.approval.resolved',
          decision: 'error',
          error: 'approval transport closed',
        }),
      );
    });

    it('cancels the pending approval interaction when the request is aborted', async () => {
      useBroker(() => new Promise<ApprovalResponse>(() => {}));
      const svc = make();
      const controller = new AbortController();

      const promise = svc.requestToolApproval(
        makeContext('Bash', {}, { signal: controller.signal }),
        ask(),
        'fallback-ask',
      );
      const settled = promise.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      controller.abort(new Error('approval transport closed'));
      await settled;

      expect(interactions.findAll({ kind: 'approval', resolved: false })).toEqual([]);
    });

    it('folds resolveError continuations into the result instead of rethrowing', async () => {
      useBroker(() => new Promise<ApprovalResponse>(() => {}));
      const svc = make();
      const controller = new AbortController();

      const promise = svc.requestToolApproval(
        makeContext('ExitPlanMode', {}, { signal: controller.signal }),
        ask({ resolveError: () => ({ kind: 'deny', message: 'review unavailable' }) }),
        'exit-plan-mode-review-ask',
      );
      controller.abort(new Error('approval transport closed'));

      await expect(promise).resolves.toEqual({
        veto: { output: 'review unavailable', isError: true },
      });
    });

    it('rethrows user cancellations without telemetry or resolution events', async () => {
      const events = subscribeApprovalEvents();
      const controller = new AbortController();
      useBroker(() => new Promise<ApprovalResponse>(() => {}));
      const svc = make();

      const promise = svc.requestToolApproval(
        makeContext('Bash', {}, { signal: controller.signal }),
        ask(),
        'fallback-ask',
      );
      const settled = promise.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      controller.abort(new UserCancellationError());
      expect(await settled).toBeInstanceOf(UserCancellationError);

      expect(events.requested).toHaveBeenCalledTimes(1);
      expect(events.resolved).not.toHaveBeenCalled();
      expect(records).toEqual([]);
      expect(recorded).toEqual([]);
    });

    it('denies at once without asking anyone when the host is non-interactive', async () => {
      hostArgs = { ...hostArgs, nonInteractive: true };
      const events = subscribeApprovalEvents();
      const broker = useBroker(async () => ({ decision: 'approved' }));
      const svc = make();

      await expect(
        svc.requestToolApproval(makeContext('Bash'), ask(), 'fallback-ask'),
      ).resolves.toEqual({
        veto: {
          output: 'Tool "Bash" needs approval, but nobody can approve it in a non-interactive run.',
          isError: true,
        },
      });
      expect(broker).not.toHaveBeenCalled();
      expect(events.requested).not.toHaveBeenCalled();
      expect(
        interactions.findAll({
          kind: 'approval',
          resolved: false,
          tags: { [INTERACTION_TAG_SESSION_ID]: 'test-session' },
        }),
      ).toEqual([]);
      expect(records).toEqual([]);
      expect(recorded).toEqual([]);
    });

    it('uses the non-interactive resolution of the caller and keeps subagent guidance', async () => {
      hostArgs = { ...hostArgs, nonInteractive: true };
      useSubagentScope();
      const broker = useBroker(async () => ({ decision: 'approved' }));
      const svc = make();

      await expect(
        svc.requestToolApproval(
          makeContext('ExitPlanMode'),
          ask({
            resolveApproval: () => ({ kind: 'result', result: { output: 'approved' } }),
            resolveNonInteractive: () => ({ kind: 'deny', message: 'review unavailable' }),
          }),
          'exit-plan-mode-review-ask',
        ),
      ).resolves.toEqual({
        veto: { output: `review unavailable ${RETRY_GUIDANCE}`, isError: true },
      });
      expect(broker).not.toHaveBeenCalled();
    });

    it('merges the request trace id into approval result telemetry', async () => {
      useBroker(async () => ({ decision: 'approved' }));
      const svc = make();

      await svc.requestToolApproval(
        makeContext('bash', {}, { traceId: 'trace-approval-1' }),
        ask(),
        'fallback-ask',
      );

      expect(records).toContainEqual({
        event: 'permission_approval_result',
        properties: expect.objectContaining({
          tool_name: 'bash',
          result: 'approved',
          trace_id: 'trace-approval-1',
        }),
      });
    });
  });

  describe('message formatting', () => {
    it('keeps deny messages plain for the main agent', () => {
      const svc = make();
      expect(svc.formatDenyMessage('nope')).toBe('nope');
    });

    it('appends worker guidance to deny messages for subagents', () => {
      useSubagentScope();
      const svc = make();
      expect(svc.formatDenyMessage('nope')).toBe(`nope ${RETRY_GUIDANCE}`);
    });

    it('includes feedback in rejection messages', () => {
      const svc = make();
      expect(
        svc.formatApprovalRejectionMessage('Bash', {
          decision: 'rejected',
          feedback: 'too broad',
        }),
      ).toBe(
        'Tool "Bash" was not run because the user rejected the approval request. Reason: too broad',
      );
    });

    it('uses the cancelled prefix for cancellations', () => {
      const svc = make();
      expect(svc.formatApprovalRejectionMessage('Bash', { decision: 'cancelled' })).toBe(
        'Tool "Bash" was not run because the approval request was cancelled.',
      );
    });
  });
});
