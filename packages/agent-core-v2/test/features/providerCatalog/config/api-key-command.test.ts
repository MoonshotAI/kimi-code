import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import {
  credentialRecovery,
  runWithCredentialRecovery,
} from '@moonshot-ai/core/llm/policy/credentials';
import { runLlmRequest } from '@moonshot-ai/core/llm/policy/policy';
import type { Protocol } from '@moonshot-ai/core/llm/protocol/protocol';
import type { FinishInfo, LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';

import {
  API_KEY_COMMAND_MAX_STDOUT_BYTES,
  ApiKeyCommandError,
  createApiKeyCommandCredentialProvider,
  createApiKeyCommandStore,
  type ApiKeyCommandRunResult,
  type ApiKeyCommandRunner,
} from '#/features/providerCatalog/config/api-key-command';

function runResult(overrides: Partial<ApiKeyCommandRunResult> & { stdout?: string }): ApiKeyCommandRunResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    stdout: 'test-secret-key\n',
    stdoutOverflow: false,
    wroteStderr: false,
    ...overrides,
  };
}

const isWindows = process.platform === 'win32';

describe('api-key-command store', () => {
  it('runs the command through a shell and returns trimmed output', async () => {
    const store = createApiKeyCommandStore();
    const credential = await store.resolve('printf "  test-secret-key\\r\\n\\n"', {
      providerName: 'example-api',
    });
    expect(credential).toEqual({ apiKey: 'test-secret-key' });
  });

  it.skipIf(isWindows)('supports shell pipelines', async () => {
    const store = createApiKeyCommandStore();
    const credential = await store.resolve("printf test-secret-key | tr a-z A-Z");
    expect(credential.apiKey).toBe('TEST-SECRET-KEY');
  });

  it('runs an argv array directly without shell interpretation and rejects an empty executable', async () => {
    const literal = 'test-secret-key;$HOME|not-a-pipe';
    const store = createApiKeyCommandStore();
    const command = [process.execPath, '-e', `process.stdout.write(${JSON.stringify(literal)})`];
    expect((await store.resolve(command)).apiKey).toBe(literal);
    await expect(
      store.resolve(['', 'arg'], { providerName: 'example-api' }),
    ).rejects.toThrow(/non-empty executable/);
  });

  it('rejects a missing argv executable with a start error', async () => {
    const store = createApiKeyCommandStore();
    await expect(
      store.resolve(['/nonexistent/example-credential-helper'], { providerName: 'example-api' }),
    ).rejects.toThrow(/could not be started/);
  });

  it('caches plain keys for the process lifetime and dedupes concurrent runs', async () => {
    let runs = 0;
    let release: (() => void) | undefined;
    const runner: ApiKeyCommandRunner = async () => {
      runs += 1;
      if (runs === 1) {
        await new Promise<void>((done) => {
          release = done;
        });
      }
      return runResult({ stdout: 'test-secret-key\n' });
    };
    const store = createApiKeyCommandStore({ runner });
    const first = store.resolve('print-key');
    const second = store.resolve('print-key');
    release?.();
    expect((await first).apiKey).toBe('test-secret-key');
    expect((await second).apiKey).toBe('test-secret-key');
    expect((await store.resolve('print-key')).apiKey).toBe('test-secret-key');
    expect(runs).toBe(1);
  });

  it('parses JSON credentials with ISO and numeric expiry and re-runs after expiry', async () => {
    let nowMs = Date.parse('2026-01-01T00:00:00Z');
    let runs = 0;
    const outputs = [
      JSON.stringify({ api_key: 'test-secret-key-1', expires_at: '2026-01-01T00:10:00Z' }),
      JSON.stringify({ api_key: 'test-secret-key-2', expires_at: Date.parse('2026-01-01T00:30:00Z') / 1000 }),
      JSON.stringify({ api_key: 'test-secret-key-3', expires_at: Date.parse('2026-01-01T02:10:00Z') }),
    ];
    const runner: ApiKeyCommandRunner = async () =>
      runResult({ stdout: `${outputs[runs++] ?? ''}\n` });
    const store = createApiKeyCommandStore({ runner, now: () => nowMs });

    expect((await store.resolve('json-key')).apiKey).toBe('test-secret-key-1');
    nowMs += 5 * 60_000;
    expect((await store.resolve('json-key')).apiKey).toBe('test-secret-key-1');
    nowMs += 5 * 60_000;
    expect((await store.resolve('json-key')).apiKey).toBe('test-secret-key-2');
    expect(runs).toBe(2);
    nowMs += 40 * 60_000;
    expect((await store.resolve('json-key')).apiKey).toBe('test-secret-key-3');
    expect(runs).toBe(3);
  });

  it('re-runs shortly-expiring keys without caching and rejects already-expired ones', async () => {
    let nowMs = Date.parse('2026-01-01T00:00:00Z');
    let runs = 0;
    const runner: ApiKeyCommandRunner = async () => {
      runs += 1;
      return runResult({
        stdout: JSON.stringify({
          api_key: `test-secret-key-${runs}`,
          expires_at: new Date(nowMs + (runs <= 2 ? 20_000 : -1_000)).toISOString(),
        }),
      });
    };
    const store = createApiKeyCommandStore({ runner, now: () => nowMs });
    expect((await store.resolve('short-key')).apiKey).toBe('test-secret-key-1');
    nowMs += 5_000;
    expect((await store.resolve('short-key')).apiKey).toBe('test-secret-key-2');
    await expect(store.resolve('expired-key')).rejects.toThrow(/already-expired/);
  });

  it('reports failures without echoing stderr or stdout content', async () => {
    const leakedMarker = 'super-secret-value-from-helper';
    const cases: Array<[Partial<ApiKeyCommandRunResult>, RegExp]> = [
      [{ exitCode: 3, stdout: '', wroteStderr: true }, /exited with code 3/],
      [{ timedOut: true, exitCode: null, signal: 'SIGKILL', stdout: '', wroteStderr: true }, /timed out/],
      [{ stdout: '', exitCode: 0 }, /no output/],
      [{ stdout: '   \n', exitCode: 0 }, /no output/],
      [{ stdout: `first-${leakedMarker}\nsecond\n` }, /multiple lines/],
      [{ stdout: `{not-json-${leakedMarker}` }, /malformed JSON/],
      [{ stdout: JSON.stringify({ api_key: '', note: leakedMarker }) }, /valid "api_key"/],
      [
        {
          stdout: JSON.stringify({ api_key: leakedMarker, expires_at: leakedMarker }),
        },
        /invalid "expires_at"/,
      ],
      [{ stdoutOverflow: true, exitCode: null, stdout: leakedMarker }, /more than/],
    ];
    for (const [overrides, expected] of cases) {
      const store = createApiKeyCommandStore({
        runner: async () => runResult(overrides),
      });
      const error = await store
        .resolve('failing-key', { providerName: 'example-api' })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ApiKeyCommandError);
      expect((error as Error).message).toMatch(expected);
      expect((error as Error).message).toContain('example-api');
      expect((error as Error).message).not.toContain(leakedMarker);
    }
  });

  it('withholds stderr content from a failing real command', async () => {
    const leakedMarker = 'leaked-secret-on-stderr-9f8a';
    const store = createApiKeyCommandStore();
    const error = await store
      .resolve(`echo "${leakedMarker}" >&2; exit 7`, { providerName: 'example-api' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiKeyCommandError);
    expect((error as Error).message).toContain('exited with code 7');
    expect((error as Error).message).not.toContain(leakedMarker);
  });

  it.skipIf(isWindows)('terminates a command that exceeds the timeout', async () => {
    const store = createApiKeyCommandStore();
    const started = Date.now();
    const error = await store
      .resolve('sleep 30', { timeoutMs: 200, providerName: 'example-api' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiKeyCommandError);
    expect((error as Error).message).toContain('timed out after 200ms');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('terminates a command whose stdout exceeds the capture cap', async () => {
    const store = createApiKeyCommandStore();
    await expect(
      store.resolve(
        `node -e "process.stdout.write('k'.repeat(${API_KEY_COMMAND_MAX_STDOUT_BYTES + 1}))"`,
      ),
    ).rejects.toThrow(/more than/);
  });
});

describe('createApiKeyCommandCredentialProvider', () => {
  it('only recovers from HTTP 401 errors that are not rate limits or context overflows', () => {
    const provider = createApiKeyCommandCredentialProvider('print-key', {
      providerName: 'example-api',
      store: createApiKeyCommandStore({ runner: async () => runResult({}) }),
    });
    const err = (props: Record<string, unknown>) => Object.assign(new Error('x'), props);
    expect(provider.canRecover?.(err({ status: 401 }))).toBe(true);
    expect(provider.canRecover?.(err({ statusCode: 401 }))).toBe(true);
    expect(provider.canRecover?.(err({ status: 403 }))).toBe(false);
    expect(provider.canRecover?.(err({ status: 500 }))).toBe(false);
    expect(provider.canRecover?.(err({ status: 401, kind: 'rate_limit' }))).toBe(false);
    expect(provider.canRecover?.(err({ status: 401, kind: 'context_overflow' }))).toBe(false);
  });

  it('re-runs the command once after invalidate and serves the rotated key', async () => {
    let runs = 0;
    const store = createApiKeyCommandStore({
      runner: async () => runResult({ stdout: `test-secret-key-${++runs}\n` }),
    });
    const provider = createApiKeyCommandCredentialProvider('rotate-key', {
      providerName: 'example-api',
      store,
    });
    const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
    const seen: string[] = [];
    let attempts = 0;

    const result = await runWithCredentialRecovery(provider, async () => {
      attempts += 1;
      const credential = await provider.resolve();
      seen.push(credential?.apiKey ?? '');
      if (attempts === 1) throw unauthorized;
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(seen).toEqual(['test-secret-key-1', 'test-secret-key-2']);
    expect((await provider.resolve())?.apiKey).toBe('test-secret-key-2');
    expect(runs).toBe(2);
  });

  it('surfaces refresh failures on the retried request', async () => {
    let runs = 0;
    const store = createApiKeyCommandStore({
      runner: async () =>
        ++runs === 1
          ? runResult({ stdout: 'test-secret-key\n' })
          : runResult({ exitCode: 1, stdout: '', wroteStderr: true }),
    });
    const provider = createApiKeyCommandCredentialProvider('broken-rotate', {
      providerName: 'example-api',
      store,
    });
    const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
    expect((await provider.resolve())?.apiKey).toBe('test-secret-key');
    await expect(
      runWithCredentialRecovery(provider, async () => {
        await provider.resolve();
        throw unauthorized;
      }),
    ).rejects.toBeInstanceOf(ApiKeyCommandError);
  });
});

interface FakeChunk {
  readonly text?: string;
  readonly finish?: FinishInfo;
}

async function* streamOf(chunks: readonly FakeChunk[]): AsyncGenerator<FakeChunk> {
  for (const chunk of chunks) yield chunk;
}

async function runLoopCase(decodedError: LlmRemoteErrorMessage, alwaysReject = false) {
  const sentKeys: Array<string | undefined> = [];
  const retryReasons: string[] = [];
  let runs = 0;
  let llmAttempts = 0;
  const store = createApiKeyCommandStore({
    runner: async () => runResult({ stdout: `test-secret-key-${++runs}\n` }),
  });
  const provider = createApiKeyCommandCredentialProvider('loop-key', {
    providerName: 'example-api',
    store,
  });
  const okChunks: readonly FakeChunk[] = [
    { text: 'recovered', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
  ];
  const protocol: Protocol = {
    media: { kinds: {} },
    encode: (module) => module.content.messages,
    client: () => null,
    send: async () => ({ body: okChunks, headers: { 'x-request-id': 'req-ok' } }),
    sendStream: async () => {
      llmAttempts += 1;
      sentKeys.push((await provider.resolve())?.apiKey);
      if (alwaysReject || llmAttempts === 1) throw new Error('llm rejected');
      return { body: streamOf(okChunks), headers: { 'x-request-id': 'req-ok' } };
    },
    decoder: (_module, sink) => ({
      push: (chunk: FakeChunk) => {
        if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
        if (chunk.finish !== undefined) sink.onFinish(chunk.finish);
      },
      end: () => {},
    }),
    replay: (response) => response,
    requestId: (headers) => headers['x-request-id'],
    decodeError: () => decodedError,
  };

  const outcome = await runLlmRequest(
    {
      protocol: { base: protocol, stream: true },
      model: { spec: { provider: 'openai', name: 'test-model' } },
      content: { messages: [createUserMessage('hi')] },
      endpoint: { credentials: provider },
      policy: { recoveries: [credentialRecovery], retry: { maxAttemptsPerStep: 4 } },
    },
    {
      signal: new AbortController().signal,
      onEvent: (event) => {
        if (event.type === 'llm.retry') retryReasons.push(event.reason);
      },
    },
  );
  return { outcome, runs, sentKeys, retryReasons };
}

const authError: LlmRemoteErrorMessage = {
  kind: 'auth',
  message: 'unauthorized',
  statusCode: 401,
  retryable: false,
  requestId: null,
  retryAfterMs: null,
  headers: null,
};

describe('createApiKeyCommandCredentialProvider in the LLM loop', () => {
  it('re-runs the command once and retries the request on a 401', async () => {
    const result = await runLoopCase(authError);
    expect(result.outcome.type).toBe('done');
    expect(result.runs).toBe(2);
    expect(result.sentKeys.slice(0, 2)).toEqual(['test-secret-key-1', 'test-secret-key-2']);
  });

  it('does not loop forever when every attempt keeps returning 401', async () => {
    const result = await runLoopCase(authError, true);
    expect(result.outcome.type).not.toBe('done');
    expect(result.runs).toBe(2);
    expect(result.sentKeys).toEqual(['test-secret-key-1', 'test-secret-key-2']);
  });

  it('does not re-run the command when a 401 is classified as rate_limit', async () => {
    const result = await runLoopCase({ ...authError, kind: 'rate_limit', retryable: true });
    expect(result.outcome.type).toBe('done');
    expect(result.runs).toBe(1);
    expect(result.retryReasons).toEqual(['backoff']);
  });
});
