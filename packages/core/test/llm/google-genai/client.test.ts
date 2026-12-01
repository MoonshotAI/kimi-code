import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { getEventListeners } from 'node:events';

const actualGoogleGenAI = await import('@google/genai');
const genAIConstructor = mock();

mock.module('@google/genai', () => ({
  ...actualGoogleGenAI,
  GoogleGenAI: genAIConstructor,
}));

afterAll(() => {
  mock.restore();
});

const { googleGenAIProtocol } = await import('#/llm/builtin/protocol/google-genai/index');

describe('Google GenAI client', () => {
  beforeEach(() => {
    genAIConstructor.mockClear();
  });

  it('releases the abort listener once a send settles', async () => {
    const client = {
      models: {
        generateContent: () => Promise.resolve({ ok: true }),
        generateContentStream: () => Promise.resolve({ async *[Symbol.asyncIterator]() {} }),
      },
    } as unknown as Parameters<typeof googleGenAIProtocol.send>[0];
    const request = { params: {} } as unknown as Parameters<typeof googleGenAIProtocol.send>[1];
    const signal = new AbortController().signal;

    expect(await googleGenAIProtocol.send(client, request, signal)).toEqual({ body: { ok: true } });
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);

    await googleGenAIProtocol.sendStream(client, request, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });

  it('rejects a send when the signal aborts before the SDK settles', async () => {
    const controller = new AbortController();
    const client = {
      models: {
        generateContent: () => new Promise<Record<string, unknown>>(() => undefined),
      },
    } as unknown as Parameters<typeof googleGenAIProtocol.send>[0];
    const request = { params: {} } as unknown as Parameters<typeof googleGenAIProtocol.send>[1];

    const pending = googleGenAIProtocol.send(client, request, controller.signal);
    controller.abort();
    const rejection = await pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(rejection).toBeInstanceOf(DOMException);
    expect((rejection as DOMException).name).toBe('AbortError');
  });

  it('handles a rejecting SDK call when the signal is already aborted', async () => {
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const controller = new AbortController();
      controller.abort();
      const client = {
        models: {
          generateContent: () =>
            new Promise<Record<string, unknown>>((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error('sdk rejected'));
              }, 0);
            }),
        },
      } as unknown as Parameters<typeof googleGenAIProtocol.send>[0];
      const request = { params: {} } as unknown as Parameters<typeof googleGenAIProtocol.send>[1];

      const rejection = await googleGenAIProtocol.send(client, request, controller.signal).then(
        () => undefined,
        (error: unknown) => error,
      );
      await Bun.sleep(10);

      expect(rejection).toBeInstanceOf(DOMException);
      expect((rejection as DOMException).name).toBe('AbortError');
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('passes Vertex project and location to the SDK when using ADC', () => {
    googleGenAIProtocol.client(
      {},
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );

    expect(genAIConstructor).toHaveBeenCalledTimes(1);
    expect(genAIConstructor).toHaveBeenCalledWith({
      apiKey: undefined,
      vertexai: true,
      project: 'test-project',
      location: 'test-location',
      httpOptions: undefined,
    });
  });

  it('keeps Vertex API key requests projectless', () => {
    googleGenAIProtocol.client(
      { apiKey: 'test-key' },
      { vertexai: true, project: 'test-project', location: 'test-location' },
    );

    expect(genAIConstructor).toHaveBeenCalledTimes(1);
    expect(genAIConstructor).toHaveBeenCalledWith({
      apiKey: 'test-key',
      vertexai: true,
      project: undefined,
      location: undefined,
      httpOptions: undefined,
    });
  });
});
