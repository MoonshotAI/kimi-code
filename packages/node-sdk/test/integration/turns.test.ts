import { Readable } from 'node:stream';

import type { ToolMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { ToolResult } from '@moonshot-ai/core/tool/types';
import { deferred, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, batch, call, edit, finishWith, held, say, think, updateGoal, withUsage, write, type Step } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { AgentLoopEvent, ISessionRequestAttributionService, IAgentEnvironmentService, IAgentLifecycleService, IAgentLoopService, IAgentToolExecutorService, IConfigService, IEventBus, IFileService, IFileSystemStorageService, ISessionMetadata, promptQueueState, type PromptOrigin } from '@moonshot-ai/agent-core-v2';
import { subscribeLegacyPromptEvents, subscribeLegacyTurnEvents, type ProjectedTurnEvent } from '#/v2/legacyTurnProjector';
import { FILE_MUTATION_NOTE } from '@moonshot-ai/agent-core-v2/agent/tools/fileMutation';
import { contextFromHistoryEntry } from '@moonshot-ai/agent-core-v2/wire/v1x';

import { recordingTelemetry, type TelemetryRecord } from '../../../agent-core-v2/test/app/telemetry/stubs';
import { createMapFs, stubPlanEnvironment } from '../../../agent-core-v2/test/features/plan/stubs';
import {
  agentService, configServices, createCommandRunner, execEnvServices, externalHookServices, openTestAgent, permissionModeServices, telemetryServices, useTestkitModel,
  type TestAgentContext, type TestAgentInput,
} from '../../../agent-core-v2/test/harness';

type Told<T extends ProjectedTurnEvent['type']> = Extract<ProjectedTurnEvent, { type: T }>;

const WAIT = { timeout: TIMEOUTS.wait };
const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let told: ProjectedTurnEvent[];
let promptLog: Array<{ readonly type: string } & Record<string, unknown>>;

afterEach(() => session.dispose());

const loop = () => session.get(IAgentLoopService);
const events = <T extends ProjectedTurnEvent['type']>(type: T, agentId = 'main') =>
  told.filter((event): event is Told<T> => event.type === type && event.agentId === agentId);

function follow(): void {
  told = [];
  promptLog = [];
  const agents = session.get(IAgentLifecycleService);
  const attribution = session.get(ISessionRequestAttributionService);
  const listen = (agentId: string) => {
    const handle = agents.handleOf(agentId)!;
    const bus = handle.accessor.get(IEventBus);
    const agentLoop = handle.accessor.get(IAgentLoopService);
    subscribeLegacyTurnEvents(bus, { agentId, turnSummary: (turnId) => attribution.turnSummary(agentId, turnId), onEvent: (event) => told.push(event) });
    subscribeLegacyPromptEvents(bus, {
      agentId,
      promptQueueState: (event) => promptQueueState(agentLoop, event),
      onEvent: (event) => {
        if (event.type === 'prompt.submitted') promptLog.push(event as unknown as { type: string } & Record<string, unknown>);
      },
    });
    bus.subscribe(AgentLoopEvent, ({ event }) => {
      if (event.type !== 'prompt.steered') return;
      const live = agentLoop.loop.state.turn;
      if (live === undefined || live.starting) return;
      for (const entry of event.messages ?? []) {
        const promptId = entry.attributes?.promptId;
        if (promptId === undefined) continue;
        promptLog.push({
          type: 'prompt.steered',
          ...(live.headPromptId === undefined ? {} : { activePromptId: live.headPromptId }),
          promptIds: [promptId],
          messageId: promptId,
        });
      }
    });
    agentLoop.onDidSettlePrompt((notice) => {
      if (notice.state === 'cancelled') {
        promptLog.push({ type: 'prompt.aborted', promptId: notice.promptId });
      } else {
        promptLog.push({ type: 'prompt.completed', promptId: notice.promptId, reason: notice.state });
      }
    });
  };
  listen('main');
  agents.onDidCreate(({ agentId }) => listen(agentId));
}

async function open(...inputs: TestAgentInput[]): Promise<void> {
  telemetry = [];
  session = await openTestAgent(permissionModeServices('yolo'), telemetryServices(recordingTelemetry(telemetry)), ...inputs, { model: model() });
  await session.restorePersisted();
  follow();
}

async function reopen(): Promise<void> {
  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
  follow();
}

type Input = Parameters<TestAgentContext['rpc']['prompt']>[0]['input'];
const text = (value: string): Input[number] => ({ type: 'text', text: value });

async function ask(message: string | Input, ...steps: Step[]): Promise<Told<'turn.ended'>> {
  model().script(...steps);
  await session.rpc.prompt({ input: typeof message === 'string' ? [text(message)] : message });
  await loop().settled();
  return events('turn.ended').at(-1)!;
}

const send = (promptId: string) => loop().submit({ role: 'user', content: [text(promptId)], attributes: { promptId, origin: { kind: 'user' } } });

async function untilAnswering(part: string, answer: Extract<Step, { kind: 'reply' }>, message: string): Promise<void> {
  model().script(held(part, answer, 1));
  await session.rpc.prompt({ input: [text(message)] });
  await expect.poll(() => events('assistant.delta').at(-1)?.delta, WAIT).toBe(part);
}

const client = (kind: string) =>
  kind.startsWith('prompt.')
    ? promptLog.filter((entry) => entry.type === kind)
    : session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === kind).map(({ args }) => args as Record<string, unknown>);
const conversation = () => model().requests('main').at(-1)!.view.messages.map(({ role, text: said }) => `${role}: ${said}`);
const tracked = (event: string) => telemetry.filter((record) => record.event === event).map(({ properties }) => properties);
const saved = async (kind: string) => (await session.persistedWireRecords()).filter(({ type }) => type === kind);
const savedSteps = async () => (await saved('context.append_loop_event')).map(({ event }) => event as Record<string, unknown>).filter(({ type }) => type === 'step.end');

it('a conversation goes on where it stopped after the session is opened again', async () => {
  await open();
  const reply1 = withUsage({ input: 20, output: 5 }, think(['Let me', ' see.'], say(['Hello', ' there.'])));
  const first = await ask('Hi', { ...reply1, headers: { 'x-trace-id': 'req-1' } });
  expect([...new Set(told.map(({ type }) => type))]).toEqual(['turn.prompt', 'turn.started', 'turn.step.started', 'thinking.delta', 'assistant.delta', 'turn.step.completed', 'turn.ended']);
  expect(events('turn.started')).toMatchObject([{ turnId: 0, promptId: expect.any(String), origin: { kind: 'user' }, prompt: 'Hi' }]);
  expect(events('thinking.delta').map(({ delta }) => delta)).toEqual(['Let me', ' see.']);
  expect(events('assistant.delta').map(({ delta }) => delta)).toEqual(['Hello', ' there.']);
  const [step] = events('turn.step.started');
  expect(events('turn.step.completed')).toMatchObject([{
    turnId: 0, step: 1, stepId: step!.stepId, finishReason: 'completed', usage: { inputOther: 20, output: 5 },
    llmFirstTokenLatencyMs: expect.any(Number), llmStreamDurationMs: expect.any(Number),
  }]);
  const by = { provider: 'openai', model: 'mock-model' };
  const last = { reason: 'completed', durationMs: expect.any(Number), replyModel: by, continuation: 'none' };
  expect(first).toMatchObject({ ...last, turnId: 0, requestId: 'req-1', modelSteps: [{ ...by, step: 1, role: 'step', requestId: 'req-1' }] });
  const rawArguments = '{ "query":  "moon", "limit": 1e3 }';
  const second = await ask('And you?', { ...call('Lookup', { query: 'moon', limit: 1000 }, { id: 'raw', invalid: true, rawArguments }), headers: { 'x-trace-id': 'req-2' } }, say('Fine.'));
  expect(second).toMatchObject({ ...last, turnId: 1, modelSteps: [{ ...by, step: 1, requestId: 'req-2' }, { ...by, step: 2 }] });
  expect(second.requestId).toBeUndefined();
  expect(tracked('turn_ended')).toMatchObject([{ turn_id: 0, reason: 'completed', request_id: 'req-1' }, { turn_id: 1, reason: 'completed' }]);
  const { history } = await session.rpc.getContext({});

  await reopen();
  expect((await session.rpc.getContext({})).history).toEqual(history);
  const third = await ask('Bye', say('Bye.'));
  expect(third).toMatchObject({ ...last, turnId: 2 });
  expect(conversation()).toEqual(['user: Hi', 'assistant: Hello there.', 'user: And you?', 'assistant: ', expect.stringContaining('Lookup'), 'assistant: Fine.', 'user: Bye']);
  expect(JSON.stringify(model().requests('main').at(-1)!.body)).toContain(JSON.stringify(rawArguments));
  const { type: _, time: __, ...ending } = JSON.parse(JSON.stringify(third)) as Told<'turn.ended'>;
  expect(await saved('turn.ended')).toMatchObject([{ turnId: 0, reason: 'completed', requestId: 'req-1' }, { turnId: 1 }, ending]);
  expect((await savedSteps())[0]).toMatchObject({ ...by, provider: 'test-provider', protocol: 'openai', step: 1, turnId: '0', requestId: 'req-1', finishReason: 'end_turn', usage: { inputOther: 20, output: 5 } });
});

it('file mutation notes reach the model, match the saved tool result, and survive reopening', async () => {
  const files = new Map([['/work/notes.md', 'alpha\n']]);
  await open(agentService(IAgentEnvironmentService, stubPlanEnvironment({ fs: createMapFs(files), tempDir: '/work/tmp' })));
  const coreEvents: LoopEmitted[] = [];
  const settledResults = new Map<string, ToolResult>();
  const subscription = session.get(IEventBus).subscribe(AgentLoopEvent, ({ event }) => {
    coreEvents.push(event);
    if (event.type !== 'tool.ended' || event.taskId === undefined) return;
    const result = session.get(IAgentToolExecutorService).handler(event.taskId)?.snapshot().result;
    if (result !== undefined) settledResults.set(event.toolCallId, result);
  });
  try {
    expect(await ask(
      'Update the notes.',
      write({ path: '/work/draft.md', content: 'one\n' }, { id: 'write_note' }),
      edit({ path: '/work/notes.md', old_string: 'alpha', new_string: 'beta' }, { id: 'edit_note' }),
      say('Done.'),
    )).toMatchObject({ reason: 'completed' });
    expect(files.get('/work/draft.md')).toBe('one\n');
    expect(files.get('/work/notes.md')).toBe('beta\n');

    const toolMessages = new Map<string, ToolMessage>();
    for (const event of coreEvents) {
      if (event.type !== 'message.appended' || event.source !== 'tool' || event.message?.role !== 'tool') continue;
      toolMessages.set(event.message.toolCallId, event.message);
    }
    const endedResults = new Map(
      coreEvents.flatMap((event) => {
        if (event.type !== 'tool.ended') return [];
        const { output, isError, note, durationMs } = event.outcome;
        return [[event.toolCallId, { output, isError, note, durationMs }] as const];
      }),
    );
    const wireResults = new Map(
      (await saved('context.append_loop_event')).flatMap(({ event }) => {
        const recorded = event as { type: string; toolCallId: string; result: { output: unknown; note?: string; durationMs?: number } };
        return recorded.type === 'tool.result' ? [[recorded.toolCallId, recorded.result] as const] : [];
      }),
    );

    for (const id of ['write_note', 'edit_note']) {
      const settled = settledResults.get(id)!;
      expect(settled.note).toBe(FILE_MUTATION_NOTE);
      expect(JSON.stringify(settled.content)).not.toContain(FILE_MUTATION_NOTE);
      const message = toolMessages.get(id)!;
      expect(message.attributes?.note).toBe(FILE_MUTATION_NOTE);
      expect(message.content).toEqual(settled.content);
      expect(JSON.stringify(message.content)).not.toContain(FILE_MUTATION_NOTE);
      expect(endedResults.get(id)).toMatchObject({ note: FILE_MUTATION_NOTE, durationMs: expect.any(Number) });
      expect(message.attributes?.durationMs).toBe(endedResults.get(id)?.durationMs);
      expect(JSON.stringify(endedResults.get(id)?.output)).not.toContain(FILE_MUTATION_NOTE);
      expect(wireResults.get(id)).toEqual(JSON.parse(JSON.stringify(endedResults.get(id))));
    }

    const nextRequest = model().requests('main').at(-1)!;
    const modelToolMessages = nextRequest.view.messages.filter((message) => message.role === 'tool');
    expect(modelToolMessages).toHaveLength(2);
    for (const message of modelToolMessages) {
      expect(message.text).toContain(FILE_MUTATION_NOTE);
      expect(message.parts.at(-1)).toEqual({ type: 'text', text: FILE_MUTATION_NOTE });
    }
    const providerBody = nextRequest.body as { messages?: readonly Record<string, unknown>[] };
    const providerToolMessages = (providerBody.messages ?? []).filter((message) => message['role'] === 'tool');
    expect(providerToolMessages).toHaveLength(2);
    for (const message of providerToolMessages) {
      expect(message).not.toHaveProperty('attributes');
      expect(JSON.stringify(message)).toContain(FILE_MUTATION_NOTE);
    }
    expect(JSON.stringify(providerBody.messages)).not.toContain('"attributes"');
    expect(JSON.stringify(providerBody.messages)).not.toContain('"note":');

    const liveHistory = loop().messages();
    const liveToolEntries = liveHistory.filter((message) => message.role === 'tool');
    expect(liveToolEntries).toHaveLength(2);
    for (const entry of liveToolEntries) {
      if (entry.role !== 'tool') continue;
      expect(entry.attributes?.note).toBe(FILE_MUTATION_NOTE);
      expect(JSON.stringify(entry.content)).not.toContain(FILE_MUTATION_NOTE);
      expect(entry.attributes?.durationMs).toBe(wireResults.get(entry.toolCallId)?.durationMs);
    }

    await reopen();
    expect(loop().messages().map((entry) => contextFromHistoryEntry(entry))).toEqual(
      liveHistory.map((entry) => contextFromHistoryEntry(entry)),
    );
  } finally {
    subscription.dispose();
  }
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const image = (url: string, extra: { id?: string; name?: string } = {}): Input[number] => ({ type: 'image_url', imageUrl: { url, ...extra } });

it('what the user changes while a turn runs applies from the next turn', async () => {
  const shared = { maxContextSize: 128_000, supportEfforts: ['low', 'high'], defaultEffort: 'low' };
  await open({ autoConfigure: false }, configServices(() => ({
    defaultModel: 'first',
    providers: {
      one: { type: 'kimi', apiKey: 'test-key', baseUrl: 'https://one.example.test/v1', customHeaders: { 'X-Custom': 'one' } },
      two: { type: 'openai', apiKey: 'test-key', baseUrl: 'https://two.example.test/v1', customHeaders: { 'X-Custom': 'two' } },
    },
    models: {
      first: { ...shared, provider: 'one', model: 'first-model', maxOutputSize: 4096, capabilities: ['thinking', 'tool_use', 'image_in'] },
      second: { ...shared, provider: 'two', model: 'second-model', maxOutputSize: 8192, capabilities: ['thinking', 'tool_use'] },
    },
    modelOverrides: { temperature: 0.2, topP: 0.7 },
  })));
  await session.rpc.setModel({ model: 'first' });
  await session.rpc.setThinking({ level: 'low' });
  await ask([text('Look.'), image(`data:image/png;base64,${png}`)], async () => {
    await session.rpc.setModel({ model: 'second' });
    await session.rpc.setThinking({ level: 'high' });
    await session.get(IConfigService).set('modelOverrides', { temperature: 0.9, topP: 0.4 });
    return withUsage({ input: 100, output: 10 }, bash('ls'));
  }, withUsage({ input: 200, output: 20 }, say('A dot.')));
  await ask('Again.', withUsage({ input: 300, output: 30 }, say('Still a dot.')));

  const requests = model().requests('main');
  const before = { model: 'first-model', max_completion_tokens: 4096, temperature: 0.2, top_p: 0.7, thinking: { effort: 'low' } };
  expect(requests.map(({ body }) => body)).toMatchObject([
    before, before, { model: 'second-model', max_tokens: 8192, temperature: 0.9, top_p: 0.4, reasoning_effort: 'high' },
  ]);
  expect(requests.map(({ headers }) => headers['x-custom'])).toEqual(['one', 'one', 'two']);
  expect(requests.map(({ headers }) => headers['x-msh-client-metadata'] !== undefined)).toEqual([true, true, false]);
  expect(requests.map(({ view }) => view.messages[0]!.parts[1])).toMatchObject([
    { type: 'image' }, { type: 'image' }, { type: 'text', text: expect.stringContaining('image omitted') },
  ]);
  expect(new Set(requests.map(({ view }) => JSON.stringify([view.system, view.tools]))).size).toBe(1);

  const by = (name: string, step = 1) => ({ model: name, provider: 'openai', step });
  expect(events('turn.ended')).toMatchObject([
    { modelSteps: [by('first-model'), by('first-model', 2)], replyModel: { model: 'first-model' } },
    { modelSteps: [by('second-model')], replyModel: { model: 'second-model' } },
  ]);
  expect((await session.rpc.getUsage({})).byModel).toMatchObject({ first: { inputOther: 300, output: 30 }, second: { inputOther: 300, output: 30 } });
  expect(tracked('turn_started')).toMatchObject([
    { turn_id: 0, model: 'first', provider_type: 'kimi', thinking_effort: 'low' }, { turn_id: 1, model: 'second', provider_type: 'openai', thinking_effort: 'high' },
  ]);
  expect(tracked('turn_ended')).toMatchObject([{ turn_id: 0, provider_type: 'kimi' }, { turn_id: 1, provider_type: 'openai' }]);
});

it('a turn says why it ended: blocked by the provider, cut off at the limit, without the tool call it announced, or in a loop', async () => {
  await open();
  const blocked = {
    reason: 'failed', interruptReason: 'filtered',
    error: { code: 'provider.filtered', name: 'ProviderFilteredError', message: 'Provider safety policy blocked the response.', details: { finishReason: 'filtered' }, retryable: false },
  };
  expect(await ask('One', finishWith('filtered', say('I must not')))).toMatchObject(blocked);
  expect(tracked('turn_interrupted')).toMatchObject([{ turn_id: 0, at_step: 1, interrupt_reason: 'filtered' }]);
  expect(tracked('turn_ended')).toMatchObject([{ reason: 'failed', error_type: 'provider.filtered' }]);
  expect(await ask('Two', finishWith({ raw: 'length' }, say('A long ans')))).toMatchObject({ reason: 'completed' });
  expect(await ask('Three', finishWith({ raw: 'tool_calls' }, say('Let me check.')))).toMatchObject({ reason: 'completed' });
  expect(await ask('Four', say('Sure.'))).toMatchObject({ reason: 'completed' });
  const liveFinishes = [
    { finishReason: 'filtered', providerFinishReason: 'filtered', rawFinishReason: 'content_filter' },
    { finishReason: 'truncated', providerFinishReason: 'truncated', rawFinishReason: 'length' },
    { finishReason: 'tool_calls', providerFinishReason: 'tool_calls', rawFinishReason: 'tool_calls' },
    { finishReason: 'completed', providerFinishReason: 'completed', rawFinishReason: 'stop' },
  ];
  const savedFinishes = [
    { finishReason: 'filtered', providerFinishReason: 'filtered', rawFinishReason: 'content_filter' },
    { finishReason: 'max_tokens', providerFinishReason: 'truncated', rawFinishReason: 'length' },
    { finishReason: 'other', providerFinishReason: 'tool_calls', rawFinishReason: 'tool_calls' },
    { finishReason: 'end_turn', providerFinishReason: 'completed', rawFinishReason: 'stop' },
  ];
  expect(events('turn.step.completed')).toMatchObject(liveFinishes);
  expect(await savedSteps()).toMatchObject(savedFinishes);
  expect(conversation()).toEqual(['user: One', 'assistant: I must not', 'user: Two', 'assistant: A long ans', 'user: Three', 'assistant: Let me check.', 'user: Four']);

  model().lane('subagent').script(bash('ls'), finishWith('truncated', say('There are')));
  await ask('Five', agent({ description: 'Count', prompt: 'Count the files.' }), say('It ran out of room.'));
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([expect.stringContaining('reason=max_tokens')]);
  expect(tracked('subagent_created')).toMatchObject([{ turn_id: 4 }]);

  const repeated = { reason: 'completed', stopReason: 'repeat_breaker' };
  expect(await ask('Six', ...Array.from({ length: 12 }, () => bash('ls')), finishWith('filtered', bash('ls')))).toMatchObject(repeated);
  const { interruptReason: _, ...ending } = blocked;
  const ends = await saved('turn.ended');
  expect([ends[0], ends.at(-1)]).toMatchObject([ending, repeated]);
});

it('reopening a conversation keeps the parent reply after a subagent hits its output limit', async () => {
  await open();
  model().lane('subagent').script(finishWith('truncated', say('There are')));
  const reply = 'The file count is incomplete.';
  const turn = await ask('Count the files.', agent({ description: 'Count', prompt: 'Count the files.' }), say(reply));
  expect(turn.reason).toBe('completed');
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([expect.stringContaining('reason=max_tokens')]);

  await reopen();
  const question = 'What did you find?';
  await ask(question, say('I could not finish the count.'));
  const followUp = model().requests('main').at(-1)!;
  expect(followUp.texts('user')).toContain(question);
  expect(followUp.texts('assistant').filter(Boolean)).toEqual([reply]);
});

it('the client is told what started each turn', async () => {
  await open();
  session.configure({ modelCapabilities: { image_in: true, video_in: false, tool_use: true, thinking: false, maxContextSize: 1_000_000 } });
  const file = await session.get(IFileService).save(Readable.from([Buffer.from(png, 'base64')]), 'photo.png', { mimeType: 'image/png' });
  const url = `kimi-file://${file.id}`;
  const report = { name: 'report.pdf', mediaType: 'application/pdf', size: 42, path: '/data/report.pdf' };
  model().lane('subagent').script(say('Three.'));
  model().script(agent({ description: 'Count', prompt: 'Count the files.' }), say('Done.'));
  loop().submit({
    role: 'user',
    content: [
      text('Look at'), text(' these'), image(url, { id: file.id, name: 'photo.png' }), image(url), image(url, { id: 'another' }),
      image(`data:image/png;base64,${png}`), { type: 'video_url', videoUrl: { url, name: 'clip.mp4' } }, { type: 'audio_url', audioUrl: { url } },
    ],
    attributes: { promptId: 'mine', origin: { kind: 'user', attachments: [report] } as PromptOrigin },
  });
  await loop().settled();
  expect(events('turn.started')).toMatchObject([{
    promptId: 'mine', prompt: 'Look at these', origin: { kind: 'user' },
    promptAttachments: [
      { kind: 'image', fileId: file.id, name: 'photo.png' }, { kind: 'image', fileId: file.id },
      { kind: 'video', fileId: file.id, name: 'clip.mp4' }, { kind: 'audio', fileId: file.id }, { kind: 'file', ...report },
    ],
  }]);
  const skill = { kind: 'skill_activation', activationId: 'check-1', skillName: 'check', trigger: 'user-slash', attachments: [report] } as PromptOrigin;
  model().script(say('Checked.'));
  loop().submit({ role: 'user', content: [text('Check it.')], attributes: { origin: skill } });
  await loop().settled();
  expect(events('turn.started')[1]).toMatchObject({ prompt: 'Check it.', origin: { kind: 'skill_activation', skillName: 'check' }, promptAttachments: [{ kind: 'file', ...report }] });
  const withSkill = { kind: 'user', skillActivations: [{ activationId: 'check-2', skillName: 'check' }] } as PromptOrigin;
  model().script(say('Checked again.'));
  loop().submit({ role: 'user', content: [text('How to check.'), text('Check this.')], attributes: { origin: withSkill } });
  await loop().settled();
  expect(conversation().at(-1)).toBe('user: How to check.Check this.');
  expect(events('turn.started')[2]!.prompt).toBe('Check this.');
  expect(client('prompt.submitted').at(-1)!['content']).toEqual([text('Check this.')]);
  const helper = told.find((event) => event.type === 'turn.started' && event.agentId !== 'main');
  expect(helper).toMatchObject({ turnId: 0, origin: { kind: 'system_trigger', name: 'subagent' }, prompt: expect.stringContaining('Count the files.') });
  expect(helper).not.toHaveProperty('promptAttachments');

  await session.rpc.createGoal({ objective: 'Ship it.' });
  told.length = 0;
  await ask('Ship it.', say('Working on it.'), updateGoal('complete'), say('Shipped.'));
  expect(events('turn.started')).toMatchObject([
    { turnId: 3, prompt: 'Ship it.', origin: { kind: 'user' } },
    { turnId: 4, prompt: expect.stringContaining('Continue working'), origin: { kind: 'system_trigger', name: 'goal_continuation' } },
    { turnId: 5 },
  ]);
  expect(events('turn.started')[0]).not.toHaveProperty('promptAttachments');
  expect(events('turn.started')[2]).not.toHaveProperty('prompt');
  expect(events('turn.step.completed').map(({ turnId, step, finishReason }) => [turnId, step, finishReason])).toEqual([[3, 1, 'completed'], [4, 1, 'tool_calls'], [5, 1, 'completed']]);
  expect(events('turn.ended').at(-1)).toMatchObject({ turnId: 5, reason: 'completed', continuation: 'none' });
  expect(events('turn.ended').map(({ stopReason }) => stopReason)).toEqual([undefined, undefined, undefined]);
});

it('an interrupted turn goes on without a new message when the user asks to continue', async () => {
  await open();
  await untilAnswering('Half of', { ...say(['Half of', ' the answer']), headers: { 'x-trace-id': 'req-stopped' } }, 'Write it.');
  expect(() => loop().continueTurn()).toThrow(expect.objectContaining({ code: 'session.busy' }));
  await session.rpc.cancel({});
  await loop().settled();
  expect(events('turn.step.interrupted')).toMatchObject([{ turnId: 0, step: 1, reason: 'aborted' }]);
  const stopped = events('turn.ended').at(-1)!;
  expect(stopped).toMatchObject({ turnId: 0, reason: 'cancelled', interruptReason: 'user_cancelled', continuation: 'none' });
  expect([stopped.error, stopped.requestId]).toEqual([undefined, undefined]);
  expect(await saved('turn.cancel')).toMatchObject([{ turnId: 0, target: 'active', reason: 'user_cancelled' }]);
  expect(await savedSteps()).toMatchObject([{ step: 1, finishReason: 'interrupted' }]);
  expect(tracked('turn_interrupted')).toMatchObject([{ turn_id: 0, at_step: 1, interrupt_reason: 'user_cancelled' }]);

  told.length = 0;
  const known = client('prompt.submitted').length;
  model().script(held('rest', say('the rest.')), say('And shorter.'));
  loop().continueTurn([{ role: 'user', content: [text('Go on.')], attributes: {} }]);
  await model().hold('rest').reached();
  expect(conversation()).toEqual(['user: Write it.', 'assistant: Half of', expect.stringContaining('interrupted by the user'), 'user: Go on.']);
  expect(client('prompt.submitted')).toHaveLength(known);
  expect(loop().snapshot().activePromptId).toBeUndefined();
  send('Shorter.');
  await loop().steer(['Shorter.']);
  await loop().settled();
  expect(client('prompt.steered')).toMatchObject([{ promptIds: ['Shorter.'] }]);
  expect(client('prompt.steered')[0]).not.toHaveProperty('activePromptId');
  expect(client('prompt.completed')).toMatchObject([{ promptId: 'Shorter.', reason: 'completed' }]);
  expect(conversation().at(-1)).toBe('user: Shorter.');
  expect(events('turn.ended')).toMatchObject([{ turnId: 1, continuation: 'turn' }, { turnId: 2, reason: 'completed', continuation: 'none' }]);
  expect(await saved('turn.prompt')).toMatchObject([{ turnId: 0, trigger: 'normal' }, { turnId: 1, trigger: 'continue', input: [] }, { turnId: 2, promptId: 'Shorter.' }]);

  model().script(held('retrying', say('retried.')));
  told.length = 0;
  const retrying = loop().retry();
  await model().hold('retrying').reached();
  expect(loop().snapshot().activePromptId).toBeUndefined();
  await session.rpc.cancel({});
  await retrying;
  expect(await saved('turn.cancel')).toMatchObject([
    { turnId: 0, target: 'active', reason: 'user_cancelled' },
    { turnId: 3, target: 'active', reason: 'user_cancelled' },
  ]);
  expect(events('turn.ended').at(-1)).toMatchObject({ turnId: 3, reason: 'cancelled', interruptReason: 'user_cancelled' });

  model().script(say('Short answer.'), held('continuing', say('resumed.')), say('Done.'));
  send('Base.');
  await loop().settled();
  told.length = 0;
  loop().continueTurn();
  await model().hold('continuing').reached();
  expect(loop().snapshot().activePromptId).toBeUndefined();
  send('Background note.');
  await loop().steer(['Background note.']);
  expect(loop().snapshot().activePromptId).toBeUndefined();
  expect(client('prompt.steered').at(-1)).toMatchObject({ promptIds: ['Background note.'] });
  expect(client('prompt.steered').at(-1)).not.toHaveProperty('activePromptId');
  model().hold('continuing').release();
  await loop().settled();
});

it('the model gets its own tool calls back unchanged, also after the session is opened again', async () => {
  await open({ autoConfigure: false }, configServices(() => ({
    providers: { gemini: { type: 'google-genai', apiKey: 'test-key', baseUrl: 'https://api.example.test' } },
    models: { gemini: { provider: 'gemini', model: 'gemini-model', maxContextSize: 1_000_000 } },
    defaultModel: 'gemini',
  })));
  await session.rpc.setModel({ model: 'gemini' });
  await ask('Look it up.', call('Lookup', { query: 'moon' }, { id: 'signed', invalid: true, extras: { thought_signature_b64: 'c2lnbmF0dXJl' } }), say('Done.'));
  const calls = () => (model().requests('main').at(-1)!.body as { contents: { parts: object[] }[] }).contents.flatMap(({ parts }) => parts.filter((part) => 'functionCall' in part));
  const before = calls();
  expect(before).toMatchObject([{ functionCall: { id: 'signed', name: 'Lookup', args: { query: 'moon' } }, thoughtSignature: 'c2lnbmF0dXJl' }]);
  await reopen();
  await ask('Again.', say('Done again.'));
  expect(calls()).toEqual(before);
});

it('a turn stops after the configured number of steps', async () => {
  await open({ initialConfig: { providers: {}, loopControl: { maxStepsPerTurn: 2 } } });
  expect(await ask('List it.', bash('ls'), bash('ls -a'))).toMatchObject({
    reason: 'failed', interruptReason: 'max_steps', error: { code: 'loop.max_steps_exceeded', details: { maxSteps: 2 }, message: expect.stringContaining('max_steps_per_turn') },
  });
  expect(tracked('turn_interrupted')).toMatchObject([{ at_step: 2, interrupt_reason: 'max_steps' }]);
  await session.get(IConfigService).set('loopControl', { maxStepsPerTurn: 3 });
  expect(await ask('Go on.', bash('ls'), bash('ls -a'), say('Done.'))).toMatchObject({ reason: 'completed' });
});

it('a call that could not start is not part of the conversation, so the user can go on after the turn failed', async () => {
  const files = { stat: async () => ({ isFile: true, isDirectory: false, size: 3 }), readBytes: async () => Buffer.from('old'), readText: async () => 'old', writeText: vi.fn(async () => {}) };
  await open(execEnvServices({ hostFs: files, processRunner: createCommandRunner('the command ran') }));
  const storage = session.get(IFileSystemStorageService);
  const store = storage.write.bind(storage);
  const full = vi.spyOn(storage, 'write').mockImplementation(async (scope, key, ...rest) => {
    if (key.startsWith('file-history/')) throw new Error('ENOSPC: no space left on device');
    await store(scope, key, ...rest);
  });
  const change = (content: string) => write({ path: '/work/notes.md', content });
  expect(await ask('Update the notes.', batch(bash('ls'), change('new')))).toMatchObject({ reason: 'failed', error: { message: expect.stringContaining('ENOSPC') } });
  expect(files.writeText).not.toHaveBeenCalled();
  const calls = (kind: string) => client(kind).map(({ toolCallId }) => toolCallId);
  expect(calls('tool.call.started')).toEqual(calls('tool.result'));
  const { history } = await session.rpc.getContext({});
  const known = [{ role: 'user' }, { role: 'assistant', toolCalls: [{ name: 'Bash' }] }, { role: 'tool' }];
  expect(history).toMatchObject(known);

  full.mockRestore();
  expect(await ask('Try again.', change('newer'), say('Done.'))).toMatchObject({ reason: 'completed' });
  const [again, done] = model().requests('main').slice(-2).map(({ view }) => view.messages);
  expect(again).toMatchObject([{ role: 'user' }, { role: 'assistant', calls: [{ name: 'Bash' }] }, { role: 'tool', text: expect.stringContaining('the command ran') }, { role: 'user', text: 'Try again.' }]);
  expect(done!.slice(0, 4)).toEqual(again);
  await reopen();
  expect((await session.rpc.getContext({})).history.slice(0, 3)).toEqual(history);
});

function longCommands(count = 1) {
  const commands = Array.from({ length: count }, () => ({ running: deferred(), finished: deferred<number>() }));
  const runner = createCommandRunner('the command ran');
  let started = 0;
  const spawn = async (...args: Parameters<typeof runner.spawn>) => {
    const { running, finished } = commands[started++]!;
    running.resolve();
    return { ...await runner.spawn(...args), wait: () => finished.promise };
  };
  return { commands, services: execEnvServices({ processRunner: { ...runner, spawn } }) };
}

it('the model hears that a command of the user moved to the background, and stops waiting for it when the user writes', async () => {
  const { commands: [make], services } = longCommands();
  await open(services);
  const command = session.rpc.runShellCommand({ command: 'make', commandId: 'typed' });
  await make!.running.promise;
  model().script(say('It goes on in the background.'));
  await session.rpc.detachTask({ taskId: String(client('shell.started')[0]!['taskId']) });
  expect(await command).toMatchObject({ backgrounded: true });
  await loop().settled();
  expect(events('turn.started')).toMatchObject([{ turnId: 0, origin: { kind: 'injection', variant: 'shell_command_backgrounded' } }]);
  expect(events('turn.ended')).toMatchObject([{ reason: 'completed' }]);
  expect(conversation()).toEqual(expect.arrayContaining([expect.stringContaining('make'), expect.stringContaining('moved to the background')]));

  model().script(call('TaskOutput', { timeout: 600 }), say('Not yet.'), say('It is built.'));
  send('Tell me when it is built.');
  await expect.poll(() => client('tool.call.started').at(-1)?.['name'], WAIT).toBe('TaskOutput');
  send('How far is it?');
  await loop().steer(['How far is it?']);
  await expect.poll(() => conversation().at(-1), WAIT).toBe('user: How far is it?');
  await loop().settled();
  make!.finished.resolve(0);
  await expect.poll(() => conversation().at(-1), WAIT).toContain('completed');
  await loop().settled();
  expect(events('turn.ended').at(-1)).toMatchObject({ reason: 'completed' });
  expect(client('prompt.completed')).toEqual(expect.arrayContaining(['Tell me when it is built.', 'How far is it?'].map((promptId) => expect.objectContaining({ promptId, reason: 'completed' }))));
});

it('taking a message back does not cut short what the model waits for later in the turn', async () => {
  const { commands: [build, lint], services } = longCommands(2);
  await open(services);
  model().script(bash({ command: 'build', run_in_background: true, description: 'Build' }), bash('lint'), call('TaskOutput', { timeout: 600 }), say('Both passed.'));
  send('Build and lint it.');
  await lint!.running.promise;
  await loop().notifyClient({ role: 'user', content: [text('Hurry.')], attributes: { promptId: 'Hurry.', origin: { kind: 'user' } } });
  expect(loop().cancel({ promptId: 'Hurry.' })).toBe(true);
  lint!.finished.resolve(0);
  await expect.poll(() => client('tool.call.started').map(({ name }) => name), WAIT).toEqual(['Bash', 'Bash', 'TaskOutput']);
  build!.finished.resolve(0);
  await loop().settled();
  expect(model().requests('main').at(-1)!.texts('tool').slice(1)).toEqual([expect.stringContaining('the command ran'), expect.stringContaining('output_status: completed')]);
  expect(conversation().filter((message) => message.startsWith('user:'))).toEqual(['user: Build and lint it.', expect.stringContaining('Build completed.')]);
});

it('a message can be taken back until it has been answered', async () => {
  const [checking, checked] = [deferred(), deferred()];
  const { commands: [command], services } = longCommands();
  await open(services, externalHookServices({
    trigger: async (event, { inputData } = {}) => {
      const prompt = event === 'UserPromptSubmit' ? JSON.stringify(inputData) : '';
      if (prompt.includes('refused')) return [{ action: 'block' as const, reason: 'Not this one.' }];
      if (!prompt.includes('while a script checks it')) return [];
      checking.resolve();
      await checked.promise;
      return [{ action: 'allow' as const, message: 'from the hook' }];
    },
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  expect(loop().cancel()).toBe(false);
  send('while a script checks it');
  await checking.promise;
  expect(loop().cancel()).toBe(true);
  checked.resolve();
  await loop().settled();
  expect([told, model().requests()]).toEqual([[], []]);
  expect(loop().snapshot()).toMatchObject({ state: 'idle', queue: [], hasPendingRequests: false });

  model().script(bash('sleep'), say('Answered.'));
  send('first');
  await command!.running.promise;
  send('while it waits');
  expect(loop().cancel({ promptId: 'while it waits' })).toBe(true);
  await loop().notifyClient({ role: 'user', content: [text('after it was sent into the turn')], attributes: { promptId: 'sent', origin: { kind: 'user' } } });
  expect(tracked('input_steer')).toMatchObject([{ parts: 1 }]);
  expect(loop().cancel({ promptId: 'sent' })).toBe(true);
  command!.finished.resolve(0);
  await loop().settled();
  expect(events('turn.ended')).toMatchObject([{ turnId: 0, reason: 'completed' }]);
  expect(conversation()).toEqual(['user: first', 'assistant: ', expect.stringContaining('the command ran')]);
  send('refused');
  await loop().settled();
  expect(client('prompt.completed').at(-1)).toMatchObject({ promptId: 'refused', reason: 'blocked' });
  await session.get(ISessionMetadata).update({});
  expect(await session.get(ISessionMetadata).read()).toMatchObject({ title: 'first', lastPrompt: 'first' });

  model().script(held('cut short', say('Never read.')), held('the answer', say('Never read.')), say('Answered as well.'));
  send('second');
  await model().hold('cut short').reached();
  expect(loop().cancel({ turnId: 0 })).toBe(false);
  send('seen by the model');
  await loop().steer(['seen by the model']);
  await model().hold('the answer').reached();
  send('third');
  expect(loop().cancel({ promptId: 'seen by the model' })).toBe(true);
  expect(loop().cancel()).toBe(true);
  await loop().settled();
  expect(events('turn.ended').slice(-2)).toMatchObject([{ reason: 'cancelled', interruptReason: 'user_cancelled' }, { reason: 'completed' }]);
  expect(conversation().at(-1)).toBe('user: third');
  await expect(loop().steer(['third'])).rejects.toMatchObject({ code: 'prompt.not_found' });
  for (const promptId of ['seen by the model', 'unknown']) expect(() => loop().cancel({ promptId })).toThrow(expect.objectContaining({ code: 'prompt.not_found' }));
  expect(client('prompt.aborted').map(({ promptId }) => promptId)).toEqual(['while a script checks it', 'while it waits', 'sent', 'seen by the model']);
  expect((await saved('turn.prompt')).map(({ promptId }) => promptId)).toEqual(['first', 'second', 'seen by the model', 'third']);
  expect(await saved('turn.cancel')).toMatchObject([{ target: 'active', reason: 'user_cancelled' }]);
});

it('reports an idle snapshot inside synchronous AgentLoopEvent turn.ended listeners', async () => {
  await open();
  const snapshots: Array<{
    state: string;
    activeTurnId: number | undefined;
    activePromptId: string | undefined;
    turn: unknown;
    activeRequestId: string | undefined;
  }> = [];
  const sub = session.get(IEventBus).subscribe(AgentLoopEvent, (envelope) => {
    if (envelope.event.type !== 'turn.ended') return;
    const snap = loop().snapshot();
    snapshots.push({
      state: snap.state,
      activeTurnId: snap.activeTurnId,
      activePromptId: snap.activePromptId,
      turn: snap.turn,
      activeRequestId: snap.activeRequestId,
    });
  });
  try {
    await ask('ping', say('pong'));
  } finally {
    sub.dispose();
  }
  expect(snapshots).toEqual([
    {
      state: 'idle',
      activeTurnId: undefined,
      activePromptId: undefined,
      turn: undefined,
      activeRequestId: undefined,
    },
  ]);
});
