import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { call as modelCall, reply, say } from '@moonshot-ai/testkit/model';
import type { IAgentToolExecutorService, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolExecutorService as ToolExecutorToken } from '#/agent/toolExecutor/toolExecutor';
import {
  ToolCallStarted,
  ToolResultEvent,
  ToolUpdated,
} from '#/agent/toolExecutor/toolExecutorEvents';
import {
  failedToolReturn,
  textToolReturn,
} from '#/agent/toolExecutor/toolPrepared';
import { PermissionApprovalRequested } from '#/agent/toolApproval/toolApprovalService';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IEventBus } from '#/app/event/eventBus';
import { LegacyExecutableToolAdapter } from '#/tool/executor';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  ToolAccesses,
} from '#/tool/toolContract';

import {
  InMemoryWireRecordPersistence,
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  wireRecordPersistenceServices,
  type TestAgentContext,
} from '../../harness';
import { executeLegacyTool } from './execute';

function call(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { type: 'function', id, name, arguments: JSON.stringify(args) };
}

describe('AgentToolExecutorService native core tools', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let toolExecutor: IAgentToolExecutorService;

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
  });

  async function setup(): Promise<void> {
    ctx = await openTestAgent(permissionModeServices('manual'));
    toolExecutor = ctx.get(ToolExecutorToken);
  }

  it('registers native tools without the legacy adapter and feeds DI metadata through approval, session rules, and settlement', async () => {
    await setup();
    const agent = ctx!;
    const addExecute = vi.spyOn(toolExecutor.executor, 'addExecute');
    const approvals: PermissionApprovalRequested[] = [];
    const results: ToolResultEvent[] = [];
    const started: ToolCallStarted[] = [];
    const bus = agent.get(IEventBus);
    bus.subscribe(PermissionApprovalRequested, (event) => {
      approvals.push(event);
    });
    bus.subscribe(ToolResultEvent, (event) => {
      results.push(event);
    });
    bus.subscribe(ToolCallStarted, (event) => {
      started.push(event);
    });

    const execute = vi.fn(async (ctx: Parameters<NonNullable<NativeAgentTool<{ target: string }>['execute']>>[0]) => {
      await Promise.resolve();
      ctx.set({ note: '<system>probe note</system>', isError: false });
      return textToolReturn(`probed ${ctx.args.target}`, { stopTurn: true, stopTurnReason: 'probe_done' });
    });
    const tool: NativeAgentTool<{ target: string }> = {
      _serviceBrand: undefined,
      name: 'NativeProbe',
      description: 'Probe a target through the native contract.',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
        additionalProperties: false,
      },
      prepare: ({ args }) => ({
        type: 'execute',
        prepared: {
          description: `Probing ${args.target}`,
          display: { kind: 'generic', summary: `probe ${args.target}` },
          approvalRule: `NativeProbe(${args.target})`,
          matchesRule: (ruleArgs) => ruleArgs === args.target,
          accesses: ToolAccesses.writeFile(`/repo/${args.target}.txt`),
        },
      }),
      execute,
    };

    agent.get(IAgentToolRegistryService).register(tool);
    expect(addExecute).toHaveBeenCalledWith(tool);
    expect(addExecute.mock.calls[0]?.[0]).not.toBeInstanceOf(LegacyExecutableToolAdapter);

    const signal = new AbortController().signal;
    const firstPending = executeLegacyTool(
      toolExecutor,
      [call('call_alpha', 'NativeProbe', { target: 'alpha' })],
      { turnId: 1, signal },
    );
    const approval = await agent.takeApprovalRequest();
    expect(approvals[0]).toMatchObject({
      toolName: 'NativeProbe',
      action: 'Probing alpha',
      display: { kind: 'generic', summary: 'probe alpha' },
      toolInput: { target: 'alpha' },
    });
    approval.respond({ decision: 'approved', scope: 'session' });
    const [first] = await firstPending;

    expect(first!.result).toMatchObject({
      output: 'probed alpha',
      note: '<system>probe note</system>',
      isError: false,
      description: 'Probing alpha',
      display: { kind: 'generic', summary: 'probe alpha' },
      approvalRule: 'NativeProbe(alpha)',
    });
    expect(first!.durationMs).toBeTypeOf('number');
    expect(started[0]).toMatchObject({
      name: 'NativeProbe',
      description: 'Probing alpha',
      display: { kind: 'generic', summary: 'probe alpha' },
    });
    expect(results.at(-1)).toMatchObject({
      toolCallId: 'call_alpha',
      output: 'probed alpha',
      isError: undefined,
      synthetic: undefined,
    });

    const [second] = await executeLegacyTool(
      toolExecutor,
      [call('call_alpha_2', 'NativeProbe', { target: 'alpha' })],
      { turnId: 2, signal },
    );
    expect(second!.result.output).toBe('probed alpha');
    expect(approvals).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(2);

    const betaPending = executeLegacyTool(
      toolExecutor,
      [call('call_beta', 'NativeProbe', { target: 'beta' })],
      { turnId: 3, signal },
    );
    const betaApproval = await agent.takeApprovalRequest();
    expect(approvals).toHaveLength(2);
    expect(approvals[1]?.action).toBe('Probing beta');
    betaApproval.respond({ decision: 'rejected' });
    const [beta] = await betaPending;
    expect(beta!.result.isError).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('marks synthetic native preparations with zero duration and skips admission and permission', async () => {
    await setup();
    const agent = ctx!;
    const starting = vi.fn();
    toolExecutor.registerHook({ starting });
    const results: ToolResultEvent[] = [];
    agent.get(IEventBus).subscribe(ToolResultEvent, (event) => {
      results.push(event);
    });
    const execute = vi.fn(() => textToolReturn('unreachable'));
    const tool: NativeAgentTool<{ bad?: boolean }> = {
      _serviceBrand: undefined,
      name: 'NativeSynthetic',
      description: 'Returns a synthetic result for invalid input.',
      parameters: {
        type: 'object',
        properties: { bad: { type: 'boolean' } },
        additionalProperties: false,
      },
      prepare: ({ args }) => args.bad === true
        ? { type: 'synthetic', prepared: {}, result: failedToolReturn('synthetic native failure') }
        : { type: 'execute', prepared: {} },
      execute,
    };
    agent.get(IAgentToolRegistryService).register(tool);

    const [failed] = await executeLegacyTool(
      toolExecutor,
      [call('call_syn', 'NativeSynthetic', { bad: true })],
      { turnId: 1 },
    );

    expect(failed!.result).toMatchObject({ output: 'synthetic native failure', isError: true });
    expect(failed!.durationMs).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(starting).not.toHaveBeenCalled();
    expect(results.at(-1)).toMatchObject({
      output: 'synthetic native failure',
      isError: true,
      synthetic: true,
    });
  });

  it('applies admission vetoes and the real truncation pipeline to native tools', async () => {
    ctx = await openTestAgent(permissionModeServices('yolo'));
    toolExecutor = ctx.get(ToolExecutorToken);
    const agent = ctx;
    const guardExecute = vi.fn(() => textToolReturn('must not run'));
    const guard: NativeAgentTool = {
      _serviceBrand: undefined,
      name: 'NativeGuard',
      description: 'Guarded native tool.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      prepare: () => ({ type: 'execute', prepared: { accesses: ToolAccesses.none() } }),
      execute: guardExecute,
    };
    const big: NativeAgentTool = {
      _serviceBrand: undefined,
      name: 'NativeBig',
      description: 'Returns oversized native output.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => textToolReturn('x'.repeat(DEFAULT_TOOL_RESULT_MAX_CHARS + 5_000)),
    };
    const registry = agent.get(IAgentToolRegistryService);
    registry.register(guard);
    registry.register(big);
    toolExecutor.registerHook({
      starting: (context) => context.call.name === 'NativeGuard' ? { reject: 'native veto' } : undefined,
    });

    const [vetoed, truncated] = await executeLegacyTool(
      toolExecutor,
      [call('call_veto', 'NativeGuard', {}), call('call_big', 'NativeBig', {})],
      { turnId: 1 },
    );

    expect(vetoed!.result).toMatchObject({ output: 'native veto', isError: true });
    expect(guardExecute).not.toHaveBeenCalled();
    expect(truncated!.result.isError).toBeUndefined();
    expect(truncated!.result.truncated).toBe(true);
    expect(typeof truncated!.result.output).toBe('string');
    expect((truncated!.result.output as string).length).toBeLessThan(DEFAULT_TOOL_RESULT_MAX_CHARS + 5_000);
    expect(truncated!.result.output as string).toContain('the complete output was saved to a file.');
    expect(truncated!.result.output as string).toContain('output_path:');
  });

  it('strips result open fields from ToolUpdated while persisting explicit isError and note on wire tool.result', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    ctx = await openTestAgent(
      { model: model() },
      permissionModeServices('yolo'),
      wireRecordPersistenceServices(persistence),
    );
    const agent = ctx;
    toolExecutor = agent.get(ToolExecutorToken);
    const updates: ToolUpdated[] = [];
    const results: ToolResultEvent[] = [];
    const bus = agent.get(IEventBus);
    bus.subscribe(ToolUpdated, (event) => {
      updates.push(event);
    });
    bus.subscribe(ToolResultEvent, (event) => {
      results.push(event);
    });

    const tool: NativeAgentTool = {
      _serviceBrand: undefined,
      name: 'NativeFields',
      description: 'Writes result open fields alongside live progress.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: (ctx) => {
        ctx.set({
          note: '<system>wire note</system>',
          brief: 'wire brief',
          isError: false,
          spillExempt: true,
        });
        ctx.set({ status: 'working' });
        return textToolReturn('native wire output');
      },
    };
    agent.get(IAgentToolRegistryService).register(tool);
    model().script(reply(say('calling'), modelCall('NativeFields', {}, { id: 'call_fields' })));
    model().script(say('done'));

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'run native fields' }] });
    await agent.untilTurnEnd();

    expect(updates.map((update) => [update.status, update.fields])).toEqual([
      ['running', {}],
      ['running', {}],
      ['running', { status: 'working' }],
      ['running', { status: 'working' }],
      ['success', { status: 'working' }],
    ]);
    for (const update of updates) {
      for (const key of ['note', 'brief', 'isError', 'spill', 'spillExempt', 'truncated']) {
        expect(update.fields).not.toHaveProperty(key);
      }
    }

    const wireResult = persistence.records.find((record) =>
      record.type === 'context.append_loop_event' &&
      (record['event'] as { type?: string; toolCallId?: string } | undefined)?.type === 'tool.result' &&
      (record['event'] as { toolCallId?: string }).toolCallId === 'call_fields'
    );
    expect(wireResult).toMatchObject({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        toolCallId: 'call_fields',
        result: {
          output: 'native wire output',
          note: '<system>wire note</system>',
          isError: false,
          durationMs: expect.any(Number),
        },
      },
    });
    expect(results.at(-1)).toMatchObject({
      toolCallId: 'call_fields',
      output: 'native wire output',
      isError: undefined,
    });
  });

  it('preserves brief and consumes spill output references through native settlement', async () => {
    ctx = await openTestAgent(permissionModeServices('yolo'));
    toolExecutor = ctx.get(ToolExecutorToken);
    const agent = ctx;
    const updates: ToolUpdated[] = [];
    agent.get(IEventBus).subscribe(ToolUpdated, (event) => {
      updates.push(event);
    });
    const body = `${'y'.repeat(99)}\n`.repeat(Math.ceil((DEFAULT_TOOL_RESULT_MAX_CHARS + 5_000) / 100));
    const tool: NativeAgentTool = {
      _serviceBrand: undefined,
      name: 'NativeSpill',
      description: 'Uses accumulator metadata and an external spill target.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: (ctx) => {
        const builder = new ToolOutputAccumulator();
        builder.write(body);
        const accumulated = builder.toToolReturn(ctx, 'Command executed successfully.', {
          brief: 'Completed with spill',
        });
        ctx.set({
          spill: {
            outputPath: '/tmp/native-task-output.log',
            totalChars: body.length,
            suffix: 'task_id: task-native',
          },
        });
        return accumulated;
      },
    };
    agent.get(IAgentToolRegistryService).register(tool);

    const handler = toolExecutor.executor.execute(call('call_spill', 'NativeSpill', {}), {
      origin: 'loop',
      turnId: 1,
    });
    try {
      const settled = await handler.wait();
      const text = settled.content.map((part) => part.type === 'text' ? part.text : '').join('');
      expect(settled.outcome.type).toBe('success');
      expect(text).toContain('output_path: /tmp/native-task-output.log');
      expect(text).toContain(`output_size_chars: ${String(body.length)}`);
      expect(text).toContain('task_id: task-native');
      expect(handler.snapshot().fields).toMatchObject({
        brief: 'Completed with spill',
        isError: false,
        truncated: true,
        spill: undefined,
      });
      for (const update of updates) {
        for (const key of ['note', 'brief', 'isError', 'spill', 'spillExempt', 'truncated']) {
          expect(update.fields).not.toHaveProperty(key);
        }
      }
    } finally {
      toolExecutor.release(handler.taskId);
    }
  });
});
