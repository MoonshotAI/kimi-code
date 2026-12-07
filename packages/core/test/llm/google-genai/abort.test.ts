import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import type { LlmRunEvent } from '@moonshot-ai/core/llm/response';

import { runGenerate, testModule } from '../harness';

type MountedHandler = (request: IncomingMessage, res: ServerResponse) => Promise<void> | void;

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function abortAfterDelta(controller: AbortController): (event: LlmRunEvent) => void {
  return (event) => {
    if (event.type === 'llm.delta.part') controller.abort();
  };
}

function unexpectedRequestHandler(kind: string): MountedHandler {
  return () => {
    throw new Error(`Unexpected ${kind} request`);
  };
}

describe('Google GenAI cancellation', () => {
  const responses = new Set<ServerResponse>();
  let baseUrl = '';
  let onStreamRequest: MountedHandler;
  let onUnaryRequest: MountedHandler;

  const server = createServer((req, res) => {
    responses.add(res);
    const url = req.url ?? '';
    if (url.startsWith('/v1beta/models/test-model:streamGenerateContent')) {
      Promise.resolve(onStreamRequest(req, res)).catch(() => {
        res.destroy();
      });
      return;
    }
    if (url.startsWith('/v1beta/models/test-model:generateContent')) {
      Promise.resolve(onUnaryRequest(req, res)).catch(() => {
        res.destroy();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(address.port)}/v1beta`;
  });

  beforeEach(() => {
    onStreamRequest = unexpectedRequestHandler('stream');
    onUnaryRequest = unexpectedRequestHandler('unary');
  });

  afterEach(() => {
    for (const res of responses) res.destroy();
    responses.clear();
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error !== undefined) reject(error);
        else resolve();
      });
    });
  });

  const endpoint = () => ({
    baseUrl,
    credentials: { resolve: () => ({ apiKey: 'test-key' }) },
  });

  it('aborts a stalled stream after the first chunk, closes the HTTP connection, and keeps received usage', async () => {
    const closed = deferred();
    let rawBody = '';
    onStreamRequest = async (request, res) => {
      for await (const chunk of request) rawBody += String(chunk);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '1' }] } }],
        usageMetadata: { promptTokenCount: 18, cachedContentTokenCount: 0, candidatesTokenCount: 4 },
      })}\n\n`);
      res.on('close', closed.resolve);
    };

    const controller = new AbortController();
    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: endpoint(),
      signal: controller.signal,
      onEvent: abortAfterDelta(controller),
    });
    await closed.promise;

    expect(outcome).toMatchObject({
      type: 'aborted',
      usage: { inputOther: 18, output: 4, inputCacheRead: 0, inputCacheCreation: 0 },
      reason: { kind: 'abort' },
    });
    expect(events).toContainEqual({
      type: 'llm.delta.usage',
      usage: {
        inputOther: 18,
        output: 4,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        raw: { promptTokenCount: 18, cachedContentTokenCount: 0, candidatesTokenCount: 4 },
      },
    });
    expect(rawBody).not.toContain('abortSignal');
  });

  it('aborts a stalled stream before the first chunk and closes the HTTP connection', async () => {
    const started = deferred();
    const closed = deferred();
    onStreamRequest = (request, res) => {
      request.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      res.on('close', closed.resolve);
      started.resolve();
    };

    const controller = new AbortController();
    const pending = runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: endpoint(),
      signal: controller.signal,
    });
    await started.promise;
    controller.abort();
    const { outcome } = await pending;
    await closed.promise;

    expect(outcome).toMatchObject({ type: 'aborted' });
  });

  it('aborts a stalled non-streaming request and closes the HTTP connection', async () => {
    const started = deferred();
    const closed = deferred();
    onUnaryRequest = (request, res) => {
      request.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.flushHeaders();
      res.on('close', closed.resolve);
      started.resolve();
    };

    const controller = new AbortController();
    const pending = runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: endpoint(),
      stream: false,
      signal: controller.signal,
    });
    await started.promise;
    controller.abort();
    const { outcome } = await pending;
    await closed.promise;

    expect(outcome).toMatchObject({ type: 'aborted' });
  });
});
