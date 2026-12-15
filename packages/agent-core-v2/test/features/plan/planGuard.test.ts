import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { BashParserService } from '#/app/bashParser/bashParserService';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { createReminderStub } from '../reminder/stubs';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type {
  ApprovalResponse,
  PermissionMode,
  PermissionPolicyResolution,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import { IAgentPlanService } from '#/features/plan/plan';
import { AgentPlanService } from '#/features/plan/planService';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type {
  BeforeExecuteDecision,
  ResolvedToolExecutionHookContext,
} from '#/agent/toolExecutor/toolHooks';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ToolAccesses, type ToolExecutionOrigin } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { createFakeHostFs } from '../../tools/fixtures/fake-exec';
import { registerTestAgentWireServices } from '../../wire/stubs';
import { stubPermissionModeService } from '../../agent/permissionMode/stubs';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { stubPlanEnvironment } from './stubs';
import { stubLoopWithHooks } from '../../agent/loop/stubs';

const signal = new AbortController().signal;
const TEMP_DIR = '/var/folders/x/T';
const PLAN_ID = 'plan-1';
const PLAN_PATH = `${TEMP_DIR}/agents/${MAIN_AGENT_ID}/plans/${PLAN_ID}.md`;

const options = [
  { label: 'Approach A', description: 'Small change.' },
  { label: 'Approach B', description: 'Larger change.' },
] as const;

type AskResult = Extract<PermissionPolicyResult, { kind: 'ask' }>;

interface ApprovalRequestRecord {
  readonly ask: AskResult;
  readonly origin: string;
}

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return {
    type: 'function',
    id: `call_${name.toLowerCase()}`,
    name,
    arguments: JSON.stringify(args),
  };
}

function hookContext(
  toolName: string,
  input: {
    readonly args?: Record<string, unknown>;
    readonly accesses?: ToolAccesses;
    readonly display?: ToolInputDisplay;
    readonly origin?: ToolExecutionOrigin;
  } = {},
): ResolvedToolExecutionHookContext & { readonly origin?: ToolExecutionOrigin } {
  const args = input.args ?? {};
  const call = toolCall(toolName, args);
  return {
    turnId: 0,
    signal,
    toolCall: call,
    toolCalls: [call],
    args,
    ...(input.origin === undefined ? {} : { origin: input.origin }),
    execution: {
      accesses: input.accesses,
      display: input.display,
      approvalRule: toolName,
      execute: async () => ({ output: '' }),
    },
  };
}

function planReviewDisplay(
  input: {
    readonly plan?: string;
    readonly path?: string | undefined;
    readonly options?: readonly (typeof options)[number][] | undefined;
  } = {},
): ToolInputDisplay {
  const display: ToolInputDisplay = {
    kind: 'plan_review',
    plan: input.plan ?? '# Plan',
  };
  const path = 'path' in input ? input.path : PLAN_PATH;
  if (path !== undefined) {
    display.path = path;
  }
  if (input.options !== undefined) {
    display.options = input.options;
  }
  return display;
}

function mapResolution(
  resolution: PermissionPolicyResolution | undefined,
): BeforeExecuteDecision | undefined {
  if (resolution === undefined) return undefined;
  if (resolution.kind === 'deny') {
    return { veto: { output: resolution.message ?? '', isError: true } };
  }
  if (resolution.kind === 'approve') {
    return resolution.executionMetadata === undefined
      ? undefined
      : { executionMetadata: resolution.executionMetadata };
  }
  if (resolution.kind !== 'result') {
    throw new Error('the review stub only resolves synthetic results, approvals and denials');
  }
  return { veto: resolution.result };
}

describe('AgentPlanService plan-guard listener', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let executorEvents: ToolExecutorEventStubs;
  let permissionRan: boolean;
  let permissionStandInRegistered: boolean;
  let records: TelemetryRecord[];
  let requests: ApprovalRequestRecord[];
  let approvalResponse: ApprovalResponse;
  let formatDenyMessage: Mock<(message: string) => string>;
  let mode: PermissionMode;
  let files: Map<string, string>;
  let nonInteractive: boolean;

  beforeEach(() => {
    disposables = new DisposableStore();
    records = [];
    requests = [];
    approvalResponse = { decision: 'approved' };
    nonInteractive = false;
    formatDenyMessage = vi.fn((message: string) => message);
    mode = 'manual';
    files = new Map();
    permissionRan = false;
    permissionStandInRegistered = false;
    executorEvents = stubToolExecutorEvents();
    buildServices(availableEnvironment());
  });

  function availableEnvironment(): IAgentEnvironmentService {
    return stubPlanEnvironment({
      fs: createFakeHostFs({
        mkdir: vi.fn().mockResolvedValue(undefined),
        readText: vi.fn(async (path: string) => files.get(path) ?? ''),
        writeText: vi.fn(async (path: string, content: string) => {
          files.set(path, content);
        }),
        realpath: vi.fn(async (path: string) =>
          path.startsWith('/var/') ? `/private${path}` : path,
        ),
      }),
      tempDir: TEMP_DIR,
    });
  }

  function unavailableEnvironment(): IAgentEnvironmentService {
    const stub = availableEnvironment();
    return {
      ...stub,
      acquire: () => {
        throw new Error('environment unavailable');
      },
    };
  }

  function buildServices(environment: IAgentEnvironmentService, sessionDir = TEMP_DIR): void {
    const toolApproval: IAgentToolApprovalService = {
      _serviceBrand: undefined,
      resolvePermissionResolution: async () => {
        throw new Error('resolvePermissionResolution is not used by the plan-guard listener');
      },
      requestToolApproval: async (_context, ask, origin) => {
        requests.push({ ask, origin });
        if (nonInteractive) return mapResolution(ask.resolveNonInteractive?.());
        return mapResolution(ask.resolveApproval?.(approvalResponse));
      },
      formatDenyMessage: (message: string) => formatDenyMessage(message),
      formatApprovalRejectionMessage: (toolName, result) =>
        `Tool "${toolName}" was not run (${result.decision}).`,
    };

    ix = createServices(disposables, {
      additionalServices: (reg) => {
        registerTestAgentWireServices(reg, 'wire/main', MAIN_AGENT_ID);
        reg.defineInstance(IAgentEnvironmentService, environment);
        reg.definePartialInstance(IHostEnvironment, { pathClass: 'posix' });
        reg.defineInstance(IHostFileSystem, environment.inspect().fs ?? createFakeHostFs());
        reg.defineInstance(ISessionContext, makeSessionContext({
          sessionId: 'session',
          workspaceId: 'workspace',
          sessionDir,
          sessionScope: 'sessions/session',
          cwd: '/workspace',
        }));
        reg.defineInstance(IAgentLoopService, stubLoopWithHooks());
        reg.defineInstance(IAgentReminderService, createReminderStub());
        reg.defineInstance(IAgentToolExecutorService, executorEvents.executor);
        reg.defineInstance(IAgentToolApprovalService, toolApproval);
        reg.defineInstance(IAgentPermissionModeService, stubPermissionModeService(() => mode));
        reg.defineInstance(ITelemetryService, recordingTelemetry(records));
        reg.defineInstance(IAgentStateService, new AgentStateService());
        reg.define(IBashParserService, BashParserService);
        reg.define(IAgentToolRegistryService, AgentToolRegistryService);
        reg.define(IAgentPlanService, AgentPlanService);
      },
    });
  }

  afterEach(() => disposables.dispose());

  function plan(): IAgentPlanService {
    return ix.get(IAgentPlanService);
  }

  async function enterPlan(): Promise<IAgentPlanService> {
    const svc = plan();
    await svc.enter(PLAN_ID);
    return svc;
  }

  async function run(
    ctx: ResolvedToolExecutionHookContext & { readonly origin?: ToolExecutionOrigin },
  ): Promise<BeforeExecuteDecision | undefined> {
    if (!permissionStandInRegistered) {
      permissionStandInRegistered = true;
      disposables.add(
        executorEvents.executor.registerHook({
          permitting: () => {
            permissionRan = true;
          },
        }),
      );
    }
    return executorEvents.fireBeforeExecute(ctx);
  }

  describe('subagents', () => {
    it('refuses plan mode for a subagent and leaves its tools unguarded', async () => {
      ix.set(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: 'agent-0', agentScope: 'wire/agent-0' }),
      );
      const svc = plan();

      await expect(svc.enter(PLAN_ID)).rejects.toThrow(
        'Plan mode is only available to the main agent',
      );
      expect(await svc.status()).toBeNull();

      const write = await run(
        hookContext('Write', {
          args: { path: '/workspace/src/main.ts' },
          accesses: ToolAccesses.writeFile('/workspace/src/main.ts'),
        }),
      );
      expect(write).toBeUndefined();
      expect(permissionRan).toBe(true);

      const exit = await run(hookContext('ExitPlanMode', { display: planReviewDisplay() }));
      expect(exit).toBeUndefined();
      expect(requests).toEqual([]);
    });
  });

  describe('guard', () => {
    it.each(['Write', 'Edit'] as const)(
      'lets a %s that only targets the active plan file through without other adjudication',
      async (toolName) => {
        await enterPlan();
        const decision = await run(
          hookContext(toolName, {
            args: { path: PLAN_PATH },
            accesses: ToolAccesses.writeFile(PLAN_PATH),
          }),
        );

        expect(decision).toEqual({ allow: true });
        expect(permissionRan).toBe(false);
      },
    );

    it('lets multiple writes through when every write access targets the active plan file', async () => {
      await enterPlan();
      const decision = await run(
        hookContext('Edit', {
          args: { path: PLAN_PATH },
          accesses: [
            { kind: 'file', operation: 'write', path: PLAN_PATH },
            { kind: 'file', operation: 'readwrite', path: PLAN_PATH },
          ],
        }),
      );

      expect(decision).toEqual({ allow: true });
      expect(permissionRan).toBe(false);
    });

    it('blocks a non-plan file addressed through the same tempDir alias prefix', async () => {
      await enterPlan();
      const otherPath = `/private${TEMP_DIR}/kimi-code/plans/test-agent/other.md`;
      const decision = await run(
        hookContext('Write', {
          args: { path: otherPath },
          accesses: ToolAccesses.writeFile(otherPath),
        }),
      );

      expect(decision?.veto?.isError).toBe(true);
      expect(decision?.veto?.output).toContain('current plan file');
      expect(permissionRan).toBe(false);
    });

    it.each(['Write', 'Edit'] as const)(
      'blocks a %s to a non-plan file with a formatted deny reason',
      async (toolName) => {
        await enterPlan();
        const otherPath = '/workspace/src/main.ts';
        const decision = await run(
          hookContext(toolName, {
            args: { path: otherPath },
            accesses: ToolAccesses.writeFile(otherPath),
          }),
        );

        expect(decision?.veto?.isError).toBe(true);
        expect(decision?.veto?.output).toContain('current plan file');
        expect(decision?.veto?.output).toContain('ExitPlanMode');
        expect(formatDenyMessage).toHaveBeenCalledWith(
          expect.stringContaining(PLAN_PATH),
        );
        expect(permissionRan).toBe(false);
      },
    );

    it('blocks Write and Edit with no file write access while plan mode is active', async () => {
      await enterPlan();

      for (const toolName of ['Write', 'Edit'] as const) {
        const decision = await run(
          hookContext(toolName, { args: {}, accesses: ToolAccesses.none() }),
        );
        expect(decision?.veto?.isError).toBe(true);
      }
      expect(permissionRan).toBe(false);
    });

    it('blocks mixed plan-file and non-plan-file write accesses', async () => {
      await enterPlan();
      const decision = await run(
        hookContext('Edit', {
          args: { path: PLAN_PATH },
          accesses: [
            { kind: 'file', operation: 'readwrite', path: PLAN_PATH },
            { kind: 'file', operation: 'write', path: '/workspace/src/main.ts' },
          ],
        }),
      );

      expect(decision?.veto?.isError).toBe(true);
      expect(decision?.veto?.output).toContain('current plan file');
      expect(permissionRan).toBe(false);
    });

    it('blocks TaskStop while plan mode is active', async () => {
      await enterPlan();
      const decision = await run(hookContext('TaskStop', { args: { task_id: 'bash-abc12345' } }));

      expect(decision?.veto?.isError).toBe(true);
      expect(decision?.veto?.output).toContain('TaskStop');
      expect(decision?.veto?.output).toContain('ExitPlanMode');
      expect(permissionRan).toBe(false);
    });

    it.each(['CronCreate', 'CronDelete'] as const)(
      'blocks %s while plan mode is active',
      async (toolName) => {
        await enterPlan();
        const decision = await run(hookContext(toolName, { args: {} }));

        expect(decision?.veto?.isError).toBe(true);
        expect(decision?.veto?.output).toContain(toolName);
        expect(decision?.veto?.output).toContain('plan mode');
        expect(permissionRan).toBe(false);
      },
    );

    it.each(['Read', 'Grep', 'CronList'] as const)(
      'abstains on %s while plan mode is active',
      async (toolName) => {
        await enterPlan();
        const decision = await run(hookContext(toolName, { args: {} }));

        expect(decision).toBeUndefined();
        expect(permissionRan).toBe(true);
      },
    );

    it.each([
      'printf %s hello > x.txt',
      'echo hello >> x.txt',
      'cat README.md > /tmp/out.txt',
      'echo hello | tee x.txt',
      'touch x.txt',
      'rm -rf /workspace',
      'shutdown -h now',
      'dd if=/dev/zero of=/dev/sda',
      'sed -i "s/a/b/" README.md',
      'git checkout main',
      'git commit -m "wip"',
      'sh -c "cat README.md"',
      'echo $(date)',
    ])('blocks Bash command `%s` while plan mode is active', async (command) => {
      await enterPlan();

      const decision = await run(hookContext('Bash', { args: { command } }));

      expect(decision?.veto?.isError).toBe(true);
      expect(decision?.veto?.output).toContain('Plan mode is active');
      expect(decision?.veto?.output).toContain('ExitPlanMode');
      expect(permissionRan).toBe(false);
    });

    it('blocks Bash writes in auto mode before permission policies run', async () => {
      mode = 'auto';
      await enterPlan();

      const decision = await run(
        hookContext('Bash', { args: { command: 'printf %s hello > x.txt' } }),
      );

      expect(decision?.veto?.isError).toBe(true);
      expect(permissionRan).toBe(false);
    });

    it.each([
      'ls',
      'cat README.md',
      'rg "plan" src/',
      'git status',
      'git diff --stat',
      'git log -n 5 --oneline',
      'find . -name "*.ts"',
      'echo hello',
      'echo hello > /dev/null',
      'cat < README.md',
    ])('lets read-only Bash command `%s` through while plan mode is active', async (command) => {
      await enterPlan();

      const decision = await run(hookContext('Bash', { args: { command } }));

      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('blocks Bash when the command argument is missing or not a string', async () => {
      await enterPlan();

      for (const args of [{}, { command: 42 }]) {
        permissionRan = false;
        const decision = await run(hookContext('Bash', { args }));
        expect(decision?.veto?.isError).toBe(true);
        expect(permissionRan).toBe(false);
      }
    });

    it('lets user shell-mode Bash commands bypass the plan guard', async () => {
      await enterPlan();

      const decision = await run(
        hookContext('Bash', {
          args: { command: 'printf %s hello > x.txt' },
          origin: 'shellCommand',
        }),
      );

      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('blocks side-effecting MCP tools and lets readOnlyHint tools through while plan mode is active', async () => {
      mode = 'auto';
      await enterPlan();
      const registry = ix.get(IAgentToolRegistryService);
      const mcpTool = (name: string, annotations?: { readOnlyHint?: boolean }) => ({
        name,
        description: name,
        parameters: { type: 'object', properties: {} },
        ...(annotations === undefined ? {} : { annotations }),
        resolveExecution: () => ({
          approvalRule: name,
          execute: async () => ({ output: 'ok' }),
        }),
      });
      disposables.add(registry.register(mcpTool('mcp__fs__write_file')));
      disposables.add(registry.register(mcpTool('mcp__fs__delete_file', { readOnlyHint: false })));
      disposables.add(registry.register(mcpTool('mcp__fs__read_file', { readOnlyHint: true })));

      for (const name of ['mcp__fs__write_file', 'mcp__fs__delete_file', 'mcp__unknown__tool']) {
        permissionRan = false;
        const decision = await run(hookContext(name, { args: { path: '/workspace/x.txt' } }));
        expect(decision?.veto?.isError).toBe(true);
        expect(decision?.veto?.output).toContain('Plan mode is active');
        expect(decision?.veto?.output).toContain('ExitPlanMode');
        expect(permissionRan).toBe(false);
      }

      permissionRan = false;
      const readDecision = await run(
        hookContext('mcp__fs__read_file', { args: { path: '/workspace/x.txt' } }),
      );
      expect(readDecision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('does not block Bash writes or side-effecting MCP tools outside plan mode', async () => {
      mode = 'auto';
      plan();
      const registry = ix.get(IAgentToolRegistryService);
      disposables.add(registry.register({
        name: 'mcp__fs__write_file',
        description: 'write',
        parameters: { type: 'object', properties: {} },
        resolveExecution: () => ({
          approvalRule: 'mcp__fs__write_file',
          execute: async () => ({ output: 'ok' }),
        }),
      }));

      expect(await run(hookContext('Bash', { args: { command: 'printf %s hello > x.txt' } }))).toBeUndefined();
      expect(await run(hookContext('mcp__fs__write_file', { args: {} }))).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('abstains on everything once plan mode has exited', async () => {
      plan();
      const decision = await run(
        hookContext('Write', {
          args: { path: '/workspace/src/main.ts' },
          accesses: ToolAccesses.writeFile('/workspace/src/main.ts'),
        }),
      );

      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });
  });

  it('keeps plan files local and isolated by session', async () => {
    buildServices(unavailableEnvironment(), `${TEMP_DIR}/session-a`);
    const first = ix;
    buildServices(unavailableEnvironment(), `${TEMP_DIR}/session-b`);
    const second = ix;
    const firstPlan = first.get(IAgentPlanService);
    const secondPlan = second.get(IAgentPlanService);
    await Promise.all([firstPlan.enter(PLAN_ID), secondPlan.enter(PLAN_ID)]);

    expect((await firstPlan.status())!.path).toBe(`${TEMP_DIR}/session-a/agents/${MAIN_AGENT_ID}/plans/${PLAN_ID}.md`);
    expect((await secondPlan.status())!.path).toBe(`${TEMP_DIR}/session-b/agents/${MAIN_AGENT_ID}/plans/${PLAN_ID}.md`);
  });

  it('limits saved-plan Read routing to direct plan files owned by this agent', async () => {
    const svc = await enterPlan();
    svc.exit();
    expect((await svc.resolveFile(PLAN_PATH, 'read'))?.path).toBe(PLAN_PATH);
    expect(await svc.resolveFile(PLAN_PATH, 'write')).toBeUndefined();
    for (const path of [
      `${TEMP_DIR}/agents/another-agent/plans/plan-1.md`,
      `${TEMP_DIR}/agents/${MAIN_AGENT_ID}/plans/nested/plan-1.md`,
      `${TEMP_DIR}/agents/${MAIN_AGENT_ID}/plans/plan-1.txt`,
      `${TEMP_DIR}/another-session/agents/${MAIN_AGENT_ID}/plans/plan-1.md`,
    ]) expect(await svc.resolveFile(path, 'read')).toBeUndefined();
  });

  describe('exit plan mode review', () => {
    it('asks through toolApproval under the legacy origin and tracks plan_submitted', async () => {
      await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(requests).toHaveLength(1);
      expect(requests[0]?.origin).toBe('exit-plan-mode-review-ask');
      expect(requests[0]?.ask.kind).toBe('ask');
      expect(requests[0]?.ask.reason).toEqual({ has_options: false });
      expect(records).toContainEqual({
        event: 'plan_submitted',
        properties: { has_options: false, mode: 'plan' },
      });
      expect(decision?.allow).toBe(true);
    });

    it('approves with the chosen option and tracks the chosen option', async () => {
      const svc = await enterPlan();
      approvalResponse = { decision: 'approved', selectedLabel: 'Approach B' };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay({ options }) }),
      );

      expect(decision).toEqual({
        allow: true,
        executionMetadata: { planReview: { selectedLabel: 'Approach B' } },
      });
      expect(records).toContainEqual({
        event: 'plan_submitted',
        properties: { has_options: true, mode: 'plan' },
      });
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'approved', chosen_option: 'Approach B', mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('approves without a selected label', async () => {
      const svc = await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(decision).toEqual({
        allow: true,
        executionMetadata: { planReview: {} },
      });
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'approved', mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('exits plan mode with a stopping error result when the user chooses Reject and Exit', async () => {
      const svc = await enterPlan();
      approvalResponse = { decision: 'rejected', selectedLabel: 'Reject and Exit' };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(decision?.veto).toMatchObject({
        isError: true,
        output: 'Plan rejected by user. Plan mode deactivated.',
      });
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'rejected_and_exited', mode: 'plan' },
      });
      expect(await svc.status()).toBeNull();
    });

    it('keeps plan mode active with the feedback result when the user requests revisions', async () => {
      const svc = await enterPlan();
      approvalResponse = {
        decision: 'rejected',
        selectedLabel: 'Revise',
        feedback: 'Add verification.',
      };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(decision?.veto?.isError).toBeFalsy();
      expect(decision?.veto?.output).toContain('Add verification.');
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'revise', has_feedback: true, mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('keeps plan mode active with a stopping error result when the user rejects the plan', async () => {
      const svc = await enterPlan();
      approvalResponse = { decision: 'rejected' };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(decision?.veto).toMatchObject({
        isError: true,
        output: 'Plan rejected by user. Plan mode remains active.',
      });
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'rejected', mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('keeps plan mode active with a dismissed result when the approval is cancelled', async () => {
      const svc = await enterPlan();
      approvalResponse = { decision: 'cancelled' };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(decision?.veto?.isError).toBeFalsy();
      expect(decision?.veto?.output).toBe('Plan approval dismissed. Plan mode remains active.');
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'dismissed', mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('reviews the plan in auto mode as well', async () => {
      mode = 'auto';
      const svc = await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(requests).toHaveLength(1);
      expect(decision).toEqual({
        allow: true,
        executionMetadata: { planReview: {} },
      });
      expect(records).toContainEqual({
        event: 'plan_submitted',
        properties: { has_options: false, mode: 'plan' },
      });
      expect(records).toContainEqual({
        event: 'plan_resolved',
        properties: { outcome: 'approved', mode: 'plan' },
      });
      expect(await svc.status()).not.toBeNull();
    });

    it('keeps plan mode active in auto mode until the user decides', async () => {
      mode = 'auto';
      const svc = await enterPlan();
      approvalResponse = { decision: 'cancelled' };
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(requests).toHaveLength(1);
      expect(decision?.veto?.output).toBe('Plan approval dismissed. Plan mode remains active.');
      expect(await svc.status()).not.toBeNull();
    });

    it('keeps plan mode active and says why when nobody can review the plan', async () => {
      nonInteractive = true;
      mode = 'auto';
      const svc = await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(requests).toHaveLength(1);
      expect(decision?.veto).toEqual({
        isError: true,
        output:
          'Nobody can review this plan in a non-interactive run, so plan mode stays active for the rest of this run and you cannot edit files other than the plan file.',
      });
      expect(await svc.status()).not.toBeNull();
      expect(records.some((record) => record.event === 'plan_resolved')).toBe(false);
    });

    it('skips the review when no plan is active', async () => {
      plan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay() }),
      );

      expect(requests).toHaveLength(0);
      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('skips the review when the plan is empty', async () => {
      await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', { display: planReviewDisplay({ plan: '   ' }) }),
      );

      expect(requests).toHaveLength(0);
      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('skips the review for a non-plan_review display', async () => {
      await enterPlan();
      const decision = await run(
        hookContext('ExitPlanMode', {
          display: { kind: 'generic', summary: 'Presenting plan', detail: {} },
        }),
      );

      expect(requests).toHaveLength(0);
      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });

    it('skips the review when the display is missing', async () => {
      await enterPlan();
      const decision = await run(hookContext('ExitPlanMode'));

      expect(requests).toHaveLength(0);
      expect(decision).toBeUndefined();
      expect(permissionRan).toBe(true);
    });
  });
});
