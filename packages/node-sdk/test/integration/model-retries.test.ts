import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { disconnect, held, httpError, say, streamError, withUsage, type Step } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { IAgentLoopService, IConfigService, IEventBus, ISessionRequestAttributionService } from '@moonshot-ai/agent-core-v2';
import { subscribeLegacyPromptEvents, type ProjectedPromptEvent } from '#/v2/legacyPromptProjector';
import { subscribeLegacyTurnEvents, type ProjectedTurnEvent } from '#/v2/legacyTurnProjector';

import { recordingTelemetry, type TelemetryRecord } from '../../../agent-core-v2/test/app/telemetry/stubs';
import { configServices, logServices, openTestAgent, telemetryServices, useTestkitModel, type TestAgentContext, type TestAgentInput } from '../../../agent-core-v2/test/harness';

type ILogger = Parameters<typeof logServices>[0];
type LogPayload = Parameters<ILogger['warn']>[1];

type Told<T extends ProjectedTurnEvent['type']> = Extract<ProjectedTurnEvent, { type: T }>;

const WAIT = { timeout: TIMEOUTS.wait };
const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let told: ProjectedTurnEvent[];
let promptTold: ProjectedPromptEvent[];

let waiting: boolean;

beforeEach(() => {
  waiting = false;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await session.dispose();
});

const loop = () => session.get(IAgentLoopService);
const events = <T extends ProjectedTurnEvent['type']>(type: T) => told.filter((event): event is Told<T> => event.type === type);

async function open(...inputs: TestAgentInput[]): Promise<void> {
  telemetry = [];
  told = [];
  promptTold = [];
  session = await openTestAgent(
    telemetryServices(recordingTelemetry(telemetry)), { initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 2 } } }, ...inputs, { model: model() },
  );
  await session.restorePersisted();
  subscribeLegacyTurnEvents(session.get(IEventBus), {
    agentId: 'main',
    turnSummary: (turnId) => session.get(ISessionRequestAttributionService).turnSummary('main', turnId),
    onEvent: (event) => {
      told.push(event);
      if (event.type === 'turn.step.retrying' && !waiting) setImmediate(() => vi.advanceTimersByTime(event.delayMs));
    },
  });
  subscribeLegacyPromptEvents(session.get(IEventBus), {
    agentId: 'main',
    loop: session.get(IAgentLoopService),
    onEvent: (event) => promptTold.push(event),
  });
}

async function ask(text: string, ...steps: Step[]): Promise<Told<'turn.ended'>> {
  model().script(...steps);
  await session.rpc.prompt({ input: [{ type: 'text', text }] });
  await loop().settled();
  return events('turn.ended').at(-1)!;
}

const client = (kind: string): unknown[] => kind.startsWith('prompt.')
  ? promptTold.filter((event) => event.type === kind)
  : session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === kind).map(({ args }) => args);
const isAgentsMdReminder = (text: string) => text.startsWith('<system-reminder>') && text.includes('# Project information');
const conversation = () =>
  model()
    .requests('main')
    .at(-1)!
    .view.messages.filter(({ text }) => !isAgentsMdReminder(text))
    .map(({ role, text: said }) => `${role}: ${said}`);
const tracked = (event: string) => telemetry.filter((record) => record.event === event).map(({ properties }) => properties);
const savedSteps = async (kind: string) => (await session.persistedWireRecords()).filter(({ type }) => type === 'context.append_loop_event').map(({ event }) => event as Record<string, unknown>).filter(({ type }) => type === kind);

it('a reply that breaks off is asked for again, and nothing of the first half is left', async () => {
  await open();
  const answering = ask('Hi', streamError(withUsage({ input: 7, output: 3 }, { ...say('Half of'), headers: { 'x-trace-id': 'req-broken' } }), { status: 429, message: 'Slow down.' }), held('again', withUsage({ input: 11, output: 5 }, say('The whole answer.'))));
  await model().hold('again').reached();
  expect(loop().snapshot().turn).toEqual({ turnId: 0, phase: 'running', step: 1, stepId: events('turn.step.started')[0]!.stepId, ending: false, activeToolCalls: [], since: expect.any(Number) });
  const released = Date.now();
  model().hold('again').release();
  const ended = await answering;
  const [first, again] = model().requests('main');
  expect(again!.rawBody).toBe(first!.rawBody);
  const at = { turnId: 0, step: 1, stepId: events('turn.step.started')[0]!.stepId };
  expect(told.filter(({ type }) => type !== 'turn.prompt' && type !== 'turn.started' && type !== 'thinking.delta')).toMatchObject([
    { ...at, type: 'turn.step.started' }, { type: 'assistant.delta', delta: 'Half of' },
    { ...at, type: 'turn.step.stream_reset' }, { ...at, type: 'turn.step.retrying', failedAttempt: 1, nextAttempt: 2, maxAttempts: 2, delayMs: expect.any(Number), errorMessage: 'Slow down.' },
    { ...at, type: 'turn.step.started' }, { type: 'assistant.delta', delta: 'The whole answer.' },
    { ...at, type: 'turn.step.completed', usage: { inputOther: 11, output: 5 } }, { type: 'turn.ended', reason: 'completed' },
  ]);
  expect([ended.requestId, ended.modelSteps!.map(({ requestId }) => requestId)]).toEqual([undefined, [undefined]]);
  expect(tracked('turn_ended')).toMatchObject([{ reason: 'completed' }]);
  expect(tracked('turn_ended')[0]).not.toHaveProperty('request_id');
  expect(tracked('api_error')).toEqual([]);
  expect(await savedSteps('step.begin')).toMatchObject([{ uuid: at.stepId, step: 1 }]);
  const [saved, ...more] = await savedSteps('step.end');
  expect([saved, more]).toMatchObject([{ uuid: at.stepId, step: 1, finishReason: 'end_turn', usage: { inputOther: 11, output: 5 } }, []]);
  expect(saved!['requestId']).toBeUndefined();
  const [part] = await savedSteps('content.part');
  expect(part!['startedAt']).toBeGreaterThanOrEqual(released);
  await ask('Again', say('Hello.'));
  expect(conversation()).toEqual(['user: Hi', 'assistant: The whole answer.', 'user: Again']);
});

it('a request the provider rejects for its shape is repaired and sent at once', async () => {
  await open();
  expect(await ask('Hi', httpError(400, { message: 'text content blocks must be non-empty', requestId: 'req-rejected' }), say('Hello.'))).toMatchObject({ reason: 'completed', modelSteps: [{ step: 1 }] });
  expect(events('turn.step.retrying')).toEqual([]);
  const { stepId } = events('turn.step.started')[0]!;
  expect(events('turn.step.stream_reset')).toMatchObject([{ turnId: 0, step: 1, stepId }]);
  expect(events('turn.step.started')).toMatchObject([{ step: 1, stepId }, { step: 1, stepId }]);
  expect(events('turn.ended')[0]!.requestId).toBeUndefined();
  expect(await savedSteps('step.end')).toMatchObject([{ step: 1, finishReason: 'end_turn' }]);
});

it('when every attempt fails, the user gets the last error, and the next message is answered', async () => {
  await open();
  expect(await ask('Hi', httpError(429, { message: 'Slow down.', requestId: 'req-1', traceId: 'trace-1', retryAfterSeconds: 7 }), httpError(503, { message: 'Try later.', requestId: 'req-2', traceId: 'trace-2' }))).toMatchObject({
    reason: 'failed', interruptReason: 'error', requestId: 'req-2', modelSteps: [{ step: 1, requestId: 'req-2' }], continuation: 'none',
    error: { code: 'provider.api_error', name: 'APIStatusError', message: 'Try later.', details: { statusCode: 503, requestId: 'req-2', traceId: 'trace-2' }, retryable: true },
  });
  expect(events('turn.step.retrying')).toMatchObject([{ failedAttempt: 1, nextAttempt: 2, delayMs: 7000, errorName: 'rate_limit', errorMessage: 'Slow down.', statusCode: 429 }]);
  expect(events('turn.step.interrupted')).toMatchObject([{ turnId: 0, step: 1, reason: 'error', message: 'Try later.' }]);
  expect(client('error')).toMatchObject([{ code: 'provider.api_error', message: 'Try later.' }]);
  expect(await savedSteps('step.end')).toMatchObject([{ finishReason: 'error', requestId: 'req-2' }]);

  expect(await ask('Again', httpError(429, { message: 'Slow down.', requestId: 'req-3' }), httpError(429, { message: 'Too fast.', requestId: 'req-4' }))).toMatchObject({ error: { message: 'Too fast.' }, requestId: 'req-4' });
  expect(await ask('And now?', httpError(400, { message: 'No such model.' }))).toMatchObject({ error: { message: 'No such model.' }, turnId: 2 });
  expect(tracked('api_error')).toMatchObject([
    { turn_id: 0, step_no: 1, error_type: '5xx_server', request_id: 'req-2' }, { turn_id: 1, step_no: 1, error_type: 'rate_limit', request_id: 'req-4' }, { turn_id: 2, error_type: '4xx_client' },
  ]);
  const ends = tracked('turn_ended');
  expect(ends).toMatchObject([{ reason: 'failed', error_type: 'provider.api_error', request_id: 'req-2' }, { request_id: 'req-4' }, { turn_id: 2 }]);
  expect(ends[2]).not.toHaveProperty('request_id');
  expect(await ask('Once more', say('Hello.'))).toMatchObject({ reason: 'completed' });
  expect(client('prompt.completed')).toMatchObject([{ reason: 'failed' }, { reason: 'failed' }, { reason: 'failed' }, { reason: 'completed' }]);
  expect(conversation()).toEqual(['user: Hi', 'user: Again', 'user: And now?', 'user: Once more']);
});

it('the session log says why each request is sent again', async () => {
  const warnings: { message: string; payload: LogPayload | undefined }[] = [];
  const logger: ILogger = {
    error: () => {},
    warn: (message, payload) => warnings.push({ message, payload }),
    info: () => {},
    debug: () => {},
    child: () => logger,
  };
  await open(logServices(logger));

  expect(await ask('Hi', httpError(503, { message: 'Try later.' }), say('Hello.'))).toMatchObject({ reason: 'completed' });

  expect(warnings.filter(({ message }) => message === 'llm request failed; retrying')).toMatchObject([
    { payload: { turnStep: '0.1', attempt: 1, maxAttempts: 2, delayMs: expect.any(Number), errorMessage: 'Try later.', statusCode: 503 } },
  ]);
});

it('what the user already read stays in the conversation when the last attempt breaks off', async () => {
  await open();
  const broken = disconnect(withUsage({ input: 11, output: 5 }, say('Second half')), { afterUsage: true });
  const ended = await ask('Hi', streamError({ ...say('First half'), headers: { 'x-trace-id': 'req-first' } }, { status: 429, message: 'Slow down.' }), broken);
  expect(ended).toMatchObject({ reason: 'failed', error: { code: 'provider.connection_error', message: 'terminated' } });
  expect(ended.requestId).toBeUndefined();
  expect(events('turn.step.interrupted')).toMatchObject([{ reason: 'error', message: 'terminated' }]);
  expect(await savedSteps('step.end')).toMatchObject([{ finishReason: 'error', usage: { inputOther: 11, output: 5 } }]);
  await ask('Again', say('Hello.'));
  expect(conversation()).toEqual(['user: Hi', 'assistant: Second half', 'user: Again']);
});

it('the user can stop while a request waits to be sent again', async () => {
  await open();
  waiting = true;
  model().script(streamError(say('Half of'), { status: 429, message: 'Slow down.' }));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Hi' }] });
  await expect.poll(() => events('turn.step.retrying'), WAIT).toHaveLength(1);
  expect(loop().snapshot().turn).toMatchObject({ phase: 'retrying', step: 1, stepId: events('turn.step.started')[0]!.stepId, retry: { failedAttempt: 1, nextAttempt: 2 }, ending: false });
  await session.rpc.cancel({});
  await loop().settled();
  expect(events('turn.ended')).toMatchObject([{ reason: 'cancelled', interruptReason: 'user_cancelled' }]);
  expect(events('turn.step.interrupted')).toMatchObject([{ reason: 'aborted' }]);
  await ask('Again', say('Hello.'));
  expect(conversation()).toEqual(['user: Hi', 'assistant: Half of', expect.stringContaining('interrupted by the user'), 'user: Again']);
});

it('the number of attempts follows the config, and the next turn uses a new limit', async () => {
  await open();
  const fail = () => httpError(500, { message: 'Broken.' });
  const limit = (maxAttemptsPerStep: number) => session.get(IConfigService).set('loopControl', { maxAttemptsPerStep });
  await ask('Hi', async () => {
    await limit(3);
    return fail();
  }, fail());
  expect(await ask('Again', fail(), fail(), say('Hello.'))).toMatchObject({ reason: 'completed' });
  vi.stubEnv('KIMI_CODE_INFINITE_RETRY', '1');
  await limit(1);
  expect(await ask('Once more', fail(), fail(), fail(), say('Hello.'))).toMatchObject({ reason: 'completed' });
  expect(events('turn.step.retrying').map(({ turnId, nextAttempt }) => [turnId, nextAttempt])).toEqual([[0, 2], [1, 2], [1, 3], [2, 2], [2, 3], [2, 4]]);
});

it('a change of the provider applies from the next turn, and without one the turn fails before it sends a request', async () => {
  const provider = (key: string) => ({ main: { type: 'kimi' as const, apiKey: 'test-key', baseUrl: 'https://api.example.test/v1', customHeaders: { 'X-Key': key } } });
  await open({ autoConfigure: false }, configServices(() => ({
    defaultModel: 'mine', providers: provider('old'), models: { mine: { provider: 'main', model: 'mine', maxContextSize: 1_000_000 } },
  })));
  const configure = async (providers: object) => {
    await session.get(IConfigService).replace('providers', providers);
    session.notifyModelConfigChanged();
  };
  await session.rpc.setModel({ model: 'mine' });
  await ask('Hi', { ...say('Hello.'), headers: { 'x-trace-id': 'req-1' } });
  await configure({});
  const refused = await ask('Again');
  expect(refused.requestId).toBeUndefined();
  expect(refused).toMatchObject({ reason: 'failed', error: { code: 'config.invalid', message: 'Provider "main" referenced by model "mine" is not configured.' } });
  expect(events('turn.step.interrupted')).toMatchObject([{ step: 1, reason: 'error', message: expect.stringContaining('is not configured') }]);
  await configure(provider('new'));
  expect(await ask('Once more', say('Hello again.'))).toMatchObject({ reason: 'completed' });
  expect(model().requests().map(({ headers }) => headers['x-key'])).toEqual(['old', 'new']);
});
