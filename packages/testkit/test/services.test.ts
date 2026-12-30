import { createHash } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { TestkitError } from '#/errors';
import { createFakeModel } from '#/model/fake-model';
import { say } from '#/model/steps';
import {
  createKimiServices,
  createModelCatalog,
  registrationRejected,
  serviceError,
  startHttpProxy,
  startKimiServices,
  startModelCatalog,
  startRemoteControlRelay,
  type HttpProxy,
  type KimiServices,
  type ModelCatalog,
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

  it('holds every request to an endpoint until the test releases them, tells which ones the client gave up, and passes verify while held', async () => {
    const services = track(createKimiServices());
    services.title('First', 'Second');
    const hold = services.holdAll('title');
    const outcomes = (): Record<string, string> =>
      Object.fromEntries(hold.held().map(({ request, outcome }) => [(request.json as { params: { chat_content: string } }).params.chat_content, outcome ?? 'held']));
    const controller = new AbortController();

    const given = askTitle(services, 'user: one', { signal: controller.signal });
    const kept = askTitle(services, 'user: two');
    await vi.waitFor(() => expect(outcomes()).toEqual({ 'user: one': 'held', 'user: two': 'held' }));
    controller.abort(new Error('client gave up'));
    await expect(given).rejects.toThrow('client gave up');
    await vi.waitFor(() => expect(outcomes()).toEqual({ 'user: one': 'abandoned', 'user: two': 'held' }));
    expect(() => services.verify()).not.toThrow();

    hold.release();

    expect((await kept).status).toBe(200);
    expect(outcomes()).toEqual({ 'user: one': 'abandoned', 'user: two': 'released' });
    expect(() => services.verify()).not.toThrow();
  });

  it('refuses a hold that would decide the same request as a hold already waiting on that endpoint', () => {
    const services = track(createKimiServices());
    const all = services.holdAll('title');

    expect(() => services.holdNext('title')).toThrow("holdNext('title') would hold a request that holdAll('title') already holds");
    expect(() => services.holdAll('title')).toThrow("holdAll('title') would overlap a hold the test already placed on that endpoint");
    expect(() => services.holdAll('storage')).not.toThrow();
    all.release();
    services.holdNext('title');
    expect(() => services.holdAll('title')).toThrow("holdAll('title') would overlap a hold the test already placed on that endpoint");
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

function postForm(services: KimiServices, path: string, form: Record<string, string>): Promise<Response> {
  return services.fetch(`${services.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
}

interface DeviceCode {
  user_code: string;
  device_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

async function authorizeDevice(services: KimiServices, prefix = ''): Promise<DeviceCode> {
  const response = await postForm(services, `${prefix}/api/oauth/device_authorization`, { client_id: 'client' });
  expect(response.status).toBe(200);
  return (await response.json()) as DeviceCode;
}

function pollToken(services: KimiServices, deviceCode: string, prefix = ''): Promise<Response> {
  return postForm(services, `${prefix}/api/oauth/token`, {
    client_id: 'client',
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
}

describe('fake Kimi services: device sign-in', () => {
  it('keeps the token pending until the sign-in page is opened, then hands out the access token once', async () => {
    const services = track(await startKimiServices({ accessToken: 'signed-in' }));

    const device = await authorizeDevice(services);
    expect(device).toEqual({
      user_code: 'TESTKIT-1',
      device_code: 'testkit-device-1',
      verification_uri: `${services.origin}/device`,
      verification_uri_complete: `${services.origin}/device?user_code=TESTKIT-1`,
      expires_in: 600,
      interval: 1,
    });

    const pending = await pollToken(services, device.device_code);
    expect(pending.status).toBe(400);
    expect(await pending.json()).toMatchObject({ error: 'authorization_pending' });

    const page = await fetch(`${device.verification_uri_complete}&source=desktop`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await page.text()).toContain('Signed in to Kimi Code');

    const granted = await pollToken(services, device.device_code);
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({
      access_token: 'signed-in-2',
      refresh_token: 'testkit-refresh-token-2',
      expires_in: 3600,
      scope: 'kimi-code',
      token_type: 'Bearer',
    });
    expect(services.requests().map((request) => request.endpoint)).toEqual(['device-authorization', 'token', 'sign-in-page', 'token']);
    expect(services.requests('token').every((request) => request.authorization === undefined)).toBe(true);
    expect(() => services.verify()).not.toThrow();
  });

  it('serves the account models, profile and workspaces to the signed-in token', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));
    const get = (path: string, token = 'signed-in'): Promise<Response> =>
      services.fetch(`${services.baseUrl}${path}`, { headers: { authorization: `Bearer ${token}` } });

    const models = await get('/models');
    const profile = await get('/me');
    const workspaces = await get('/workspaces');
    const refused = await get('/me', 'other');

    expect(await models.json()).toEqual({ data: [{ id: 'kimi-testkit', display_name: 'Kimi testkit', limit: { context: 131072 } }] });
    expect(await profile.json()).toEqual({ user_id: 'testkit-user', nickname: 'Testkit User', status: 'active', user_level: 20, user_level_name: 'Member' });
    expect(await workspaces.json()).toEqual({ workspaces: [{ type: 'personal', current: true, user: { nickname: 'Testkit User' }, roles: [] }] });
    expect(refused.status).toBe(401);
    expect(services.requests().map((request) => request.endpoint)).toEqual(['models', 'user-info', 'workspaces', 'user-info']);
    expect(services.problems()).toEqual(['request #3 to /coding/v1/me used the wrong access token']);
  });

  it('issues a token without an access token option and points the sign-in page under the prefix the client used', async () => {
    const services = track(createKimiServices());

    const device = await authorizeDevice(services, '/auth-a');
    await services.fetch(device.verification_uri_complete);
    const granted = await pollToken(services, device.device_code, '/auth-a');

    expect(device.verification_uri).toBe(`${services.origin}/auth-a/device`);
    expect(await granted.json()).toMatchObject({ access_token: 'testkit-access-token' });
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify for a missing client id, an unknown or used device code, another grant and an unknown sign-in code', async () => {
    const services = track(createKimiServices());
    const device = await authorizeDevice(services);
    await services.fetch(device.verification_uri_complete);
    await pollToken(services, device.device_code);

    const noClient = await postForm(services, '/api/oauth/device_authorization', {});
    const used = await pollToken(services, device.device_code);
    const unknown = await pollToken(services, 'other-device');
    const password = await postForm(services, '/api/oauth/token', { grant_type: 'password', username: 'user' });
    const page = await services.fetch(`${services.origin}/device?user_code=NOPE`);

    expect([noClient.status, used.status, unknown.status, password.status, page.status]).toEqual([400, 400, 400, 400, 404]);
    expect(await used.json()).toEqual({ error: 'invalid_grant' });
    expect(await password.json()).toEqual({ error: 'unsupported_grant_type' });
    expect(services.problems()).toEqual([
      'request #3 to device_authorization sent no client_id',
      'request #4 polled for device code "testkit-device-1", which was already exchanged for a token',
      'request #5 polled for device code "other-device", which no device authorization handed out',
      'request #6 to the token endpoint asked for grant "password"; the fake Kimi services only sign in with a device code',
      'the sign-in page was opened for user code "NOPE", which no device authorization handed out',
    ]);
  });

  it('turns the sign-in down after declineNextSignIn(), and lists every sign-in with its state', async () => {
    const services = track(createKimiServices());
    const approved = await authorizeDevice(services);
    services.declineNextSignIn();
    const declined = await authorizeDevice(services);

    await services.fetch(approved.verification_uri_complete);
    const page = await services.fetch(declined.verification_uri_complete);
    const granted = await pollToken(services, approved.device_code);
    const denied = await pollToken(services, declined.device_code);

    expect(await page.text()).toContain('Sign-in declined');
    expect(granted.status).toBe(200);
    expect(denied.status).toBe(400);
    expect(await denied.json()).toEqual({ error: 'access_denied', error_description: 'The user declined the sign-in.' });
    expect(services.signIns()).toEqual([
      { userCode: 'TESTKIT-1', verificationUrl: approved.verification_uri_complete, state: 'signed-in' },
      { userCode: 'TESTKIT-2', verificationUrl: declined.verification_uri_complete, state: 'denied' },
    ]);
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify when a sign-in was approved but its token was never collected', async () => {
    const services = track(createKimiServices());
    const device = await authorizeDevice(services);

    await services.fetch(device.verification_uri_complete);

    expect(services.signIns().map((signIn) => signIn.state)).toEqual(['approved']);
    expect(() => services.verify()).toThrow(/the sign-in with code TESTKIT-1 was approved, but the product never collected its token/);
  });

  it('approves a sign-in the product cancelled without expecting its token, and reports the product polling for it afterwards', async () => {
    const services = track(createKimiServices());
    const cancelled = await authorizeDevice(services);

    services.approveCancelledSignIn(cancelled.user_code);

    expect(services.signIns().map((signIn) => signIn.state)).toEqual(['approved']);
    expect(() => services.verify()).not.toThrow();
    const late = await pollToken(services, cancelled.device_code);
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ error: 'access_denied', error_description: 'the product cancelled this sign-in' });
    expect(services.signIns().map((signIn) => signIn.state)).toEqual(['approved']);
    expect(() => services.verify()).toThrow(/polled for device code "testkit-device-1", whose sign-in the product had cancelled/);
  });

  it('refuses to approve a cancelled sign-in it never handed out or that is no longer pending', async () => {
    const services = track(createKimiServices());
    const device = await authorizeDevice(services);
    await services.fetch(device.verification_uri_complete);

    expect(() => services.approveCancelledSignIn('NOPE')).toThrow('approveCancelledSignIn() got user code "NOPE", which no device authorization handed out');
    expect(() => services.approveCancelledSignIn(device.user_code)).toThrow('approveCancelledSignIn() needs a pending sign-in, but the sign-in with code TESTKIT-1 is approved');
  });

  it('forgets device codes on reset without handing the same code out again', async () => {
    const services = track(createKimiServices());
    const earlier = await authorizeDevice(services);

    await services.reset();

    const late = await services.fetch(earlier.verification_uri_complete);
    expect(late.status).toBe(404);
    expect((await authorizeDevice(services)).user_code).toBe('TESTKIT-2');
  });
});

describe('fake Kimi services: tokens after sign-in', () => {
  function getMe(services: KimiServices, token: string): Promise<Response> {
    return services.fetch(`${services.baseUrl}/me`, { headers: { authorization: `Bearer ${token}` } });
  }

  function refresh(services: KimiServices, refreshToken: string): Promise<Response> {
    return postForm(services, '/api/oauth/token', { client_id: 'client', grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  it('hands out a new token pair on every sign-in and refresh, counting the pair the test started with, and accepts only the latest unexpired access token', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));
    expect(services.accessToken).toBe('signed-in');

    services.expireAccessToken();
    const expired = await getMe(services, 'signed-in');
    const refreshed = await refresh(services, 'testkit-refresh-token');
    const superseded = await getMe(services, 'signed-in');
    const current = await getMe(services, 'signed-in-2');
    const staleRefresh = await refresh(services, 'testkit-refresh-token');

    expect(expired.status).toBe(401);
    expect(await refreshed.json()).toMatchObject({ access_token: 'signed-in-2', refresh_token: 'testkit-refresh-token-2', expires_in: 3600 });
    expect([superseded.status, current.status, staleRefresh.status]).toEqual([401, 200, 401]);
    expect(services.accessToken).toBe('signed-in-2');
    expect(services.requests('refresh')).toHaveLength(2);
    expect(services.problems()).toEqual([]);

    const again = await authorizeDevice(services);
    await services.fetch(again.verification_uri_complete);
    expect(await (await pollToken(services, again.device_code)).json()).toMatchObject({ access_token: 'signed-in-3' });
  });

  it('fails verify for a token or refresh token it never handed out', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));

    const forged = await getMe(services, 'forged');
    const forgedRefresh = await refresh(services, 'forged-refresh');

    expect([forged.status, forgedRefresh.status]).toEqual([401, 401]);
    expect(services.problems()).toEqual([
      'request #0 to /coding/v1/me used the wrong access token',
      'request #1 refreshed with "forged-refresh", a refresh token the fake Kimi services never handed out',
    ]);
  });

  it('accepts any token again after reset, when it was started without a signed-in token', async () => {
    const services = track(createKimiServices());
    const device = await authorizeDevice(services);
    await services.fetch(device.verification_uri_complete);
    await pollToken(services, device.device_code);
    expect((await getMe(services, 'earlier-test-token')).status).toBe(401);

    await services.reset();

    expect((await getMe(services, 'earlier-test-token')).status).toBe(200);
    expect(services.accessToken).toBeUndefined();
    expect(services.problems()).toEqual([]);

    const again = await authorizeDevice(services);
    await services.fetch(again.verification_uri_complete);
    expect(await (await pollToken(services, again.device_code)).json()).toMatchObject({ access_token: 'testkit-access-token-2' });
  });

  it('refuses expireAccessToken() before anyone signed in', () => {
    const services = track(createKimiServices());

    expect(() => services.expireAccessToken()).toThrow(TestkitError);
  });

  it('answers the usage endpoint for the signed-in token', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));

    const usages = await services.fetch(`${services.baseUrl}/usages`, { headers: { authorization: 'Bearer signed-in' } });

    expect(await usages.json()).toEqual({ usages: {} });
    expect(services.requests().map((request) => request.endpoint)).toEqual(['usages']);
  });
});

describe('fake Kimi services: model calls', () => {
  function chat(services: KimiServices, token?: string): Promise<Response> {
    return services.fetch(`${services.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ model: services.modelName, stream: false, messages: [{ role: 'user', content: 'Hi' }] }),
    });
  }

  it('passes model calls with the current access token to the fake model it was started with', async () => {
    const model = createFakeModel();
    const services = track(createKimiServices({ accessToken: 'signed-in', model }));
    model.script(say('Hello from the account.'));

    const answered = await chat(services, 'signed-in');
    services.expireAccessToken();
    const expired = await chat(services, 'signed-in');

    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ object: 'chat.completion', model: 'kimi-testkit' });
    expect(expired.status).toBe(401);
    expect(model.requests()).toHaveLength(1);
    expect(services.requests('model').map((request) => request.authorization)).toEqual(['Bearer signed-in', 'Bearer signed-in']);
    expect(services.requests('model').map((request) => request.accessToken)).toEqual(['signed-in', 'signed-in']);
    expect(services.problems()).toEqual([]);
    await model.close();
  });

  it('takes the access token of a model call from x-api-key when it has no authorization header', async () => {
    const model = createFakeModel();
    const services = track(createKimiServices({ accessToken: 'signed-in', model }));
    model.script(say('Hello over x-api-key.'));

    const response = await services.fetch(`${services.baseUrl}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'signed-in', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: services.modelName, max_tokens: 64, stream: false, messages: [{ role: 'user', content: 'Hi' }] }),
    });

    expect(response.status).toBe(200);
    expect(services.requests('model')).toMatchObject([{ accessToken: 'signed-in' }]);
    expect(services.requests('model')[0]?.authorization).toBeUndefined();
    expect(services.problems()).toEqual([]);
    await model.close();
  });

  it('fails verify for a model call when it was started without a model', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));

    const response = await chat(services, 'signed-in');

    expect(response.status).toBe(404);
    expect(() => services.verify()).toThrow(/is a model call, but the fake Kimi services were started without a model/);
  });
});

describe('fake Kimi services: unknown requests', () => {
  it('answers unknown requests with 404 and fails verify', async () => {
    const services = track(createKimiServices());

    const response = await services.fetch(`${services.baseUrl}/nothing-here`);

    expect(response.status).toBe(404);
    expect(() => services.verify()).toThrow(/unexpected request GET \/coding\/v1\/nothing-here/);
  });

  it('answers the icon a browser asks for along with the sign-in page with 404 and no problem', async () => {
    const services = track(createKimiServices());

    const response = await services.fetch(`${services.origin}/favicon.ico`);

    expect(response.status).toBe(404);
    expect(services.requests().map((request) => request.endpoint)).toEqual(['favicon']);
    expect(services.problems()).toEqual([]);
  });
});

function askConfig(services: KimiServices, path: '/client_configs' | '/client_configs/batch' | '/resource_configs', body: unknown): Promise<Response> {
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

  it('answers with the configs it was created with until a test scripts another reply, before and after a reset', async () => {
    const services = track(createKimiServices({ configs: { client: { survey_popup: { probability: 0.2 } }, resource: { client_banner: { items: [] } } } }));

    const first = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    const batch = await askConfig(services, '/client_configs/batch', { names: ['survey_popup', 'client_banner'] });
    const resource = await askConfig(services, '/resource_configs', { name: 'client_banner' });
    services.clientConfig('survey_popup', { probability: 1 });
    const scripted = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    await services.reset();
    const afterReset = await askConfig(services, '/client_configs', { name: 'survey_popup' });

    expect(await first.json()).toEqual({ name: 'survey_popup', config: { probability: 0.2 } });
    expect(await batch.json()).toEqual({ survey_popup: { probability: 0.2 }, client_banner: null });
    expect(await resource.json()).toEqual({ name: 'client_banner', config: { items: [] } });
    expect(await scripted.json()).toEqual({ name: 'survey_popup', config: { probability: 1 } });
    expect(await afterReset.json()).toEqual({ name: 'survey_popup', config: { probability: 0.2 } });
    expect(() => services.verify()).not.toThrow();
  });

  it('answers /client_configs/batch with a name-keyed map and null for unscripted names', async () => {
    const services = track(createKimiServices());
    services.clientConfig('survey_popup', { enable: true });

    const response = await askConfig(services, '/client_configs/batch', {
      names: ['survey_popup', 'unknown_name'],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ survey_popup: { enable: true }, unknown_name: null });
    expect(services.requests().map((request) => request.endpoint)).toEqual(['client-configs']);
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

  it('answers configs without a token, as the product asks before sign-in, and refuses a wrong token', async () => {
    const services = track(createKimiServices({ accessToken: 'signed-in' }));
    services.clientConfig('survey_popup', { enabled: true });

    const anonymous = await askConfig(services, '/client_configs', { name: 'survey_popup' });
    const wrong = await services.fetch(`${services.baseUrl}/resource_configs`, {
      method: 'POST',
      headers: { authorization: 'Bearer other', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'banner' }),
    });

    expect(await anonymous.json()).toEqual({ name: 'survey_popup', config: { enabled: true } });
    expect(wrong.status).toBe(401);
    expect(services.problems()).toEqual(['request #1 to /coding/v1/resource_configs used the wrong access token']);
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

  it('serves the latest scripted catalog on every request and a scripted failure with its status', async () => {
    const services = track(createKimiServices({ accessToken: 'token' }));
    const headers = { authorization: 'Bearer token' };
    services.pluginMarketplace({ plugins: [{ id: 'first' }] });

    const first = await services.fetch(`${services.baseUrl}/plugins/marketplace`, { headers });
    const again = await services.fetch(`${services.baseUrl}/plugins/marketplace`, { headers });
    services.pluginMarketplace(serviceError(503, 'catalog unavailable'));
    const failed = await services.fetch(`${services.baseUrl}/plugins/marketplace`, { headers });

    expect(await first.json()).toEqual({ plugins: [{ id: 'first' }] });
    expect(await again.json()).toEqual({ plugins: [{ id: 'first' }] });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ message: 'catalog unavailable' });
    expect(services.requests('plugin-marketplace').map((request) => request.authorization)).toEqual(['Bearer token', 'Bearer token', 'Bearer token']);
    expect(() => services.verify()).not.toThrow();
  });

  it('fails verify for a catalog nobody requested', () => {
    const services = track(createKimiServices());
    services.pluginMarketplace({ plugins: [] });

    expect(() => services.verify()).toThrow(/a scripted plugin marketplace catalog was never requested/);
  });

  it('hosts plugin archives on its origin with their digest and size', async () => {
    const services = track(createKimiServices());
    const bytes = new TextEncoder().encode('zip bytes');
    const archive = services.pluginArchive('demo-1.0.0.zip', bytes);

    const response = await services.fetch(archive.url);

    expect(archive).toEqual({
      url: `${services.origin}/kimi-code/plugins/demo-1.0.0.zip`,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    });
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(services.requests('plugin-archive')).toHaveLength(1);
    expect(() => services.verify()).not.toThrow();
  });

  it('asks for a token before serving an archive that requires one, without counting that as a problem', async () => {
    const services = track(createKimiServices({ accessToken: 'token' }));
    const archive = services.pluginArchive('private.zip', new Uint8Array([1, 2, 3]), { requireToken: true });

    const anonymous = await services.fetch(archive.url);
    const signed = await services.fetch(archive.url, { headers: { authorization: 'Bearer token' } });

    expect(anonymous.status).toBe(401);
    expect(signed.status).toBe(200);
    expect(() => services.verify()).not.toThrow();
  });

  it('refuses an archive request with the wrong token and fails verify', async () => {
    const services = track(createKimiServices({ accessToken: 'token' }));
    const archive = services.pluginArchive('demo.zip', new Uint8Array([1]));

    const response = await services.fetch(archive.url, { headers: { authorization: 'Bearer other' } });

    expect(response.status).toBe(401);
    expect(() => services.verify()).toThrow(/used the wrong access token/);
  });

  it('fails verify for an unknown archive and for an archive nobody downloaded', async () => {
    const services = track(createKimiServices());
    services.pluginArchive('unused.zip', new Uint8Array([1]));

    const response = await services.fetch(`${services.origin}/kimi-code/plugins/missing.zip`);

    expect(response.status).toBe(404);
    expect(() => services.verify()).toThrow(/names no archive the test published[\s\S]*"unused.zip" was never downloaded/);
  });

  it('rejects an archive name that is not a plain file name', () => {
    const services = track(createKimiServices());

    expect(() => services.pluginArchive('nested/demo.zip', new Uint8Array([1]))).toThrow(TestkitError);
  });
});

describe('fake Kimi services: reset', () => {
  it('releases held requests and forgets every script and record without reusing feedback or upload ids', async () => {
    const services = track(createKimiServices());
    await postJson(services, '/feedback', { content: 'earlier test' });
    await postJson(services, '/feedback/upload_url', { feedback_id: 1, file_size: 1 });
    services.title('Held title', 'Unused title');
    services.uploadMethod('POST');
    services.clientConfig('survey_popup', { enabled: true });
    services.resourceConfig('banner', { text: 'hello' });
    services.pluginMarketplace({ plugins: [] });
    services.pluginArchive('demo.zip', new Uint8Array([1]));
    services.holdNext('storage');
    const hold = services.holdNext('title');
    const pending = askTitle(services, 'user: hello');
    await hold.reached();

    await services.reset();

    expect(await (await pending).json()).toEqual({ title: 'Held title' });
    await expect(hold.settled()).resolves.toBe('released');
    expect(services.requests()).toEqual([]);
    expect(services.feedback()).toEqual([]);
    expect(() => services.verify()).not.toThrow();

    expect((await services.fetch(`${services.baseUrl}/plugins/marketplace`)).status).toBe(404);
    expect((await postJson(services, '/client_configs', { name: 'survey_popup' })).status).toBe(404);
    expect(await (await postJson(services, '/feedback', { content: 'next test' })).json()).toEqual({ feedback_id: 2 });
    const uploadUrl = await postJson(services, '/feedback/upload_url', { feedback_id: 2, file_size: 1 });
    const { upload } = (await uploadUrl.json()) as { upload: { id: number; parts: Array<{ url: string; method: string }> } };
    expect(upload).toMatchObject({ id: 2, parts: [{ url: `${services.origin}/storage/2`, method: 'PUT' }] });
    expect(services.requests().map((request) => request.endpoint)).toEqual(['plugin-marketplace', 'client-configs', 'feedback', 'upload-url']);
    expect(() => services.verify()).not.toThrow();
  });

  it('finishes held requests against the test that made them before forgetting their effects', async () => {
    const services = track(createKimiServices());
    const bytes = new Uint8Array([1, 2, 3]);
    const archive = services.pluginArchive('demo.zip', bytes);
    const feedbackHold = services.holdNext('feedback');
    const archiveHold = services.holdNext('plugin-archive');
    const submitted = postJson(services, '/feedback', { content: 'earlier test' });
    const downloaded = services.fetch(archive.url);
    await feedbackHold.reached();
    await archiveHold.reached();

    await services.reset();

    expect(await (await submitted).json()).toEqual({ feedback_id: 1 });
    const download = await downloaded;
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
    expect(services.feedback()).toEqual([]);
    expect(services.requests()).toEqual([]);
    expect(services.problems()).toEqual([]);
    expect(() => services.verify()).not.toThrow();
  });
});

function connectThrough(proxy: HttpProxy, authority: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: authority });
    request.once('error', reject);
    request.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`CONNECT answered ${String(response.statusCode)}`));
        return;
      }
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.once('error', reject);
      socket.write(`GET ${path} HTTP/1.1\r\nhost: ${authority}\r\nconnection: close\r\n\r\n`);
    });
    request.end();
  });
}

async function startTarget(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createHttpServer((request, response) => {
    response.setHeader('connection', 'close');
    response.end(`target:${request.url ?? ''}`);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe('fake HTTP proxy', () => {
  const proxies: HttpProxy[] = [];
  const targets: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all([...proxies.splice(0), ...targets.splice(0)].map((server) => server.close()));
  });

  it('tunnels CONNECT to the requested port on 127.0.0.1 and records each target', async () => {
    const target = await startTarget();
    targets.push(target);
    const proxy = await startHttpProxy();
    proxies.push(proxy);

    const reply = await connectThrough(proxy, `api.example.test:${String(target.port)}`, '/feedback');

    expect(reply).toContain('target:/feedback');
    expect(proxy.url).toBe(`http://127.0.0.1:${String(proxy.port)}`);
    expect(proxy.targets()).toEqual([`api.example.test:${String(target.port)}`]);
    expect(() => proxy.verify()).not.toThrow();
  });

  it('answers a plain proxied request with 501 and fails verify', async () => {
    const proxy = await startHttpProxy();
    proxies.push(proxy);

    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: 'http://api.example.test/feedback' }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.once('error', reject);
      request.end();
    });

    expect(status).toBe(501);
    expect(proxy.requests('unknown').map((request) => request.target)).toEqual(['http://api.example.test/feedback']);
    expect(() => proxy.verify()).toThrow(/only tunnels with CONNECT, but got GET http:\/\/api.example.test\/feedback/);
  });
});

describe('fake model catalog', () => {
  const catalogs: ModelCatalog[] = [];

  afterEach(async () => {
    await Promise.all(catalogs.splice(0).map((catalog) => catalog.close()));
  });

  function trackCatalog(catalog: ModelCatalog): ModelCatalog {
    catalogs.push(catalog);
    return catalog;
  }

  it('serves the catalog on any GET path, so a test can use the URL the product expects', async () => {
    const catalog = trackCatalog(createModelCatalog());
    catalog.providers({ acme: { id: 'acme', models: {} } });

    const response = await catalog.fetch(`${catalog.origin}/v1/models/catalog.json`);

    expect(await response.json()).toEqual({ acme: { id: 'acme', models: {} } });
    expect(catalog.requests('catalog').map((request) => request.path)).toEqual(['/v1/models/catalog.json']);
  });

  it('serves the latest scripted providers at api.json and records the API key', async () => {
    const catalog = trackCatalog(createModelCatalog({ apiKey: 'sk-registry' }));
    catalog.providers({ acme: { id: 'acme', models: {} } });

    const response = await catalog.fetch(catalog.url, { headers: { authorization: 'Bearer sk-registry' } });

    expect(catalog.url).toBe(`${catalog.origin}/api.json`);
    expect(await response.json()).toEqual({ acme: { id: 'acme', models: {} } });
    expect(catalog.requests('catalog').map((request) => request.authorization)).toEqual(['Bearer sk-registry']);
    expect(() => catalog.verify()).not.toThrow();
  });

  it('answers a scripted failure with its status', async () => {
    const catalog = trackCatalog(createModelCatalog());
    catalog.providers(serviceError(503, 'registry down'));

    const response = await catalog.fetch(catalog.url);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { message: 'registry down' } });
    expect(() => catalog.verify()).not.toThrow();
  });

  it('serves over HTTP after listen()', async () => {
    const catalog = trackCatalog(await startModelCatalog());
    catalog.providers({});

    const response = await fetch(catalog.url);

    expect(catalog.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\.json$/);
    expect(await response.json()).toEqual({});
  });

  it('fails verify for a wrong API key, a request with no scripted catalog, a request that is not GET and an unused catalog', async () => {
    const keyed = trackCatalog(createModelCatalog({ apiKey: 'sk-registry' }));
    keyed.providers({});
    expect((await keyed.fetch(keyed.url)).status).toBe(401);
    expect(() => keyed.verify()).toThrow(/used the wrong API key[\s\S]*a scripted model catalog was never requested/);

    const empty = trackCatalog(createModelCatalog());
    expect((await empty.fetch(empty.url)).status).toBe(500);
    expect((await empty.fetch(empty.url, { method: 'POST' })).status).toBe(404);
    expect(() => empty.verify()).toThrow(/no catalog was scripted[\s\S]*unexpected request POST \/api.json/);
  });
});
