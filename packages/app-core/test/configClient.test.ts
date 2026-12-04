import { describe, expect, it, vi } from 'vitest';
import { DaemonKimiWebApi } from '../src/api/daemon/client';

const identity = {
  clientId: 'web_t',
  clientName: 't',
  clientVersion: '0',
  clientUiMode: 'web',
};

function makeApi() {
  return new DaemonKimiWebApi({
    origin: 'http://test.local',
    identity,
  });
}

function envelope(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, msg: '', data, request_id: 'req_t' }), { status });
}

describe('DaemonKimiWebApi.getConfig secondary_model', () => {
  it('maps the wire secondary_model passthrough (camelCase inner keys)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        envelope({
          providers: {},
          secondary_model: {
            defaultModel: 'kimi/k2',
            defaultEffort: 'high',
            models: { 'kimi/k2': '' },
          },
        }),
      ),
    );

    const config = await makeApi().getConfig();

    expect(config.secondaryModel).toEqual({
      defaultModel: 'kimi/k2',
      defaultEffort: 'high',
      models: { 'kimi/k2': '' },
    });
  });

  it('leaves secondaryModel undefined when the server omits the field', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(envelope({ providers: {} })));

    const config = await makeApi().getConfig();

    expect(config.secondaryModel).toBeUndefined();
  });
});

describe('DaemonKimiWebApi.setConfig secondaryModel', () => {
  it('POSTs the secondary_model wire key and maps the echoed config', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      envelope({ providers: {}, secondary_model: { defaultModel: 'kimi/k2', defaultEffort: 'high' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const config = await makeApi().setConfig({
      secondaryModel: { defaultModel: 'kimi/k2', defaultEffort: 'high' },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/config');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      secondary_model: { defaultModel: 'kimi/k2', defaultEffort: 'high' },
    });
    expect(config.secondaryModel).toEqual({ defaultModel: 'kimi/k2', defaultEffort: 'high' });
  });

  it('POSTs null to clear the secondary model configuration', async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope({ providers: {} }));
    vi.stubGlobal('fetch', fetchMock);

    const config = await makeApi().setConfig({ secondaryModel: null });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ secondary_model: null });
    expect(config.secondaryModel).toBeUndefined();
  });
});

describe('DaemonKimiWebApi config disableFeedbackSurvey', () => {
  it('maps the wire disable_feedback_survey key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(envelope({ providers: {}, disable_feedback_survey: true })),
    );

    const config = await makeApi().getConfig();

    expect(config.disableFeedbackSurvey).toBe(true);
  });

  it('POSTs disable_feedback_survey and maps the echoed config', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(envelope({ providers: {}, disable_feedback_survey: false }));
    vi.stubGlobal('fetch', fetchMock);

    const config = await makeApi().setConfig({ disableFeedbackSurvey: false });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ disable_feedback_survey: false });
    expect(config.disableFeedbackSurvey).toBe(false);
  });
});

describe('DaemonKimiWebApi.getMeta experimental_flags', () => {
  const wireMeta = {
    server_version: '1.0.0',
    server_id: 'srv_t',
    started_at: '2026-01-01T00:00:00Z',
    home_dir: '/home/me/.kimi-code',
    capabilities: { websocket: true },
    backend: 'v2',
  };

  it('maps home_dir to the server data directory', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(envelope(wireMeta)));

    const meta = await makeApi().getMeta();

    expect(meta.homeDir).toBe('/home/me/.kimi-code');
  });

  it('maps experimental_flags when the server reports it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        envelope({ ...wireMeta, experimental_flags: { 'secondary-model': true } }),
      ),
    );

    const meta = await makeApi().getMeta();

    expect(meta.experimentalFlags).toEqual({ 'secondary-model': true });
  });

  it('defaults experimentalFlags to {} when the server omits the field', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(envelope(wireMeta)));

    const meta = await makeApi().getMeta();

    expect(meta.experimentalFlags).toEqual({});
  });

  it('maps web_title when the server reports it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(envelope({ ...wireMeta, web_title: 'My Dev Box' })),
    );

    const meta = await makeApi().getMeta();

    expect(meta.webTitle).toBe('My Dev Box');
  });

  it("defaults webTitle to '' when the server omits the field", async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(envelope(wireMeta)));

    const meta = await makeApi().getMeta();

    expect(meta.webTitle).toBe('');
    expect(meta.experimentalBeta).toBeUndefined();
    expect(meta.experimentalFeatures).toBeUndefined();
  });

  it('maps experimental_beta and experimental_features wire fields to camelCase', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        envelope({
          ...wireMeta,
          experimental_beta: {
            profile: 'desktop',
            enabled: true,
            source: 'config',
            env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
            config_value: true,
          },
          experimental_features: [
            {
              id: 'notify_user',
              title: 'NotifyUser tool',
              description: 'Send structured updates.',
              env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
              stage: 'beta',
              effect_timing: 'next-session',
              enabled: true,
              active: true,
              source: 'beta-config',
              config_value: false,
            },
            {
              id: 'tower',
              title: 'Tower mode',
              description: 'Coordinate multiple agents.',
              env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
              stage: 'experimental',
              effect_timing: 'restart',
              enabled: true,
              active: false,
              source: 'config',
              config_value: true,
            },
          ],
        }),
      ),
    );

    const meta = await makeApi().getMeta();

    expect(meta.experimentalBeta).toEqual({
      profile: 'desktop',
      enabled: true,
      source: 'config',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
      configValue: true,
    });
    expect(meta.experimentalFeatures).toEqual([
      {
        id: 'notify_user',
        title: 'NotifyUser tool',
        description: 'Send structured updates.',
        env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
        stage: 'beta',
        effectTiming: 'next-session',
        enabled: true,
        active: true,
        source: 'beta-config',
        configValue: false,
      },
      {
        id: 'tower',
        title: 'Tower mode',
        description: 'Coordinate multiple agents.',
        env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
        stage: 'experimental',
        effectTiming: 'restart',
        enabled: true,
        active: false,
        source: 'config',
        configValue: true,
      },
    ]);
  });
});

describe('host text editing', () => {
  const path = '/custom home/AGENTS.md';
  const content = '\uFEFF  保留空白\r\n';

  it('reads exact UTF-8 bytes and sends plain text with the observed revision', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(content)).mockResolvedValueOnce(envelope({ revision: 'new' }));
    vi.stubGlobal('fetch', fetchMock);
    const api = makeApi();
    const snapshot = await api.readHostTextFile(path);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
    expect(snapshot).toEqual({ path, content, revision: 'b056f91e144410f5490747592a93165ef51b5835d75aadb8c0c2f439ded8b210' });
    await expect(api.writeHostTextFile(path, content, snapshot.revision)).resolves.toEqual({ revision: 'new' });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(new URL(url).pathname).toBe('/api/v1/fs:content');
    expect(new URL(url).searchParams.get('path')).toBe(path);
    expect(new URL(url).searchParams.get('revision')).toBe(snapshot.revision);
    expect(init).toMatchObject({ method: 'PUT', body: content, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  });

  it('only treats FS_PATH_NOT_FOUND as a missing file', async () => {
    const response = (code: number) => new Response(JSON.stringify({ code, msg: 'failed', data: null }), { status: 404 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(40409)).mockResolvedValueOnce(response(40411)));
    await expect(makeApi().readHostTextFile(path)).resolves.toEqual({ path, content: '', revision: null });
    await expect(makeApi().readHostTextFile(path)).rejects.toMatchObject({ code: 40411 });
  });
});

describe('DaemonKimiWebApi.setDefaultModel', () => {
  it('POSTs the set_default action with the effort, then returns the reloaded config', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(envelope({ default_model: 'kimi/k2', model: {} }))
      .mockResolvedValueOnce(envelope({ providers: {}, default_model: 'kimi/k2', thinking: { enabled: true, effort: 'high' } }));
    vi.stubGlobal('fetch', fetchMock);

    const config = await makeApi().setDefaultModel('kimi/k2', 'max');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/models/kimi%2Fk2:set_default');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ thinking: 'max' });
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe('http://test.local/api/v1/config');
    expect(config).toMatchObject({ defaultModel: 'kimi/k2', thinking: { enabled: true, effort: 'high' } });
  });

  it('sends an empty body when there is no effort to save', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(envelope({ default_model: 'kimi/k2', model: {} }))
      .mockResolvedValueOnce(envelope({ providers: {}, default_model: 'kimi/k2' }));
    vi.stubGlobal('fetch', fetchMock);

    await makeApi().setDefaultModel('kimi/k2');

    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({});
  });
});
