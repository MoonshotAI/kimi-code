import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import {
  ContextApplyCompaction,
  ContextClear,
  ContextSpliced,
} from '#/agent/contextMemory/contextEvents';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { type ContextMessage } from '#/agent/contextMemory/types';
import {
  IAgentMicroCompactionService,
  type MicroCompactionConfig,
} from '#/agent/microCompaction/microCompaction';
import {
  microCompactionKey,
  MicroCompactionApplied,
} from '#/agent/microCompaction/microCompactionOps';
import { AgentMicroCompactionService } from '#/agent/microCompaction/microCompactionService';
import { AgentLoopProjector } from '#/agent/loop/projector';
import { createStructureResolver } from '#/agent/loop/projectionPolicy';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { Event2 } from '#/app/event/event2';
import { type Event2Class } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { OrderedHookSlot } from '#/hooks';
import { IHostClock } from '#/os/interface/hostClock';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { type WireRecord } from '#/wire/record';
import { IWireService } from '#/wire/wire';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubLog } from '../../_base/log/stubs';
import { recordingWireLog, registerTestAgentWire, registerTestEventDispatcher } from '../../wire/stubs';

const DEFAULT_MARKER = '[Old tool result content cleared]';

function userMessage(text: string): ContextMessage {
  return { role: 'user', content: [{ type: 'text', text }], toolCalls: [] };
}

function toolMessage(text: string, toolCallId = 'call_1'): ContextMessage {
  return { role: 'tool', content: [{ type: 'text', text }], toolCalls: [], toolCallId };
}

function toolExchange(index: number, output: string): ContextMessage[] {
  const i = String(index);
  const toolCallId = `call_${i}`;
  return [
    userMessage(`lookup ${i}`),
    {
      role: 'assistant',
      content: [{ type: 'text', text: `calling Lookup ${i}` }],
      toolCalls: [
        { type: 'function', id: toolCallId, name: 'Lookup', arguments: `{"query":"item-${i}"}` },
      ],
    },
    toolMessage(output, toolCallId),
  ];
}

function textOf(message: ContextMessage | undefined): string {
  return message?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
}

function hasMarker(messages: readonly ContextMessage[]): boolean {
  return messages.some((message) => textOf(message) === DEFAULT_MARKER);
}

function toolTexts(messages: readonly ContextMessage[]): string[] {
  return messages.filter((message) => message.role === 'tool').map((message) => textOf(message));
}

interface UnitHarness {
  readonly svc: IAgentMicroCompactionService;
  readonly wire: IWireService;
  readonly dispatcher: IEventDispatcher;
  readonly agentState: IAgentStateService;
  readonly records: WireRecord[];
  readonly telemetryRecords: TelemetryRecord[];
  readonly hooks: IAgentLoopService['hooks'];
  readonly splice: (start: number, deleteCount: number) => void;
}

let flagEnabled = true;
let history: ContextMessage[];
let nowMs = 0;
let contextTokens = 0;
let maxContextTokens = 1000;

function createUnit(
  disposables: DisposableStore,
  config: Partial<MicroCompactionConfig> = {},
): UnitHarness {
  const ix = disposables.add(new TestInstantiationService());
  const records: WireRecord[] = [];
  const telemetryRecords: TelemetryRecord[] = [];
  const listeners = new Set<(event: Event2<any>) => void>();
  const eventBus: IEventBus = {
    _serviceBrand: undefined,
    publish: (event) => {
      for (const listener of listeners) listener(event);
    },
    subscribe: ((typeOrHandler: unknown, handler?: unknown) => {
      if (typeof typeOrHandler === 'function' && typeOrHandler.prototype !== undefined) {
        const cls = typeOrHandler as Event2Class<any, any>;
        const onEvent = handler as (event: Event2<any>) => void;
        const wrapper = (event: Event2<any>): void => {
          if (event instanceof cls) onEvent(event);
        };
        listeners.add(wrapper);
        return toDisposable(() => listeners.delete(wrapper));
      }
      const onEvent = typeOrHandler as (event: Event2<any>) => void;
      listeners.add(onEvent);
      return toDisposable(() => listeners.delete(onEvent));
    }) as IEventBus['subscribe'],
  };

  ix.stub(IFlagService, { enabled: () => flagEnabled });
  ix.stub(ILogService, stubLog());
  ix.stub(IAgentContextMemoryService, { get: () => history });
  ix.stub(ITelemetryService, recordingTelemetry(telemetryRecords));
  ix.stub(IAgentScopeContext, {
    _serviceBrand: undefined,
    agentId: 'test-agent',
    agentContext: { agentId: 'test-agent', generation: 0 },
    scope: () => 'agents/test-agent',
  } as never);
  ix.stub(ISessionTokenCountingService, { get: () => ({ size: contextTokens }) } as never);
  ix.stub(IAgentProfileService, {
    data: () => ({
      modelCapabilities: { max_input_tokens: maxContextTokens },
      thinkingLevel: 'medium',
    }),
    getModelWireName: () => 'kimi-test',
  } as never);
  const hooks = {
    onWillBeginStep: new OrderedHookSlot<never>(),
    onDidFinishStep: new OrderedHookSlot<never>(),
    onBeforeSubmitPrompt: new OrderedHookSlot<never>(),
  };
  ix.stub(IAgentLoopService, { hooks } as never);
  ix.stub(IHostClock, { now: () => new Date(nowMs) } as never);
  const wire = registerTestAgentWire(ix, 'wire/micro-compaction', {
    log: recordingWireLog(records),
    eventBus,
  });
  const dispatcher = registerTestEventDispatcher(ix);
  const agentState = ix.get(IAgentStateService);
  ix.set(IAgentMicroCompactionService, new SyncDescriptor(AgentMicroCompactionService));
  const svc = ix.get(IAgentMicroCompactionService);
  if (Object.keys(config).length > 0) {
    svc.setConfig(config);
  }
  return {
    svc,
    wire,
    dispatcher,
    agentState,
    records,
    telemetryRecords,
    hooks: hooks as unknown as IAgentLoopService['hooks'],
    splice: (start, deleteCount) =>
      void dispatcher.dispatch(
        new ContextSpliced({ agentId: 'test-agent', start, deleteCount, messages: [] }),
      ),
  };
}

describe('AgentMicroCompactionService', () => {
  let disposables: DisposableStore;

  beforeEach(() => {
    disposables = new DisposableStore();
    flagEnabled = true;
    history = [];
    nowMs = 0;
    contextTokens = 0;
    maxContextTokens = 1000;
  });

  afterEach(() => {
    disposables.dispose();
  });

  it('leaves messages untouched and claims nothing when no cutoff was applied', () => {
    const { svc, records, telemetryRecords } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'));

    expect(svc.compact(history)).toBe(history);
    expect(records.some((record) => record.type === 'micro_compaction.apply')).toBe(false);
    expect(
      telemetryRecords.filter((record) => record.event === 'micro_compaction_finished'),
    ).toEqual([]);
  });

  it('truncates old tool results below an applied cutoff', () => {
    const { svc, dispatcher } = createUnit(disposables, {
      keepRecentMessages: 4,
      minContentTokens: 1,
    });
    history.push(
      ...toolExchange(1, 'old result one'),
      ...toolExchange(2, 'middle result two'),
      ...toolExchange(3, 'recent result three'),
    );

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 5 }));
    const messages = svc.compact(history);
    expect(messages).toHaveLength(9);
    expect(textOf(messages[2])).toBe(DEFAULT_MARKER);
    expect(textOf(messages[5])).toBe('middle result two');
    expect(textOf(messages[8])).toBe('recent result three');
    expect(textOf(history[2])).toBe('old result one');
  });

  it('skips tool results below minContentTokens and truncates at the boundary', () => {
    const { svc, dispatcher } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 100,
    });
    history.push(...toolExchange(1, 'ok'), ...toolExchange(2, 'x'.repeat(400)));

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: history.length }));
    expect(toolTexts(svc.compact(history))).toEqual(['ok', DEFAULT_MARKER]);
  });

  it('skips non-tool messages and tool-shaped messages without a toolCallId', () => {
    const { svc, dispatcher } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'), {
      role: 'tool',
      content: [{ type: 'text', text: 'orphan tool-like output' }],
      toolCalls: [],
    });

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: history.length }));
    expect(toolTexts(svc.compact(history))).toEqual([DEFAULT_MARKER, 'orphan tool-like output']);
  });

  it('resets the cutoff to zero and only ever shrinks it', () => {
    const { svc, dispatcher } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 1,
    });
    history.push(
      ...toolExchange(1, 'result one'),
      ...toolExchange(2, 'result two'),
      ...toolExchange(3, 'result three'),
    );

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 7 }));
    expect(toolTexts(svc.compact(history))).toEqual([
      DEFAULT_MARKER,
      DEFAULT_MARKER,
      'result three',
    ]);

    svc.reset();
    expect(hasMarker(svc.compact(history))).toBe(false);

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 7 }));
    svc.reset(5);
    expect(toolTexts(svc.compact(history))).toEqual([DEFAULT_MARKER, 'result two', 'result three']);
    svc.reset(8);
    expect(toolTexts(svc.compact(history))).toEqual([DEFAULT_MARKER, 'result two', 'result three']);
  });

  it('clamps the cutoff via context.spliced undo events', () => {
    const { svc, dispatcher, splice } = createUnit(disposables, {
      keepRecentMessages: 2,
      minContentTokens: 1,
    });
    history.push(
      ...toolExchange(1, 'result one'),
      ...toolExchange(2, 'result two'),
      ...toolExchange(3, 'result three'),
    );
    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 7 }));
    expect(toolTexts(svc.compact(history))).toEqual([
      DEFAULT_MARKER,
      DEFAULT_MARKER,
      'result three',
    ]);

    splice(3, 6);
    expect(toolTexts(svc.compact(history))).toEqual([DEFAULT_MARKER, 'result two', 'result three']);

    splice(5, 1);
    expect(toolTexts(svc.compact(history))).toEqual([DEFAULT_MARKER, 'result two', 'result three']);
  });

  it('zeroes the cutoff on context clear and compaction via state folds', () => {
    const { svc, dispatcher, agentState } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'));

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 5 }));
    expect(agentState.get(microCompactionKey).cutoff).toBe(5);

    void dispatcher.dispatch(new ContextClear({ agentId: 'test-agent' }));
    expect(agentState.get(microCompactionKey).cutoff).toBe(0);

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 5 }));
    void dispatcher.dispatch(
      new ContextApplyCompaction({
        agentId: 'test-agent',
        summary: 'Summary.',
        compactedCount: 1,
      }),
    );
    expect(agentState.get(microCompactionKey).cutoff).toBe(0);
  });

  it('leaves messages unchanged when the flag is disabled', () => {
    flagEnabled = false;
    const { svc, dispatcher } = createUnit(disposables, {
      keepRecentMessages: 0,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'));

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: history.length }));
    expect(svc.compact(history)).toBe(history);
    expect(toolTexts(svc.compact(history))).toEqual(['result one']);
  });

  it('persists the cutoff as a wire record', () => {
    const { dispatcher, records } = createUnit(disposables, {
      keepRecentMessages: 2,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'), ...toolExchange(2, 'result two'));

    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 7 }));
    const record = records.findLast((candidate) => candidate.type === 'micro_compaction.apply');
    expect(record?.['cutoff']).toBe(7);
  });

  it('applies a cutoff and tracks micro_compaction_finished after a prompt-cache miss', async () => {
    const { svc, agentState, records, telemetryRecords, hooks } = createUnit(disposables, {
      keepRecentMessages: 2,
      minContentTokens: 1,
      cacheMissedThresholdMs: 1000,
      minContextUsageRatio: 0.5,
    });
    history.push(
      ...toolExchange(1, 'old result one'),
      ...toolExchange(2, 'middle result two'),
      ...toolExchange(3, 'recent result three'),
    );
    contextTokens = 900;

    await hooks.onDidFinishStep.run({} as never);
    nowMs += 5000;
    svc.detect();

    expect(agentState.get(microCompactionKey).cutoff).toBe(7);
    expect(records.some((record) => record.type === 'micro_compaction.apply')).toBe(true);
    const tracked = telemetryRecords.filter(
      (record) => record.event === 'micro_compaction_finished',
    );
    expect(tracked).toHaveLength(1);
    expect(tracked[0]?.properties).toMatchObject({
      cutoff: 7,
      previous_cutoff: 0,
      message_count: 9,
      cache_age_ms: 5000,
      truncated_tool_result_count: 2,
    });

    svc.detect();
    expect(
      telemetryRecords.filter((record) => record.event === 'micro_compaction_finished'),
    ).toHaveLength(1);
  });

  it('does not detect a cutoff before the first finished step', () => {
    const { svc, agentState, telemetryRecords } = createUnit(disposables, {
      keepRecentMessages: 2,
      minContentTokens: 1,
    });
    history.push(...toolExchange(1, 'result one'));
    contextTokens = 900;

    svc.detect();

    expect(agentState.get(microCompactionKey).cutoff).toBe(0);
    expect(
      telemetryRecords.filter((record) => record.event === 'micro_compaction_finished'),
    ).toEqual([]);
  });

  it('truncates old tool results in the outgoing request prefix', async () => {
    const { svc, dispatcher } = createUnit(disposables, { minContentTokens: 1 });
    void dispatcher.dispatch(new MicroCompactionApplied({ cutoff: 3 }));

    const projector = new AgentLoopProjector(
      () => {},
      (messages) => svc.compact(messages),
    );
    const resolver = createStructureResolver(projector);
    const request = {
      content: {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'q1' }] },
          {
            role: 'assistant',
            content: [],
            toolCalls: [{ type: 'function', id: 'call_1', name: 'Lookup', arguments: '{}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'old result one' }],
            toolCallId: 'call_1',
          },
          { role: 'user', content: [{ type: 'text', text: 'q2' }] },
          {
            role: 'assistant',
            content: [],
            toolCalls: [{ type: 'function', id: 'call_2', name: 'Lookup', arguments: '{}' }],
          },
          {
            role: 'tool',
            content: [{ type: 'text', text: 'recent result two' }],
            toolCallId: 'call_2',
          },
        ],
      },
    } as never;

    const resolved = await resolver.resolve(request, { appliedRecoveries: [] } as never);
    const rendered = JSON.stringify(resolved.content.messages);

    expect(rendered).toContain(DEFAULT_MARKER);
    expect(rendered).not.toContain('old result one');
    expect(rendered).toContain('recent result two');
  });
});
