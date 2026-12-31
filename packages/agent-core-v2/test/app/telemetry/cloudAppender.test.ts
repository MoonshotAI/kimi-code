import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resolveKimiRegionDetailed } from '#/features/serviceRegion/resolve';

import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { CloudAppender, type CloudAppenderOptions } from '#/app/telemetry/cloudAppender';
import { TelemetryService } from '#/app/telemetry/telemetryService';

import { stubBootstrap, stubClientIdentity } from '../bootstrap/stubs';

interface CapturedRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: {
    readonly user_id: string;
    readonly events: readonly Record<string, unknown>[];
  };
}

type Responder = (req: CapturedRequest) => Response | Promise<Response>;

function makeFetch(responder: Responder): typeof fetch {
  return (async (input: unknown, init: unknown) => {
    const requestInit = init as { headers: Record<string, string>; body: string };
    const req: CapturedRequest = {
      url: String(input),
      headers: requestInit.headers,
      body: JSON.parse(requestInit.body) as CapturedRequest['body'],
    };
    return responder(req);
  }) as unknown as typeof fetch;
}

function okResponse(): Response {
  return new Response(null, { status: 200 });
}

function statusResponse(status: number): Response {
  return new Response(null, { status });
}

function baseOptions(
  overrides: Partial<CloudAppenderOptions> & { homeDir?: string; bootstrapEnv?: NodeJS.ProcessEnv } = {},
): CloudAppenderOptions {
  const { homeDir: dir = '', storage, bootstrapEnv, ...rest } = overrides;
  const env = { ...process.env, ...bootstrapEnv };
  return {
    storage: storage ?? new FileStorageService(dir),
    bootstrap: {
      ...stubBootstrap(dir === '' ? undefined : dir, bootstrapEnv),
      clientIdentity: { ...stubClientIdentity, version: '1.0.0' },
    },
    resolveRegion: () =>
      resolveKimiRegionDetailed({
        env,
        homeDir: dir === '' ? undefined : dir,
        readMarker: env['KIMI_CODE_REGION_MARKER'] !== 'off',
      }),
    deviceId: 'dev',
    appName: 'test-app',
    sleep: async () => {},
    ...rest,
  };
}

describe('CloudAppender', () => {
  let homeDir: string;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'cloud-appender-'));
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  it('sends a flattened, prefixed payload with user_id and context', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        sessionId: 'sess1',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'tool.call', context: {}, properties: { name: 'bash', count: 2 } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://telemetry-logs.kimi.com/v1/event');
    expect(requests[0]?.body.user_id).toBe('kfc_device_id_dev123');
    const event = requests[0]?.body.events[0];
    expect(event?.['event']).toBe('kfc_tool.call');
    expect(event?.['device_id']).toBe('dev123');
    expect(event?.['session_id']).toBe('sess1');
    expect(event?.['property_name']).toBe('bash');
    expect(event?.['property_count']).toBe(2);
    expect(event?.['context_app_name']).toBe('test-app');
    expect(event?.['context_client_version']).toBe('1.0.0');
    expect(event?.['context_version']).toBe('1.0.0');
    expect(event?.['context_region']).toBe('mainland-cn');
    expect(event?.['context_region_source']).toBe('default');
    expect(typeof event?.['context_core_version']).toBe('string');
    expect(typeof event?.['event_id']).toBe('string');
    expect(typeof event?.['timestamp']).toBe('number');
  });

  it('sends to the global collector when the env pins the global region', async () => {
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.ai');
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'tool.call', context: {}, properties: { name: 'bash' } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://telemetry-logs.kimi.ai/v1/event');
  });

  it('sends to the global collector when the install marker is global', async () => {
    writeFileSync(join(homeDir, 'region'), 'global\n');
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'tool.call', context: {}, properties: { name: 'bash' } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://telemetry-logs.kimi.ai/v1/event');
  });

  it('honors the marker opt-out from the bootstrap env bag (no process.env needed)', async () => {
    writeFileSync(join(homeDir, 'region'), 'global\n');
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        bootstrapEnv: { KIMI_CODE_REGION_MARKER: 'off' },
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'tool.call', context: {}, properties: { name: 'bash' } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://telemetry-logs.kimi.com/v1/event');
  });

  it('honors KIMI_CODE_REGION_MARKER=off so embedded servers ignore the install marker', async () => {
    writeFileSync(join(homeDir, 'region'), 'global\n');
    vi.stubEnv('KIMI_CODE_REGION_MARKER', 'off');
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'tool.call', context: {}, properties: { name: 'bash' } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://telemetry-logs.kimi.com/v1/event');
  });

  it('uses the ambient session_id for the top-level envelope session_id', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        sessionId: 'default-session',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({
      event: 'turn_started',
      context: { session_id: 'ambient-session' },
      properties: { sessionId: 'ambient-session' },
    });
    await appender.flush();

    expect(requests[0]?.body.events[0]?.['session_id']).toBe('ambient-session');
    expect(requests[0]?.body.events[0]?.['property_sessionId']).toBe('ambient-session');
  });

  it('falls back to the appender static session id when ambient has none', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        sessionId: 'default-session',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'turn_started', context: {}, properties: {} });
    await appender.flush();

    expect(requests[0]?.body.events[0]?.['session_id']).toBe('default-session');
  });

  it('uses the ambient model for the envelope context when constructed without a model', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'turn_started', context: { model: 'ambient-model' }, properties: {} });
    await appender.flush();

    expect(requests[0]?.body.events[0]?.['context_model']).toBe('ambient-model');
  });

  it('prefers the ambient model over the constructor model in the envelope context', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        model: 'constructor-model',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'turn_started', context: { model: 'ambient-model' }, properties: {} });
    await appender.flush();

    expect(requests[0]?.body.events[0]?.['context_model']).toBe('ambient-model');
  });

  it('snapshots business_id into the envelope context and user_id at track time, groups sends by user_id, and clears on logout', async () => {
    const requests: CapturedRequest[] = [];
    let resolveInitial: ((identity: { businessId?: string; userId?: string } | null) => void) | undefined;
    let currentIdentity: { businessId?: string; userId?: string } | null = null;
    let initialLoaded = false;
    const telemetry = new TelemetryService();
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        getIdentity: () => {
          if (initialLoaded) return Promise.resolve(currentIdentity);
          return new Promise((resolve) => {
            resolveInitial = (identity) => {
              initialLoaded = true;
              currentIdentity = identity;
              resolve(identity);
            };
          });
        },
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );
    telemetry.addAppender(appender);

    telemetry.track2('session_started', {
      resumed: false,
      source: 'startup',
      experimental_flags: '',
      experimental_beta: false,
    });
    void appender.refreshIdentity();
    resolveInitial?.({ businessId: 'biz_early', userId: 'u_early' });
    await appender.flush();

    currentIdentity = { businessId: 'biz_1', userId: 'u_1' };
    telemetry.setIdentity(currentIdentity);
    telemetry.track2('session_renamed', {});
    telemetry.track2('oauth_workspace_switch_finished', {
      provider: 'kimi-code',
      target_type: 'personal',
      business_id: '',
      outcome: 'ok',
      duration_ms: 1,
    });
    telemetry.track2('logout', { provider: 'kimi-code', trigger: 'user' });
    telemetry.setIdentity(null);
    telemetry.track2('session_deleted', {});
    telemetry.track2('exit', { duration_ms: 1 });
    await appender.flush();

    expect(
      requests.map((req) => [
        req.body.user_id,
        req.body.events.map((e) => [e['event'], e['context_business_id'], e['property_business_id']]),
      ]),
    ).toEqual([
      ['u_early', [['kfc_session_started', 'biz_early', undefined]]],
      [
        'u_1',
        [
          ['kfc_session_renamed', 'biz_1', undefined],
          ['kfc_oauth_workspace_switch_finished', 'biz_1', ''],
          ['kfc_logout', 'biz_1', undefined],
        ],
      ],
      [
        'kfc_device_id_dev123',
        [
          ['kfc_session_deleted', undefined, undefined],
          ['kfc_exit', undefined, undefined],
        ],
      ],
    ]);
    expect(requests.flatMap((req) => req.body.events).every((e) => !('user_id' in e))).toBe(true);
  });

  it('keeps events pending while the business id is still being looked up', async () => {
    const requests: CapturedRequest[] = [];
    const telemetry = new TelemetryService();
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );
    telemetry.addAppender(appender);

    telemetry.track2('session_renamed', {});
    telemetry.setIdentity({ userId: 'u_1', businessId: undefined });
    telemetry.track2('session_deleted', {});
    telemetry.setIdentity({ userId: 'u_1', businessId: 'biz_1' });
    telemetry.track2('exit', { duration_ms: 1 });
    await appender.flush();

    expect(
      requests.map((req) => [
        req.body.user_id,
        req.body.events.map((e) => [e['event'], e['context_business_id']]),
      ]),
    ).toEqual([
      [
        'u_1',
        [
          ['kfc_session_renamed', 'biz_1'],
          ['kfc_session_deleted', 'biz_1'],
          ['kfc_exit', 'biz_1'],
        ],
      ],
    ]);
  });

  it('keeps user_id while the business id stays unknown and never backfills another user', async () => {
    const requests: CapturedRequest[] = [];
    const telemetry = new TelemetryService();
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );
    telemetry.addAppender(appender);

    telemetry.setIdentity({ userId: 'u_1', businessId: undefined });
    telemetry.track2('session_renamed', {});
    telemetry.setIdentity({ userId: 'u_2', businessId: 'biz_2' });
    telemetry.track2('session_deleted', {});
    await appender.flush();

    expect(
      requests.map((req) => [
        req.body.user_id,
        req.body.events.map((e) => [e['event'], e['context_business_id']]),
      ]),
    ).toEqual([
      ['u_1', [['kfc_session_renamed', undefined]]],
      ['u_2', [['kfc_session_deleted', 'biz_2']]],
    ]);
  });

  it('preserves real user_id when spooling failed sends to disk and retrying', async () => {
    const requests: CapturedRequest[] = [];
    let fail = true;
    const telemetry = new TelemetryService();
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        retryBackoffsMs: [],
        fetchImpl: makeFetch((req) => {
          if (fail) return statusResponse(500);
          requests.push(req);
          return okResponse();
        }),
      }),
    );
    telemetry.addAppender(appender);
    telemetry.setIdentity({ userId: 'u_disk', businessId: 'biz_disk' });
    telemetry.track2('session_renamed', {});
    await appender.flush();

    fail = false;
    await appender.retryDiskEvents();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.body.user_id).toBe('u_disk');
    expect(requests[0]?.body.events[0]?.['context_business_id']).toBe('biz_disk');
    expect(requests[0]?.body.events[0]).not.toHaveProperty('user_id');
  });

  it('sends Authorization header when a token is provided', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        getAccessToken: () => 'tok123',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();

    expect(requests[0]?.headers['Authorization']).toBe('Bearer tok123');
  });

  it('auto-flushes when the buffer reaches the threshold', async () => {
    let sends = 0;
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        flushThreshold: 3,
        fetchImpl: makeFetch(() => {
          sends += 1;
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'e1', context: {}, properties: {} });
    appender.track({ event: 'e2', context: {}, properties: {} });
    expect(sends).toBe(0);
    appender.track({ event: 'e3', context: {}, properties: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sends).toBe(1);
  });

  it('shutdown flushes the remaining buffered events', async () => {
    let sends = 0;
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch(() => {
          sends += 1;
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'e1', context: {}, properties: {} });
    await appender.shutdown();
    expect(sends).toBe(1);
  });

  it('shutdown saves events for the next start instead of waiting to retry', async () => {
    let attempts = 0;
    let waits = 0;
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch(() => {
          attempts += 1;
          return statusResponse(503);
        }),
        sleep: async () => {
          waits += 1;
        },
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.shutdown();

    expect({ attempts, waits }).toEqual({ attempts: 1, waits: 0 });
    const files = readdirSync(join(homeDir, 'telemetry')).filter((f) => f.startsWith('failed_'));
    expect(files).toHaveLength(1);
  });

  it('retries on 5xx and saves to disk after exhausting backoffs', async () => {
    let attempts = 0;
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch(() => {
          attempts += 1;
          return statusResponse(500);
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();

    expect(attempts).toBe(4);
    const files = readdirSync(join(homeDir, 'telemetry')).filter((f) => f.startsWith('failed_'));
    expect(files).toHaveLength(1);
  });

  it('retries a 401 once without the Authorization header', async () => {
    const seenAuths: (string | undefined)[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        getAccessToken: () => 'tok',
        fetchImpl: makeFetch((req) => {
          seenAuths.push(req.headers['Authorization']);
          if (req.headers['Authorization'] !== undefined) {
            return statusResponse(401);
          }
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();

    expect(seenAuths).toEqual(['Bearer tok', undefined]);
  });

  it('retries disk events and requeues the whole batch when the disk write fails', async () => {
    let shouldFail = true;
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch(() => (shouldFail ? statusResponse(500) : okResponse())),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();
    expect(
      readdirSync(join(homeDir, 'telemetry')).filter((f) => f.startsWith('failed_')),
    ).toHaveLength(1);

    shouldFail = false;
    await appender.retryDiskEvents();
    expect(
      readdirSync(join(homeDir, 'telemetry')).filter((f) => f.startsWith('failed_')),
    ).toHaveLength(0);

    const storage = new FileStorageService(homeDir);
    const write = storage.write.bind(storage);
    let failWrite = true;
    storage.write = async (scope, key, data) => {
      if (failWrite) throw new Error('disk full');
      return write(scope, key, data);
    };
    const requests: CapturedRequest[] = [];
    const requeued = new CloudAppender(
      baseOptions({
        homeDir,
        storage,
        retryBackoffsMs: [],
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return failWrite ? statusResponse(500) : okResponse();
        }),
      }),
    );
    requeued.track({ event: 'first', context: {}, properties: {} });
    requeued.track({ event: 'second', context: {}, properties: {} });
    await expect(requeued.flush()).rejects.toThrow('disk full');
    expect(requests).toHaveLength(1);

    failWrite = false;
    await requeued.flush();
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body.events.map((event) => event['event'])).toEqual([
      'kfc_first',
      'kfc_second',
    ]);
  });

  it('drops null values from the outbound payload', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        deviceId: 'dev123',
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: { empty: null, keep: 'yes' } });
    await appender.flush();

    expect(requests).toHaveLength(1);
    const event = requests[0]?.body.events[0];
    expect(event?.['property_keep']).toBe('yes');
    expect(event).not.toHaveProperty('property_empty');
    expect(event).not.toHaveProperty('session_id');
  });

  it('drops non-primitive properties and reports the violation', async () => {
    const errors: unknown[] = [];
    setUnexpectedErrorHandler((err) => errors.push(err));
    try {
      const requests: CapturedRequest[] = [];
      const appender = new CloudAppender(
        baseOptions({
          homeDir,
          fetchImpl: makeFetch((req) => {
            requests.push(req);
            return okResponse();
          }),
        }),
      );

      appender.track({
        event: 'evt',
        context: {},
        properties: { ok: 'yes', bad: { nested: true } as unknown as string },
      });
      await appender.flush();

      const event = requests[0]?.body.events[0];
      expect(event?.['property_ok']).toBe('yes');
      expect(event?.['property_bad']).toBeUndefined();
      expect(errors).toHaveLength(1);
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('delivers events after a dropped connection without leaving a copy on disk', async () => {
    let attempts = 0;
    const delivered: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          attempts += 1;
          if (attempts === 1) throw new TypeError('fetch failed');
          delivered.push(req);
          return okResponse();
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();

    expect(attempts).toBe(2);
    expect(delivered[0]?.body.events.map((event) => event['event'])).toEqual(['kfc_evt']);
    expect(existsSync(join(homeDir, 'telemetry'))).toBe(false);
  });

  it('gives up on events the collector refuses instead of sending them again', async () => {
    const requests: CapturedRequest[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch((req) => {
          requests.push(req);
          return statusResponse(400);
        }),
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    await appender.flush();
    await appender.flush();

    expect(requests).toHaveLength(1);
    expect(existsSync(join(homeDir, 'telemetry'))).toBe(false);
  });

  it('stops waiting for a silent collector after ten seconds and spaces out further attempts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const startedAt = Date.now();
    const attempts: number[] = [];
    let contacted = (): void => {};
    const firstAttempt = new Promise<void>((resolve) => { contacted = resolve; });
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        sleep: undefined,
        fetchImpl: ((_input, init) => {
          attempts.push(Date.now() - startedAt);
          contacted();
          if (attempts.length === 2) return Promise.resolve(statusResponse(503));
          if (attempts.length > 2) return Promise.resolve(okResponse());
          const signal = init!.signal!;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason as Error));
          });
        }) as typeof fetch,
      }),
    );

    appender.track({ event: 'evt', context: {}, properties: {} });
    const flushed = appender.flush();
    await firstAttempt;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(attempts).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1 + 1_000 + 4_000);
    await flushed;

    expect(attempts).toEqual([0, 11_000, 15_000]);
    expect(existsSync(join(homeDir, 'telemetry'))).toBe(false);
  });

  it('resends saved events of the last week and removes files it can never send', async () => {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const saved = (event: string, properties: Record<string, unknown> = {}) =>
      `${JSON.stringify({ event_id: event, device_id: 'dev', session_id: null, event, timestamp: 1, properties, context: {}, user_id: 'user_1' })}\n`;
    const files = {
      [`failed_${now - hour}_fresh.jsonl`]: saved('turn_started') + '\n' + saved('kfc_turn_ended'),
      [`failed_${now - 8 * 24 * hour}_old.jsonl`]: saved('too_old'),
      [`failed_${now - hour}_cut.jsonl`]: saved('half').slice(0, 20),
      [`failed_${now - hour}_nested.jsonl`]: saved('nested', { value: { secret: 'x' } }),
      'failed_unknown_date.jsonl': saved('undated'),
      [`failed_${now - hour}_waiting.jsonl`]: saved('waiting'),
      'other.jsonl': 'not ours',
    };
    mkdirSync(join(homeDir, 'telemetry'));
    for (const [name, content] of Object.entries(files)) writeFileSync(join(homeDir, 'telemetry', name), content);
    const sent: unknown[] = [];
    const appender = new CloudAppender(
      baseOptions({
        homeDir,
        fetchImpl: makeFetch(({ body }) => {
          const names = body.events.map((event) => event['event']);
          sent.push([body.user_id, ...names]);
          return names.includes('kfc_waiting') ? statusResponse(503) : okResponse();
        }),
      }),
    );

    await appender.retryDiskEvents();

    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        ['user_1', 'kfc_turn_started', 'kfc_turn_ended'],
        ['user_1', 'kfc_waiting'],
      ]),
    );
    expect(readdirSync(join(homeDir, 'telemetry')).toSorted()).toEqual([
      `failed_${now - hour}_waiting.jsonl`,
      'other.jsonl',
    ]);
  });
});
