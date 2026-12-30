import { describe, expect, it } from 'vitest';

import {
  createAssistantMessage,
  createUserMessage,
  type ContentPart,
  type Message,
  type ToolCall,
  type ToolMessage,
} from '#/llm/message';
import { projectMessages } from '#/llm/protocol/rules/structure';
import type { LoopToolContext, LoopToolExecutor } from '#/loop/create-loop';
import { CRASHED, type RawToolOutcome } from '#/loop/contract/outcome';
import { createLoop, loopProjection, toLoopRecord, type Loop, type LoopEmitted, type LoopRecord } from '#/loop/index';
import { ToolExecutor, textToolContent } from '#/tool/tool-executor';
import type { AfterExecuteHookContext, ToolExecutionHandler, ToolResult, ToolReturn } from '#/tool/types';
import { deferred, done, fullRequester } from './helpers';

type ToolEndedEvent = Extract<LoopEmitted, { type: 'tool.ended' }>;

const text = (value: string): ContentPart => ({ type: 'text', text: value });
const image: ContentPart = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } };
const call = (id: string, name: string, args = '{}'): ToolCall => ({ type: 'function', id, name, arguments: args });

const setStructuredNote = {
  afterExecute: (ctx: AfterExecuteHookContext): ToolResult => {
    const note = ctx.fields['note'];
    if (typeof note !== 'string') return ctx.result;
    return { ...ctx.result, note };
  },
};

function recordEvents(loop: ReturnType<typeof createLoop>): LoopEmitted[] {
  const events: LoopEmitted[] = [];
  loop.subscribe((event) => events.push(event));
  return events;
}

function toolResultOf(outcome: RawToolOutcome) {
  const { output, isError, note, durationMs, stopTurn, stopTurnReason } = outcome;
  return { output, isError, note, durationMs, stopTurn, stopTurnReason };
}

function rawToolEnded(events: readonly LoopEmitted[], toolCallId: string) {
  const ended = events.find((event): event is ToolEndedEvent => event.type === 'tool.ended' && event.toolCallId === toolCallId);
  expect(ended).toBeDefined();
  return { ...ended!, result: toolResultOf(ended!.outcome) };
}

function toolEnded(events: readonly LoopEmitted[], toolCallId: string) {
  const ended = rawToolEnded(events, toolCallId);
  const appended = events.find((event) =>
    event.type === 'message.appended' &&
    event.source === 'tool' &&
    event.message?.role === 'tool' &&
    event.message.toolCallId === toolCallId,
  );
  expect(appended).toBeDefined();
  const message = (appended as { message: ToolMessage }).message;
  return { ...ended, message };
}

describe('loop tool.ended.result', () => {
  it('emits prepared display on tool.started and joins plain-text output on success', async () => {
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'echo',
        description: 'echo',
        parameters: { type: 'object' },
        prepare: () => ({ type: 'execute', prepared: { display: { kind: 'command', command: 'echo hi' } } }),
        execute: async () => ({ content: [text('hello '), text('world')], durationMs: 7 }),
      },
    ]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_echo', 'echo')] }) : done('final'))),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('hi'))).resolves.toMatchObject({ type: 'done' });
      const started = events.find((event) => event.type === 'tool.started');
      expect(started).toMatchObject({ display: { kind: 'command', command: 'echo hi' } });

      const ended = toolEnded(events, 'c_echo');
      expect(ended.outcome.type).toBe('succeeded');
      expect(ended.message.content).toEqual([text('hello '), text('world')]);
      expect(ended.message.attributes?.durationMs).toBe(7);
      expect(ended.message.attributes?.note).toBeUndefined();
      expect(ended.result).toStrictEqual({
        output: 'hello world',
        isError: undefined,
        note: undefined,
        durationMs: 7,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('accepts custom executors annotated with default or broad handler generics', async () => {
    const inner = new ToolExecutor<LoopToolContext>([
      {
        name: 'annotated',
        description: 'annotated',
        parameters: { type: 'object' },
        prepare: () => ({ type: 'execute', prepared: { display: { kind: 'custom' } } }),
        execute: async (ctx) => {
          ctx.set({ note: 'done note', isError: false });
          return { content: [text('payload')], durationMs: 5 };
        },
      },
    ], { hook: setStructuredNote });
    const executors: Record<string, LoopToolExecutor> = {
      default: {
        execute(toolCall, context): ToolExecutionHandler {
          return inner.execute(toolCall, context);
        },
      },
      record: {
        execute(toolCall, context): ToolExecutionHandler<Record<string, unknown>> {
          return inner.execute(toolCall, context);
        },
      },
      any: {
        execute(toolCall, context): ToolExecutionHandler<any, any> {
          return inner.execute(toolCall, context);
        },
      },
    };
    for (const [label, executor] of Object.entries(executors)) {
      let step = 0;
      const loop = createLoop({
        requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_custom', 'annotated')] }) : done('final'))),
        executor,
      });
      const events = recordEvents(loop);
      try {
        await expect(loop.runTurn(createUserMessage(label))).resolves.toMatchObject({ type: 'done' });
        expect(events.find((event) => event.type === 'tool.started')).toMatchObject({ display: { kind: 'custom' } });
        const ended = toolEnded(events, 'c_custom');
        expect(ended.message.content).toEqual([text('payload')]);
        expect(ended.message.attributes?.note).toBe('done note');
        expect(projectMessages(loop.state.messages).filter((message) => message.role === 'tool').at(-1)?.content).toEqual([text('payload'), text('done note')]);
        expect(ended.result).toStrictEqual({
          output: 'payload',
          isError: false,
          note: 'done note',
          durationMs: 5,
          stopTurn: undefined,
          stopTurnReason: undefined,
        });
      } finally {
        await loop.close();
      }
    }
  });

  it('keeps note out of stored tool content while rendering media parts and note once for the model', async () => {
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'screenshot',
        description: 'screenshot',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          ctx.set({ note: 'image captured' });
          return { content: [text('shot'), image] };
        },
      },
    ], { hook: setStructuredNote });
    let settledResult: ToolResult | undefined;
    const observingExecutor: LoopToolExecutor = {
      execute(toolCall, context) {
        const handler = executor.execute(toolCall, context);
        void handler.wait().then((result) => {
          settledResult = result;
        });
        return handler;
      },
    };
    const requests: (readonly Message[])[] = [];
    let step = 0;
    const loop = createLoop({
      requester: fullRequester((request) => {
        requests.push(request.content.messages);
        return ++step === 1 ? done('', { toolCalls: [call('c_img', 'screenshot')] }) : done('seen');
      }),
      executor: observingExecutor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('capture'))).resolves.toMatchObject({ type: 'done' });
      expect(settledResult?.content).toEqual([text('shot'), image]);
      expect(settledResult?.note).toBe('image captured');
      const ended = toolEnded(events, 'c_img');
      expect(ended.result).toStrictEqual({
        output: [text('shot'), image],
        isError: undefined,
        note: 'image captured',
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
      const rawContent = [text('shot'), image];
      const modelContent = [text('shot'), image, text('image captured')];
      expect(ended.message.content).toEqual(rawContent);
      expect(ended.message.attributes?.note).toBe('image captured');
      expect(requests[1]?.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'c_img', content: rawContent });
      expect(projectMessages(requests[1]!).at(-1)).toMatchObject({ role: 'tool', toolCallId: 'c_img', content: modelContent });
    } finally {
      await loop.close();
    }
  });

  it('keeps body text that happens to equal the note and ignores field-only notes', async () => {
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'coincidental',
        description: 'coincidental',
        parameters: { type: 'object' },
        execute: async () => ({ content: [text('body'), text('same')] }),
      },
      {
        name: 'fields_only',
        description: 'fields only',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          ctx.set({ note: 'same' });
          return { content: [text('body'), text('same')] };
        },
      },
    ], {
      hook: {
        afterExecute: (ctx) => ctx.call.name === 'coincidental'
          ? { ...ctx.result, note: 'same' }
          : undefined,
      },
    });
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        step += 1;
        if (step === 1) return done('', { toolCalls: [call('c_same', 'coincidental')] });
        if (step === 2) return done('', { toolCalls: [call('c_plain', 'fields_only')] });
        return done('done');
      }),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('run coincidental'))).resolves.toMatchObject({ type: 'done' });
      const coincidental = toolEnded(events, 'c_same');
      expect(coincidental.message.content).toEqual([text('body'), text('same')]);
      expect(coincidental.message.attributes?.note).toBe('same');
      expect(projectMessages(loop.state.messages).find((message) => message.role === 'tool' && message.toolCallId === 'c_same')?.content).toEqual([text('body'), text('same'), text('same')]);
      expect(coincidental.result).toStrictEqual({
        output: 'bodysame',
        isError: undefined,
        note: 'same',
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });

      await expect(loop.runTurn(createUserMessage('run fields only'))).resolves.toMatchObject({ type: 'done' });
      const plain = toolEnded(events, 'c_plain');
      expect(plain.message.content).toEqual([text('body'), text('same')]);
      expect(plain.message.attributes?.note).toBeUndefined();
      expect(plain.result).toStrictEqual({
        output: 'bodysame',
        isError: undefined,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('preserves explicit isError false with stopTurn fields and reports returned execution failures as errors', async () => {
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'soft_fail',
        description: 'soft fail',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          ctx.set({ isError: false });
          return { content: [text('recoverable')], stopTurn: true, stopTurnReason: 'handled' };
        },
      },
      {
        name: 'hard_fail',
        description: 'hard fail',
        parameters: { type: 'object' },
        execute: async () => ({ content: [text('bad '), text('output')], outcome: 'failed', reason: 'boom', durationMs: 3 }),
      },
    ]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        step += 1;
        if (step === 1) return done('', { toolCalls: [call('c_soft', 'soft_fail')] });
        if (step === 2) return done('', { toolCalls: [call('c_hard', 'hard_fail')] });
        return done('after failure');
      }),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('run soft'))).resolves.toMatchObject({ type: 'done' });
      const soft = toolEnded(events, 'c_soft');
      expect(soft.result).toStrictEqual({
        output: 'recoverable',
        isError: false,
        note: undefined,
        durationMs: undefined,
        stopTurn: true,
        stopTurnReason: 'handled',
      });
      expect(soft.message.attributes).toMatchObject({ stopTurn: true });
      expect(soft.message.attributes?.isError).toBeUndefined();

      await expect(loop.runTurn(createUserMessage('run hard'))).resolves.toMatchObject({ type: 'done' });
      const hard = toolEnded(events, 'c_hard');
      expect(hard.outcome.type).toBe('failed');
      expect(hard.result).toStrictEqual({
        output: 'bad output',
        isError: true,
        note: undefined,
        durationMs: 3,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('derives note stripping from the structured result note while keeping outcome stopTurn fields', async () => {
    const executor = new ToolExecutor<LoopToolContext>(
      [
        {
          name: 'vetoed',
          description: 'vetoed',
          parameters: { type: 'object' },
          execute: async () => ({ content: textToolContent('unreachable') }),
        },
        {
          name: 'vetoed_structured',
          description: 'vetoed structured',
          parameters: { type: 'object' },
          execute: async () => ({ content: textToolContent('unreachable') }),
        },
        {
          name: 'thrown',
          description: 'thrown',
          parameters: { type: 'object' },
          execute: async () => {
            throw new Error('kaboom');
          },
        },
      ],
      {
        hook: {
          permitting: (ctx) => {
            if (ctx.call.name === 'vetoed') {
              return {
                reject: 'denied',
                result: {
                  content: [text('denied'), text('raw note')],
                  stopTurn: true,
                  stopTurnReason: 'gated',
                },
              };
            }
            if (ctx.call.name === 'vetoed_structured') {
              return { reject: 'denied', result: { content: [text('blocked body')] } };
            }
            return undefined;
          },
          afterExecute: (ctx) => {
            if (ctx.call.name === 'vetoed') ctx.set({ note: 'raw note' });
            if (ctx.call.name === 'vetoed_structured') {
              return { ...ctx.result, note: 'veto note' };
            }
            return undefined;
          },
        },
      },
    );
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        step += 1;
        if (step === 1) return done('', { toolCalls: [call('c_veto', 'vetoed')] });
        if (step === 2) return done('', { toolCalls: [call('c_veto_structured', 'vetoed_structured')] });
        if (step === 3) return done('', { toolCalls: [call('c_thrown', 'thrown')] });
        return done('done');
      }),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('run vetoed'))).resolves.toMatchObject({ type: 'done' });
      const vetoed = toolEnded(events, 'c_veto');
      expect(vetoed.outcome.type).toBe('failed');
      expect(vetoed.message.attributes?.note).toBeUndefined();
      expect(vetoed.result).toStrictEqual({
        output: 'deniedraw note',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: true,
        stopTurnReason: 'gated',
      });

      await expect(loop.runTurn(createUserMessage('run structured veto'))).resolves.toMatchObject({ type: 'done' });
      const structured = toolEnded(events, 'c_veto_structured');
      expect(structured.outcome.type).toBe('failed');
      expect(structured.message.content).toEqual([text('blocked body')]);
      expect(structured.message.attributes?.note).toBe('veto note');
      expect(projectMessages(loop.state.messages).find((message) => message.role === 'tool' && message.toolCallId === 'c_veto_structured')?.content).toEqual([
        text('<system>ERROR: Tool execution failed.</system>'),
        text('blocked body'),
        text('veto note'),
      ]);
      expect(structured.result).toStrictEqual({
        output: 'blocked body',
        isError: true,
        note: 'veto note',
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });

      await expect(loop.runTurn(createUserMessage('run thrown'))).resolves.toMatchObject({ type: 'done' });
      const thrown = toolEnded(events, 'c_thrown');
      expect(thrown.outcome.type).toBe('failed');
      expect(thrown.result).toStrictEqual({
        output: 'Tool "thrown" failed: kaboom',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('uses detach acknowledgement parts as output with undefined error fields', async () => {
    const started = deferred();
    const release = deferred();
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'bg_work',
        description: 'bg work',
        parameters: { type: 'object' },
        execute: async () => {
          started.resolve();
          await release.promise;
          return { content: textToolContent('bg done') };
        },
      },
    ]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_bg', 'bg_work')] }) : done('after bg'))),
      executor,
    });
    const events = recordEvents(loop);
    try {
      const detached = loop.wait('tool.ended', { match: (event) => event.toolCallId === 'c_bg' && event.detached });
      const running = loop.runTurn(createUserMessage('start bg'));
      await started.promise;
      loop.detachTool('c_bg', 'moved to bg');
      await detached;

      const ended = rawToolEnded(events, 'c_bg');
      expect(ended.outcome.type).toBe('succeeded');
      expect(ended.outcome.synthetic).toBe(false);
      expect(ended.result).toStrictEqual({
        output: 'moved to bg',
        isError: undefined,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
      release.resolve();
      await running;
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('marks blocked tool batches as errors without a handler', async () => {
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_blocked', 'any_tool')] }) : done('after block'))),
      executor: new ToolExecutor([]),
      hook: {
        'tool.batch-starting': () => ({
          blocked: { by: 'policy', reason: 'blocked', message: 'batch denied' },
        }),
      },
    });
    const events = recordEvents(loop);
    try {
      await loop.runTurn(createUserMessage('blocked batch'));
      const ended = toolEnded(events, 'c_blocked');
      expect(ended.taskId).toBeUndefined();
      expect(ended.outcome.type).toBe('blocked');
      expect(ended.result).toStrictEqual({
        output: 'batch denied',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('joins settled content for graceful aborts and keeps message parts for unstarted and force aborts', async () => {
    const slowStarted = deferred();
    const stuckStarted = deferred();
    const never = deferred<ToolReturn>();
    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'slow',
        description: 'slow',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          slowStarted.resolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) resolve();
            else ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { content: [text('partial '), text('output')] };
        },
      },
      {
        name: 'early',
        description: 'early',
        parameters: { type: 'object' },
        execute: () => never.promise,
      },
      {
        name: 'stuck',
        description: 'stuck',
        parameters: { type: 'object' },
        execute: async () => {
          stuckStarted.resolve();
          return never.promise;
        },
      },
    ]);
    let mode: 'slow' | 'early' | 'stuck' = 'slow';
    const steps = { slow: 0, early: 0, stuck: 0 };
    const loop: Loop = createLoop({
      requester: fullRequester(() => {
        steps[mode] += 1;
        return steps[mode] === 1 ? done('', { toolCalls: [call(`c_${mode}`, mode)] }) : done(`${mode} settled`);
      }),
      executor,
      hook: {
        'tool.batch-starting': () => {
          if (mode === 'early') loop.abort('abort before batch');
          return undefined;
        },
      },
    });
    const events = recordEvents(loop);
    try {
      const slowTurn = loop.runTurn(createUserMessage('run slow'));
      await slowStarted.promise;
      loop.abortTool('c_slow', 'stop slow');
      await slowTurn;
      const slow = toolEnded(events, 'c_slow');
      expect(slow.outcome.type).toBe('aborted');
      expect(slow.result).toStrictEqual({
        output: 'partial output',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });

      mode = 'early';
      await expect(loop.runTurn(createUserMessage('run early'))).resolves.toMatchObject({ type: 'aborted' });
      const early = toolEnded(events, 'c_early');
      expect(early.taskId).toBeUndefined();
      expect(early.outcome.type).toBe('aborted');
      expect(early.result).toStrictEqual({
        output: 'Tool "early" was aborted',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });

      mode = 'stuck';
      const stuckTurn = loop.runTurn(createUserMessage('run stuck'));
      await stuckStarted.promise;
      loop.abort('graceful');
      loop.abort('force');
      await expect(stuckTurn).resolves.toMatchObject({ type: 'aborted', reason: 'graceful' });
      const stuck = toolEnded(events, 'c_stuck');
      expect(stuck.outcome.type).toBe('aborted');
      expect(stuck.result).toStrictEqual({
        output: 'Tool "stuck" was aborted',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      never.resolve({ content: textToolContent('late') });
      await loop.close();
    }
  });

  it('marks unresolved tool calls as aborted errors during crash recovery', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('recovered')),
      executor: new ToolExecutor([]),
      input: {
        messages: [
          createUserMessage('before crash'),
          createAssistantMessage([], [call('c_crash', 'lost_tool')]),
        ],
        nextTurnId: 1,
        unfinished: { turnId: 0, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
    });
    const events = recordEvents(loop);
    try {
      loop.resume();
      await loop.waitForIdle();
      const ended = toolEnded(events, 'c_crash');
      expect(ended.taskId).toBeUndefined();
      expect(ended.outcome).toMatchObject({ type: 'aborted', reason: CRASHED });
      expect(ended.result).toStrictEqual({
        output: 'Tool "lost_tool" was aborted',
        isError: true,
        note: undefined,
        durationMs: undefined,
        stopTurn: undefined,
        stopTurnReason: undefined,
      });
    } finally {
      await loop.close();
    }
  });

  it('marks soft-error successes on ToolMessage.attributes.isError and renders error status for the model', async () => {
    const executor = new ToolExecutor<LoopToolContext>([{
      name: 'soft_error',
      description: 'soft error',
      parameters: { type: 'object' },
      execute: async (ctx) => {
        ctx.set({ isError: true });
        return { content: [text('soft failure')] };
      },
    }]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_soft_err', 'soft_error')] }) : done('seen'))),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await expect(loop.runTurn(createUserMessage('run soft error'))).resolves.toMatchObject({ type: 'done' });
      const ended = toolEnded(events, 'c_soft_err');
      expect(ended.outcome.type).toBe('succeeded');
      expect(ended.result?.isError).toBe(true);
      expect(ended.message.content).toEqual([text('soft failure')]);
      expect(ended.message.attributes?.isError).toBe(true);
      expect(projectMessages(loop.state.messages).filter((message) => message.role === 'tool').at(-1)?.content).toEqual([
        text('<system>ERROR: Tool execution failed.</system>\nsoft failure'),
      ]);
    } finally {
      await loop.close();
    }
  });

  it('persists stopTurn on ToolMessage.attributes so crash recovery does not resume a tool-stopped turn', async () => {
    let calls = 0;
    const executor = new ToolExecutor<LoopToolContext>([{
      name: 'stopper',
      description: 'stops the turn',
      parameters: { type: 'object' },
      execute: async () => ({ content: [text('halted by tool')], stopTurn: true, stopTurnReason: 'done early' }),
    }]);
    const first = createLoop({
      requester: fullRequester(() => {
        calls += 1;
        return done('', { toolCalls: [call('c_stop', 'stopper')] });
      }),
      executor,
    });
    const records: LoopRecord[] = [];
    first.subscribe((event) => {
      if (event.type === 'step.ended') return;
      const record = toLoopRecord(event);
      if (record !== undefined) records.push(record);
    });
    try {
      await first.runTurn(createUserMessage('stop via tool'));
    } finally {
      void first.close();
    }
    const toolMessage = records.findLast((event) => event.type === 'message.appended' && event.message?.role === 'tool');
    expect(toolMessage).toMatchObject({ message: { attributes: { stopTurn: true } } });

    const projection = loopProjection();
    const crashed = records.reduce(
      (state, event, seq) => projection.reduce(state, { seq, time: 0, event }),
      projection.initial(),
    );
    const events: LoopEmitted[] = [];
    const recovered = createLoop({
      requester: fullRequester(() => {
        calls += 1;
        return done('unexpected resume');
      }),
      executor,
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    recovered.subscribe((event) => events.push(event));
    try {
      recovered.resume();
      await recovered.waitForIdle();
      expect(calls).toBe(1);
      expect(events.some((event) => event.type === 'turn.resumed')).toBe(false);
    } finally {
      await recovered.close();
    }
  });

  it('marks prepare-time synthetic outcomes and emits prepared description on tool.started', async () => {
    let executed = false;
    const executor = new ToolExecutor<LoopToolContext>([{
      name: 'synthetic_lookup',
      description: 'synthetic lookup',
      parameters: { type: 'object' },
      prepare: () => ({
        type: 'synthetic',
        prepared: { display: { kind: 'lookup' }, description: 'synthetic lookup' },
        result: { content: [text('synthetic ok')] },
      }),
      execute: async () => {
        executed = true;
        return { content: [text('unreachable')] };
      },
    }]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_syn', 'synthetic_lookup', '{"q":"x"}')] }) : done('final'))),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await loop.runTurn(createUserMessage('run synthetic'));
      expect(executed).toBe(false);
      expect(events.find((event) => event.type === 'tool.started')).toMatchObject({
        toolCall: { id: 'c_syn' },
        args: { q: 'x' },
        display: { kind: 'lookup' },
        description: 'synthetic lookup',
      });
      const ended = rawToolEnded(events, 'c_syn');
      expect(ended.outcome).toMatchObject({ type: 'succeeded', output: 'synthetic ok', synthetic: true });
      expect(ended.outcome).not.toHaveProperty('message');
    } finally {
      await loop.close();
    }
  });

  it('emits ordered tool.delta for field changes and output chunks without recording deltas', async () => {
    const executor = new ToolExecutor<LoopToolContext>([{
      name: 'streamer',
      description: 'streamer',
      parameters: { type: 'object' },
      execute: async (ctx) => {
        ctx.set({ progress: 'half' });
        ctx.write('chunk-a');
        ctx.write('chunk-b');
        return { content: [text('done')] };
      },
    }]);
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1 ? done('', { toolCalls: [call('c_stream', 'streamer')] }) : done('final'))),
      executor,
    });
    const events = recordEvents(loop);
    try {
      await loop.runTurn(createUserMessage('stream'));
      const lifecycle = events.flatMap((event, index) =>
        event.type === 'tool.started' || event.type === 'tool.delta' || event.type === 'tool.ended'
          ? [{ event, index }]
          : []);
      expect(lifecycle[0]?.event.type).toBe('tool.started');
      expect(lifecycle.at(-1)?.event.type).toBe('tool.ended');
      const deltas = lifecycle.slice(1, -1).map(({ event }) => event as Extract<LoopEmitted, { type: 'tool.delta' }>);
      expect(deltas.length).toBeGreaterThanOrEqual(3);
      expect(deltas.every((delta) => delta.toolCallId === 'c_stream' && !delta.detached)).toBe(true);
      expect(deltas.some((delta) => delta.fields['progress'] === 'half')).toBe(true);
      expect(deltas.filter((delta) => delta.output !== undefined).map((delta) => delta.output)).toEqual([
        { offset: 0, text: 'chunk-a' },
        { offset: 7, text: 'chunk-b' },
      ]);
      for (const delta of deltas) expect(toLoopRecord(delta)).toBeUndefined();
    } finally {
      await loop.close();
    }
  });

  it('populates safe-parsed args on blocked and unstarted aborted tool.started', async () => {
    let step = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++step === 1
        ? done('', { toolCalls: [call('c_valid', 'any_tool', '{"path":"/tmp/a"}'), call('c_bad', 'any_tool', 'not-json')] })
        : done('final'))),
      executor: new ToolExecutor([]),
      hook: {
        'tool.batch-starting': () => ({ blocked: { by: 'policy', reason: 'blocked', message: 'denied' } }),
      },
    });
    const events = recordEvents(loop);
    try {
      await loop.runTurn(createUserMessage('blocked args'));
      const started = events.filter((event) => event.type === 'tool.started');
      expect(started.find((event) => event.toolCall.id === 'c_valid')?.args).toEqual({ path: '/tmp/a' });
      expect(started.find((event) => event.toolCall.id === 'c_bad')?.args).toBeUndefined();
    } finally {
      await loop.close();
    }
  });
});
