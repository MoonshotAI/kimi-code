import { chmodSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ConfigChanged,
  ConfigRegistry,
  ConfigWarning,
  IConfigRegistry,
  IConfigService,
  IEventService,
  IManagedPolicyOptions,
  IManagedPolicyService,
  IManagedPolicyTrustChecker,
  ITelemetryService,
  createPosixTrustChecker,
  createWindowsTrustChecker,
  type ConfigSectionChangedEvent,
  type Event2,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { configResponseSchema, type ConfigResponse } from '../src/protocol/rest-config';
import { ErrorCode } from '../src/protocol/error-codes';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { type RunningServer, startServer } from '../src/start';
import { startConfigChangedPublisher } from '../src/services/config/configChangedPublisher';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authedFetch, bearerToken } from './helpers/auth';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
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
      await removeDirectory(home);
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

  it('defaults prompt_prediction.enabled to true and persists enabled=false under [prompt_prediction]', async () => {
    await boot('');
    expect((await getConfig()).prompt_prediction).toEqual({ enabled: true });

    const disabled = await patchConfig({ prompt_prediction: { enabled: false } });
    expect(disabled.prompt_prediction).toEqual({ enabled: false });
    expect(await readFile(join(home as string, 'config.toml'), 'utf8')).toContain('[prompt_prediction]');
    expect(await readFile(join(home as string, 'config.toml'), 'utf8')).toContain('enabled = false');
    expect((await getConfig()).prompt_prediction).toEqual({ enabled: false });

    await boot('[prompt_prediction]\nenabled = false\n');
    expect((await getConfig()).prompt_prediction).toEqual({ enabled: false });

    const enabled = await patchConfig({ prompt_prediction: { enabled: true } });
    expect(enabled.prompt_prediction).toEqual({ enabled: true });
    expect((await getConfig()).prompt_prediction).toEqual({ enabled: true });
  });

  it('rejects non-boolean prompt_prediction.enabled with an error and keeps default', async () => {
    await boot('');
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt_prediction: { enabled: 'yes-please' } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number };
    expect(body.code).not.toBe(0);
    expect((await getConfig()).prompt_prediction).toEqual({ enabled: true });
  });

  it('POST { disable_feedback_survey: true } persists and GET echoes it', async () => {
    await boot();
    const cfg = await patchConfig({ disable_feedback_survey: true });
    expect(cfg.disable_feedback_survey).toBe(true);

    const after = await getConfig();
    expect(after.disable_feedback_survey).toBe(true);
  });

  it('GET echoes update_channel from config.toml and POST persists it', async () => {
    await boot('update_channel = "stable"\n');
    expect((await getConfig()).update_channel).toBe('stable');

    const cfg = await patchConfig({ update_channel: 'latest' });
    expect(cfg.update_channel).toBe('latest');
    expect((await getConfig()).update_channel).toBe('latest');

    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ update_channel: 'nightly' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number };
    expect(body.code).not.toBe(0);
    expect((await getConfig()).update_channel).toBe('latest');
  });

  it('POST { secondary_model } persists the subagent model pool and GET echoes it', async () => {
    await boot();
    const cfg = await patchConfig({
      secondary_model: {
        follow_main: true,
        models: { 'provider/fast': 'fast and cheap' },
      },
    });
    expect(cfg.secondary_model).toMatchObject({ followMain: true });

    const after = await getConfig();
    expect(after.secondary_model).toMatchObject({
      followMain: true,
      models: { 'provider/fast': 'fast and cheap' },
    });
  });

  it('POST { secondary_model } preserves pool alias keys containing underscores', async () => {
    await boot();
    await patchConfig({
      secondary_model: { models: { 'provider/fast_model': '' } },
    });

    const after = await getConfig();
    expect(after.secondary_model).toMatchObject({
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

  it('POST { secondary_model } maps snake_case patches, preserves provider ids, drops the removed default_model and default_effort keys, and deletes null keys', async () => {
    await boot();
    await patchConfig({
      secondary_model: {
        default_model: 'provider/fast_model',
        default_effort: 'high',
        follow_main: true,
        providers: ['managed:kimi-code', 'my_provider'],
        models: {
          'provider/fast_model': { description: 'fast', effort: 'low' },
          'provider/smart_model': 'smart',
        },
      },
    });
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    expect((await getConfig()).secondary_model).toEqual({
      followMain: true,
      providers: ['managed:kimi-code', 'my_provider'],
      models: {
        'provider/fast_model': { description: 'fast', effort: 'low' },
        'provider/smart_model': 'smart',
      },
    });

    await patchConfig({
      secondary_model: {
        follow_main: null,
        providers: null,
        models: { 'provider/smart_model': null },
      },
    });
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    expect((await getConfig()).secondary_model).toEqual({
      models: { 'provider/fast_model': { description: 'fast', effort: 'low' } },
    });
    const onDisk = await readFile(join(home as string, 'config.toml'), 'utf-8');
    expect(onDisk).not.toContain('default_effort');
  });

  it('POST { secondary_model } tracks secondary_model_config_saved on success and failure without leaking text', async () => {
    await boot(
      '[models."provider/fast"]\nprovider = "acme"\nmodel = "fast"\n[models."provider/smart"]\nprovider = "acme"\nmodel = "smart"\n',
    );
    const records: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const registration = (server as RunningServer).core.accessor.get(ITelemetryService).addAppender({
      track: (record) => {
        if (record.event === 'secondary_model_config_saved') {
          records.push({ event: record.event, properties: record.properties });
        }
      },
    });
    try {
      await patchConfig({
        secondary_model: {
          follow_main: true,
          providers: ['acme'],
          models: { 'provider/fast': { description: 'private desc', effort: 'low' } },
          rule: 'private rule',
        },
      });
      const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secondary_model: { follow_main: 'not-a-boolean' } }),
      });
      expect(res.status).toBe(200);
      const failed = (await res.json()) as Envelope<unknown>;
      expect(failed.code).not.toBe(0);
    } finally {
      registration.dispose();
    }

    expect(records).toHaveLength(2);
    expect(records[0]!.properties).toMatchObject({
      follow_main: true,
      models: 'provider/fast',
      providers: 'acme',
      candidate_count: 3,
      described_model_count: 1,
      has_rule: true,
      mode: 'multi',
      outcome: 'ok',
    });
    expect(records[1]!.properties).toMatchObject({
      outcome: 'error',
      error_code: 'validation.failed',
    });
    expect(JSON.stringify(records)).not.toContain('private');
    expect(JSON.stringify(records)).not.toContain('not-a-boolean');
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
    vi.stubEnv('KIMI_TEST_CONFIG_ROUTE_KEY', 'sk-live');
    const live = await getConfig();
    expect(live.providers['acme']).toMatchObject({ has_api_key: true });

    vi.stubEnv('KIMI_TEST_CONFIG_ROUTE_KEY', '');
    const empty = await getConfig();
    expect(empty.providers['acme']).toMatchObject({ has_api_key: false });
  });

  it('GET reports has_api_key for an api_key_command provider without running it or exposing a key', async () => {
    await boot('[providers.acme]\ntype = "openai"\napi_key_command = "exit 9"\n');
    const cfg = await getConfig();
    expect(cfg.providers['acme']).toMatchObject({ has_api_key: true });
    expect(JSON.stringify(cfg.providers['acme'])).not.toContain('exit 9');
  });

  it('GET reports registry providers from the registry credential and never echoes the registry key', async () => {
    await boot(
      [
        '[provider_registries.corp]',
        'url = "https://corp.example.test/api.json"',
        'api_key = "sk-registry-secret"',
        '',
        '[providers.corp-openai]',
        'type = "openai"',
        'base_url = "https://corp.example.test/v1"',
        'registry = "corp"',
        '',
      ].join('\n'),
    );
    const res = await authedFetch(server as RunningServer, base, '/api/v1/config');
    const raw = await res.text();
    expect(raw).not.toContain('sk-registry-secret');
    expect(raw).not.toContain('provider_registries');

    const cfg = await getConfig();
    expect(cfg.providers['corp-openai']).toMatchObject({ has_api_key: true });
  });

  it('GET reports a registry api_key_env on the registry providers', async () => {
    await boot(
      [
        '[provider_registries.corp]',
        'url = "https://corp.example.test/api.json"',
        'api_key_env = "KIMI_TEST_CONFIG_ROUTE_REGISTRY_KEY"',
        '',
        '[providers.corp-openai]',
        'type = "openai"',
        'registry = "corp"',
        '',
      ].join('\n'),
    );
    vi.stubEnv('KIMI_TEST_CONFIG_ROUTE_REGISTRY_KEY', 'sk-live');
    expect((await getConfig()).providers['corp-openai']).toMatchObject({
      api_key_env: 'KIMI_TEST_CONFIG_ROUTE_REGISTRY_KEY',
      has_api_key: true,
    });
    vi.stubEnv('KIMI_TEST_CONFIG_ROUTE_REGISTRY_KEY', '');
    expect((await getConfig()).providers['corp-openai']).toMatchObject({ has_api_key: false });
  });

  it('GET reports no key for a registry provider whose registry has no credential', async () => {
    await boot(
      [
        '[provider_registries.corp]',
        'url = "https://corp.example.test/api.json"',
        '',
        '[providers.corp-openai]',
        'type = "openai"',
        'registry = "corp"',
        '',
      ].join('\n'),
    );
    expect((await getConfig()).providers['corp-openai']).toEqual({ type: 'openai', has_api_key: false });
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
    type: 'config';
    config: Record<string, unknown>;
    warnings?: { domain?: string; message: string }[];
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
      if (frame.type === 'config') frames.push(frame as ConfigChangedFrame);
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

  it('publishes a trailing flat config frame with the full snapshot after POST /config', async () => {
    await boot('default_permission_mode = "auto"\n');
    const frames = await openWs();

    await patchConfig({ yolo: true });

    await vi.waitFor(() => {
      const last = frames.at(-1);
      expect(last?.config['default_permission_mode']).toBe('yolo');
      expect(last?.config['yolo']).toBe(true);
      expect(last?.config).toHaveProperty('providers');
    });
  });

  it('publishes a flat config frame on the engine write path used by OAuth refreshes', async () => {
    await boot();
    const frames = await openWs();

    const config = (server as RunningServer).core.accessor.get(IConfigService);
    await config.ready;
    await config.replace('defaultModel', 'k2');

    await vi.waitFor(() => {
      expect(frames.at(-1)?.config['default_model']).toBe('k2');
    });
  });

  it('publishes change and error diagnostic events when config.toml is edited outside the process and reloaded', async () => {
    await boot('default_permission_mode = "auto"\n');
    const frames = await openWs();
    const warnings: string[] = [];
    const events = (server as RunningServer).core.accessor.get(IEventService);
    const subscription = events.subscribe((event) => {
      if (event instanceof ConfigWarning) {
        warnings.push(...event.payload.warnings.map((warning) => warning.message));
      }
    });

    await writeFile(
      join(home as string, 'config.toml'),
      'default_permission_mode = "yolo"\n',
      'utf-8',
    );
    const config = (server as RunningServer).core.accessor.get(IConfigService);
    await config.ready;
    await config.reload();

    await vi.waitFor(
      () => expect(frames.at(-1)?.config['default_permission_mode']).toBe('yolo'),
      { timeout: 10000 },
    );

    await writeFile(join(home as string, 'config.toml'), '= broken =', 'utf-8');
    await config.reload();
    await vi.waitFor(() => {
      expect(warnings).toContainEqual(expect.stringMatching(/failed to (parse|decode)/i));
    });
    subscription.dispose();
  });

  it('sends the current config warnings to a client that connects after config.toml was broken', async () => {
    await boot('[permission]\nrules = "deny everything"\n');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();

    const frames = await openWs();

    await vi.waitFor(() => expect(frames.filter((frame) => frame.warnings !== undefined)).toHaveLength(1));
    expect(frames.find((frame) => frame.warnings !== undefined)?.warnings).toEqual([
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

    await vi.waitFor(() => expect(frames.at(-1)?.config['default_permission_mode']).toBe('yolo'));
    expect(frames.flatMap((frame) => frame.warnings ?? [])).toEqual([]);
  });

  it('returns startup managed diagnostics in GET /config for clients that connect after startup', async () => {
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

      const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
      managedServer = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir,
        logLevel: 'silent',
        seeds: [
          [IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir }],
          [IManagedPolicyTrustChecker, process.platform === 'win32' ? createWindowsTrustChecker() : createPosixTrustChecker(uid)],
        ],
      });
      await managedServer.core.accessor.get(IConfigService).ready;

      const read = async (): Promise<ConfigResponse> => {
        const res = await authedFetch(
          managedServer as RunningServer,
          `http://127.0.0.1:${(managedServer as RunningServer).port}`,
          '/api/v1/config',
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as Envelope<ConfigResponse>;
        return configResponseSchema.parse(body.data);
      };

      const initial = await read();
      expect(initial.warnings).toHaveLength(1);
      expect(initial.warnings?.[0]?.message).toContain('Ignoring unknown keys in managed policy file');
      expect(initial.warnings?.[0]?.message).toContain('models.allowd_models');

      await writeFile(policyPath, '[tools]\ndisabled = ["FetchURL"]\n', { mode: 0o644 });
      chmodSync(policyPath, 0o644);
      await managedServer.core.accessor.get(IManagedPolicyService).reload();
      await vi.waitFor(async () => {
        expect((await read()).warnings).toBeUndefined();
      });
    } finally {
      await managedServer?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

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
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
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
    const publisher = startConfigChangedPublisher(core);
    const fire = (domain: string): void => {
      for (const listener of listeners) {
        listener({ domain, source: 'set', value: undefined, previousValue: undefined });
      }
    };
    return {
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
    vi.useFakeTimers();
    const { published, fire } = setup();

    fire('defaultPermissionMode');
    fire('defaultModel');
    vi.advanceTimersByTime(50);

    expect(published).toHaveLength(1);
    expect(published[0]?.payload.changedFields).toEqual(['defaultModel', 'defaultPermissionMode']);
  });

  it('projects the full config snapshot at flush time', () => {
    vi.useFakeTimers();
    const { published, fire, setBacking } = setup();

    fire('defaultModel');
    setBacking({ defaultModel: 'k2', providers: {} });
    vi.advanceTimersByTime(50);

    expect(published).toHaveLength(1);
    expect(published[0]?.payload.config).toEqual({ default_model: 'k2', providers: {} });
  });

  it('redacts inline model credentials from the published config projection', () => {
    vi.useFakeTimers();
    const { published, fire, setBacking } = setup();
    setBacking({
      providers: {},
      models: {
        'p/m': { provider: 'p', model: 'm', maxContextSize: 4096, apiKey: 'sk-secret' },
        'p/flat': { baseUrl: 'https://x.test', model: 'm', oauth: { storage: 'file', key: 'oauth/x' } },
      },
    });

    fire('models');
    vi.advanceTimersByTime(50);

    expect(published).toHaveLength(1);
    const config = published[0]?.payload.config as Record<string, unknown>;
    const models = config['models'] as Record<string, Record<string, unknown>>;
    expect(models['p/m']).toEqual({ provider: 'p', model: 'm', maxContextSize: 4096, has_api_key: true });
    expect(models['p/flat']).toEqual({ baseUrl: 'https://x.test', model: 'm', has_api_key: true });
    expect(JSON.stringify(models)).not.toContain('sk-secret');
  });

  it('redacts inline service credentials from the published config projection', () => {
    vi.useFakeTimers();
    const { published, fire, setBacking } = setup();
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
    vi.advanceTimersByTime(50);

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
    vi.useFakeTimers();
    const { published, fire } = setup();

    fire('defaultPermissionMode');
    vi.advanceTimersByTime(12);
    fire('models');
    vi.advanceTimersByTime(12);

    expect(published).toHaveLength(2);
    expect(published[1]?.payload.changedFields).toEqual(['models']);
  });

  it('drops pending changes on close and never publishes afterwards', () => {
    vi.useFakeTimers();
    const { published, publisher, fire, isDisposed } = setup();

    fire('defaultModel');
    publisher.close();
    vi.advanceTimersByTime(50);
    fire('models');
    vi.advanceTimersByTime(50);

    expect(published).toHaveLength(0);
    expect(isDisposed()).toBe(true);
  });
});
