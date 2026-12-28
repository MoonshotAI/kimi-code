import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  type ContentPart,
  type Message,
} from '@moonshot-ai/core/llm/message';
import type { LlmPolicy } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmErrorMessage, LlmOutcome } from '@moonshot-ai/core/llm/response';
import { afterEach, describe, expect, it } from 'vitest';

import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextEvents';
import { AcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import type { Event2 } from '#/app/event/event2';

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
    return { dispose: () => { set.delete(handler); } };
  }

  publish(event: Event2): void {
    this.emit(event);
  }

  emit(event: Event2): void {
    for (const handler of this.handlers.get(event.type) ?? []) handler(event);
  }
}

interface TraceEntry {
  readonly event: string;
  readonly sessionId?: string;
  readonly promptText?: string;
  readonly outcome?: { readonly outcome?: string; readonly optionId?: string } | null;
}

function buildFakeAcpScript(): string {
  return `import { appendFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const traceFile = process.env.ACP_TEST_TRACE_FILE;
const pendingClientCalls = new Map();
const pendingPrompts = new Map();
let nextClientId = 5000;
let sessionSeq = 0;

function record(entry) {
  if (traceFile) appendFileSync(traceFile, JSON.stringify(entry) + '\\n', 'utf8');
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function callClient(method, params) {
  const id = nextClientId++;
  return new Promise((resolve) => {
    pendingClientCalls.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}

function sendText(sessionId, text) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
}

function sendTool(sessionId, toolCallId, path) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'Read ' + path,
        kind: 'read',
        status: 'in_progress',
        rawInput: { path },
      },
    },
  });
}

function finishText(sessionId, id, text, stopReason) {
  pendingPrompts.delete(sessionId);
  sendText(sessionId, text);
  respond(id, { stopReason: stopReason || 'end_turn' });
}

async function handlePrompt(id, params) {
  const sessionId = params?.sessionId || '';
  const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
  const promptText = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\\n');
  record({ event: 'session/prompt', sessionId, promptText });
  pendingPrompts.set(sessionId, id);

  if (promptText.includes('SUMMARY_CANCEL_MARKER')) {
    const perm = await callClient('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'compact_perm_1', title: 'Read file', kind: 'read' },
      options: [
        { optionId: 'opt_allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'opt_reject_once', name: 'Reject once', kind: 'reject_once' },
      ],
    });
    record({ event: 'permission_result', outcome: perm?.outcome || null });
    if (!pendingPrompts.has(sessionId)) return;
    pendingPrompts.delete(sessionId);
    respond(id, { stopReason: 'cancelled' });
    return;
  }

  if (promptText.includes('SUMMARY_RETRY_MARKER')) {
    if (promptText.includes('CORRECTION_AFTER_INVALID_SUMMARY')) {
      finishText(sessionId, id, '<summary>Recovered summary content</summary>', 'end_turn');
    } else {
      finishText(sessionId, id, '<summary>   </summary>', 'end_turn');
    }
    return;
  }

  if (promptText.includes('PROMPT_STRUCTURE_MARKER')) {
    finishText(sessionId, id, '<summary>Structure summary ok</summary>', 'end_turn');
    return;
  }

  if (promptText.includes('AFTER_COMPACTION_USER_MARKER')) {
    finishText(sessionId, id, 'fresh post-compaction answer', 'end_turn');
    return;
  }

  if (promptText.includes('COMPACTION_BACKLOG_MARKER')) {
    sendTool(sessionId, 'old_tc_1', 'old-1.txt');
    sendTool(sessionId, 'old_tc_2', 'old-2.txt');
    sendTool(sessionId, 'old_tc_3', 'old-3.txt');
    pendingPrompts.delete(sessionId);
    respond(id, { stopReason: 'end_turn' });
    return;
  }

  if (promptText.includes('NORMAL_MULTI_TOOL_MARKER')) {
    sendTool(sessionId, 'multi_tc_1', 'a.txt');
    sendTool(sessionId, 'multi_tc_2', 'b.txt');
    sendTool(sessionId, 'multi_tc_3', 'c.txt');
    finishText(sessionId, id, 'All three tools done.', 'end_turn');
    return;
  }

  if (promptText.includes('NORMAL_POLICY_RETRY_MARKER') || promptText.includes('MEDIA_REWRITTEN_PROMPT')) {
    if (!promptText.includes('MEDIA_REWRITTEN_PROMPT')) {
      pendingPrompts.delete(sessionId);
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'provider rejected media payload' } });
      return;
    }
    finishText(sessionId, id, 'normal turn recovered reply', 'end_turn');
    return;
  }

  finishText(sessionId, id, 'default ok', 'end_turn');
}

function onFrame(msg) {
  if (msg.method === 'session/cancel' && msg.id === undefined) {
    const sid = msg.params?.sessionId || '';
    record({ event: 'session/cancel', sessionId: sid });
    const pendingId = pendingPrompts.get(sid);
    if (pendingId !== undefined) {
      pendingPrompts.delete(sid);
      respond(pendingId, { stopReason: 'cancelled' });
    }
    return;
  }
  if (msg.method !== undefined && msg.id !== undefined) {
    if (msg.method === 'initialize') {
      record({ event: 'initialize' });
      respond(msg.id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false },
        agentInfo: { name: 'fake-acp-agent', version: '1.0.0' },
      });
      return;
    }
    if (msg.method === 'session/new') {
      sessionSeq += 1;
      const sessionId = 'sess_' + sessionSeq;
      record({ event: 'session/new', sessionId });
      respond(msg.id, { sessionId });
      return;
    }
    if (msg.method === 'session/set_model') {
      respond(msg.id, {});
      return;
    }
    if (msg.method === 'session/prompt') {
      void handlePrompt(msg.id, msg.params);
      return;
    }
    respond(msg.id, {});
    return;
  }
  if (msg.id !== undefined && pendingClientCalls.has(msg.id)) {
    const resolve = pendingClientCalls.get(msg.id);
    pendingClientCalls.delete(msg.id);
    resolve(msg.result);
  }
}

const decoder = new StringDecoder('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
  let idx = buffer.indexOf('\\n');
  while (idx !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) {
      try {
        onFrame(JSON.parse(line));
      } catch {}
    }
    idx = buffer.indexOf('\\n');
  }
});
process.stdin.on('end', () => process.exit(0));
`;
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

function readTrace(file: string): TraceEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TraceEntry);
}

function makeConfig(): RequestConfigSnapshot {
  return {
    resolved: { modelAlias: 'example-acp', model: { maxContextSize: 200_000 } },
    params: { model: {} },
    systemPrompt: 'You are a helpful coding assistant.',
  } as unknown as RequestConfigSnapshot;
}

function makeModel(scriptPath: string, traceFile: string): Model {
  return {
    id: 'example-acp-model',
    aliases: ['example-acp-model'],
    protocol: 'openai',
    spec: { provider: 'example-acp', name: 'example-acp-model', maxContextSize: 200_000 },
    endpoint: { baseUrl: 'https://example.com/v1' },
    providerName: 'example-acp',
    rawModelId: 'example-acp-model',
    acpTransport: {
      kind: 'acp',
      command: process.execPath,
      args: [scriptPath],
      env: { ACP_TEST_TRACE_FILE: traceFile },
    },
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

describe('AcpTurnRunnerService compaction and run reset', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) await fn();
    }
  });

  async function harness(): Promise<{
    service: AcpTurnRunnerService;
    bus: RecordingEventBus;
    baseRequester: ReturnType<AcpTurnRunnerService['createRequester']>;
    readTrace: () => TraceEntry[];
  }> {
    const workDir = await mkdtemp(join(tmpdir(), 'acp-runner-test-'));
    const scriptPath = join(workDir, 'fake-acp-agent.mjs');
    const traceFile = join(workDir, 'trace.jsonl');
    await writeFile(scriptPath, buildFakeAcpScript(), 'utf8');
    const bus = new RecordingEventBus();
    const service = new AcpTurnRunnerService(
      stub<CtorArgs[0]>({ agentId: 'main' } satisfies Partial<IAgentScopeContext>),
      stub<CtorArgs[1]>({ sessionId: 'test-session', cwd: workDir }),
      stub<CtorArgs[2]>({ workDir, additionalDirs: [] }),
      stub<CtorArgs[3]>({ mode: 'auto' }),
      stub<CtorArgs[4]>({ dispatch: () => Promise.resolve() }),
      stub<CtorArgs[5]>({ subscribe: bus.subscribe.bind(bus), publish: bus.publish.bind(bus) }),
      stub<CtorArgs[6]>({ args: { nonInteractive: true } }),
      stub<CtorArgs[7]>({ invokeFunction: () => { throw new Error('unexpected DI lookup'); } }),
      undefined,
      undefined,
    );
    const model = makeModel(scriptPath, traceFile);
    const baseRequester = service.createRequester(model, makeConfig());
    cleanups.push(async () => {
      await service.closeAll();
      service.dispose();
      await rm(workDir, { recursive: true, force: true });
    });
    return {
      service,
      bus,
      baseRequester,
      readTrace: () => readTrace(traceFile),
    };
  }

  it('retries cancelled compaction prompts with backoff and rejects tool permissions without cancelling the turn', async () => {
    const { baseRequester, readTrace } = await harness();
    const instruction = 'SUMMARY_CANCEL_MARKER Output <summary>summary</summary> only.';
    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage(instruction)] },
        attributes: { kind: 'compaction', turnId: 1 },
        policy: { retry: { maxAttemptsPerStep: 3 } },
      })
      .generate({}, { signal: new AbortController().signal });

    expect(failedError(outcome)).toMatchObject({ kind: 'empty_response', rawFinishReason: 'cancelled', retryable: true });

    const entries = readTrace();
    const prompts = entries.filter((e) => e.event === 'session/prompt' && e.promptText?.includes('SUMMARY_CANCEL_MARKER'));
    expect(prompts).toHaveLength(3);
    const permissions = entries.filter((e) => e.event === 'permission_result');
    expect(permissions).toHaveLength(3);
    for (const entry of permissions) {
      expect(entry.outcome).toEqual({ outcome: 'selected', optionId: 'opt_reject_once' });
    }
  });

  it('validates empty summaries and applies recovery correction rewrite on the next attempt', async () => {
    const { baseRequester, readTrace } = await harness();
    const instruction = 'SUMMARY_RETRY_MARKER Summarize history inside <summary>...</summary>.';
    const correctionText = 'CORRECTION_AFTER_INVALID_SUMMARY: produce a non-empty <summary> block only.';
    let lastInvalidText = '';
    const policy: LlmPolicy = {
      retry: { maxAttemptsPerStep: 1 },
      validate: ({ message }) => {
        const text = textOf(message.content);
        lastInvalidText = text;
        if (/<summary>\s*<\/summary>/i.test(text)) {
          const error: LlmErrorMessage = {
            kind: 'provider',
            name: 'CompactionInvalidSummaryError',
            message: 'Summary block is empty.',
            retryable: false,
          };
          return error;
        }
        return undefined;
      },
      recoveries: [
        {
          propose: (ctx) => {
            if (ctx.error.kind !== 'provider' || ctx.appliedRecoveries.length > 0) return undefined;
            const followUp: Message[] = [
              createAssistantMessage([{ type: 'text', text: lastInvalidText }], []),
              createUserMessage(correctionText),
            ];
            return {
              strategy: 'compaction',
              action: 'reject_invalid_summary',
              rewrite: (request) => ({
                ...request,
                content: { ...request.content, messages: [...request.content.messages, ...followUp] },
              }),
            };
          },
        } satisfies LlmRecovery,
      ],
    };

    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage(instruction)] },
        attributes: { kind: 'compaction', turnId: 1 },
        policy,
      })
      .generate({}, { signal: new AbortController().signal });

    expect(textOf(doneMessage(outcome).content)).toContain('Recovered summary content');

    const prompts = readTrace().filter((e) => e.event === 'session/prompt' && e.promptText?.includes('SUMMARY_RETRY_MARKER'));
    expect(prompts).toHaveLength(2);
    const firstPrompt = prompts[0]!.promptText!;
    const secondPrompt = prompts[1]!.promptText!;
    expect(firstPrompt).not.toContain(correctionText);
    expect(secondPrompt).toContain(correctionText);
    expect(secondPrompt).toContain(instruction);
    const transcriptEnd = secondPrompt.indexOf('</conversation_transcript>');
    expect(transcriptEnd).toBeGreaterThan(0);
    expect(secondPrompt.lastIndexOf(correctionText)).toBeGreaterThan(transcriptEnd);
  });

  it('formats compaction prompts with instruction at both ends, filtered reminders, and clipped tool output', async () => {
    const { baseRequester, readTrace } = await harness();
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
      .with({
        content: { messages },
        attributes: { kind: 'compaction', turnId: 1 },
      })
      .generate({}, { signal: new AbortController().signal });
    expect(outcome.type).toBe('done');

    const prompt = readTrace().find(
      (e) => e.event === 'session/prompt' && e.promptText?.includes('PROMPT_STRUCTURE_MARKER'),
    )?.promptText;
    expect(prompt).toBeDefined();
    const text = prompt!;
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

  it('falls back to the last user message as instruction when none mentions summary tags', async () => {
    const { baseRequester, readTrace } = await harness();
    const lastUser = 'PROMPT_STRUCTURE_MARKER Fallback instruction without tag mention, keep exact wording';
    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage('Earlier real user turn.'), createUserMessage(lastUser)] },
        attributes: { kind: 'compaction', turnId: 1 },
      })
      .generate({}, { signal: new AbortController().signal });
    expect(outcome.type).toBe('done');

    const prompt = readTrace().find(
      (e) => e.event === 'session/prompt' && e.promptText?.includes('PROMPT_STRUCTURE_MARKER'),
    )?.promptText;
    expect(prompt).toBeDefined();
    expect(prompt!.endsWith(lastUser)).toBe(true);
    expect(prompt!.indexOf(lastUser)).toBeLessThan(prompt!.indexOf('<conversation_transcript>'));
    expect(prompt!.slice(prompt!.indexOf('<conversation_transcript>'), prompt!.indexOf('</conversation_transcript>'))).not.toContain(lastUser);
    expect(prompt!).toContain('Earlier real user turn.');
  });

  it('cancels an in-flight external run on compaction and starts a new session without old queued tool calls', async () => {
    const { service, bus, baseRequester, readTrace } = await harness();
    const signal = new AbortController().signal;
    const initialMessages = [createUserMessage('COMPACTION_BACKLOG_MARKER read three files')];
    const r1 = await baseRequester
      .with({ content: { messages: initialMessages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const tc1 = toolCallPart(r1);
    expect(tc1.id).toBe('acp_1_old_tc_1');

    bus.emit(new ContextApplyCompaction({ agentId: 'main', summary: 'Summary of earlier tool work', compactedCount: 3 }));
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

    const entries = readTrace();
    const oldPrompt = entries.find((e) => e.event === 'session/prompt' && e.promptText?.includes('COMPACTION_BACKLOG_MARKER'));
    const oldSessionId = oldPrompt!.sessionId!;
    const cancels = entries.filter((e) => e.event === 'session/cancel');
    expect(cancels.some((e) => e.sessionId === oldSessionId)).toBe(true);

    const newSessions = entries.filter((e) => e.event === 'session/new' && e.sessionId !== oldSessionId);
    expect(newSessions.length).toBeGreaterThanOrEqual(1);
    const newSessionId = newSessions.at(-1)!.sessionId!;
    const newPrompts = entries.filter((e) => e.event === 'session/prompt' && e.sessionId === newSessionId);
    expect(newPrompts).toHaveLength(1);
    expect(newPrompts[0]!.promptText).toContain('<prior_conversation_context>');
    expect(newPrompts[0]!.promptText).toContain('COMPACTED_SUMMARY_MARKER');
    expect(newPrompts[0]!.promptText).toContain('AFTER_COMPACTION_USER_MARKER');

    expect(service.canHandleToolCall({ type: 'function', id: 'acp_1_old_tc_2', name: 'Read', arguments: '{}' })).toBe(false);
    expect(service.canHandleToolCall({ type: 'function', id: 'acp_1_old_tc_3', name: 'Read', arguments: '{}' })).toBe(false);
  });

  it('reuses the active external run across normal tool steps of the same turn', async () => {
    const { bus, baseRequester, readTrace } = await harness();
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
    expect(tc2.arguments).toContain('b.txt');

    messages = [...messages, doneMessage(r2), createToolMessage(tc2.id, 'contents b')];
    const r3 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    const tc3 = toolCallPart(r3);
    expect(tc3.id).toBe('acp_1_multi_tc_3');
    expect(tc3.arguments).toContain('c.txt');

    messages = [...messages, doneMessage(r3), createToolMessage(tc3.id, 'contents c')];
    const r4 = await baseRequester
      .with({ content: { messages }, attributes: { kind: 'loop', turnId: 1 } })
      .generate({}, { signal });
    expect(doneMessage(r4).toolCalls).toEqual([]);
    expect(textOf(doneMessage(r4).content)).toBe('All three tools done.');

    const entries = readTrace();
    expect(entries.filter((e) => e.event === 'session/new')).toHaveLength(1);
    expect(entries.filter((e) => e.event === 'session/cancel')).toHaveLength(0);
    expect(entries.filter((e) => e.event === 'session/prompt')).toHaveLength(1);
  });

  it('runs request policy recoveries for normal ACP turns', async () => {
    const { baseRequester, readTrace } = await harness();
    const retryEvents: string[] = [];
    const policy: LlmPolicy = {
      retry: { maxAttemptsPerStep: 1 },
      recoveries: [
        {
          propose: (ctx) => {
            if (!ctx.error.message.includes('provider rejected media payload') || ctx.appliedRecoveries.length > 0) {
              return undefined;
            }
            return {
              strategy: 'media-degrade',
              action: 'degraded',
              rewrite: (request) => ({
                ...request,
                content: {
                  ...request.content,
                  messages: [...request.content.messages, createUserMessage('MEDIA_REWRITTEN_PROMPT without rejected media')],
                },
              }),
            };
          },
        } satisfies LlmRecovery,
      ],
    };

    const outcome = await baseRequester
      .with({
        content: { messages: [createUserMessage('NORMAL_POLICY_RETRY_MARKER inspect media')] },
        attributes: { kind: 'loop', turnId: 3 },
        policy,
      })
      .generate(
        {},
        {
          signal: new AbortController().signal,
          onEvent: (event) => {
            if (event.type === 'llm.retry') retryEvents.push(event.reason);
          },
        },
      );

    expect(textOf(doneMessage(outcome).content)).toBe('normal turn recovered reply');
    expect(retryEvents).toEqual(['recovery']);

    const prompts = readTrace().filter(
      (e) => e.event === 'session/prompt' && (e.promptText?.includes('NORMAL_POLICY_RETRY_MARKER') || e.promptText?.includes('MEDIA_REWRITTEN_PROMPT')),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[0]!.promptText).not.toContain('MEDIA_REWRITTEN_PROMPT');
    expect(prompts[1]!.promptText).toContain('MEDIA_REWRITTEN_PROMPT');
  });
});
