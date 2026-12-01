import { describe, expect, it } from 'bun:test';

import type { ILogService } from '#/_base/log/log';
import {
  ContextApplyCompaction,
  ContextSpliced,
} from '#/agent/contextMemory/contextEvents';
import { AgentContextMemoryService } from '#/agent/contextMemory/contextMemoryService';
import { contextMemoryKey } from '#/agent/contextMemory/contextOps';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IAgentStateService } from '#/agent/state/agentState';
import type { Event2 } from '#/app/event/event2';
import type { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import type { IEventDispatcher } from '#/state/eventDispatcher';

function userMessage(text: string): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    toolCalls: [],
    origin: { kind: 'user' },
  };
}

class FakeAgentState {
  readonly values = new Map<string, unknown>();

  contributeState(key: { readonly name: string; readonly initial: () => unknown }): {
    dispose(): void;
  } {
    this.values.set(key.name, key.initial());
    return { dispose: () => {} };
  }

  get(key: { readonly name: string }): unknown {
    return this.values.get(key.name);
  }

  set(key: { readonly name: string }, value: unknown): void {
    this.values.set(key.name, value);
  }

  onDidChange(): (listener: () => void) => { dispose(): void } {
    return () => ({ dispose: () => {} });
  }
}

interface Harness {
  readonly service: AgentContextMemoryService;
  readonly dispatched: Event2<any>[];
  readonly rebases: { length: number; tokens: number; measured: boolean }[];
  readonly warnings: string[];
  history(): readonly ContextMessage[];
  setHistory(messages: readonly ContextMessage[]): void;
}

function createHarness(
  dispatchImpl: (event: Event2<any>, harness: Harness) => Promise<void>,
): Harness {
  const state = new FakeAgentState();
  const dispatched: Event2<any>[] = [];
  const rebases: { length: number; tokens: number; measured: boolean }[] = [];
  const warnings: string[] = [];
  const log = {
    _serviceBrand: undefined,
    level: 'info',
    setLevel: () => {},
    flush: () => Promise.resolve(),
    error: () => {},
    info: () => {},
    debug: () => {},
    child: () => log,
    warn: (message: string) => {
      warnings.push(message);
    },
  } as unknown as ILogService;
  const tokenCounting = {
    _serviceBrand: undefined,
    estimateText: (text: string) => text.length,
    estimateMessage: () => 1,
    estimateMessages: (messages: readonly unknown[]) => messages.length,
    rebase: (_context: unknown, next: { length: number; tokens: number; measured: boolean }) => {
      rebases.push(next);
    },
  } as unknown as ISessionTokenCountingService;
  const dispatcher = {
    _serviceBrand: undefined,
    restorePhase: 'ready',
    dispatch: (event: Event2<any>) => {
      dispatched.push(event);
      return dispatchImpl(event, harness);
    },
  } as unknown as IEventDispatcher;
  const scopeContext = {
    _serviceBrand: undefined,
    agentId: 'main',
    agentContext: {},
  } as unknown as IAgentScopeContext;

  const service = new AgentContextMemoryService(
    dispatcher,
    scopeContext,
    tokenCounting,
    state as unknown as IAgentStateService,
    log,
  );

  const harness: Harness = {
    service,
    dispatched,
    rebases,
    warnings,
    history: () => state.get(contextMemoryKey) as readonly ContextMessage[],
    setHistory: (messages) => state.set(contextMemoryKey, [...messages]),
  };
  return harness;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AgentContextMemoryService dispatch outcomes', () => {
  it('skips the token rebase and the splice when the compaction dispatch fails', async () => {
    const h = createHarness(() => Promise.reject(new Error('fold failed')));
    h.setHistory([userMessage('one'), userMessage('two')]);

    h.service.applyCompaction({ summary: 'summary', compactedCount: 2, tokensBefore: 100 });
    await settle();

    expect(h.rebases).toEqual([]);
    expect(h.dispatched.filter((event) => event instanceof ContextSpliced)).toEqual([]);
    expect(h.history()).toHaveLength(2);
    expect(h.warnings).toContain('contextMemory.dispatchFailed');
  });

  it('rebases and publishes the splice in the same turn when the dispatch lands', () => {
    const h = createHarness((event, harness) => {
      if (event instanceof ContextApplyCompaction) {
        harness.setHistory([userMessage('summary')]);
      }
      return Promise.resolve();
    });
    h.setHistory([userMessage('one'), userMessage('two')]);

    h.service.applyCompaction({ summary: 'summary', compactedCount: 2, tokensBefore: 100 });

    expect(h.rebases).toHaveLength(1);
    expect(h.dispatched.filter((event) => event instanceof ContextSpliced)).toHaveLength(1);
  });

  it('defers the rebase and the splice until a queued dispatch applies', async () => {
    let release!: () => void;
    const queued = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = createHarness((event, harness) => {
      if (!(event instanceof ContextApplyCompaction)) return Promise.resolve();
      return queued.then(() => {
        harness.setHistory([userMessage('summary')]);
      });
    });
    h.setHistory([userMessage('one'), userMessage('two')]);

    h.service.applyCompaction({ summary: 'summary', compactedCount: 2, tokensBefore: 100 });
    expect(h.rebases).toEqual([]);
    expect(h.dispatched.filter((event) => event instanceof ContextSpliced)).toEqual([]);

    release();
    await settle();

    expect(h.rebases).toHaveLength(1);
    expect(h.dispatched.filter((event) => event instanceof ContextSpliced)).toHaveLength(1);
  });

  it('handles a rejected append dispatch instead of leaving an unhandled rejection', async () => {
    const h = createHarness(() => Promise.reject(new Error('append fold failed')));
    h.setHistory([]);

    h.service.append(userMessage('one'));
    await settle();

    expect(h.warnings).toContain('contextMemory.dispatchFailed');
  });
});
