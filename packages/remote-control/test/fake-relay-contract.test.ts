import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FileTokenStorage, KIMI_CODE_PROVIDER_NAME, resolveKimiTokenStorageName } from '@moonshot-ai/kimi-code-account';
import {
  registrationRejected,
  serviceError,
  startRemoteControlRelay,
  type RelayDevice,
  type RemoteControlRelay,
} from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RemoteControlDeviceClient } from '../src/device-client';
import { startRemoteControl, type RemoteControlHandle, type RemoteControlOptions } from '../src/remote-control';

const REFRESH_TOKEN = 'contract-refresh-token';
const LOCAL_SERVER_TOKEN = 'contract-local-token';

const DEVICE: RelayDevice = {
  device_id: 'device-1',
  alias: 'Workstation',
  status: 'online',
  platform: 'darwin',
  client_version: 'kimi-code/contract',
  local_base_url: 'http://127.0.0.1:58627',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  last_remote_access_at: '2026-01-01T00:00:00.000Z',
};

let relay: RemoteControlRelay;
let homeDir: string;
const handles: RemoteControlHandle[] = [];

beforeEach(async () => {
  relay = await startRemoteControlRelay({ refreshToken: REFRESH_TOKEN });
  homeDir = await mkdtemp(join(tmpdir(), 'kimi-rc-fake-relay-'));
  await new FileTokenStorage(join(homeDir, 'credentials')).save(resolveKimiTokenStorageName({ providerName: KIMI_CODE_PROVIDER_NAME }), {
    accessToken: 'contract-access-token',
    refreshToken: REFRESH_TOKEN,
    expiresAt: 0,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
  });
});

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  await relay.close();
  await rm(homeDir, { recursive: true, force: true });
});

function start(options: Partial<RemoteControlOptions> = {}): Promise<RemoteControlHandle> {
  return startRemoteControl({
    homeDir,
    localOrigin: 'http://127.0.0.1:1',
    localServerToken: LOCAL_SERVER_TOKEN,
    clientVersion: 'kimi-code/contract',
    urlSource: 'kimi_code_cli',
    relayOrigin: `${relay.origin}/coding-relay`,
    stderr: { write: () => true },
    ...options,
  }).then((handle) => {
    handles.push(handle);
    return handle;
  });
}

describe('the testkit Remote Control relay answers the real tunnel client', () => {
  it('registers the device, opens the HTTP tunnel and forwards a request to the local server', async () => {
    const seen: IncomingHttpHeaders[] = [];
    const local = createServer((request, response) => {
      seen.push(request.headers);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, path: request.url }));
    });
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    const localOrigin = `http://127.0.0.1:${String((local.address() as AddressInfo).port)}`;
    try {
      const handle = await start({ localOrigin });

      expect(relay.registrations()).toEqual([
        {
          index: 0,
          deviceId: handle.deviceId,
          token: REFRESH_TOKEN,
          reply: 'ack',
          payload: expect.objectContaining({ device_id: handle.deviceId, client_version: 'kimi-code/contract', local_base_url: localOrigin }),
        },
      ]);
      expect(relay.tunnels()).toEqual([handle.deviceId]);

      const response = await relay.forward('GET /api/v1/healthz HTTP/1.1\r\nHost: relay.test\r\n\r\n');

      expect(response).toContain('HTTP/1.1 200');
      expect(response).toContain('"ok":true');
      expect(seen[0]?.authorization).toBe(`Bearer ${LOCAL_SERVER_TOKEN}`);

      relay.disconnect('user_requested');
      await expect(handle.closed).resolves.toBe('user_requested');
      relay.verify();
    } finally {
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  });

  it('fails the start with the code and message of a rejected registration', async () => {
    relay.register(registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices'));

    await expect(start()).rejects.toThrow('Remote Control registration failed (DEVICE_LIMIT_REACHED): too many devices');

    expect(relay.registrations()[0]?.reply).toEqual(registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices'));
    expect(relay.tunnels()).toEqual([]);
    relay.verify();
  });

  it('keeps the start pending while the registration is held', async () => {
    const hold = relay.holdNextRegistration();

    const starting = start();
    const registration = await hold.reached();
    expect(relay.tunnels()).toEqual([]);
    hold.release();
    const handle = await starting;
    await expect(hold.settled()).resolves.toBe('released');

    expect(registration.deviceId).toBe(handle.deviceId);
    expect(relay.tunnels()).toEqual([handle.deviceId]);
    relay.verify();
  });

  it('abandons a held registration when the client gives up', async () => {
    const hold = relay.holdNextRegistration();
    const controller = new AbortController();

    const starting = start({ signal: controller.signal });
    await hold.reached();
    controller.abort();

    await expect(starting).rejects.toThrow();
    await expect(hold.settled()).resolves.toBe('abandoned');
    expect(relay.registrations()).toHaveLength(1);
    expect(relay.registrations()[0]?.reply).toBeUndefined();
    relay.verify();
  });

  it('serves the device list and management calls behind a session exchange', async () => {
    relay.devices([DEVICE], { maxDevices: 3 });
    const devices = new RemoteControlDeviceClient({ homeDir, relayOrigin: `${relay.origin}/coding-relay` });

    expect(await devices.listDevices()).toEqual({ devices: [DEVICE], max_devices: 3 });
    await devices.renameDevice('device-1', 'Renamed');
    await devices.deactivateDevice('device-1');
    await devices.deleteDevice('device-1');

    expect(relay.requests().map((request) => `${request.method} ${request.pathname} ${request.endpoint}`)).toEqual([
      'POST /coding-relay/auth/exchange exchange',
      'GET /coding-relay/v1/remote/devices list-devices',
      'PATCH /coding-relay/v1/remote/devices/device-1 rename-device',
      'POST /coding-relay/v1/remote/devices/device-1/deactivate deactivate-device',
      'DELETE /coding-relay/v1/remote/devices/device-1 delete-device',
    ]);
    expect(relay.requests('exchange')[0]?.json).toEqual({ access_token: 'contract-access-token', refresh_token: REFRESH_TOKEN, expires_in: 3600 });
    expect(relay.requests('rename-device')[0]?.json).toEqual({ alias: 'Renamed' });
    expect(relay.requests().slice(1).every((request) => request.cookie === 'rc_session=session-1')).toBe(true);
    relay.verify();
  });

  it('reports a rejected session exchange with its status and message', async () => {
    relay.exchange(serviceError(401, 'exchange rejected'));
    const devices = new RemoteControlDeviceClient({ homeDir, relayOrigin: `${relay.origin}/coding-relay` });

    await expect(devices.listDevices()).rejects.toThrow('Remote Control session exchange failed (HTTP 401): exchange rejected');

    expect(relay.requests().map((request) => request.endpoint)).toEqual(['exchange']);
    relay.verify();
  });
});
