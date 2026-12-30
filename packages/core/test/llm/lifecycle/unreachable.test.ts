import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import type { Protocol } from '#/llm/protocol/protocol';
import type { LlmEndpoint, LlmReachability } from '#/llm/request';
import type { LlmOutcome } from '#/llm/response';

import { openAIChunk, runGenerate, testModule } from '../harness';

type AnyProtocol = Protocol<any>;

/** A model service that can go away and come back at the same address. */
class Service {
  asked = 0;
  private server: Server | undefined;
  private port = 0;

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  async up(status = 200): Promise<void> {
    const server = createServer((request, response) => {
      request.resume();
      this.asked += 1;
      if (status !== 200) {
        response.writeHead(status, { 'content-type': 'application/json', connection: 'close' }).end('{"error":{"message":"No."}}');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
      response.end(`data: ${JSON.stringify(openAIChunk({ content: 'ok' }, { finishReason: 'stop' }))}\n\ndata: [DONE]\n\n`);
    });
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async down(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server !== undefined) await new Promise<void>((resolve) => server.close(() => { resolve(); }));
  }
}

function addressBook(): LlmReachability {
  let known = false;
  return { confirmed: () => known, confirm: () => { known = true; } };
}

const service = new Service();
afterEach(() => service.down());

function endpoint(part: Partial<LlmEndpoint> = {}): LlmEndpoint {
  return { baseUrl: `${service.url}/v1`, credentials: { resolve: () => ({ apiKey: 'test-key' }) }, ...part };
}

async function failureOf(protocol: AnyProtocol, part: Partial<LlmEndpoint>, maxAttemptsPerStep = 1): Promise<{ error: Extract<LlmOutcome, { type: 'failed' }>['error']; attempts: number }> {
  const { outcome, events } = await runGenerate(protocol, { module: testModule(), endpoint: endpoint(part), policy: { retry: { maxAttemptsPerStep } } });
  if (outcome.type !== 'failed') throw new Error(`Expected a failure, got ${outcome.type}`);
  return { error: outcome.error, attempts: events.filter((event) => event.type === 'llm.requested').length };
}

describe('a model service that cannot be reached', () => {
  it('as a user, I want a request to be sent again once a service that answered before is back', async () => {
    await service.up();
    const reachability = addressBook();
    await runGenerate(openAIProtocol, { module: testModule(), endpoint: endpoint({ reachability }) });
    await service.down();

    const waiting = runGenerate(openAIProtocol, { module: testModule(), endpoint: endpoint({ reachability }), policy: { retry: { maxAttemptsPerStep: 4 } } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await service.up();

    const { outcome, events } = await waiting;
    expect(outcome.type).toBe('done');
    expect(service.asked).toBe(2);
    const { host } = new URL(service.url);
    expect(events.filter((event) => event.type === 'llm.retry')).toMatchObject([
      { reason: 'backoff', failedAttempt: 1, nextAttempt: 2, error: { kind: 'connection', message: `Cannot connect to ${host} (connect ECONNREFUSED ${host}). Check your network connection.` } },
    ]);
  });

  it('as a user, I want an answer of any kind to prove that the address is right', async () => {
    await service.up(401);
    const reachability = addressBook();
    await failureOf(openAIProtocol, { reachability });
    expect(reachability.confirmed()).toBe(true);
  });

  it.each<[string, AnyProtocol]>([
    ['openai', openAIProtocol],
    ['anthropic', anthropicProtocol],
    ['google-genai', googleGenAIProtocol],
  ])('as a user of %s, I want a wrong address reported at once and an outage retried', async (_name, protocol) => {
    await service.up();
    await service.down();
    const { host } = new URL(service.url);

    const wrong = await failureOf(protocol, { reachability: addressBook() }, 3);
    expect(wrong.attempts).toBe(1);
    expect(wrong.error).toMatchObject({
      kind: 'connection', retryable: false,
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
