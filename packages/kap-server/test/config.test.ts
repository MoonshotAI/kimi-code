import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { chmodSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ConfigChanged,
  ConfigRegistry,
  ConfigWarning,
  Error2,
  ErrorCodes,
  IConfigRegistry,
  IConfigService,
  IEventService,
  IManagedPolicyOptions,
  IManagedPolicyService,
  IManagedPolicyTrustChecker,
  createPosixTrustChecker,
  type ConfigSectionChangedEvent,
  type Event2,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { WebSocket } from 'ws';

import { ErrorCode } from '../src/protocol/error-codes';
import {
  configResponseSchema,
  patchConfigRequestSchema,
  type ConfigResponse,
} from '../src/protocol/rest-config';
import { registerConfigRoutes } from '../src/routes/config';
import { startConfigChangedPublisher } from '../src/services/config/configChangedPublisher';
import { type RunningServer, startServer } from '../src/start';
import { authedFetch, bearerToken } from './helpers/auth';
import { createFakeClock } from './helpers/fakeClock';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { setEnv, restoreEnvs } from './helpers/stubs';
import { removeTempHome } from './helpers/tempHome';
import { waitForAssertion } from './helpers/waitFor';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

function configWarningMessages(event: Event2<unknown>): readonly string[] {
  if (!(event instanceof ConfigWarning)) return [];
  return event.payload.warnings.map((warning) => warning.message);
}

function currentUid(): number {
  return typeof process.getuid === 'function' ? process.getuid() : 0;
}

async function readManagedConfig(server: RunningServer): Promise<ConfigResponse> {
  const res = await authedFetch(server, `http://127.0.0.1:${server.port}`, '/api/v1/config');
  expect(res.status).toBe(200);
  const body = (await res.json()) as Envelope<ConfigResponse>;
  return configResponseSchema.parse(body.data);
}

function warningMessageText(warnings: ConfigResponse['warnings']): string {
  return (warnings ?? []).map((warning) => warning.message).join('\n');
}

async function closeServer(server: RunningServer | undefined): Promise<void> {
  await server?.close();
}

describe('server-v2 /api/v1/config', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-config-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeTempHome(home);
      home = undefined;
    }
  });

  async function boot(toml?: string): Promise<void> {
    await writeFile(join(home as string, 'config.toml'), toml ?? '', 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
  }

  async function getConfig(): Promise<ConfigResponse> {
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<ConfigResponse>;
    expect(body.code).toBe(0);
    return configResponseSchema.parse(body.data);
  }

  async function patchConfig(patch: Record<string, unknown>): Promise<ConfigResponse> {
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<ConfigResponse>;
    expect(body.code).toBe(0);
    return configResponseSchema.parse(body.data);
  }

  it('GET echoes default_permission_mode and derives yolo = false', async () => {
    await boot('default_permission_mode = "auto"\n');
    const cfg = await getConfig();
    expect(cfg.default_permission_mode).toBe('auto');
    expect(cfg.yolo).toBe(false);
  });

  it('serializes the hosts section with its TOML field names', async () => {
    await boot(
      '[hosts.dev]\nhost = "devbox"\nidentity_file = "/tmp/key"\nremote_bin = "/opt/kimi"\n',
    );
    const cfg = (await getConfig()) as ConfigResponse & { hosts?: unknown };
    expect(cfg.hosts).toEqual({
      dev: { host: 'devbox', identity_file: '/tmp/key', remote_bin: '/opt/kimi' },
    });
  });

  it('POST { yolo: true } sets default_permission_mode = yolo and echoes yolo = true', async () => {
    await boot();
    const cfg = await patchConfig({ yolo: true });
    expect(cfg.default_permission_mode).toBe('yolo');
    expect(cfg.yolo).toBe(true);

    const after = await getConfig();
    expect(after.default_permission_mode).toBe('yolo');
    expect(after.yolo).toBe(true);
  });

  it('POST { default_permission_mode: auto } writes the canonical field and derives yolo = false', async () => {
    await boot();
    const cfg = await patchConfig({ default_permission_mode: 'auto' });
    expect(cfg.default_permission_mode).toBe('auto');
    expect(cfg.yolo).toBe(false);

    const after = await getConfig();
    expect(after.default_permission_mode).toBe('auto');
    expect(after.yolo).toBe(false);
  });

  it('merges official raw config fields into their domains without persisting a raw wrapper', async () => {
    await boot();
    const cfg = await patchConfig({
      raw: { auto_session_title: false, experimental: { cli: { example_flag: true } } },
    });
    expect(cfg.auto_session_title).toBe(false);
    expect(cfg.experimental?.cli?.['example_flag']).toBe(true);
    expect(cfg.raw).toBeUndefined();
  });

  it('rejects a flat experimental patch and accepts the profile buckets', async () => {
    await boot();
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ experimental: { notify_user: true } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<unknown>;
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
    expect(JSON.stringify(body)).toContain('experimental');

    const cfg = await patchConfig({ experimental: { cli: { notify_user: true } } });
    expect(cfg.experimental?.cli?.['notify_user']).toBe(true);
    const after = await getConfig();
    expect(after.experimental?.cli?.['notify_user']).toBe(true);
  });

  it('rejects an unknown key instead of dropping it and reporting success', async () => {
    await boot();
    for (const typo of ['plna_mode', 'default_plna_mode', 'unknown_top_level']) {
      const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [typo]: true }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Envelope<unknown>;
      expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(JSON.stringify(body)).toContain(typo);
    }
  });

  it('accepts the pass-through domains the SDK exposes, and keeps them out of the way', async () => {
    await boot();
    const cfg = await patchConfig({ plan_mode: true, auto_session_title: false, telemetry: true });
    expect(cfg.plan_mode).toBe(true);
    expect(cfg.auto_session_title).toBe(false);
    expect(cfg.telemetry).toBe(true);
  });

  it('accepts every config domain the engine resolves, so no resolvable key is unreachable by POST', async () => {
    await boot('default_permission_mode = "auto"\n');
    const config = (server as RunningServer).core.accessor.get(IConfigService);
    const domains = Object.keys(config.getAll());
    const writable = new Set(Object.keys(patchConfigRequestSchema.shape));
    const unreachable = domains.filter(
      (domain) => !writable.has(domain.replaceAll(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`)),
    );
    expect(
      unreachable,
      'a domain the engine resolves but POST /config has no schema key for is silently dropped instead of written',
    ).toEqual([]);
  });

  it('reports the same domains on GET as it accepts on POST', async () => {
    await boot('default_permission_mode = "auto"\n');
    const reported = Object.keys(await getConfig());
    const writable = new Set(Object.keys(patchConfigRequestSchema.shape));
    const missing = reported.filter((key) => key !== 'raw' && !writable.has(key));
    expect(missing, 'GET /config advertises domains POST /config cannot write').toEqual([]);
  });

  it('POST { auto_session_title: false } persists and GET echoes it', async () => {
    await boot();
    const cfg = await patchConfig({ auto_session_title: false });
    expect(cfg.auto_session_title).toBe(false);

    const after = await getConfig();
    expect(after.auto_session_title).toBe(false);
  });

  it('GET omits auto_session_title when the field is absent from config.toml', async () => {
    await boot();
    const cfg = await getConfig();
    expect(cfg.auto_session_title).toBeUndefined();
  });

  it('POST { disable_feedback_survey: true } persists and GET echoes it', async () => {
    await boot();
    const cfg = await patchConfig({ disable_feedback_survey: true });
    expect(cfg.disable_feedback_survey).toBe(true);

    const after = await getConfig();
    expect(after.disable_feedback_survey).toBe(true);
  });

  it('POST { tools } merges enabled and disabled independently and GET echoes both', async () => {
    await boot('[tools]\nenabled = ["Read"]\ndisabled = ["mcp__example__*"]\n');
    const disabled = await patchConfig({ tools: { disabled: ['Bash'] } });
    expect(disabled.tools).toEqual({ enabled: ['Read'], disabled: ['Bash'] });

    const enabled = await patchConfig({ tools: { enabled: ['Read', 'Bash'] } });
    expect(enabled.tools).toEqual({ enabled: ['Read', 'Bash'], disabled: ['Bash'] });
    expect((await getConfig()).tools).toEqual({ enabled: ['Read', 'Bash'], disabled: ['Bash'] });
  });

  it('POST { secondary_model } persists the subagent model pool and GET echoes it', async () => {
    await boot();
    const cfg = await patchConfig({
      secondary_model: {
        default_model: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap' },
      },
    });
    expect(cfg.secondary_model).toMatchObject({ defaultModel: 'provider/fast' });

    const after = await getConfig();
    expect(after.secondary_model).toMatchObject({
      defaultModel: 'provider/fast',
      models: { 'provider/fast': 'fast and cheap' },
    });
  });

  it('POST { secondary_model } preserves pool alias keys containing underscores', async () => {
    await boot();
    await patchConfig({
      secondary_model: {
        default_model: 'provider/fast_model',
        models: { 'provider/fast_model': '' },
      },
    });

    const after = await getConfig();
    expect(after.secondary_model).toMatchObject({
      defaultModel: 'provider/fast_model',
      models: { 'provider/fast_model': '' },
    });
    expect(
      Object.keys((after.secondary_model as { models: Record<string, string> }).models),
    ).not.toContain('provider/fastModel');
  });

  it('POST { secondary_model: null } clears the section and preserves other domains', async () => {
    await boot(
      [
        'default_model = "provider/main"',
        '',
        '[secondary_model]',
        'default_model = "provider/fast"',
        'default_effort = "high"',
        '',
        '[secondary_model.models]',
        '"provider/fast" = "fast and cheap"',
        '"provider/main" = "main model"',
        '',
      ].join('\n'),
    );

    const cfg = await patchConfig({ secondary_model: null });
    expect(cfg.secondary_model).toBeUndefined();
    expect(cfg.default_model).toBe('provider/main');

    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const after = await getConfig();
    expect(after.secondary_model).toBeUndefined();
    expect(after.default_model).toBe('provider/main');
  });

  it('POST { providers } converts fields of a provider id colliding with a map-valued key', async () => {
    await boot();
    await patchConfig({
      providers: {
        models: { type: 'openai', base_url: 'https://example.test', api_key: 'sk-test' },
      },
    });

    const after = await getConfig();
    expect(after.providers['models']).toMatchObject({
      type: 'openai',
      base_url: 'https://example.test',
      has_api_key: true,
    });
  });

  it('GET reports has_api_key for an api_key_env provider only while the variable is set', async () => {
    await boot('[providers.acme]\ntype = "openai"\napi_key_env = "KIMI_TEST_CONFIG_ROUTE_KEY"\n');
    try {
      setEnv('KIMI_TEST_CONFIG_ROUTE_KEY', 'sk-live');
      const live = await getConfig();
      expect(live.providers['acme']).toMatchObject({ has_api_key: true });

      setEnv('KIMI_TEST_CONFIG_ROUTE_KEY', '');
      const empty = await getConfig();
      expect(empty.providers['acme']).toMatchObject({ has_api_key: false });
    } finally {
      restoreEnvs();
    }
  });

  it('session create with a broken subagent model pool still succeeds', async () => {
    await boot('[secondary_model.models]\n"provider/fast" = "fast and cheap"\n');
    const res = await authedFetch(server as RunningServer, base, '/api/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { cwd: home as string } }),
    });
    const body = (await res.json()) as Envelope<{ id?: string }>;
    expect(body.code).toBe(0);
    expect(body.data?.id).toBeTruthy();
  });
});

describe('server-v2 config changed WS notifications', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-config-ws-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.close();
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  async function boot(toml?: string): Promise<void> {
    if (server === undefined) {
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
      });
      base = `http://127.0.0.1:${server.port}`;
    }
    await writeFile(join(home as string, 'config.toml'), toml ?? '', 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  interface ConfigChangedFrame {
    type: string;
    payload: {
      changedFields: string[];
      config: Record<string, unknown>;
      warnings?: Array<{ domain?: string; message: string }>;
    };
  }

  async function openWs(): Promise<ConfigChangedFrame[]> {
    const live = server as RunningServer;
    const ws = new WebSocket(`ws://127.0.0.1:${live.port}/api/v1/ws`, [
      `kimi-code.bearer.${bearerToken(live)}`,
    ]);
    sockets.push(ws);
    const frames: ConfigChangedFrame[] = [];
    ws.on('message', (data) => {
      const frame = JSON.parse((data as Buffer).toString()) as { type?: string };
      if (frame.type === 'event.config.changed' || frame.type === 'event.config.warning') frames.push(frame as ConfigChangedFrame);
    });
    await new Promise((resolve) => ws.on('open', resolve));
    return frames;
  }

  async function patchConfig(patch: Record<string, unknown>): Promise<void> {
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<unknown>;
    expect(body.code).toBe(0);
  }

  it('publishes a trailing event with camelCase changedFields and the full snapshot after POST /config', async () => {
    await boot('default_permission_mode = "auto"\n');
    const frames = await openWs();

    await patchConfig({ yolo: true });

    await waitForAssertion(() => { expect(frames.length).toBeGreaterThanOrEqual(1); });
    const last = frames.at(-1) as ConfigChangedFrame;
    expect(last.payload.changedFields).toEqual(['defaultPermissionMode']);
    expect(last.payload.config['default_permission_mode']).toBe('yolo');
    expect(last.payload.config['yolo']).toBe(true);
    expect(last.payload.config).toHaveProperty('providers');
  });

  it('publishes camelCase changedFields on the engine write path used by OAuth refreshes', async () => {
    await boot();
    const frames = await openWs();

    const config = (server as RunningServer).core.accessor.get(IConfigService);
    await config.ready;
    await config.replace('defaultModel', 'k2');

    await waitForAssertion(() => { expect(frames.length).toBeGreaterThanOrEqual(1); });
    const last = frames.at(-1) as ConfigChangedFrame;
    expect(last.payload.changedFields).toEqual(['defaultModel']);
    expect(last.payload.config['default_model']).toBe('k2');
  });

  it('publishes change and error diagnostic events when config.toml is edited outside the process and reloaded', async () => {
    await boot('default_permission_mode = "auto"\n');
    const frames = await openWs();
    const warnings: string[] = [];
    const events = (server as RunningServer).core.accessor.get(IEventService);
    const subscription = events.subscribe((event) => {
      warnings.push(...configWarningMessages(event));
    });

    await writeFile(
      join(home as string, 'config.toml'),
      'default_permission_mode = "yolo"\n',
      'utf-8',
    );
    const config = (server as RunningServer).core.accessor.get(IConfigService);
    await config.ready;
    await config.reload();

    await waitForAssertion(() => expect(frames.length).toBeGreaterThanOrEqual(1), {
      timeout: 10000,
    });
    const last = frames.at(-1) as ConfigChangedFrame;
    expect(last.payload.changedFields).toContain('defaultPermissionMode');
    expect(last.payload.config['default_permission_mode']).toBe('yolo');

    await writeFile(join(home as string, 'config.toml'), '= broken =', 'utf-8');
    await config.reload();
    await waitForAssertion(() => {
      expect(warnings).toContainEqual(expect.stringMatching(/failed to (parse|decode)/i));
    });
    subscription.dispose();
  });

  it('sends the current config warnings to a client that connects after config.toml was broken', async () => {
    await boot('[permission]\nrules = "deny everything"\n');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();

    const frames = await openWs();

    await waitForAssertion(() => {
      expect(frames.filter((frame) => frame.payload.warnings !== undefined)).toHaveLength(1);
    });
    expect(frames.find((frame) => frame.payload.warnings !== undefined)?.payload.warnings).toEqual([
      {
        domain: 'permission',
        message:
          'Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string',
      },
    ]);
  });

  it('sends no config warnings to a client that connects while config.toml is valid', async () => {
    await boot('default_permission_mode = "auto"\n');
    const frames = await openWs();

    await patchConfig({ yolo: true });

    await waitForAssertion(() => { expect(frames.length).toBeGreaterThanOrEqual(1); });
    expect(frames.filter((frame) => frame.payload.warnings !== undefined)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'returns startup managed diagnostics in GET /config for clients that connect after startup',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-config-managed-'));
      const managedDir = join(root, 'managed');
      const homeDir = join(root, 'home');
      let managedServer: RunningServer | undefined;
      try {
        await mkdir(managedDir, { recursive: true, mode: 0o755 });
        await mkdir(homeDir, { recursive: true });
        chmodSync(managedDir, 0o755);
        const policyPath = join(managedDir, 'policy.toml');
        await writeFile(policyPath, '[models]\nallowd_models = ["typo"]\n', { mode: 0o644 });
        chmodSync(policyPath, 0o644);

        managedServer = await startServer({
          hostIdentity: TEST_HOST_IDENTITY,
          host: '127.0.0.1',
          port: 0,
          homeDir,
          logLevel: 'silent',
          seeds: [
            [IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir }],
            [IManagedPolicyTrustChecker, createPosixTrustChecker(currentUid())],
          ],
        });
        await managedServer.core.accessor.get(IConfigService).ready;

        const initial = await readManagedConfig(managedServer);
        expect(initial.warnings).toHaveLength(1);
        const initialMessage = warningMessageText(initial.warnings);
        expect(initialMessage).toContain('Ignoring unknown keys in managed policy file');
        expect(initialMessage).toContain('models.allowd_models');

        await writeFile(policyPath, '[tools]\ndisabled = ["FetchURL"]\n', { mode: 0o644 });
        chmodSync(policyPath, 0o644);
        await managedServer.core.accessor.get(IManagedPolicyService).reload();
        await waitForAssertion(
          async () => {
            expect(
              (await readManagedConfig(managedServer as RunningServer)).warnings,
            ).toBeUndefined();
          },
          { timeout: 10000 },
        );
      } finally {
        await closeServer(managedServer);
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('closes the config publisher before the app, so a pending change is never delivered during shutdown', async () => {
    await boot();
    const published: string[] = [];
    const events = (server as RunningServer).core.accessor.get(IEventService);
    const subscription = events.subscribe((event) => {
      if (event.type === 'event.config.changed') published.push(event.type);
    });

    const config = (server as RunningServer).core.accessor.get(IConfigService);
    await config.ready;
    await config.replace('defaultModel', 'k2');
    for (const ws of sockets.splice(0)) ws.close();
    const live = server as RunningServer;
    server = undefined;
    await live.close();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(published).toHaveLength(0);
    subscription.dispose();
  });
});

describe('configChangedPublisher', () => {
  function setup() {
    const clock = createFakeClock();
    const listeners = new Set<(event: ConfigSectionChangedEvent) => void>();
    let backing: Record<string, unknown> = {};
    const published: ConfigChanged[] = [];
    let disposed = false;
    const core = {
      accessor: {
        get: (token: unknown) => {
          if (token === IConfigService) {
            return {
              onDidSectionChange: (listener: (event: ConfigSectionChangedEvent) => void) => {
                listeners.add(listener);
                return {
                  dispose: () => {
                    disposed = true;
                    listeners.delete(listener);
                  },
                };
              },
              getAll: () => backing,
            };
          }
          if (token === IConfigRegistry) return new ConfigRegistry();
          return {
            publish: (event: Event2<unknown>) => published.push(event as ConfigChanged),
          };
        },
      },
    } as unknown as Scope;
    const publisher = startConfigChangedPublisher(core, clock);
    const fire = (domain: string): void => {
      for (const listener of listeners) {
        listener({ domain, source: 'set', value: undefined, previousValue: undefined });
      }
    };
    return {
      clock,
      publisher,
      published,
      fire,
      isDisposed: () => disposed,
      setBacking: (value: Record<string, unknown>) => {
        backing = value;
      },
    };
  }

  it('merges section events inside one flush window into a single ConfigChanged', () => {
    const { published, fire, clock } = setup();

    fire('defaultPermissionMode');
    fire('defaultModel');
    clock.advance(50);

    expect(published).toHaveLength(1);
    expect(published[0]?.payload.changedFields).toEqual(['defaultModel', 'defaultPermissionMode']);
  });

  it('projects the full config snapshot at flush time', () => {
    const { published, fire, setBacking, clock } = setup();

    fire('defaultModel');
    setBacking({ defaultModel: 'k2', providers: {} });
    clock.advance(50);

    expect(published).toHaveLength(1);
    expect(published[0]?.payload.config).toEqual({ default_model: 'k2', providers: {} });
  });

  it('redacts inline model credentials from the published config projection', () => {
    const { published, fire, setBacking, clock } = setup();
    setBacking({
      providers: {},
      models: {
        'p/m': { provider: 'p', model: 'm', maxContextSize: 4096, apiKey: 'sk-secret' },
        'p/flat': {
          baseUrl: 'https://x.test',
          model: 'm',
          oauth: { storage: 'file', key: 'oauth/x' },
        },
      },
    });

    fire('models');
    clock.advance(50);

    expect(published).toHaveLength(1);
    const config = published[0]?.payload.config as Record<string, unknown>;
    const models = config['models'] as Record<string, Record<string, unknown>>;
    expect(models['p/m']).toEqual({
      provider: 'p',
      model: 'm',
      maxContextSize: 4096,
      has_api_key: true,
    });
    expect(models['p/flat']).toEqual({ baseUrl: 'https://x.test', model: 'm', has_api_key: true });
    expect(JSON.stringify(models)).not.toContain('sk-secret');
  });

  it('redacts inline service credentials from the published config projection', () => {
    const { published, fire, setBacking, clock } = setup();
    setBacking({
      providers: {},
      services: {
        moonshotSearch: {
          baseUrl: 'https://s.test',
          apiKey: 'sk-svc',
          customHeaders: { Authorization: 'Bearer abc', 'x-team': 'core' },
        },
      },
    });

    fire('services');
    clock.advance(50);

    expect(published).toHaveLength(1);
    const config = published[0]?.payload.config as Record<string, unknown>;
    const services = config['services'] as Record<string, Record<string, unknown>>;
    expect(services['moonshotSearch']).toEqual({
      baseUrl: 'https://s.test',
      has_api_key: true,
      custom_header_keys: ['Authorization', 'x-team'],
    });
    expect(JSON.stringify(services)).not.toContain('sk-svc');
    expect(JSON.stringify(services)).not.toContain('Bearer abc');
  });

  it('always delivers a trailing event for late-arriving changes', () => {
    const { published, fire, clock } = setup();

    fire('defaultPermissionMode');
    clock.advance(12);
    fire('models');
    clock.advance(12);

    expect(published).toHaveLength(2);
    expect(published[1]?.payload.changedFields).toEqual(['models']);
  });

  it('drops pending changes on close and never publishes afterwards', () => {
    const { published, publisher, fire, isDisposed, clock } = setup();

    fire('defaultModel');
    publisher.close();
    clock.advance(50);
    fire('models');
    clock.advance(50);

    expect(published).toHaveLength(0);
    expect(isDisposed()).toBe(true);
  });
});

describe('POST /config persistence failure reporting (a18/F2)', () => {
  const DOMAINS = ['planMode', 'autoSessionTitle', 'telemetry'] as const;

  interface CapturedRoute {
    handler: (
      req: { id: string; body: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void;
  }

  function harness(failOnDomain: string | undefined) {
    const captured: CapturedRoute[] = [];
    const applied: string[] = [];
    const setCalls: string[] = [];
    const logged: { level: string; msg: string }[] = [];
    const configService = {
      ready: Promise.resolve(),
      set: (domain: string): void => {
        setCalls.push(domain);
        if (domain === failOnDomain) {
          applied.push(domain);
          throw new Error2(
            ErrorCodes.CONFIG_PERSIST_BLOCKED,
            'Refusing to persist config: /tmp/config.toml could not be read; fix the file and reload before writing.',
          );
        }
        applied.push(domain);
      },
      getAll: (): Record<string, unknown> => ({ defaultPermissionMode: 'auto' }),
      diagnostics: (): readonly { domain?: string; message: string }[] => [],
    };
    const core = {
      accessor: {
        get: (token: unknown): unknown => {
          if (token === IConfigService) return configService;
          if (token === IConfigRegistry) return new ConfigRegistry();
          throw new Error(`unexpected service request: ${String(token)}`);
        },
      },
    } as unknown as Scope;
    const app = {
      post: (_path: string, _options: unknown, handler: CapturedRoute['handler']): unknown => {
        captured.push({ handler });
        return undefined;
      },
      get: (): unknown => undefined,
    };
    registerConfigRoutes(app as never, core);
    const post = captured.at(-1);
    if (post === undefined) throw new Error('POST /config route was not registered');
    const send = async (body: Record<string, unknown>): Promise<Envelope<unknown>> => {
      let payload: unknown;
      await post.handler(
        {
          id: 'req-1',
          body,
          log: {
            info: () => {},
            warn: () => {},
            error: (_obj: object, msg: string) => logged.push({ level: 'error', msg }),
          },
        } as never,
        {
          send: (value: unknown) => {
            payload = value;
          },
        },
      );
      return payload as Envelope<unknown>;
    };
    return { send, setCalls, applied, logged };
  }

  it('still merges every provided domain and answers 0 on the happy path', async () => {
    const { send, setCalls } = harness(undefined);
    const body = await send({ plan_mode: true, auto_session_title: false, telemetry: true });
    expect(body.code).toBe(0);
    expect(body.request_id).toBe('req-1');
    expect(setCalls).toEqual([...DOMAINS]);
  });

  it('reports 50003 with the applied and failed domains when persistence is blocked mid-patch', async () => {
    const { send, setCalls, logged } = harness('autoSessionTitle');
    const body = await send({ plan_mode: true, auto_session_title: false, telemetry: true });

    expect(body.code).toBe(ErrorCode.PERSISTENCE_FAILURE);
    expect(body.code).toBe(50003);
    expect(body.request_id).toBe('req-1');
    expect(body.data).toBeNull();
    expect(body.msg).toContain('applied: planMode');
    expect(body.msg).toContain('failed: autoSessionTitle');
    expect(body.msg).toContain('fix the file and reload before writing');
    expect(setCalls).toEqual(['planMode', 'autoSessionTitle']);
    expect(logged.some((entry) => entry.msg.includes('persist'))).toBe(true);
  });

  it('reports the first failing domain when the very first domain is blocked', async () => {
    const { send } = harness('planMode');
    const body = await send({ plan_mode: true, auto_session_title: false });

    expect(body.code).toBe(50003);
    expect(body.msg).toContain('applied: (none)');
    expect(body.msg).toContain('failed: planMode');
  });

  it('answers 50003 with the applied and failed domains on the real endpoint when config.toml is unreadable', async () => {
    const brokenHome = await mkdtemp(join(tmpdir(), 'kimi-server-v2-config-broken-'));
    const broken = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: brokenHome,
      logLevel: 'silent',
    });
    try {
      const tomlPath = join(brokenHome, 'config.toml');
      await writeFile(tomlPath, 'this is = not = toml\n', 'utf-8');
      await broken.core.accessor.get(IConfigService).reload();

      const res = await authedFetch(broken, `http://127.0.0.1:${broken.port}`, '/api/v1/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan_mode: true }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Envelope<unknown>;
      expect(body.code).toBe(50003);
      expect(body.code).toBe(ErrorCode.PERSISTENCE_FAILURE);
      expect(body.msg).toContain('applied: (none)');
      expect(body.msg).toContain('failed: planMode');
      expect(typeof body.request_id).toBe('string');

      expect(await readFile(tomlPath, 'utf-8')).toBe('this is = not = toml\n');
    } finally {
      await broken.close();
      await removeTempHome(brokenHome);
    }
  });
});
