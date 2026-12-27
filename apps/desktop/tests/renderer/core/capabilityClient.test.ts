import { describe, expect, it, vi } from 'vitest';
import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import { DaemonApiError } from '../../../src/renderer/core/api/errors';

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

const wireCapability = {
  id: 'kimi-cu',
  display_name: 'Kimi Computer Use',
  description: 'macOS GUI automation',
  supported: true,
  state: 'partial',
  version: '0.4.18',
  steps: [
    { id: 'plugin', state: 'ok', detail: '0.4.18' },
    { id: 'permissions', state: 'missing', detail: 'screenRecording' },
  ],
  install: { running: false },
};

describe('DaemonKimiWebApi capabilities', () => {
  it('listCapabilities GETs /capabilities and returns the array', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(envelope({ capabilities: [wireCapability] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await makeApi().listCapabilities();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/capabilities');
    expect(init.method).toBe('GET');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'kimi-cu', state: 'partial', version: '0.4.18' });
  });

  it('listCapabilities tolerates a missing capabilities field', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(envelope({})));
    expect(await makeApi().listCapabilities()).toEqual([]);
  });

  it('getCapability GETs the encoded id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope(wireCapability));
    vi.stubGlobal('fetch', fetchMock);

    const result = await makeApi().getCapability('kimi-cu');

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe('http://test.local/api/v1/capabilities/kimi-cu');
    expect(result.steps).toHaveLength(2);
  });

  it('installCapability POSTs the :install action', async () => {
    const installing = { ...wireCapability, install: { running: true, step: 'plugin' } };
    const fetchMock = vi.fn().mockResolvedValue(envelope(installing));
    vi.stubGlobal('fetch', fetchMock);

    const result = await makeApi().installCapability('kimi-cu');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/capabilities/kimi-cu:install');
    expect(init.method).toBe('POST');
    expect(result.install).toEqual({ running: true, step: 'plugin' });
  });

  it('sends explicit consent to stop running processes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope(wireCapability));
    vi.stubGlobal('fetch', fetchMock);
    await makeApi().installCapability('kimi-cu', { stopRunningProcesses: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ stop_running_processes: true });
  });

  it('requestCapabilityPermissions POSTs the :request-permissions action', async () => {
    const granted = {
      ...wireCapability,
      state: 'ready',
      steps: [
        { id: 'plugin', state: 'ok' },
        { id: 'permissions', state: 'ok' },
        { id: 'permissions.accessibility', state: 'ok' },
        { id: 'permissions.screenRecording', state: 'ok' },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(envelope(granted));
    vi.stubGlobal('fetch', fetchMock);
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    const result = await makeApi().requestCapabilityPermissions('kimi-cu');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://test.local/api/v1/capabilities/kimi-cu:request-permissions');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeDefined();
    expect(timeout).toHaveBeenCalledOnce();
    expect(timeout.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(250_000);
    expect(result.state).toBe('ready');
    expect(result.steps.find((step) => step.id === 'permissions')?.state).toBe('ok');
  });

  it('surfaces wire error codes via DaemonApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: 40923,
            msg: 'Capability "kimi-cu" is not supported on linux/x64',
            data: null,
            request_id: 'req_t',
          }),
          { status: 200 },
        ),
      ),
    );

    const error = await makeApi()
      .installCapability('kimi-cu')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DaemonApiError);
    expect((error as DaemonApiError).code).toBe(40923);
  });
});
