import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  type ContentPart,
  type Message,
} from '@moonshot-ai/core/llm/message';
import type { LlmErrorMessage, LlmOutcome } from '@moonshot-ai/core/llm/response';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import { buildExternalToolDisplay, formatMessagesAsPriorContext } from '#/agent/acp/externalHarnessProjector';
import { ContextAppendMessage, ContextApplyCompaction } from '#/agent/contextMemory/contextFoldEvents';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ContextUndone } from '#/agent/undo/undoService';
import type { Event2 } from '#/app/event/event2';
import {
  IPluginBackendService,
  type IPluginAgentSessionHandle,
  type OpenPluginAgentSessionInput,
} from '#/features/plugin/app/pluginBackendService';
import type {
  PluginAgentCompactResult,
  PluginAgentSteerInput,
  PluginAgentSteerResult,
  PluginAgentTurnInput,
  PluginAgentTurnResult,
} from '#/features/plugin/app/uiContract';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IAgentTodoService } from '#/features/todo/todoService';
import type { TodoItem } from '#/features/todo/todoItem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

type CtorArgs = ConstructorParameters<typeof AcpTurnRunnerService>;

function stub<T>(value: object): T {
  return value as unknown as T;
}

class RecordingEventBus {
  private readonly handlers = new Map<string, Set<(event: Event2) => void>>();

  subscribe(typeOrClass: unknown, handler?: (event: Event2) => void): { dispose(): void } {
    if (typeof handler !== 'function') return { dispose: () => {} };
    const type =
      typeof typeOrClass === 'string'
        ? typeOrClass
        : (typeOrClass as { readonly type: string }).type;
    let set = this.handlers.get(type);
    if (set === undefined) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return {
      dispose: () => {
        set.delete(handler);
      },
    };
  }

  publish(event: Event2): void {
    this.emit(event);
  }

  emit(event: Event2): void {
    for (const handler of this.handlers.get(event.type) ?? []) handler(event);
  }
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

function makeConfig(): RequestConfigSnapshot {
  return {
    resolved: { modelAlias: 'example-agent', model: { maxContextSize: 200_000 } },
    params: { model: {} },
    systemPrompt: 'You are a helpful coding assistant.',
  } as unknown as RequestConfigSnapshot;
}

function makeModel(overrides?: Partial<Model>): Model {
  return {
    id: 'example-agent/default',
    aliases: ['example-agent/default'],
    protocol: 'openai',
    spec: { provider: 'agent', name: 'default', maxContextSize: 200_000 },
    endpoint: { baseUrl: 'plugin-agent://demo.plugin/example-agent' },
    providerType: 'agent',
    providerName: 'example-agent',
    ownerPluginId: 'demo.plugin',
    rawModelId: 'default',
    nativeContext: true,
    ...overrides,
  };
}

function doneMessage(outcome: LlmOutcome): Extract<LlmOutcome, { type: 'done' }>['message'] {
  expect(outcome.type).toBe('done');
  if (outcome.type !== 'done') throw new Error('expected done outcome');
  return outcome.message;
}

function failedError(outcome: LlmOutcome): LlmErrorMessage {
  expect(outcome.type).toBe('failed');
  if (outcome.type !== 'failed') throw new Error('expected failed outcome');
  return outcome.error;
}

function toolCallPart(outcome: LlmOutcome): { id: string; arguments: string } {
  const message = doneMessage(outcome);
  expect(message.toolCalls.length).toBe(1);
  const call = message.toolCalls[0]!;
  return { id: call.id, arguments: call.arguments ?? '' };
}

interface FakeSessionRecord {
  readonly openInput: OpenPluginAgentSessionInput;
  readonly turns: Array<Omit<PluginAgentTurnInput, 'signal'>>;
  readonly steers: PluginAgentSteerInput[];
  readonly compacts: Array<string | undefined>;
  cancelledCount: number;
  closed: boolean;
}

describe('AcpTurnRunnerService session controller bridge', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) await fn();
    }
  });

  function createHarness(options?: {
    hasSteer?: boolean;
    hasCompact?: boolean;
    hasCancel?: boolean;
    onSend?: (
      turn: Omit<PluginAgentTurnInput, 'signal'>,
      signal: AbortSignal | undefined,
      session: OpenPluginAgentSessionInput,
      record: FakeSessionRecord,
    ) => Promise<PluginAgentTurnResult>;
    onSteer?: (
      input: PluginAgentSteerInput,
      session: OpenPluginAgentSessionInput,
      record: FakeSessionRecord,
    ) => Promise<PluginAgentSteerResult>;
    onCompact?: (
      instruction: string | undefined,
      signal: AbortSignal | undefined,
      session: OpenPluginAgentSessionInput,
      record: FakeSessionRecord,
    ) => Promise<PluginAgentCompactResult>;
    onCancel?: (session: OpenPluginAgentSessionInput, record: FakeSessionRecord) => Promise<void>;
  }) {
    const bus = new RecordingEventBus();
    const dispatched: Event2[] = [];
    const replacedTodos: TodoItem[][] = [];
    const documents = new Map<string, unknown>();
    const sessions: FakeSessionRecord[] = [];
    let sessionSeq = 0;

    const store = {
      get: async (_scope: string, key: string) => documents.get(key),
      set: async (_scope: string, key: string, value: unknown) => {
        documents.set(key, value);
      },
      delete: async (_scope: string, key: string) => {
        documents.delete(key);
      },
    };

    const todoService = {
      replace: vi.fn(async (items: readonly TodoItem[]) => {
        replacedTodos.push([...items]);
      }),
    };

    const backendService = {
      openAgentSession: vi.fn(async (input: OpenPluginAgentSessionInput): Promise<IPluginAgentSessionHandle> => {
        sessionSeq += 1;
        const handleId = `handle_${sessionSeq}`;
        const record: FakeSessionRecord = {
          openInput: input,
          turns: [],
          steers: [],
          compacts: [],
          cancelledCount: 0,
          closed: false,
        };
        sessions.push(record);

        const defaultSend = async (
          turn: Omit<PluginAgentTurnInput, 'signal'>,
          signal: AbortSignal | undefined,
        ): Promise<PluginAgentTurnResult> => {
          const promptText = turn.prompt
            .map((b) => (b.type === 'text' ? b.text : `[image:${b.mimeType}]`))
            .join('\n');
          if (turn.wireModel === 'unavailable') {
            throw new Error('Unavailable model');
          }
          if (
            !turn.resetSession &&
            input.externalSessionId === 'missing_sess' &&
            record.turns.length === 1
          ) {
            return { sessionMissing: true };
          }
          if (promptText === 'advertise') {
            input.onEvent({ type: 'context_usage', usedTokens: 700, maxTokens: 8000 });
            return { externalSessionId: `sess_${sessionSeq}`, text: 'default ok', stopReason: 'end_turn' };
          }
          if (promptText.includes('SUMMARY_CANCEL_MARKER')) {
            const approval = await input.onRequestApproval({
              toolCallId: 'compact_perm_1',
              toolName: 'Read',
              description: 'Read file',
            });
            if (!approval.approved) {
              return { stopReason: 'cancelled' };
            }
            return { text: '<summary>unexpected</summary>', stopReason: 'end_turn' };
          }
          if (promptText.includes('LEGACY_SUMMARY')) {
            return {
              text: promptText.includes('unclosed') ? '<summary>Legacy summary' : 'Legacy summary',
              stopReason: 'end_turn',
            };
          }
          if (promptText.includes('SUMMARY_INVALID_MARKER')) {
            if (promptText.includes('tool_attempt')) {
              input.onEvent({ type: 'tool', id: 'tc_bad', name: 'Read', title: 'Read', status: 'in_progress' });
              input.onEvent({ type: 'tool', id: 'tc_bad', status: 'completed' });
              return { text: '<summary>bad</summary>', stopReason: 'end_turn' };
            }
            const text = promptText.includes('empty')
              ? '<summary>   </summary>'
              : promptText.includes('malformed')
                ? '<summary>   '
                : '<summary>partial</summary>';
            const stopReason = promptText.includes('truncated')
              ? 'max_tokens'
              : promptText.includes('refusal')
                ? 'refusal'
                : 'end_turn';
            return { text, stopReason };
          }
          if (promptText.includes('PROMPT_STRUCTURE_MARKER')) {
            return { text: '<summary>Structure summary ok</summary>', stopReason: 'end_turn' };
          }
          if (promptText.includes('AFTER_COMPACTION_USER_MARKER')) {
            return {
              externalSessionId: `sess_${sessionSeq}`,
              text: 'fresh post-compaction answer',
              stopReason: 'end_turn',
            };
          }
          if (promptText.includes('COMPACTION_BACKLOG_MARKER')) {
            input.onEvent({ type: 'tool', id: 'old_tc_1', name: 'Read', input: { path: 'old-1.txt' }, status: 'in_progress' });
            input.onEvent({ type: 'tool', id: 'old_tc_1', status: 'completed', outputText: '1' });
            input.onEvent({ type: 'tool', id: 'old_tc_2', name: 'Read', input: { path: 'old-2.txt' }, status: 'in_progress' });
            input.onEvent({ type: 'tool', id: 'old_tc_2', status: 'completed', outputText: '2' });
            input.onEvent({ type: 'tool', id: 'old_tc_3', name: 'Read', input: { path: 'old-3.txt' }, status: 'in_progress' });
            await new Promise<void>((resolve) => {
              if (signal?.aborted) {
                resolve();
                return;
              }
              signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { stopReason: 'cancelled' };
          }
          if (promptText.includes('NORMAL_MULTI_TOOL_MARKER')) {
            for (const [id, file] of [
              ['multi_tc_1', 'a.txt'],
              ['multi_tc_2', 'b.txt'],
              ['multi_tc_3', 'c.txt'],
            ] as const) {
              input.onEvent({ type: 'tool', id, name: 'Read', input: { path: file }, status: 'in_progress' });
              input.onEvent({ type: 'tool', id, status: 'completed', outputText: `read ${file}` });
            }
            return {
              externalSessionId: `sess_${sessionSeq}`,
              text: 'All three tools done.',
              stopReason: 'end_turn',
            };
          }
          if (promptText.includes('NORMAL_POLICY_RETRY_MARKER') || promptText.includes('MEDIA_REWRITTEN_PROMPT')) {
            if (!promptText.includes('MEDIA_REWRITTEN_PROMPT')) {
              throw new Error('provider rejected media payload');
            }
            return { text: 'normal turn recovered reply', stopReason: 'end_turn' };
          }
          return {
            externalSessionId: input.externalSessionId ?? `sess_${sessionSeq}`,
            text: 'default ok',
            stopReason: 'end_turn',
          };
        };

        return {
          handleId,
          pluginId: input.pluginId,
          providerId: input.providerId,
          hasSteer: options?.hasSteer ?? true,
          hasCompact: options?.hasCompact ?? true,
          hasCancel: options?.hasCancel ?? true,
          get isClosed() {
            return record.closed;
          },
          send: async (turn, signal) => {
            record.turns.push(turn);
            if (options?.onSend) return options.onSend(turn, signal, input, record);
            return defaultSend(turn, signal);
          },
          steer: async (steerInput) => {
            record.steers.push(steerInput);
            if (options?.onSteer) return options.onSteer(steerInput, input, record);
            return { handled: true };
          },
          compact: async (instruction, signal) => {
            record.compacts.push(instruction);
            if (options?.onCompact) return options.onCompact(instruction, signal, input, record);
            if (instruction === 'unsupported') return { unsupported: true };
            input.onEvent({ type: 'compaction', status: 'in_progress' });
            if (instruction === 'failed' || instruction === 'cancelled') {
              input.onEvent({ type: 'compaction', status: instruction });
              return {};
            }
            input.onEvent({ type: 'compaction', status: 'completed' });
            input.onEvent({ type: 'context_usage', usedTokens: 120, maxTokens: 8000 });
            return { externalSessionId: `compacted_${sessionSeq}` };
          },
          cancel: async () => {
            record.cancelledCount += 1;
            if (options?.onCancel) await options.onCancel(input, record);
          },
          close: async () => {
            record.closed = true;
          },
        };
      }),
    };

    const instantiation = {
      invokeFunction: (fn: (acc: { get: (id: unknown) => unknown }) => unknown) =>
        fn({
          get: (id: unknown) => {
            if (id === IAtomicDocumentStore) return store;
            if (id === IPluginBackendService) return backendService;
            if (id === IAgentTodoService) return todoService;
            throw new Error(`Unexpected service lookup: ${String(id)}`);
          },
        }),
    };

    const workDir = '/workspace/project';
    const service = new AcpTurnRunnerService(
      stub<CtorArgs[0]>({ agentId: 'main' } satisfies Partial<IAgentScopeContext>),
      stub<CtorArgs[1]>({ sessionId: 'test-session', workspaceId: 'ws-1', cwd: workDir, scope: (key: string) => key }),
      stub<CtorArgs[2]>({ workDir, additionalDirs: [] }),
      stub<CtorArgs[3]>({ mode: 'auto' }),
      stub<CtorArgs[4]>({
        dispatch: async (ev: Event2) => {
          dispatched.push(ev);
        },
      }),
      stub<CtorArgs[5]>({ subscribe: bus.subscribe.bind(bus), publish: bus.publish.bind(bus) }),
      stub<CtorArgs[6]>({ args: { nonInteractive: true } }),
      stub<CtorArgs[7]>(instantiation),
      undefined,
      stub<CtorArgs[9]>({ current: backendService, onDidChange: () => ({ dispose: () => {} }) }),
    );
    const model = makeModel();
    const baseRequester = service.createRequester(model, makeConfig());

    cleanups.push(async () => {
      await service.closeAll();
      service.dispose();
    });

    return {
      model,
      service,
      bus,
      dispatched,
      replacedTodos,
      sessions,
      baseRequester,
    };
  }

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'handles controller.compact terminal status: %s',
    async (status) => {
      const { service, baseRequester, sessions, model } = createHarness();
      const signal = new AbortController().signal;
      const messages: Message[] = [createUserMessage('advertise')];
      messages.push(doneMessage(await baseRequester.with({ content: { messages } }).generate({}, { signal })));
      const context = service.nativeContext(model, 'off');
      expect(context.usage).toEqual({ usedTokens: 700, maxTokens: 8000 });

      const [result] = await Promise.allSettled([context.compact(messages, signal, status)]);
      const pattern = status === 'cancelled' ? /cancelled/i : /confirm/i;
      const reason = expect.objectContaining({ message: expect.stringMatching(pattern) });
      expect(result).toEqual(
        status === 'completed'
          ? { status: 'fulfilled', value: true }
          : { status: 'rejected', reason },
      );
      expect(context.usage).toEqual(
        status === 'completed' ? { usedTokens: 120, maxTokens: 8000 } : undefined,
      );
      expect(context.compactingSince).toBeUndefined();
      expect(sessions[0]?.compacts).toEqual([status]);
    },
  );

  it('maps retry, todos, notification, reasoning, text, and usage events without breaking sync boundaries', async () => {
    const { service, baseRequester, dispatched, replacedTodos, sessions } = createHarness({
      onSend: async (turn, _signal, session) => {
        const text = turn.prompt.map((p) => (p.type === 'text' ? p.text : '')).join('');
        if (text === 'first') {
          session.onEvent({
            type: 'retry',
            attempt: 1,
            maxAttempts: 4,
            nextAttempt: 2,
            delayMs: 1500,
            error: { name: 'RateLimitError', message: '429 Too Many Requests', statusCode: 429 },
          });
          session.onEvent({
            type: 'todos',
            items: [
              { title: 'Inspect repository', status: 'done' },
              { title: 'Implement controller', status: 'in_progress' },
            ],
          });
          session.onEvent({
            type: 'notification',
            title: 'MCP Server Ready',
            body: 'Connected to local workspace tools.',
            severity: 'info',
          });
          session.onEvent({ type: 'reasoning', text: 'Thinking step 1.' });
          session.onEvent({ type: 'text', text: 'Streamed reply.' });
          session.onEvent({
            type: 'usage',
            inputTokens: 120,
            outputTokens: 45,
            cachedReadTokens: 30,
            cachedWriteTokens: 10,
          });
          return { externalSessionId: 'ext_sync_1', stopReason: 'end_turn' };
        }
        return { externalSessionId: 'ext_sync_1', text: 'Follow-up ok.', stopReason: 'end_turn' };
      },
    });

    const recordedEvents: string[] = [];
    const signal = new AbortController().signal;
    const messages: Message[] = [createUserMessage('first')];
    const outcome = await baseRequester.with({ content: { messages } }).generate(
      {},
      {
        signal,
        onEvent: (ev) => {
          if (ev.type === 'llm.retry' && ev.reason === 'backoff') {
            recordedEvents.push(`retry:${ev.failedAttempt}->${ev.nextAttempt}:${ev.delayMs}:${ev.error.message}`);
          } else if (ev.type === 'llm.requested') {
            recordedEvents.push(`requested:${ev.attempt}`);
          } else if (ev.type === 'llm.delta.part') {
            recordedEvents.push(`delta:${ev.part.type}`);
          }
        },
      },
    );

    const msg1 = doneMessage(outcome);
    expect(msg1.content).toEqual([
      { type: 'think', think: 'Thinking step 1.' },
      { type: 'text', text: 'Streamed reply.' },
    ]);
    expect(outcome.type === 'done' ? outcome.usage : undefined).toEqual({
      inputOther: 120,
      output: 45,
      inputCacheRead: 30,
      inputCacheCreation: 10,
    });
    expect(recordedEvents[0]).toBe('retry:1->2:1500:429 Too Many Requests');
    expect(recordedEvents).toContain('requested:2');
    expect(replacedTodos).toEqual([
      [
        { title: 'Inspect repository', status: 'done' },
        { title: 'Implement controller', status: 'in_progress' },
      ],
    ]);

    const appendedNotification = dispatched.find(
      (ev): ev is ContextAppendMessage => ev instanceof ContextAppendMessage,
    );
    expect(appendedNotification).toBeDefined();
    expect(appendedNotification!.message.origin?.kind).toBe('task');
    expect(textOf(appendedNotification!.message.content)).toContain('MCP Server Ready');

    // Notification message in conversation history must not invalidate syncBoundary on restart!
    messages.push(appendedNotification!.message, msg1);
    await service.closeAll();
    messages.push(createUserMessage('second'));
    const outcome2 = await baseRequester.with({ content: { messages } }).generate({}, { signal });
    expect(textOf(doneMessage(outcome2).content)).toBe('Follow-up ok.');
    expect(sessions).toHaveLength(2);
    expect(sessions[1]!.openInput.externalSessionId).toBe('ext_sync_1');
    expect(sessions[1]!.turns[0]).toMatchObject({
      resetSession: false,
      priorContext: '',
      prompt: [{ type: 'text', text: 'second' }],
    });
  });

  it('clears retry state when controller.send rejects after emitting retry', async () => {
    const { baseRequester } = createHarness({
      onSend: async (_turn, _signal, session) => {
        session.onEvent({
          type: 'retry',
          attempt: 1,
          maxAttempts: 2,
          delayMs: 500,
          error: { message: 'Temporary overload', statusCode: 503 },
        });
        throw new Error('Fatal upstream crash');
      },
    });
    const events: string[] = [];
    const outcome = await baseRequester
      .with({ content: { messages: [createUserMessage('boom')] } })
      .generate(
        {},
        {
          signal: new AbortController().signal,
          onEvent: (ev) => events.push(ev.type),
        },
      );
    expect(failedError(outcome).message).toBe('Fatal upstream crash');
    expect(events).toContain('llm.retry');
    expect(events.lastIndexOf('llm.requested')).toBeGreaterThan(events.indexOf('llm.retry'));
  });

  it('resumes with externalSessionId across restarts and rebuilds once when sessionMissing is returned', async () => {
    const { service, baseRequester, sessions } = createHarness({
      onSend: async (turn, _signal, session, record) => {
        const promptText = turn.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
        if (promptText === 'first') {
          return { externalSessionId: 'missing_sess', text: 'default ok', stopReason: 'end_turn' };
        }
        if (!turn.resetSession && session.externalSessionId === 'missing_sess' && record.turns.length === 1) {
          return { sessionMissing: true };
        }
        return { externalSessionId: 'rebuilt_sess', text: 'default ok', stopReason: 'end_turn' };
      },
    });
    const signal = new AbortController().signal;
    const messages: Message[] = [];
    const ask = async (text: string) => {
      messages.push(createUserMessage(text));
      const answer = doneMessage(await baseRequester.with({ content: { messages } }).generate({}, { signal }));
      expect(textOf(answer.content)).toBe('default ok');
      messages.push(answer);
    };

    await ask('first');
    await service.closeAll();
    await ask('second');

    expect(sessions).toHaveLength(2);
    expect(sessions[1]!.openInput.externalSessionId).toBe('missing_sess');
    expect(sessions[1]!.turns).toHaveLength(2);
    expect(sessions[1]!.turns[0]).toMatchObject({
      resetSession: false,
      priorContext: '',
      prompt: [{ type: 'text', text: 'second' }],
    });
    expect(sessions[1]!.turns[1]).toMatchObject({
      resetSession: true,
      prompt: [{ type: 'text', text: 'second' }],
    });
    expect(sessions[1]!.turns[1]!.priorContext).toMatch(/first[\s\S]*default ok/);
  });

  it.each([true, false])(
    'rebuilds full rewritten history after a failed model selection (restart: %s)',
    async (restart) => {
      const { baseRequester, service, model, sessions } = createHarness();
      const signal = new AbortController().signal;
      const messages: Message[] = [createUserMessage('first')];
      doneMessage(await baseRequester.with({ content: { messages } }).generate({}, { signal }));
      messages[0] = createUserMessage('advertise');
      messages.push(doneMessage(await baseRequester.with({ content: { messages } }).generate({}, { signal })));
      await service.closeAll();

      const unavailable = service.createRequester(
        { ...model, rawModelId: 'unavailable', spec: { ...model.spec, name: 'unavailable' } },
        makeConfig(),
      );
      messages.push(createUserMessage('next'));
      expect(failedError(await unavailable.with({ content: { messages } }).generate({}, { signal })).message).toContain(
        'Unavailable model',
      );
      expect(service.nativeContext(model, 'off').usage).toBeUndefined();
      if (restart) await service.closeAll();
      messages.push(createUserMessage('retry valid'));
      doneMessage(await baseRequester.with({ content: { messages } }).generate({}, { signal }));

      const lastTurn = sessions.at(-1)!.turns.at(-1)!;
      expect(lastTurn.resetSession).toBe(true);
      expect(lastTurn.priorContext).toMatch(/advertise[\s\S]*default ok[\s\S]*next/);
      expect(lastTurn.prompt).toEqual([{ type: 'text', text: 'retry valid' }]);
    },
  );

  it.each(['plain', 'unclosed'])('accepts a normally completed %s isolated summary without retrying', async (kind) => {
    const { baseRequester, sessions } = createHarness();
    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage(`LEGACY_SUMMARY ${kind}`)] },
        attributes: { kind: 'compaction' },
      })
      .generate({}, { signal: new AbortController().signal });
    expect(textOf(doneMessage(outcome).content)).toBe(kind === 'plain' ? 'Legacy summary' : '<summary>Legacy summary');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.openInput.sessionId).toContain('__compaction_');
    expect(sessions[0]!.closed).toBe(true);
  });

  it('auto-denies tool approvals during isolated summary compaction and stops cleanly', async () => {
    const { baseRequester, sessions } = createHarness();
    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage('SUMMARY_CANCEL_MARKER Output <summary>summary</summary> only.')] },
        attributes: { kind: 'compaction', turnId: 1 },
        policy: { retry: { maxAttemptsPerStep: 3 } },
      })
      .generate({}, { signal: new AbortController().signal });
    expect(outcome.type).toBe('aborted');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.turns).toHaveLength(1);
  });

  it.each(['empty', 'malformed', 'truncated', 'refusal', 'tool_attempt'])(
    'rejects %s isolated summaries without a second prompt',
    async (kind) => {
      const { baseRequester, sessions } = createHarness();
      const instruction = `SUMMARY_INVALID_MARKER ${kind} Summarize history inside <summary>...</summary>.`;
      const outcome = await baseRequester
        .with({ content: { messages: [createUserMessage(instruction)] }, attributes: { kind: 'compaction', turnId: 1 } })
        .generate({}, { signal: new AbortController().signal });
      expect(outcome.type).toBe('failed');
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.turns).toHaveLength(1);
    },
  );

  it('formats compaction prompts with instruction at both ends, filtered reminders, and clipped tool output', async () => {
    const { baseRequester, sessions } = createHarness();
    const instruction =
      'PROMPT_STRUCTURE_MARKER INSTRUCTION_HEAD_MARKER Summarize into <summary>...</summary> INSTRUCTION_TAIL_MARKER';
    const argText = 'a'.repeat(450);
    const argsJson = JSON.stringify({ path: argText });
    const toolText = `tool-head-${'x'.repeat(2500)}-TOOL_TAIL_MUST_BE_CLIPPED`;
    const messages: Message[] = [
      createUserMessage('Normal user launch plan question.'),
      createAssistantMessage([{ type: 'text', text: 'Reading a file.' }], [
        { type: 'function', id: 'call_args_1', name: 'Read', arguments: argsJson },
      ]),
      createToolMessage('call_args_1', toolText),
      createUserMessage('<system-reminder>REMINDER_NOISE_MUST_NOT_APPEAR</system-reminder>'),
      createUserMessage(instruction),
    ];

    const outcome = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'compaction', turnId: 1 } })
      .generate({}, { signal: new AbortController().signal });
    expect(outcome.type).toBe('done');

    const promptBlock = sessions[0]!.turns[0]!.prompt[0]!;
    const text = promptBlock.type === 'text' ? promptBlock.text : '';
    expect(text.endsWith(instruction)).toBe(true);
    expect(text.indexOf(instruction)).toBeGreaterThanOrEqual(0);
    expect(text.slice(0, text.indexOf(instruction)).length).toBeLessThan(300);

    const tStart = text.indexOf('<conversation_transcript>');
    const tEnd = text.indexOf('</conversation_transcript>');
    expect(tStart).toBeGreaterThan(0);
    expect(tEnd).toBeGreaterThan(tStart);
    const transcript = text.slice(tStart, tEnd);
    expect(transcript).not.toContain(instruction);
    expect(transcript).not.toContain('REMINDER_NOISE_MUST_NOT_APPEAR');
    expect(transcript).toContain('Normal user launch plan question.');
    expect(transcript).toContain('…[truncated]');
    expect(transcript).not.toContain('TOOL_TAIL_MUST_BE_CLIPPED');
    expect(transcript).toContain(toolText.slice(0, 2000));
    expect(transcript).not.toContain(toolText.slice(0, 2001));
    expect(transcript).toContain(argsJson.slice(0, 300));
    expect(transcript).not.toContain(argsJson.slice(0, 320));
  });

  it('merges idempotent tool snapshot events, publishes live ToolUpdated snapshots, and settles on terminal status', async () => {
    const { service, baseRequester, dispatched } = createHarness({
      onSend: async (_turn, _signal, session) => {
        session.onEvent({
          type: 'tool',
          id: 'snap_1',
          name: 'Edit',
          title: 'Patch config',
          kind: 'edit',
          input: { path: 'src/app.ts' },
          locations: [{ path: 'src/app.ts', line: 12 }],
          status: 'in_progress',
        });
        session.onEvent({
          type: 'tool',
          id: 'snap_1',
          outputText: 'patching line 12',
          diff: { path: 'src/app.ts', oldText: 'const a = 1;', newText: 'const a = 2;' },
          status: 'in_progress',
        });
        session.onEvent({
          type: 'tool',
          id: 'snap_1',
          outputText: 'patched successfully',
          status: 'completed',
        });
        session.onEvent({
          type: 'tool',
          id: 'snap_err',
          name: 'Bash',
          title: 'Run check',
          kind: 'execute',
          input: { command: 'pnpm check' },
          outputText: 'type error on line 4',
          isError: true,
        });
        return { persistence: 'persisted_snap_1', text: 'Done snapshots.', stopReason: 'end_turn' };
      },
    });

    const signal = new AbortController().signal;
    let messages: Message[] = [createUserMessage('apply snapshot tools')];
    const step1 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const call1 = doneMessage(step1).toolCalls[0]!;
    expect(call1.name).toBe('Edit');
    const handle1 = service.executeToolCall(call1, stub({ call: call1, turnId: 1, origin: 'loop', signal }));
    await handle1.wait();
    const snap1 = handle1.snapshot();
    expect(snap1.status).toBe('success');
    expect(JSON.stringify(snap1.result)).toContain('patched successfully');
    service.release(handle1.taskId);

    messages = [...messages, doneMessage(step1), createToolMessage(call1.id, 'patched successfully')];
    const step2 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const call2 = doneMessage(step2).toolCalls[0]!;
    expect(call2.name).toBe('Bash');
    const handle2 = service.executeToolCall(call2, stub({ call: call2, turnId: 1, origin: 'loop', signal }));
    await handle2.wait();
    const snap2 = handle2.snapshot();
    expect(snap2.status).toBe('failed');
    expect(JSON.stringify(snap2.result)).toContain('type error on line 4');
    service.release(handle2.taskId);

    messages = [...messages, doneMessage(step2), createToolMessage(call2.id, 'type error on line 4')];
    const step3 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    expect(textOf(doneMessage(step3).content)).toBe('Done snapshots.');
    expect(dispatched.length).toBeGreaterThan(0);
  });

  it('persists opaque persistence token across restarts and allows retrying after a failed turn', async () => {
    let failFirst = true;
    const { service, baseRequester, sessions } = createHarness({
      onSend: async (turn) => {
        if (failFirst) {
          failFirst = false;
          throw new Error('transient network failure');
        }
        return {
          persistence: turn.resetSession ? 'opaque_persist_v1' : `${turn.persistence}_cont`,
          text: turn.resetSession ? 'bootstrapped' : 'resumed cleanly',
          stopReason: 'end_turn',
        };
      },
    });
    const signal = new AbortController().signal;
    const m1: Message[] = [createUserMessage('hello world')];
    expect(failedError(await baseRequester.with({ content: { messages: m1 } }).generate({}, { signal })).message).toContain(
      'transient network failure',
    );
    await service.closeAll();

    const retryOut = await baseRequester.with({ content: { messages: m1 } }).generate({}, { signal });
    const reply1 = doneMessage(retryOut);
    expect(textOf(reply1.content)).toBe('bootstrapped');

    await service.closeAll();
    const m2: Message[] = [...m1, reply1, createUserMessage('follow up')];
    const contOut = await baseRequester.with({ content: { messages: m2 } }).generate({}, { signal });
    expect(textOf(doneMessage(contOut).content)).toBe('resumed cleanly');
    expect(sessions.at(-1)!.openInput.persistence).toBe('opaque_persist_v1');
    expect(sessions.at(-1)!.openInput.externalSessionId).toBe('opaque_persist_v1');
    expect(sessions.at(-1)!.turns[0]).toMatchObject({
      resetSession: false,
      priorContext: '',
      persistence: 'opaque_persist_v1',
      prompt: [{ type: 'text', text: 'follow up' }],
    });
  });

  it('deterministically trims over-budget priorContext keeping first user message and recent turns without extra LLM calls', () => {
    const messages: Message[] = [
      createUserMessage('PINNED_INITIAL_GOAL build dual-track external agent architecture'),
      createAssistantMessage([{ type: 'text', text: `EARLY_REPLY_1 ${'alpha '.repeat(400)}` }], []),
      createUserMessage('MIDDLE_TURN_2 explore old transport'),
      createAssistantMessage([{ type: 'text', text: `MIDDLE_REPLY_2 ${'beta '.repeat(400)}` }], []),
      createUserMessage('RECENT_TURN_3 finalize registerAcp contract'),
      createAssistantMessage([{ type: 'text', text: 'RECENT_REPLY_3 contract finalized cleanly' }], []),
    ];
    const trimmed = formatMessagesAsPriorContext(messages, true, 320);
    expect(trimmed).toContain('<prior_conversation_context>');
    expect(trimmed).toContain('PINNED_INITIAL_GOAL build dual-track external agent architecture');
    expect(trimmed).toContain('[...earlier conversation turns omitted to fit context budget...]');
    expect(trimmed).toContain('RECENT_TURN_3 finalize registerAcp contract');
    expect(trimmed).toContain('RECENT_REPLY_3 contract finalized cleanly');
    expect(trimmed).not.toContain('MIDDLE_TURN_2 explore old transport');
    expect(trimmed.endsWith('</prior_conversation_context>')).toBe(true);
  });

  it.each(['compaction', 'undo'] as const)(
    'cancels an in-flight external run on %s and resets the session without stale queued tools',
    async (change) => {
      const { service, bus, baseRequester, sessions } = createHarness();
      const signal = new AbortController().signal;
      const initialMessages = [createUserMessage('COMPACTION_BACKLOG_MARKER read three files')];
      const r1 = await baseRequester
        .with({ content: { messages: initialMessages }, attributes: { kind: 'loop', turnId: 1 } })
        .generate({}, { signal });
      const tc1 = toolCallPart(r1);
      expect(tc1.id).toBe('acp_1_old_tc_1');

      bus.emit(
        change === 'undo'
          ? new ContextUndone({ agentId: 'main', turns: 1 })
          : new ContextApplyCompaction({ agentId: 'main', summary: 'Summary of earlier tool work', compactedCount: 3 }),
      );
      const compactedMessages: Message[] = [
        createUserMessage('COMPACTED_SUMMARY_MARKER summary of earlier tool work'),
        createAssistantMessage([{ type: 'text', text: 'Kept tail assistant message.' }], []),
        createUserMessage('AFTER_COMPACTION_USER_MARKER continue'),
      ];
      const r2 = await baseRequester
        .with({ content: { messages: compactedMessages }, attributes: { kind: 'loop', turnId: 1 } })
        .generate({}, { signal });

      expect(doneMessage(r2).toolCalls).toEqual([]);
      expect(textOf(doneMessage(r2).content)).toBe('fresh post-compaction answer');
      expect(sessions[0]!.cancelledCount).toBeGreaterThanOrEqual(1);
      expect(sessions[0]!.turns[1]).toMatchObject({
        resetSession: true,
        prompt: [{ type: 'text', text: 'AFTER_COMPACTION_USER_MARKER continue' }],
      });
      expect(sessions[0]!.turns[1]!.priorContext).toContain('COMPACTED_SUMMARY_MARKER');
      expect(service.canHandleToolCall({ type: 'function', id: 'acp_1_old_tc_2', name: 'Read', arguments: '{}' })).toBe(
        false,
      );
      expect(service.canHandleToolCall({ type: 'function', id: 'acp_1_old_tc_3', name: 'Read', arguments: '{}' })).toBe(
        false,
      );
    },
  );

  it('reuses the active external run across normal tool steps of the same turn', async () => {
    const { bus, baseRequester, sessions } = createHarness();
    const signal = new AbortController().signal;
    let messages: Message[] = [createUserMessage('NORMAL_MULTI_TOOL_MARKER read a b c')];

    const r1 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const tc1 = toolCallPart(r1);
    expect(tc1.id).toBe('acp_1_multi_tc_1');
    expect(tc1.arguments).toContain('a.txt');

    bus.emit(new ContextApplyCompaction({ agentId: 'other-subagent', summary: 'Other agent summary', compactedCount: 1 }));
    messages = [...messages, doneMessage(r1), createToolMessage(tc1.id, 'contents a')];
    const r2 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const tc2 = toolCallPart(r2);
    expect(tc2.id).toBe('acp_1_multi_tc_2');

    messages = [...messages, doneMessage(r2), createToolMessage(tc2.id, 'contents b')];
    const r3 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const tc3 = toolCallPart(r3);
    expect(tc3.id).toBe('acp_1_multi_tc_3');

    messages = [...messages, doneMessage(r3), createToolMessage(tc3.id, 'contents c')];
    const r4 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    expect(doneMessage(r4).toolCalls).toEqual([]);
    expect(textOf(doneMessage(r4).content)).toBe('All three tools done.');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.turns).toHaveLength(1);
    expect(sessions[0]!.cancelledCount).toBe(0);
  });

  it('retains preview limits for legacy tools and sends full native handoffs for budgeting', () => {
    const args = 'a'.repeat(241);
    const output = 'b'.repeat(1201);
    const messages = [
      createAssistantMessage([], [{ type: 'function', name: 'Read', id: 'tool', arguments: args }]),
      createToolMessage('tool', output),
    ];
    const preview = formatMessagesAsPriorContext(messages);
    expect(preview).toContain(args.slice(0, 240));
    expect(preview).not.toContain(args);
    expect(preview).toContain(`${output.slice(0, 1200)}…[truncated]`);
    const full = formatMessagesAsPriorContext(messages, true);
    expect(full).toContain(args);
    expect(full).toContain(output);
  });

  it.each(['CommandLine', 'commandLine'])('shows %s without overriding command or cmd', (field) => {
    const state = { title: 'Bash', kind: 'execute', locations: [], contents: [] };
    const rawInput = { [field]: 'pwd', cwd: '/example' };
    expect(buildExternalToolDisplay({ ...state, rawInput })).toEqual({ kind: 'command', command: 'pwd', cwd: '/example' });
    for (const key of ['command', 'cmd']) {
      expect(buildExternalToolDisplay({ ...state, rawInput: { ...rawInput, [key]: 'date' } })).toMatchObject({
        command: 'date',
      });
    }
  });
});
