import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { type Turn } from '#/agent/loop/loop';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IAgentToolDedupeService, type ToolDedupeResult } from '#/agent/toolDedupe/toolDedupe';
import {
  AgentToolDedupeService,
  REPEAT_BREAKER_ENV,
  __testing as toolDedupeTesting,
} from '#/agent/toolDedupe/toolDedupeService';
import {
  INITIAL_ABAB_STATE,
  evaluateAbabOscillation,
  stepBatchSignature,
} from '#/agent/toolDedupe/runawayPattern';
import {
  IAgentToolExecutorService,
  type ToolExecutionResult,
} from '#/agent/toolExecutor/toolExecutor';
import { AgentToolExecutorService } from '#/agent/toolExecutor/toolExecutorService';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { stubTaskOutputService } from '../toolExecutor/stubs';
import {
  type ToolDidExecuteContext,
  type ResolvedToolExecutionHookContext,
  type BeforeExecuteDecision,
} from '#/agent/toolExecutor/toolHooks';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import {
  type ExecutableTool,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
  type ToolResult,
} from '#/tool/toolContract';
import { type ToolCall } from '#human/llm/message';
import { emptyUsage } from '#human/llm/usage';

import { registerLogServices } from '../../_base/log/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  createTestAgent,
  execEnvServices,
  permissionRulesServices,
  telemetryServices,
} from '../../harness';
import { createFakeProcessRunner } from '../../tools/fixtures/fake-exec';
import { registerTestAgentWireServices } from '../../wire/stubs';
import { stubAgentContext } from '../agentContext/stubs';
import { stubLoopWithHooks, type StubLoop } from '../loop/stubs';
import { stubToolExecutorEvents } from '../toolExecutor/stubs';
import { registerToolResultTruncationServices } from '../toolResultTruncation/stubs';

const { REMINDER_TEXT_1, REMINDER_TEXT_3, makeReminderText2, ABAB_REMINDER_TEXT_1, makeAbabReminderText2 } =
  toolDedupeTesting;
const ZERO_USAGE = emptyUsage();

let disposables: DisposableStore;
let telemetryEvents: TelemetryRecord[];

const noopEventBus: IEventBus = {
  _serviceBrand: undefined,
  publish: () => {},
  subscribe: () => ({ dispose: () => {} }),
};

beforeEach(() => {
  disposables = new DisposableStore();
  telemetryEvents = [];
});

afterEach(() => disposables.dispose());

interface Harness {
  readonly ix: TestInstantiationService;
  readonly loop: StubLoop;
  readonly executor: IAgentToolExecutorService;
  readonly registry: IAgentToolRegistryService;
  readonly fireBefore: (
    ctx: ResolvedToolExecutionHookContext,
  ) => Promise<BeforeExecuteDecision | undefined>;
}

function createHarness(
  telemetry: ITelemetryService = recordingTelemetry(telemetryEvents),
  options: {
    readonly executorEvents?: boolean;
    readonly env?: Record<string, string>;
    readonly repeatBreaker?: boolean;
  } = {},
): Harness {
  const loop = stubLoopWithHooks();
  const events = options.executorEvents === true ? stubToolExecutorEvents() : undefined;
  const env: Record<string, string> = { ...options.env };
  if (options.repeatBreaker !== false && env[REPEAT_BREAKER_ENV] === undefined) {
    env[REPEAT_BREAKER_ENV] = '1';
  }
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      registerTestAgentWireServices(reg, 'wire/tool-dedupe');
      reg.defineInstance(ITelemetryService, telemetry);
      reg.defineInstance(IEventBus, noopEventBus);
      const homedir = '/tmp/tool-dedupe-homedir';
      reg.defineInstance(ISessionContext, {
        _serviceBrand: undefined,
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        sessionDir: homedir,
        metaScope: 'sessions/workspace-1/session-1',
        cwd: homedir,
        scope: (sub?: string): string =>
          sub ? `sessions/workspace-1/session-1/${sub}` : 'sessions/workspace-1/session-1',
      } satisfies ISessionContext);
      reg.defineInstance(IAgentScopeContext, {
        _serviceBrand: undefined,
        agentId: 'main',
        agentContext: stubAgentContext('main', 0),
        scope: (sub?: string): string => (sub ? `agents/main/${sub}` : 'agents/main'),
      } satisfies IAgentScopeContext);
      reg.defineInstance(IBootstrapService, stubBootstrap(homedir, env));
      reg.defineInstance(IAgentLoopService, loop);
      reg.defineInstance(IAgentStateService, new AgentStateService());
      reg.define(IAgentToolRegistryService, AgentToolRegistryService);
      if (events === undefined) {
        reg.define(IAgentToolExecutorService, AgentToolExecutorService);
      reg.defineInstance(IAgentTaskOutputService, stubTaskOutputService());
      } else {
        reg.defineInstance(IAgentToolExecutorService, events.executor);
      }
      registerToolResultTruncationServices(reg);
      reg.define(IAgentToolDedupeService, AgentToolDedupeService);
      registerLogServices(reg);
    },
    strict: true,
  });
  ix.get(IAgentToolDedupeService);
  const executor = ix.get(IAgentToolExecutorService);
  const registry = ix.get(IAgentToolRegistryService);
  return {
    ix,
    loop,
    executor,
    registry,
    fireBefore: (ctx) => {
      if (events === undefined) {
        throw new Error('createHarness was not built with executorEvents');
      }
      return events.fireBeforeExecute(ctx);
    },
  };
}

function okResult(text: string): ToolDedupeResult {
  return { output: text };
}

function errResult(text: string): ToolDedupeResult {
  return { output: text, isError: true };
}

function toolCall(id: string, name: string, args: unknown): ToolCall {
  return {
    type: 'function',
    id,
    name,
    arguments: JSON.stringify(args),
  };
}

class EchoTool implements ExecutableTool<Record<string, unknown>> {
  readonly description = 'Echo input text.';
  readonly parameters = { type: 'object', additionalProperties: true };
  readonly calls: Array<ExecutableToolContext & { readonly args: Record<string, unknown> }> = [];

  constructor(
    readonly name = 'Echo',
    private readonly resultFor: (args: Record<string, unknown>) => ExecutableToolResult = (
      args,
    ) => ({
      output: typeof args['text'] === 'string' ? args['text'] : '',
    }),
  ) {}

  resolveExecution(args: Record<string, unknown>): ToolExecution {
    return {
      approvalRule: this.name,
      execute: async (ctx) => {
        this.calls.push({ ...ctx, args });
        return this.resultFor(args);
      },
    };
  }
}

function beforeStep(
  h: Harness,
  turnId: number,
  step: number,
  signal = new AbortController().signal,
): Promise<void> {
  return h.loop.hooks.onWillBeginStep.run({ turnId, step, firstStepOfTurn: step === 1, signal });
}

function afterStep(
  h: Harness,
  turnId: number,
  step: number,
  signal = new AbortController().signal,
): Promise<void> {
  return h.loop.hooks.onDidFinishStep.run({
    turnId,
    step,
    firstStepOfTurn: step === 1,
    signal,
    usage: ZERO_USAGE,
    finishReason: 'completed',
    stopTurn: false,
  });
}

async function executeAll(
  h: Harness,
  calls: ToolCall[],
  turnId: number,
  signal = new AbortController().signal,
  traceId?: string,
): Promise<ToolExecutionResult[]> {
  const results: ToolExecutionResult[] = [];
  for await (const item of h.executor.execute(calls, { turnId, signal, trace: { requestId: traceId } })) {
    results.push(item);
  }
  return results;
}

async function runStep(
  h: Harness,
  turnId: number,
  step: number,
  calls: ToolCall[],
  signal?: AbortSignal,
): Promise<ToolExecutionResult[]> {
  const sig = signal ?? new AbortController().signal;
  await beforeStep(h, turnId, step, sig);
  const results = await executeAll(h, calls, turnId, sig);
  await afterStep(h, turnId, step, sig);
  return results;
}

function dummyExecution(): ResolvedToolExecutionHookContext['execution'] {
  return { approvalRule: 'x', execute: async () => ({ output: '' }) };
}

function willCtx(
  id: string,
  name: string,
  args: unknown,
  turnId = 1,
  signal = new AbortController().signal,
): ResolvedToolExecutionHookContext {
  const tc = toolCall(id, name, args);
  return {
    turnId,
    signal,
    toolCall: tc,
    toolCalls: [tc],
    args,
    execution: dummyExecution(),
  };
}

function didCtx(
  id: string,
  name: string,
  args: unknown,
  result: ExecutableToolResult,
  turnId = 1,
  signal = new AbortController().signal,
): ToolDidExecuteContext {
  const tc = toolCall(id, name, args);
  return {
    turnId,
    signal,
    toolCall: tc,
    toolCalls: [tc],
    args,
    outcome: 'executed',
    result,
  };
}

describe('AgentToolDedupeService', () => {
  describe('same-step dedupe', () => {
    it('returns a placeholder synchronously and resolves to the real result on finalize', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      await beforeStep(h, 1, 1);

      const b1 = await h.fireBefore(willCtx('c1', 'Read', { path: '/a' }));
      expect(b1).toBeUndefined();

      const b2 = await h.fireBefore(willCtx('c2', 'Read', { path: '/a' }));
      expect(b2?.veto).toEqual({ output: '' });

      const d1 = didCtx('c1', 'Read', { path: '/a' }, okResult('FILE_A'));
      await h.executor.hooks.onDidExecuteTool.run(d1);
      expect(d1.result).toEqual(okResult('FILE_A'));

      const d2 = didCtx('c2', 'Read', { path: '/a' }, b2!.veto!);
      await h.executor.hooks.onDidExecuteTool.run(d2);
      expect(d2.result).toEqual(okResult('FILE_A'));
    });

    it('propagates error results to same-step dups', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      await beforeStep(h, 1, 1);

      await h.fireBefore(willCtx('c1', 'Bash', { cmd: 'x' }));
      const b2 = await h.fireBefore(willCtx('c2', 'Bash', { cmd: 'x' }));
      expect(b2?.veto).toEqual({ output: '' });

      const d1 = didCtx('c1', 'Bash', { cmd: 'x' }, errResult('boom'));
      await h.executor.hooks.onDidExecuteTool.run(d1);
      const d2 = didCtx('c2', 'Bash', { cmd: 'x' }, b2!.veto!);
      await h.executor.hooks.onDidExecuteTool.run(d2);
      expect(d2.result).toEqual(errResult('boom'));
    });

    it('finalizes original before dup (provider order)', async () => {
      const h = createHarness();
      const tool = new EchoTool('Echo');
      h.registry.register(tool);

      const results = await runStep(h, 1, 1, [
        toolCall('c1', 'Echo', { text: 'A' }),
        toolCall('c2', 'Echo', { text: 'A' }),
      ]);

      expect(tool.calls).toHaveLength(1);
      expect(results.map((result) => result.result.output)).toEqual(['A', 'A']);
    });

    it('wires through ToolExecutor hooks and replaces same-step placeholders', async () => {
      const h = createHarness();
      const tool = new EchoTool();
      h.registry.register(tool);

      await beforeStep(h, 3, 1);
      const results: ToolResult[] = [];
      for await (const item of h.executor.execute(
        [
          toolCall('call_1', 'Echo', { text: 'same' }),
          toolCall('call_2', 'Echo', { text: 'same' }),
        ],
        { turnId: 3, signal: new AbortController().signal },
      )) {
        results.push(item.result);
      }

      expect(tool.calls).toHaveLength(1);
      expect(results.map((result) => result.output)).toEqual(['same', 'same']);
      expect(telemetryEvents).toContainEqual({
        event: 'tool_call_dedup_detected',
        properties: expect.objectContaining({
          turn_id: 3,
          step_no: 1,
          tool_call_id: 'call_2',
          tool_name: 'Echo',
          dup_type: 'same_step',
        }),
      });
    });
  });

  describe('cross-step streak', () => {
    function registerRead(h: Harness): EchoTool {
      const tool = new EchoTool('Read');
      h.registry.register(tool);
      return tool;
    }

    async function runStreak(h: Harness, count: number): Promise<ToolResult> {
      let last: ToolResult | undefined;
      for (let i = 0; i < count; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      return last!;
    }

    it('does not inject reminder below 3 consecutive', async () => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, 2);
      expect(typeof last.output).toBe('string');
      expect(last.output as string).not.toContain('<system-reminder>');
    });

    it('injects reminder1 at exactly 3 consecutive', async () => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, 3);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain('what new information you expect');
      expect(last.output as string).not.toContain('Choose exactly one');
    });

    it('keeps injecting reminder1 at 4 consecutive', async () => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, 4);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain('what new information you expect');
    });

    it('injects reminder2 at exactly 5 consecutive', async () => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, 5);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain('issued 5 times in a row');
      expect(last.output as string).toContain('Choose exactly one of the following');
      expect(last.output as string).toContain('Falsification check');
    });

    it.each([6, 7])('keeps injecting reminder2 at %i consecutive', async (streak) => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, streak);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain(`issued ${String(streak)} times in a row`);
      expect(last.output as string).toContain('Choose exactly one of the following');
    });

    it('injects the dead-end reminder at exactly 8 consecutive', async () => {
      const h = createHarness();
      registerRead(h);
      const last = await runStreak(h, 8);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain('without any further tool calls');
    });

    it('resets streak when a different call is interleaved', async () => {
      const h = createHarness();
      registerRead(h);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`a${String(i)}`, 'Read', { p: 1 })]);
      }
      await runStep(h, 1, 3, [toolCall('b1', 'Read', { p: 2 })]);
      const [last] = await runStep(h, 1, 4, [toolCall('c1', 'Read', { p: 1 })]);
      expect(last!.result.output as string).not.toContain('<system-reminder>');
    });

    it('same-step dups inherit reminder1 when streak triggers on original', async () => {
      const h = createHarness();
      const tool = registerRead(h);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'Read', { p: 1 })]);
      }
      const callsBefore = tool.calls.length;
      const results = await runStep(h, 1, 3, [
        toolCall('orig', 'Read', { p: 1 }),
        toolCall('dup', 'Read', { p: 1 }),
      ]);

      expect(tool.calls.length).toBe(callsBefore + 1);
      const byId = new Map(results.map((result) => [result.toolCallId, result.result]));
      expect(byId.get('orig')!.output as string).toContain('<system-reminder>');
      expect(byId.get('orig')!.output as string).toContain('what new information you expect');
      expect(byId.get('dup')!.output as string).toContain('<system-reminder>');
      expect(byId.get('dup')!.output as string).toContain('what new information you expect');
    });

    it('same-step spam alone does not trigger reminder', async () => {
      const h = createHarness();
      registerRead(h);
      const calls = Array.from({ length: 8 }, (_, i) =>
        toolCall(i === 0 ? 'orig' : `dup${String(i)}`, 'Read', { p: 1 }),
      );
      const results = await runStep(h, 1, 1, calls);
      const original = results.find((result) => result.toolCallId === 'orig')!.result;
      expect(original.output as string).not.toContain('<system-reminder>');
    });
  });

  describe('reminder injection into ContentPart[] outputs', () => {
    it('appends reminder1 to a trailing text part at streak 3', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({ output: [{ type: 'text', text: 'hello' }] }));
      h.registry.register(tool);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', {})]);
      }
      const [final] = await runStep(h, 1, 3, [toolCall('final', 'X', {})]);
      expect(final!.result.output).toBe('hello' + REMINDER_TEXT_1);
    });

    it('appends reminder2 to a trailing text part at streak 5', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({ output: [{ type: 'text', text: 'hello' }] }));
      h.registry.register(tool);
      for (let i = 0; i < 4; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', { a: 1 })]);
      }
      const [final] = await runStep(h, 1, 5, [toolCall('final', 'X', { a: 1 })]);
      expect(final!.result.output).toBe('hello' + makeReminderText2(5));
    });

    it('pushes a new text part when trailing part is non-text', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({
        output: [{ type: 'image_url', imageUrl: { url: 'data:foo' } }],
      }));
      h.registry.register(tool);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', {})]);
      }
      const [final] = await runStep(h, 1, 3, [toolCall('final', 'X', {})]);
      const arr = final!.result.output as Array<{ type: string; text?: string }>;
      expect(arr.some((part) => part.type === 'image_url')).toBe(true);
      expect(arr.at(-1)).toEqual({ type: 'text', text: REMINDER_TEXT_1 });
    });

    it('preserves isError flag when injecting reminder', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({ output: 'boom', isError: true }));
      h.registry.register(tool);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', {})]);
      }
      const [final] = await runStep(h, 1, 3, [toolCall('final', 'X', {})]);
      expect(final!.result.isError).toBe(true);
      expect(final!.result.output as string).toContain('<system-reminder>');
    });

    it('mirrors the reminder into spill.suffix for results carrying a spill', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({
        output: 'truncated view',
        truncated: true,
        spill: { outputPath: '/tmp/log' },
      }));
      h.registry.register(tool);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', {})]);
      }
      const [final] = await runStep(h, 1, 3, [toolCall('final', 'X', {})]);
      expect(final!.result.spill?.suffix).toBe(REMINDER_TEXT_1);
    });

    it('appends the reminder after an existing spill suffix', async () => {
      const h = createHarness();
      const tool = new EchoTool('X', () => ({
        output: 'truncated view',
        truncated: true,
        spill: { outputPath: '/tmp/log', suffix: 'Command failed with exit code: 1.' },
      }));
      h.registry.register(tool);
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`p${String(i)}`, 'X', {})]);
      }
      const [final] = await runStep(h, 1, 3, [toolCall('final', 'X', {})]);
      expect(final!.result.spill?.suffix).toBe(
        'Command failed with exit code: 1.' + REMINDER_TEXT_1,
      );
    });
  });

  describe('key canonicalization', () => {
    it('treats argument objects with different key order as the same call', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      await beforeStep(h, 1, 1);

      const b1 = await h.fireBefore(willCtx('c1', 'Read', { a: 1, b: 2 }));
      expect(b1).toBeUndefined();

      const b2 = await h.fireBefore(willCtx('c2', 'Read', { b: 2, a: 1 }));
      expect(b2?.veto).toEqual({ output: '' });

      const d1 = didCtx('c1', 'Read', { a: 1, b: 2 }, okResult('SAME'));
      await h.executor.hooks.onDidExecuteTool.run(d1);
      const d2 = didCtx('c2', 'Read', { b: 2, a: 1 }, b2!.veto!);
      await h.executor.hooks.onDidExecuteTool.run(d2);
      expect(d2.result).toEqual(okResult('SAME'));
    });
  });

  describe('arg rewrite between checkSameStep and finalize', () => {
    it('resolves the dup deferred even when the original call args are rewritten before finalize', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      await beforeStep(h, 1, 1);

      const b1 = await h.fireBefore(willCtx('c1', 'Read', { path: '/a' }));
      expect(b1).toBeUndefined();
      const b2 = await h.fireBefore(willCtx('c2', 'Read', { path: '/a' }));
      expect(b2?.veto).toEqual({ output: '' });

      const d1 = didCtx('c1', 'Read', { path: '/REWRITTEN' }, okResult('A'));
      await h.executor.hooks.onDidExecuteTool.run(d1);

      const d2 = didCtx('c2', 'Read', { path: '/a' }, b2!.veto!);
      await Promise.race([
        h.executor.hooks.onDidExecuteTool.run(d2),
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error('dup finalize hung — deferred was never resolved'));
          }, 500);
        }),
      ]);
      expect(d1.result).toEqual(okResult('A'));
      expect(d2.result).toEqual(okResult('A'));
    });
  });

  describe('beginStep cleanup', () => {
    it('resolves leaked deferreds from a prior aborted step with an error result', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      await beforeStep(h, 1, 1);
      const b1 = await h.fireBefore(willCtx('leaked', 'Read', { p: 1 }));
      expect(b1).toBeUndefined();
      const b2 = await h.fireBefore(willCtx('dup', 'Read', { p: 1 }));
      const placeholder = b2!.veto!;
      expect(placeholder).toEqual({ output: '' });

      await beforeStep(h, 1, 2);
      const d2 = didCtx('dup', 'Read', { p: 1 }, placeholder);
      await h.executor.hooks.onDidExecuteTool.run(d2);
      expect(d2.result).toEqual(placeholder);
    });
  });

  describe('dead-end stop reminder (streak >= 8)', () => {
    function stopTurnOf(result: ToolResult): boolean | undefined {
      return result.stopTurn;
    }

    async function runStreak(h: Harness, count: number): Promise<ToolResult> {
      let last: ToolResult | undefined;
      for (let i = 0; i < count; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      return last!;
    }

    it('injects the dead-end reminder at exactly 8 consecutive without force-stopping', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const last = await runStreak(h, 8);
      expect(last.output as string).toContain('<system-reminder>');
      expect(last.output as string).toContain('Write your final response now');
      expect(last.output as string).toContain('without any further tool calls');
      expect(last.isError).toBeUndefined();
      expect(stopTurnOf(last)).toBeFalsy();
    });

    it.each([8, 9, 10, 11])(
      'keeps injecting the dead-end reminder without stopping the turn at streak %i',
      async (streak) => {
        const h = createHarness();
        h.registry.register(new EchoTool('Read'));
        const last = await runStreak(h, streak);
        expect(last.output as string).toContain('Write your final response now');
        expect(last.isError).toBeUndefined();
        expect(stopTurnOf(last)).toBeFalsy();
      },
    );

    it('force-stops the turn at exactly 12 consecutive without marking the tool failed', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const last = await runStreak(h, 12);
      expect(last.output as string).toContain('Write your final response now');
      expect(last.isError).toBeUndefined();
      expect(stopTurnOf(last)).toBe(true);
    });

    it('continues force-stopping past 12 consecutive', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const last = await runStreak(h, 14);
      expect(last.isError).toBeUndefined();
      expect(stopTurnOf(last)).toBe(true);
    });

    it('preserves the dead-end reminder text exactly', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const last = await runStreak(h, 8);
      expect(last.output as string).toContain(REMINDER_TEXT_3.trim());
    });

    it('keeps an error result error when force-stopping', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read', () => ({ output: 'boom', isError: true })));
      let last: ToolResult | undefined;
      for (let i = 0; i < 12; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      expect(last!.isError).toBe(true);
      expect(stopTurnOf(last!)).toBe(true);
      expect(last!.output as string).toContain('Write your final response now');
    });
  });

  describe('repeat breaker env switch', () => {
    function disabledHarness(): Harness {
      return createHarness(recordingTelemetry(telemetryEvents), {
        env: { [REPEAT_BREAKER_ENV]: '0' },
      });
    }

    function unsetHarness(): Harness {
      return createHarness(recordingTelemetry(telemetryEvents), { repeatBreaker: false });
    }

    it('stays off by default when KIMI_CODE_REPEAT_BREAKER is unset', async () => {
      const h = unsetHarness();
      h.registry.register(new EchoTool('Read'));
      let last: ToolResult | undefined;
      for (let i = 0; i < 14; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      expect(last!.output as string).not.toContain('<system-reminder>');
      expect(last!.stopTurn).toBeFalsy();
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
    });

    it('injects no reminders and never force-stops when KIMI_CODE_REPEAT_BREAKER is 0', async () => {
      const h = disabledHarness();
      h.registry.register(new EchoTool('Read'));
      let last: ToolResult | undefined;
      for (let i = 0; i < 14; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      expect(last!.output as string).not.toContain('<system-reminder>');
      expect(last!.stopTurn).toBeFalsy();
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
    });

    it('keeps same-step dedupe active when KIMI_CODE_REPEAT_BREAKER is 0', async () => {
      const h = disabledHarness();
      const tool = new EchoTool('Read');
      h.registry.register(tool);
      const results = await runStep(h, 1, 1, [
        toolCall('orig', 'Read', { p: 1 }),
        toolCall('dup', 'Read', { p: 1 }),
      ]);
      expect(tool.calls).toHaveLength(1);
      const byId = new Map(results.map((result) => [result.toolCallId, result.result]));
      expect(byId.get('dup')!.output).toBe(byId.get('orig')!.output);
    });
  });

  describe('repeat breaker handoff step', () => {
    const { REPEAT_BREAKER_STOP_REASON, HANDOFF_VETO_TEXT } = toolDedupeTesting;

    async function runStreak(h: Harness, count: number): Promise<ToolResult> {
      let last: ToolResult | undefined;
      for (let i = 0; i < count; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
        last = result!.result;
      }
      return last!;
    }

    function drainHandoff(h: Harness): string | undefined {
      return h.loop.drainNextBatch({ append: () => {} })?.driver.kind;
    }

    it('tags the force-stop result with the repeat_breaker stop reason', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const last = await runStreak(h, 12);
      expect(last.stopTurn).toBe(true);
      expect(last.stopTurnReason).toBe(REPEAT_BREAKER_STOP_REASON);
    });

    it('enqueues a single handoff step after the force stop', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStreak(h, 11);
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
      await runStep(h, 1, 12, [toolCall('c11', 'Read', { p: 1 })]);
      expect(drainHandoff(h)).toBe('handoff');
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
    });

    it('vetoes tool calls during the handoff step and ends the turn with the same reason', async () => {
      const h = createHarness();
      const tool = new EchoTool('Read');
      h.registry.register(tool);
      await runStreak(h, 12);
      expect(drainHandoff(h)).toBe('handoff');

      const [vetoed] = await runStep(h, 1, 13, [toolCall('c12', 'Read', { p: 2 })]);
      expect(vetoed!.result).toMatchObject({
        isError: true,
        stopTurn: true,
        stopTurnReason: REPEAT_BREAKER_STOP_REASON,
      });
      expect(vetoed!.result.output as string).toContain(HANDOFF_VETO_TEXT);
      expect(tool.calls).toHaveLength(12);
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
      expect(
        telemetryEvents.find((e) => e.event === 'tool_call_repeat_handoff')?.properties,
      ).toMatchObject({ turn_id: 1, outcome: 'vetoed' });
      expect(
        telemetryEvents.filter(
          (e) => e.event === 'tool_call_repeat' && e.properties?.['repeat_count'] === 13,
        ),
      ).toHaveLength(0);
    });

    it('records a text handoff when the model answers without tool calls', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStreak(h, 12);
      expect(drainHandoff(h)).toBe('handoff');
      await runStep(h, 1, 13, []);
      expect(h.loop.queue.hasPendingRequests()).toBe(false);
      expect(
        telemetryEvents.find((e) => e.event === 'tool_call_repeat_handoff')?.properties,
      ).toMatchObject({ turn_id: 1, outcome: 'text' });
    });

    it('allows a fresh handoff in the next turn', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStreak(h, 12);
      expect(drainHandoff(h)).toBe('handoff');
      await runStep(h, 1, 13, []);
      for (let i = 0; i < 12; i += 1) {
        await runStep(h, 2, i + 1, [toolCall(`t2-${String(i)}`, 'Read', { p: 1 })]);
      }
      expect(drainHandoff(h)).toBe('handoff');
    });
  });

  describe('repeat telemetry', () => {
    it('emits same-step duplicate detection telemetry', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      const signal = new AbortController().signal;
      await beforeStep(h, 7, 1, signal);
      await executeAll(
        h,
        [toolCall('c1', 'Read', { path: '/a' }), toolCall('c2', 'Read', { path: '/a' })],
        7,
        signal,
      );

      expect(telemetryEvents).toContainEqual({
        event: 'tool_call_dedup_detected',
        properties: {
          turn_id: 7,
          step_no: 1,
          tool_call_id: 'c2',
          tool_name: 'Read',
          dup_type: 'same_step',
          args_hash: expect.any(String),
        },
      });
      expect(telemetryEvents).toContainEqual({
        event: 'tool_call',
        properties: expect.objectContaining({ tool_call_id: 'c1', dup_type: 'normal' }),
      });
      expect(telemetryEvents).toContainEqual({
        event: 'tool_call',
        properties: expect.objectContaining({ tool_call_id: 'c2', dup_type: 'same_step' }),
      });
    });

    it('emits cross-step duplicate detection telemetry', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStep(h, 7, 1, [toolCall('c1', 'Read', { path: '/a' })]);
      telemetryEvents.length = 0;

      const signal = new AbortController().signal;
      await beforeStep(h, 7, 2, signal);
      await executeAll(h, [toolCall('c2', 'Read', { path: '/a' })], 7, signal);

      expect(telemetryEvents).toContainEqual({
        event: 'tool_call_dedup_detected',
        properties: {
          turn_id: 7,
          step_no: 2,
          tool_call_id: 'c2',
          tool_name: 'Read',
          dup_type: 'cross_step',
          args_hash: expect.any(String),
        },
      });
      expect(telemetryEvents).toContainEqual({
        event: 'tool_call',
        properties: expect.objectContaining({ tool_call_id: 'c2', dup_type: 'cross_step' }),
      });
    });

    it('counts interleaved tool calls across a turn without injecting a reminder', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('A'));
      h.registry.register(new EchoTool('B'));
      h.registry.register(new EchoTool('C'));

      await runStep(h, 7, 1, [toolCall('a1', 'A', {})]);
      await runStep(h, 7, 2, [toolCall('b1', 'B', {})]);
      await runStep(h, 7, 3, [toolCall('c1', 'C', {})]);
      await runStep(h, 7, 4, [toolCall('a2', 'A', {})]);
      await runStep(h, 7, 5, [toolCall('b2', 'B', {})]);
      const [last] = await runStep(h, 7, 6, [toolCall('c2', 'C', {})]);

      expect(last!.result.output as string).not.toContain('<system-reminder>');
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_turn_repeat')).toEqual([
        expect.objectContaining({
          event: 'tool_call_turn_repeat',
          properties: expect.objectContaining({
            turn_id: 7,
            step_no: 4,
            tool_call_id: 'a2',
            tool_name: 'A',
            turn_repeat_count: 1,
          }),
        }),
        expect.objectContaining({
          event: 'tool_call_turn_repeat',
          properties: expect.objectContaining({
            turn_id: 7,
            step_no: 5,
            tool_call_id: 'b2',
            tool_name: 'B',
            turn_repeat_count: 2,
          }),
        }),
        expect.objectContaining({
          event: 'tool_call_turn_repeat',
          properties: expect.objectContaining({
            turn_id: 7,
            step_no: 6,
            tool_call_id: 'c2',
            tool_name: 'C',
            turn_repeat_count: 3,
          }),
        }),
      ]);
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
    });

    it('does not carry turn repeat telemetry across turns', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));

      await runStep(h, 7, 1, [toolCall('first', 'Read', { path: '/a' })]);
      telemetryEvents.length = 0;
      await runStep(h, 8, 1, [toolCall('new-turn', 'Read', { path: '/a' })]);

      expect(telemetryEvents.filter((e) => e.event === 'tool_call_turn_repeat')).toHaveLength(0);
    });

    it('merges the request trace id into dedupe and repeat telemetry', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStep(h, 7, 1, [toolCall('c1', 'Read', { path: '/a' })]);
      telemetryEvents.length = 0;

      const signal = new AbortController().signal;
      await beforeStep(h, 7, 2, signal);
      await executeAll(h, [toolCall('c2', 'Read', { path: '/a' })], 7, signal, 'trace-dedupe-1');

      expect(telemetryEvents).toContainEqual({
        event: 'tool_call_dedup_detected',
        properties: expect.objectContaining({
          tool_call_id: 'c2',
          dup_type: 'cross_step',
          trace_id: 'trace-dedupe-1',
        }),
      });
      expect(telemetryEvents).toContainEqual({
        event: 'tool_call_repeat',
        properties: expect.objectContaining({
          tool_name: 'Read',
          repeat_count: 2,
          trace_id: 'trace-dedupe-1',
        }),
      });
    });

    it('does not keep interrupted cross-step history just for duplicate telemetry', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStep(h, 7, 1, [toolCall('a1', 'Read', { path: '/a' })]);
      await runStep(h, 7, 2, [toolCall('b1', 'Read', { path: '/b' })]);
      telemetryEvents.length = 0;

      const [result] = await runStep(h, 7, 3, [toolCall('a2', 'Read', { path: '/a' })]);

      expect(result!.result.output as string).not.toContain('<system-reminder>');
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_dedup_detected')).toHaveLength(0);
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
    });

    it('emits tool_call_repeat with the streak count starting at the second occurrence', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 3; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
      }
      const repeats = telemetryEvents.filter((e) => e.event === 'tool_call_repeat');
      expect(repeats.map((e) => e.properties?.['repeat_count'])).toEqual([2, 3]);
      expect(repeats.every((e) => e.properties?.['tool_name'] === 'Read')).toBe(true);
      expect(repeats.every((e) => e.properties?.['turn_id'] === 1)).toBe(true);
    });

    it('does not emit telemetry on the first call', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      await runStep(h, 1, 1, [toolCall('c0', 'Read', { p: 1 })]);
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
    });

    it('labels the action as r1/r2/r3 according to the reminder tier from streak 3 through 11', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 11; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
      }
      const byCount = new Map<number, string>();
      for (const e of telemetryEvents) {
        if (e.event !== 'tool_call_repeat') continue;
        byCount.set(e.properties?.['repeat_count'] as number, e.properties?.['action'] as string);
      }
      expect(byCount.get(2)).toBe('none');
      expect(byCount.get(3)).toBe('r1');
      expect(byCount.get(4)).toBe('r1');
      expect(byCount.get(5)).toBe('r2');
      expect(byCount.get(6)).toBe('r2');
      expect(byCount.get(7)).toBe('r2');
      expect(byCount.get(8)).toBe('r3');
      expect(byCount.get(9)).toBe('r3');
      expect(byCount.get(10)).toBe('r3');
      expect(byCount.get(11)).toBe('r3');
    });

    it('labels the action as "stop" at streak 12+', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 13; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
      }
      const at12 = telemetryEvents.find(
        (e) => e.event === 'tool_call_repeat' && e.properties?.['repeat_count'] === 12,
      );
      const at13 = telemetryEvents.find(
        (e) => e.event === 'tool_call_repeat' && e.properties?.['repeat_count'] === 13,
      );
      expect(at12?.properties?.['action']).toBe('stop');
      expect(at13?.properties?.['action']).toBe('stop');
    });

    it('resets the count when a different call interleaves', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`a${String(i)}`, 'Read', { p: 1 })]);
      }
      await runStep(h, 1, 3, [toolCall('b1', 'Read', { p: 2 })]);
      await runStep(h, 1, 4, [toolCall('c1', 'Read', { p: 1 })]);
      const counts = telemetryEvents
        .filter((e) => e.event === 'tool_call_repeat')
        .map((e) => e.properties?.['repeat_count']);
      expect(counts).toEqual([2]);
    });

    it('resets repeat state at turn boundaries', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`a${String(i)}`, 'Read', { p: 1 })]);
      }
      telemetryEvents.length = 0;

      const [firstInNewTurn] = await runStep(h, 2, 1, [toolCall('b1', 'Read', { p: 1 })]);

      expect(firstInNewTurn!.result.output as string).not.toContain('<system-reminder>');
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_dedup_detected')).toHaveLength(0);
    });

    it('runs with a no-op telemetry service', async () => {
      const h = createHarness(recordingTelemetry([]));
      h.registry.register(new EchoTool('Read'));
      for (let i = 0; i < 3; i += 1) {
        await runStep(h, 1, i + 1, [toolCall(`c${String(i)}`, 'Read', { p: 1 })]);
      }
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
    });
  });

  describe('preflight-rejected calls (bypass onBeforeExecuteTool)', () => {
    class StrictTool implements ExecutableTool<Record<string, unknown>> {
      readonly name = 'Strict';
      readonly description = 'Requires a command string.';
      readonly parameters = {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
        additionalProperties: true,
      };
      readonly calls: Array<Record<string, unknown>> = [];

      resolveExecution(args: Record<string, unknown>): ToolExecution {
        return {
          approvalRule: this.name,
          execute: async () => {
            this.calls.push(args);
            return { output: 'ran' };
          },
        };
      }
    }

    function invalidCall(id: string): ToolCall {
      return { type: 'function', id, name: 'Strict', arguments: JSON.stringify({ timeout: 60 }) };
    }

    function malformedCall(id: string, rawArguments: string): ToolCall {
      return { type: 'function', id, name: 'Strict', arguments: rawArguments };
    }

    it('counts rejected calls toward the streak and force-stops at 12, keeping the error flag', async () => {
      const h = createHarness();
      const tool = new StrictTool();
      h.registry.register(tool);
      let last: ToolResult | undefined;
      for (let i = 0; i < 12; i += 1) {
        const [result] = await runStep(h, 1, i + 1, [invalidCall(`c${String(i)}`)]);
        last = result!.result;
      }
      expect(tool.calls).toHaveLength(0);
      expect(last!.isError).toBe(true);
      expect(last!.stopTurn).toBe(true);
      expect(last!.output as string).toContain(REMINDER_TEXT_3.trim());
      const actions = telemetryEvents
        .filter((e) => e.event === 'tool_call_repeat')
        .map((e) => e.properties?.['action']);
      expect(actions).toEqual([
        'none',
        'r1',
        'r1',
        'r2',
        'r2',
        'r2',
        'r3',
        'r3',
        'r3',
        'r3',
        'stop',
      ]);
    });

    it('does not double-register a call that already went through onBeforeExecuteTool', async () => {
      const h = createHarness(undefined, { executorEvents: true });
      for (let i = 0; i < 2; i += 1) {
        await beforeStep(h, 1, i + 1);
        const callId = `c${String(i)}`;
        expect(await h.fireBefore(willCtx(callId, 'Read', { p: 1 }))).toBeUndefined();
        const d = didCtx(callId, 'Read', { p: 1 }, okResult('R'));
        await h.executor.hooks.onDidExecuteTool.run(d);
        await afterStep(h, 1, i + 1);
      }
      const repeats = telemetryEvents.filter((e) => e.event === 'tool_call_repeat');
      expect(repeats.map((e) => e.properties?.['repeat_count'])).toEqual([2]);
    });

    it('counts identical malformed argument texts as repeats', async () => {
      const h = createHarness();
      h.registry.register(new StrictTool());
      for (let i = 0; i < 2; i += 1) {
        await runStep(h, 1, i + 1, [malformedCall(`c${String(i)}`, '{"command":')]);
      }
      const repeats = telemetryEvents.filter((e) => e.event === 'tool_call_repeat');
      expect(repeats.map((e) => e.properties?.['repeat_count'])).toEqual([2]);
    });

    it('does not treat different malformed argument texts as the same call', async () => {
      const h = createHarness();
      h.registry.register(new StrictTool());
      const raws = ['{"command":', '{"comand":', '{"command": "ls"'];
      for (let i = 0; i < 3; i += 1) {
        await runStep(h, 1, i + 1, [malformedCall(`c${String(i)}`, raws[i]!)]);
      }
      expect(telemetryEvents.filter((e) => e.event === 'tool_call_repeat')).toHaveLength(0);
    });
  });

  describe('turn-level repeat breaker for rejected calls', () => {
    function rejectedBashCallWithId(id: string): ToolCall {
      return {
        type: 'function',
        id,
        name: 'Bash',
        arguments: JSON.stringify({ command: "printf 'should-not-run'", timeout: 60 }),
      };
    }

    function varyingBashCallWithId(id: string, variant: number): ToolCall {
      return {
        type: 'function',
        id,
        name: 'Bash',
        arguments: JSON.stringify({ command: `printf 'variant-${String(variant)}'`, timeout: 60 }),
      };
    }

    async function launchedTurn(ctx: ReturnType<typeof createTestAgent>): Promise<Turn> {
  const loop = ctx.get(IAgentLoopService);
  const promptId = loop.snapshot().activePromptId;
  if (promptId === undefined) throw new Error('no active prompt');
  const turn = await loop.promptHandle(promptId)?.launched;
  if (turn === undefined) throw new Error('no launched turn');
  return turn;
}

function rejectedBashAgent(
      records: TelemetryRecord[],
      maxStepsPerTurn?: number,
    ): {
      readonly ctx: ReturnType<typeof createTestAgent>;
      readonly exec: ReturnType<typeof mock>;
    } {
      const exec = mock<IHostProcessService['spawn']>().mockRejectedValue(
        new Error('Bash should not execute'),
      );
      const previousRepeatBreaker = process.env[REPEAT_BREAKER_ENV];
      process.env[REPEAT_BREAKER_ENV] = '1';
      let ctx: ReturnType<typeof createTestAgent>;
      try {
        ctx = createTestAgent(
          telemetryServices(recordingTelemetry(records)),
          permissionRulesServices([{ decision: 'deny', scope: 'user', pattern: 'Bash' }]),
          execEnvServices({
            processRunner: createFakeProcessRunner({
              spawn: exec as unknown as IHostProcessService['spawn'],
            }),
          }),
          { initialConfig: { providers: {}, loopControl: { maxStepsPerTurn } } },
        );
      } finally {
        if (previousRepeatBreaker === undefined) delete process.env[REPEAT_BREAKER_ENV];
        else process.env[REPEAT_BREAKER_ENV] = previousRepeatBreaker;
      }
      ctx.get(IAgentProfileService).update({ activeToolNames: ['Bash'] });
      records.length = 0;
      return { ctx, exec };
    }

    it('force-stops a turn that keeps re-issuing the same validation-rejected call', async () => {
      const records: TelemetryRecord[] = [];
      const { ctx, exec } = rejectedBashAgent(records);

      for (let i = 0; i < 12; i += 1) {
        ctx.mockNextResponse(rejectedBashCallWithId(`call_bad_${String(i)}`));
      }
      ctx.mockNextResponse({
        type: 'text',
        text: 'Handoff: the bash call keeps failing validation.',
      });
      ctx.mockNextResponse({ type: 'text', text: 'must never be generated' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Repeat the bad call' }] });
      const turn = await launchedTurn(ctx);
      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(13);
      const actions = records
        .filter((entry) => entry.event === 'tool_call_repeat')
        .map((entry) => entry.properties?.['action']);
      expect(actions).toEqual([
        'none',
        'r1',
        'r1',
        'r2',
        'r2',
        'r2',
        'r3',
        'r3',
        'r3',
        'r3',
        'stop',
      ]);
      await expect(turn!.result).resolves.toMatchObject({
        type: 'completed',
        stopReason: 'repeat_breaker',
      });
      expect(
        records.find((entry) => entry.event === 'tool_call_repeat_handoff')?.properties,
      ).toMatchObject({ outcome: 'text' });
    });

    it('vetoes a tool call issued during the handoff step and still ends the turn', async () => {
      const records: TelemetryRecord[] = [];
      const { ctx, exec } = rejectedBashAgent(records);

      for (let i = 0; i < 13; i += 1) {
        ctx.mockNextResponse(rejectedBashCallWithId(`call_bad_${String(i)}`));
      }
      ctx.mockNextResponse({ type: 'text', text: 'must never be generated' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Repeat the bad call' }] });
      const turn = await launchedTurn(ctx);
      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(13);
      await expect(turn!.result).resolves.toMatchObject({
        type: 'completed',
        stopReason: 'repeat_breaker',
      });
      expect(
        records.find((entry) => entry.event === 'tool_call_repeat_handoff')?.properties,
      ).toMatchObject({ outcome: 'vetoed' });
      expect(
        records.filter(
          (entry) =>
            entry.event === 'tool_call_repeat' && entry.properties?.['repeat_count'] === 13,
        ),
      ).toHaveLength(0);
    });

    it('runs the handoff step even when the force stop lands on the step cap', async () => {
      const records: TelemetryRecord[] = [];
      const { ctx, exec } = rejectedBashAgent(records, 12);

      for (let i = 0; i < 12; i += 1) {
        ctx.mockNextResponse(rejectedBashCallWithId(`call_bad_${String(i)}`));
      }
      ctx.mockNextResponse({ type: 'text', text: 'Handoff: still blocked on the same call.' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Repeat the bad call' }] });
      const turn = await launchedTurn(ctx);
      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(13);
      await expect(turn!.result).resolves.toMatchObject({
        type: 'completed',
        steps: 13,
        stopReason: 'repeat_breaker',
      });
    });

    it('still enforces the step cap for ordinary steps', async () => {
      const records: TelemetryRecord[] = [];
      const { ctx, exec } = rejectedBashAgent(records, 12);

      for (let i = 0; i < 12; i += 1) {
        ctx.mockNextResponse(varyingBashCallWithId(`call_mal_${String(i)}`, i));
      }
      ctx.mockNextResponse({ type: 'text', text: 'must never be generated' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Repeat the bad call' }] });
      const turn = await launchedTurn(ctx);
      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(12);
      await expect(turn!.result).resolves.toMatchObject({ type: 'failed', steps: 12 });
    });

    it('does not force-stop when the rejected argument text keeps changing', async () => {
      const records: TelemetryRecord[] = [];
      const { ctx, exec } = rejectedBashAgent(records);

      for (let i = 0; i < 12; i += 1) {
        ctx.mockNextResponse(varyingBashCallWithId(`call_mal_${String(i)}`, i));
      }
      ctx.mockNextResponse({ type: 'text', text: 'recovered' });

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Repeat the bad call' }] });
      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(ctx.llmCalls).toHaveLength(13);
      expect(records.filter((entry) => entry.event === 'tool_call_repeat')).toHaveLength(0);
    });
  });

  describe('ABAB oscillation detection', () => {
    it('evaluates pure alternating A/B sequences across steps and resets on break', () => {
      expect(stepBatchSignature([])).toBeUndefined();
      expect(stepBatchSignature(['Read a', 'Edit b'])).toBe('Read a\u0000Edit b');

      const s1 = evaluateAbabOscillation(INITIAL_ABAB_STATE, 'A');
      expect(s1.cycleCount).toBe(0);
      const s2 = evaluateAbabOscillation(s1.nextState, 'B');
      expect(s2.cycleCount).toBe(0);
      const s3 = evaluateAbabOscillation(s2.nextState, 'A');
      expect(s3.cycleCount).toBe(0);
      const s4 = evaluateAbabOscillation(s3.nextState, 'B');
      expect(s4.cycleCount).toBe(2);
      const s5 = evaluateAbabOscillation(s4.nextState, 'A');
      expect(s5.cycleCount).toBe(3);
      expect(s5.ababKey).toBe(s4.ababKey);
      const broken = evaluateAbabOscillation(s5.nextState, 'C');
      expect(broken.cycleCount).toBe(0);
      expect(broken.ababKey).toBeNull();
    });

    it('injects escalating reminders and force-stops on sustained alternating A/B tool cycles', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      h.registry.register(new EchoTool('Check'));

      const callA = (i: number) => [toolCall(`a${String(i)}`, 'Read', { path: '/x' })];
      const callB = (i: number) => [toolCall(`b${String(i)}`, 'Check', { target: '/x' })];

      const [r1] = await runStep(h, 9, 1, callA(1));
      const [r2] = await runStep(h, 9, 2, callB(2));
      const [r3] = await runStep(h, 9, 3, callA(3));
      const [r4] = await runStep(h, 9, 4, callB(4));
      const [r5] = await runStep(h, 9, 5, callA(5));
      const [r6] = await runStep(h, 9, 6, callB(6));
      const [r7] = await runStep(h, 9, 7, callA(7));
      const [r8] = await runStep(h, 9, 8, callB(8));

      expect(r1!.result.output as string).not.toContain('<system-reminder>');
      expect(r2!.result.output as string).not.toContain('<system-reminder>');
      expect(r3!.result.output as string).not.toContain('<system-reminder>');
      expect(r4!.result.output as string).toContain(ABAB_REMINDER_TEXT_1.trim());
      expect(r5!.result.output as string).toContain(ABAB_REMINDER_TEXT_1.trim());
      expect(r6!.result.output as string).toContain(makeAbabReminderText2(4).trim());
      expect(r7!.result.output as string).toContain(makeAbabReminderText2(5).trim());
      expect(r8!.result.output as string).toContain(makeAbabReminderText2(6).trim());
      expect(r8!.result.stopTurn).toBe(true);
      expect(r8!.result.stopTurnReason).toBe('repeat_breaker');
    });

    it('resets ABAB streak when a distinct intermediate step breaks the alternation', async () => {
      const h = createHarness();
      h.registry.register(new EchoTool('Read'));
      h.registry.register(new EchoTool('Check'));
      h.registry.register(new EchoTool('Edit'));

      await runStep(h, 10, 1, [toolCall('a1', 'Read', { p: 1 })]);
      await runStep(h, 10, 2, [toolCall('b1', 'Check', { p: 1 })]);
      await runStep(h, 10, 3, [toolCall('a2', 'Read', { p: 1 })]);
      await runStep(h, 10, 4, [toolCall('e1', 'Edit', { p: 1 })]);
      const [afterBreak] = await runStep(h, 10, 5, [toolCall('b2', 'Check', { p: 1 })]);

      expect(afterBreak!.result.output as string).not.toContain('<system-reminder>');
      expect(afterBreak!.result.stopTurn).toBe(false);
    });
  });
});
