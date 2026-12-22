import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostRoutingControls, KimiWebApi } from '../../../src/renderer/core/api';
import { getClientApi, getDeviceApi, initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { sessionReadScope, workspaceReadScope } from '../../../src/renderer/client/client/observationScope';

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

describe('client api holder', () => {
  it('throws a descriptive error before initClientApi is called', () => {
    expect(() => getClientApi()).toThrow(/client api not initialized/);
    expect(() => getDeviceApi(undefined)).toThrow(/client api not initialized/);
    expect(() => getDeviceApi('devbox')).toThrow(/client api not initialized/);
  });

  it('returns the installed api and replaces it without aborting in-flight observations', () => {
    const first = { getMeta: vi.fn() } as unknown as KimiWebApi;
    const second = { getMeta: vi.fn() } as unknown as KimiWebApi;
    sessionReadScope.activate('s1');
    workspaceReadScope.activate('w1');

    initClientApi(first);
    expect(getClientApi()).toBe(first);
    initClientApi(second);
    expect(getClientApi()).toBe(second);
    expect(sessionReadScope.options('s1').signal?.aborted).toBe(false);
    expect(workspaceReadScope.options('w1').signal?.aborted).toBe(false);
  });

  it('aborts observation scopes and clears the holder on resetClientApi', () => {
    initClientApi({} as KimiWebApi);
    sessionReadScope.activate('s1');
    workspaceReadScope.activate('w1');
    const sessionSignal = sessionReadScope.options('s1').signal;
    const workspaceSignal = workspaceReadScope.options('w1').signal;

    resetClientApi();

    expect(sessionSignal?.aborted).toBe(true);
    expect(workspaceSignal?.aborted).toBe(true);
    expect(() => getClientApi()).toThrow(/client api not initialized/);
  });

  it('routes device api calls through HostRoutingControls when available', () => {
    const local = { getMeta: vi.fn() } as unknown as KimiWebApi;
    const remote = { getMeta: vi.fn() } as unknown as KimiWebApi;
    const deviceApi = vi.fn((hostId: string | undefined) => (hostId === 'devbox' ? remote : local));
    initClientApi(Object.assign(local, { deviceApi }) as KimiWebApi & HostRoutingControls);

    expect(getDeviceApi(undefined)).toBe(local);
    expect(getDeviceApi('devbox')).toBe(remote);
    expect(deviceApi).toHaveBeenCalledWith(undefined);
    expect(deviceApi).toHaveBeenCalledWith('devbox');
  });

  it('falls back to the primary api for undefined host and rejects unrouted ssh hosts', () => {
    const api = {} as KimiWebApi;
    initClientApi(api);

    expect(getDeviceApi(undefined)).toBe(api);
    expect(() => getDeviceApi('devbox')).toThrow('SSH host "devbox" is unavailable without host routing');
  });

  it('imports useKimiWebClient without an initialized api at module evaluation time', async () => {
    await expect(import('../../../src/renderer/client/client/useKimiWebClient')).resolves.toBeDefined();
  });
});
