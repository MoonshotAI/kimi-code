import { httpError, say, startFakeModel, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import type { Protocol } from '#/llm/protocol/protocol';
import type { LlmEndpoint, LlmReachability } from '#/llm/request';
import type { LlmOutcome } from '#/llm/response';

import { runGenerate, testModule } from '../harness';

type AnyProtocol = Protocol<any>;

let model: FakeModel;

beforeEach(async () => {
  model = await startFakeModel();
});

afterEach(() => model.close());

function addressBook(): LlmReachability {
  let known = false;
  return { confirmed: () => known, confirm: () => { known = true; } };
}

function endpoint(part: Partial<LlmEndpoint> = {}): LlmEndpoint {
  return { baseUrl: model.baseUrl, credentials: { resolve: () => ({ apiKey: 'test-key' }) }, ...part };
}

async function failureOf(protocol: AnyProtocol, part: Partial<LlmEndpoint>, maxAttemptsPerStep = 1): Promise<{ error: Extract<LlmOutcome, { type: 'failed' }>['error']; attempts: number }> {
  const { outcome, events } = await runGenerate(protocol, { module: testModule(), endpoint: endpoint(part), policy: { retry: { maxAttemptsPerStep } } });
  if (outcome.type !== 'failed') throw new Error(`Expected a failure, got ${outcome.type}`);
  return { error: outcome.error, attempts: events.filter((event) => event.type === 'llm.requested').length };
}

describe('a model service that cannot be reached', () => {
  it('as a user, I want a request to be sent again once a service that answered before is back', async () => {
    model.lane('side').script(say('Hello.'), say('Still here.'));
    const reachability = addressBook();
    await runGenerate(openAIProtocol, { module: testModule(), endpoint: endpoint({ reachability }) });
    await model.goOffline();

    let back: Promise<void> | undefined;
    const { outcome, events } = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: endpoint({ reachability }),
      policy: { retry: { maxAttemptsPerStep: 3 } },
      onEvent: (event) => {
        if (event.type === 'llm.retry') back ??= model.goOnline();
      },
    });
    await back;

    expect(outcome).toMatchObject({ type: 'done', message: { content: [{ type: 'text', text: 'Still here.' }] } });
    expect(model.requests()).toHaveLength(2);
    const { host } = new URL(model.origin);
    expect(events.filter((event) => event.type === 'llm.retry')).toMatchObject([
      { reason: 'backoff', failedAttempt: 1, nextAttempt: 2, error: { kind: 'connection', message: `Cannot connect to ${host} (connect ECONNREFUSED ${host}). Check your network connection.` } },
    ]);
  });

  it('as a user, I want an answer of any kind to prove that the address is right', async () => {
    model.lane('side').script(httpError(401, { message: 'No such key.' }));
    const reachability = addressBook();
    await failureOf(openAIProtocol, { reachability });
    expect(reachability.confirmed()).toBe(true);
  });

  it.each<[string, AnyProtocol]>([
    ['openai', openAIProtocol],
    ['anthropic', anthropicProtocol],
    ['google-genai', googleGenAIProtocol],
  ])('as a user of %s, I want a wrong address reported at once and an outage retried', async (_name, protocol) => {
    await model.goOffline();
    const { host } = new URL(model.origin);

    const wrong = await failureOf(protocol, { reachability: addressBook() }, 3);
    expect(wrong.attempts).toBe(1);
    expect(wrong.error).toMatchObject({
      kind: 'connection', retryable: false, code: 'ECONNREFUSED',
      message: `Cannot connect to ${host} (connect ECONNREFUSED ${host}). Check the address of the model provider and your network connection.`,
    });

    const outage = await failureOf(protocol, { reachability: { confirmed: () => true, confirm: () => {} } });
    expect(outage.error).toMatchObject({ kind: 'connection', retryable: true, message: expect.stringMatching(/Check your network connection\.$/) as string });
  });

  it('as a user, I want the missing host named when its name cannot be resolved', async () => {
    const gone = Object.assign(new Error('getaddrinfo ENOTFOUND models.example.test'), { code: 'ENOTFOUND', hostname: 'models.example.test' });
    const { error } = await failureOf(openAIProtocol, {
      baseUrl: 'https://models.example.test/v1',
      fetch: () => Promise.reject(new TypeError('fetch failed', { cause: gone })),
    });
    expect(error).toMatchObject({ kind: 'connection', retryable: false, message: expect.stringContaining('Cannot connect to models.example.test (getaddrinfo ENOTFOUND models.example.test).') as string });
  });

  it.each([
    ['EAI_AGAIN', 'getaddrinfo EAI_AGAIN models.example.test'],
    ['ENETUNREACH', 'connect ENETUNREACH 192.0.2.1:443'],
  ])('as a user, I want a failure that only an outage causes (%s) retried for any address', async (code, message) => {
    const { error } = await failureOf(openAIProtocol, {
      baseUrl: 'https://models.example.test/v1',
      fetch: () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) })),
    });
    expect(error).toMatchObject({ kind: 'connection', retryable: true, message: expect.stringContaining(`Cannot connect to models.example.test (${message}).`) as string });
  });

  it('as a user of a local model, I want its address named when both of its forms refuse', async () => {
    const refused = Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' });
    const { error } = await failureOf(openAIProtocol, {
      baseUrl: 'http://localhost:11434/v1',
      fetch: () => Promise.reject(new TypeError('fetch failed', { cause: refused })),
    });
    expect(error).toMatchObject({ kind: 'connection', retryable: false, message: expect.stringContaining('Cannot connect to localhost:11434 (ECONNREFUSED).') as string });
  });

  it('as a user, I want a login that cannot be renewed without a network to be retried, whatever the model address', async () => {
    const gone = Object.assign(new Error('getaddrinfo ENOTFOUND login.example.test'), { code: 'ENOTFOUND', hostname: 'login.example.test' });
    const { error } = await failureOf(openAIProtocol, {
      reachability: addressBook(),
      credentials: {
        resolve: () => Promise.reject(new Error('OAuth request failed: fetch failed: getaddrinfo ENOTFOUND login.example.test', { cause: new TypeError('fetch failed', { cause: gone }) })),
      },
    });
    expect(error).toMatchObject({ kind: 'connection', retryable: true, message: 'Cannot connect to login.example.test (getaddrinfo ENOTFOUND login.example.test). Check your network connection.' });
  });

  it('as a user of a gateway, I want its own answer kept when the gateway cannot reach the service behind it', async () => {
    const { error } = await failureOf(openAIProtocol, {
      reachability: addressBook(),
      fetch: () => Promise.resolve(Response.json({ error: { message: 'connect ECONNREFUSED 10.0.0.8:443' } }, { status: 502 })),
    });
    expect(error).toMatchObject({ kind: 'status', statusCode: 502, retryable: true, message: 'connect ECONNREFUSED 10.0.0.8:443' });
  });
});
