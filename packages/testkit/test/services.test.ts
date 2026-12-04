import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { TestkitError } from '#/errors';
import {
  createKimiServices,
  registrationRejected,
  serviceError,
  startKimiServices,
  startRemoteControlRelay,
  type KimiServices,
  type RemoteControlRelay,
} from '#/services/index';

const opened: Array<KimiServices | RemoteControlRelay> = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((services) => services.close()));
});

function track(services: KimiServices): KimiServices {
  opened.push(services);
  return services;
}

function postJson(services: KimiServices, path: string, body: unknown, token = 'token'): Promise<Response> {
  return services.fetch(`${services.baseUrl}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function askTitle(services: KimiServices, chatContent: string, init: RequestInit = {}): Promise<Response> {
  return services.fetch(`${services.baseUrl}/tools`, {
    method: 'POST',
    headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'chat_title', params: { chat_content: chatContent } }),
    ...init,
  });
}

describe('fake Kimi services: session titles', () => {
  it('answers chat_title calls with the scripted titles in order and records each call', async () => {
    const services = track(createKimiServices());
    services.title('First title', 'Second title');

    const first = await askTitle(services, 'user: hello');
    const second = await askTitle(services, 'user: again');

    expect(await first.json()).toEqual({ title: 'First title' });
    expect(await second.json()).toEqual({ title: 'Second title' });
    expect(services.requests('title').map((request) => request.json)).toEqual([
      { method: 'chat_title', params: { chat_content: 'user: hello' } },
      { method: 'chat_title', params: { chat_content: 'user: again' } },
    ]);
    expect(services.requests('title')[0]?.authorization).toBe('Bearer token');
    expect(() => services.verify()).not.toThrow();
  });

  it('answers a scripted service error with its status and message', async () => {
    const services = track(createKimiServices());
    services.title(serviceError(503, 'title service unavailable'));

    const response = await askTitle(services, 'user: hello');

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: 'title service unavailable' });
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify for an unscripted title request and for scripted titles nobody asked for', async () => {
    const unscripted = track(createKimiServices());
    const response = await askTitle(unscripted, 'user: hello');
    expect(response.status).toBe(500);
    expect(() => unscripted.verify()).toThrow(/no title was scripted/);

    const unused = track(createKimiServices());
    unused.title('Never asked');
    expect(() => unused.verify()).toThrow(TestkitError);
    expect(() => unused.verify()).toThrow(/1 scripted title reply was never requested/);
  });

  it('rejects a tools call that is not chat_title', async () => {
    const services = track(createKimiServices());
    services.title('Unused');

    const response = await postJson(services, '/tools', { method: 'web_search', params: {} });

    expect(response.status).toBe(400);
    expect(services.problems()).toEqual([expect.stringMatching(/not a chat_title call/)]);
  });

  it('holds the next title request until the test releases it', async () => {
    const services = track(createKimiServices());
    services.title('Late title');
    const hold = services.holdNext('title');

    const pending = askTitle(services, 'user: hello');
    const reached = await hold.reached();
    expect(reached.json).toEqual({ method: 'chat_title', params: { chat_content: 'user: hello' } });
    expect(hold.isReached).toBe(true);
    expect(() => services.verify()).toThrow(/a hold on title request #0 was reached but never released/);

    hold.release();

    expect(await (await pending).json()).toEqual({ title: 'Late title' });
    await expect(hold.settled()).resolves.toBe('released');
    expect(() => services.verify()).not.toThrow();
  });

  it('lets a held request go when the client aborts it', async () => {
    const services = track(createKimiServices());
    services.title('Never delivered');
    const hold = services.holdNext('title');
    const controller = new AbortController();

    const pending = askTitle(services, 'user: hello', { signal: controller.signal });
    await hold.reached();
    controller.abort(new Error('client gave up'));

    await expect(pending).rejects.toThrow('client gave up');
    await expect(hold.settled()).resolves.toBe('abandoned');
    expect(services.requests('title')).toHaveLength(1);
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify for a hold that no request reached', () => {
    const services = track(createKimiServices());
    services.holdNext('storage');

    expect(() => services.verify()).toThrow(/a hold on the next storage request was never reached/);
  });

  it('checks the bearer token when one is configured', async () => {
    const services = track(createKimiServices({ accessToken: 'expected' }));

    const response = await postJson(services, '/tools', { method: 'chat_title', params: { chat_content: 'x' } }, 'wrong');

    expect(response.status).toBe(401);
    expect(services.problems()).toEqual([expect.stringMatching(/wrong access token/)]);
  });
});

describe('fake Kimi services: feedback', () => {
  it('runs submit, update, upload and completion over real HTTP and keeps the uploaded bytes', async () => {
    const services = track(await startKimiServices({ accessToken: 'token' }));
    expect(services.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/coding\/v1$/);

    const submitted = await postJson(services, '/feedback', { content: 'it broke', session_id: 's1' });
    expect(await submitted.json()).toEqual({ feedback_id: 1 });

    expect((await postJson(services, '/feedback/update', { feedback_id: 1, phase: 'uploading' })).status).toBe(200);

    const uploadUrl = await postJson(services, '/feedback/upload_url', { feedback_id: 1, file_size: 3 });
    const { upload } = (await uploadUrl.json()) as { upload: { id: number; parts: Array<{ part_number: number; url: string; size: number; method: string }> } };
    expect(upload.parts).toEqual([{ part_number: 1, url: `${services.origin}/storage/1`, size: 3, method: 'PUT' }]);

    const stored = await fetch(upload.parts[0]!.url, { method: 'PUT', body: new Uint8Array([0, 255, 7]) });
    expect(stored.status).toBe(200);
    expect(stored.headers.get('etag')).toBe('"testkit-etag-1"');

    expect((await postJson(services, '/feedback/upload_complete', { upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] })).status).toBe(200);

    const [feedback] = services.feedback();
    expect(feedback?.body).toEqual({ content: 'it broke', session_id: 's1' });
    expect(feedback?.updates).toEqual([{ feedback_id: 1, phase: 'uploading' }]);
    expect(feedback?.uploads[0]?.bytes).toEqual(new Uint8Array([0, 255, 7]));
    expect(feedback?.uploads[0]?.completion).toEqual({ upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] });
    expect(() => services.verify()).not.toThrow();
  });

  it('flags an upload completed before storage, with the wrong etag, or for an unknown upload', async () => {
    const services = track(createKimiServices());
    await postJson(services, '/feedback', { content: 'x' });
    await postJson(services, '/feedback/upload_url', { feedback_id: 1, file_size: 1 });
    await postJson(services, '/feedback/upload_complete', { upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] });
    await services.fetch(`${services.origin}/storage/1`, { method: 'PUT', body: 'x' });
    await postJson(services, '/feedback/upload_complete', { upload_id: 1, parts: [{ part_number: 1, etag: '"other"' }] });
    const unknown = await postJson(services, '/feedback/upload_complete', { upload_id: 9, parts: [] });

    expect(unknown.status).toBe(409);
    expect(services.problems()).toEqual([
      'upload 1 was completed before its bytes reached storage',
      'upload_complete for upload 1 sent etags ["\\"other\\""], expected ["\\"testkit-etag-1\\""]',
      'upload_complete names upload 9, which no upload_url request created',
    ]);
  });

  it('answers 409 for feedback the caller does not own, without recording a problem', async () => {
    const services = track(createKimiServices());

    const response = await postJson(services, '/feedback/update', { feedback_id: 42 });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: 'not owned or expired' });
    expect(services.problems()).toEqual([]);
  });

  it('refuses storage requests that carry an Authorization header or use the wrong method', async () => {
    const services = track(createKimiServices());
    services.uploadMethod('POST');
    await postJson(services, '/feedback', { content: 'x' });
    const { upload } = (await (await postJson(services, '/feedback/upload_url', { feedback_id: 1, file_size: 1 })).json()) as { upload: { parts: Array<{ url: string; method: string }> } };
    const part = upload.parts[0]!;
    expect(part.method).toBe('POST');

    const withToken = await services.fetch(part.url, { method: 'POST', headers: { authorization: 'Bearer token' }, body: 'x' });
    const wrongMethod = await services.fetch(part.url, { method: 'PUT', body: 'x' });

    expect(withToken.status).toBe(403);
    expect(wrongMethod.status).toBe(405);
    expect(services.problems()).toEqual([
      expect.stringMatching(/carried an Authorization header/),
      expect.stringMatching(/used PUT, but the upload URL was signed for POST/),
    ]);
  });
});

describe('fake Kimi services: unknown requests', () => {
  it('answers unknown requests with 404 and fails verify', async () => {
    const services = track(createKimiServices());

    const response = await services.fetch(`${services.baseUrl}/usages`);

    expect(response.status).toBe(404);
    expect(() => services.verify()).toThrow(/unexpected request GET \/coding\/v1\/usages/);
  });
});

function askConfig(services: KimiServices, path: '/client_configs' | '/resource_configs', body: unknown): Promise<Response> {
  return services.fetch(`${services.baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('fake Kimi services: client and resource configs', () => {
  it('answers each endpoint by the requested name and leaves unscripted names at 404', async () => {
    const services = track(createKimiServices());
    services.clientConfig('survey_popup', { enable: true });
    services.resourceConfig('estimated_cache_duration', { version: 1 });

    const client = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    const resource = await askConfig(services, '/resource_configs', { name: 'estimated_cache_duration' });
    const wrongEndpoint = await askConfig(services, '/client_configs', { name: 'estimated_cache_duration' });

    expect(await client.json()).toEqual({ name: 'survey_popup', config: { enable: true } });
    expect(await resource.json()).toEqual({ name: 'estimated_cache_duration', config: { version: 1 } });
    expect(wrongEndpoint.status).toBe(404);
    expect(services.requests().map((request) => request.endpoint)).toEqual(['client-configs', 'resource-configs', 'client-configs']);
    expect(() => services.verify()).not.toThrow();
  });

  it('answers every request with the latest reply for a name, including scripted errors', async () => {
    const services = track(createKimiServices());
    services.clientConfig('survey_popup', { enable: true });
    const first = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    const again = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    services.clientConfig('survey_popup', serviceError(500, 'config store down'));
    const failed = await askConfig(services, '/client_configs', { name: 'survey_popup' });

    expect(await first.json()).toEqual({ name: 'survey_popup', config: { enable: true } });
    expect(await again.json()).toEqual({ name: 'survey_popup', config: { enable: true } });
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ message: 'config store down' });
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify for a scripted config nobody asked for, including one replaced before it was asked for', async () => {
    const unused = track(createKimiServices());
    unused.resourceConfig('estimated_cache_duration', { version: 1 });
    expect(() => unused.verify()).toThrow(/the scripted resource-configs reply for "estimated_cache_duration" was never requested/);

    const replaced = track(createKimiServices());
    replaced.clientConfig('survey_popup', { enable: false });
    replaced.clientConfig('survey_popup', { enable: true });
    await askConfig(replaced, '/client_configs', { name: 'survey_popup' });
    expect(replaced.problems()).toEqual([]);
    expect(() => replaced.verify()).toThrow(/1 problem/);
  });

  it('rejects a config request without a name', async () => {
    const services = track(createKimiServices());

    const response = await askConfig(services, '/client_configs', { config: 'survey_popup' });

    expect(response.status).toBe(400);
    expect(() => services.verify()).toThrow(/did not name a config/);
  });

  it('serves configs over HTTP too', async () => {
    const services = track(await startKimiServices());
    services.clientConfig('survey_popup', { enable: true });

    const response = await fetch(`${services.baseUrl}/client_configs`, { method: 'POST', body: JSON.stringify({ name: 'survey_popup' }) });

    expect(await response.json()).toEqual({ name: 'survey_popup', config: { enable: true } });
    expect(() => services.verify()).not.toThrow();
  });
});

function relayTrack(relay: RemoteControlRelay): RemoteControlRelay {
  opened.push(relay);
  return relay;
}

function relaySocket(relay: RemoteControlRelay, path: string, token = 'refresh'): Promise<{ socket: WebSocket; messages: unknown[] }> {
  const socket = new WebSocket(`${relay.origin.replace('http', 'ws')}${path}`, [`kimi-code.bearer.${token}`]);
  const messages: unknown[] = [];
  socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString('utf8'))));
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve({ socket, messages }));
    socket.once('error', reject);
  });
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve) => socket.once('message', (data: Buffer) => resolve(JSON.parse(data.toString('utf8')))));
}

function register(socket: WebSocket, deviceId: string): Promise<unknown> {
  const reply = nextMessage(socket);
  socket.send(JSON.stringify({ type: 'register', payload: { device_id: deviceId, client_version: 'kimi-code/test' } }));
  return reply;
}

describe('fake Remote Control relay', () => {
  it('answers registrations from the script in order and acknowledges by default', async () => {
    const relay = relayTrack(await startRemoteControlRelay());
    relay.register(registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices'));
    const { socket } = await relaySocket(relay, '/v1/remote/create');

    expect(await register(socket, 'device-1')).toEqual({ type: 'register_nak', payload: { error_code: 'DEVICE_LIMIT_REACHED', error_message: 'too many devices' } });
    expect(await register(socket, 'device-1')).toEqual({ type: 'register_ack', payload: { success: true } });
    expect(relay.registrations().map((registration) => [registration.deviceId, registration.token, registration.reply])).toEqual([
      ['device-1', 'refresh', registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices')],
      ['device-1', 'refresh', 'ack'],
    ]);
    socket.close();
    expect(() => relay.verify()).not.toThrow();
  });

  it('fails verify for scripts nobody used and a hold never reached', async () => {
    const relay = relayTrack(await startRemoteControlRelay());
    relay.register('ack');
    relay.exchange(serviceError(401, 'expired'));
    relay.holdNextRegistration();

    expect(() => relay.verify()).toThrow(/3 problem\(s\)/);
    expect(() => relay.verify()).toThrow(/1 scripted registration reply was never used/);
    expect(() => relay.verify()).toThrow(/1 scripted session exchange reply was never requested/);
    expect(() => relay.verify()).toThrow(/a hold on the next registration was never reached/);
  });

  it('fails verify for a hold reached and never released while the client stays connected', async () => {
    const relay = relayTrack(await startRemoteControlRelay());
    const hold = relay.holdNextRegistration();
    const { socket } = await relaySocket(relay, '/v1/remote/create');
    socket.send(JSON.stringify({ type: 'register', payload: { device_id: 'device-1', client_version: 'kimi-code/test' } }));

    await hold.reached();

    expect(() => relay.verify()).toThrow(/a hold on registration #0 was reached but never released/);
    socket.close();
  });

  it('abandons a held registration whose client disconnects, without answering it or using the script', async () => {
    const relay = relayTrack(await startRemoteControlRelay());
    relay.register(registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices'));
    const hold = relay.holdNextRegistration();
    const { socket } = await relaySocket(relay, '/v1/remote/create');
    socket.send(JSON.stringify({ type: 'register', payload: { device_id: 'device-1', client_version: 'kimi-code/test' } }));
    await hold.reached();

    socket.close();

    await expect(hold.settled()).resolves.toBe('abandoned');
    expect(relay.registrations()).toEqual([expect.not.objectContaining({ reply: expect.anything() })]);
    expect(() => relay.verify()).toThrow(/1 scripted registration reply was never used/);
    expect(relay.problems()).toEqual([]);
  });

  it('refuses unknown paths, wrong tokens and tunnels without a registration', async () => {
    const relay = relayTrack(await startRemoteControlRelay({ refreshToken: 'refresh' }));

    await expect(relaySocket(relay, '/v1/remote/create', 'stale')).rejects.toThrow(/401/);
    await expect(relaySocket(relay, '/v1/remote/http?device_id=ghost')).rejects.toThrow(/409/);
    await expect(relaySocket(relay, '/v1/remote/stream/1')).rejects.toThrow(/404/);
    const unknown = await fetch(`${relay.origin}/v1/remote/sessions`);

    expect(unknown.status).toBe(404);
    expect(relay.problems()).toEqual([
      expect.stringMatching(/WebSocket upgrade to \/v1\/remote\/create used the wrong bearer token/),
      expect.stringMatching(/HTTP tunnel for device "ghost" opened without a registered management connection/),
      expect.stringMatching(/unexpected WebSocket upgrade to \/v1\/remote\/stream\/1/),
      expect.stringMatching(/unexpected request GET \/v1\/remote\/sessions/),
    ]);
  });

  it('answers device calls only with a session cookie from an exchange', async () => {
    const relay = relayTrack(await startRemoteControlRelay());
    const anonymous = await fetch(`${relay.origin}/v1/remote/devices`);
    const exchange = await fetch(`${relay.origin}/auth/exchange`, { method: 'POST', body: JSON.stringify({ access_token: 'a', refresh_token: 'r' }) });
    const cookie = exchange.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const listed = await fetch(`${relay.origin}/v1/remote/devices`, { headers: { cookie } });

    expect(anonymous.status).toBe(401);
    expect(cookie).toBe('rc_session=session-1');
    expect(await listed.json()).toEqual({ devices: [] });
    expect(() => relay.verify()).not.toThrow();
  });
});

describe('fake Kimi services: plugin marketplace', () => {
  it('records a catalog request and answers that no catalog is published', async () => {
    const services = track(createKimiServices());

    const response = await services.fetch(`${services.baseUrl}/plugins/marketplace`);

    expect(response.status).toBe(404);
    expect(services.requests().map((request) => request.endpoint)).toEqual(['plugin-marketplace']);
    expect(() => services.verify()).not.toThrow();
  });
});
