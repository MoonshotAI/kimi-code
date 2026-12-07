import { startFakeModel, startKimiAccount, type FakeModel, type KimiAccount } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyManagedKimiCodeConfig, fetchManagedKimiCodeModels, type ManagedKimiConfigShape } from '../src/managed-kimi-code';
import { fetchManagedUsage } from '../src/managed-usage';
import { fetchManagedUserInfo } from '../src/managed-userinfo';
import { fetchManagedWorkspaces } from '../src/managed-workspaces';
import { pollDeviceToken, refreshAccessToken, requestDeviceAuthorization } from '../src/oauth';
import type { OAuthFlowConfig } from '../src/types';

let model: FakeModel;
let account: KimiAccount;
let flow: OAuthFlowConfig;

beforeEach(async () => {
  model = await startFakeModel();
  account = await startKimiAccount(model);
  flow = { name: 'kimi-code', oauthHost: account.oauthHost, clientId: 'contract-client' };
});

afterEach(async () => {
  await account.close();
  await model.close();
});

async function signIn(): Promise<string> {
  const device = await requestDeviceAuthorization(flow, {});
  account.approve(device.userCode);
  const result = await pollDeviceToken(flow, device.deviceCode, {});
  if (result.kind !== 'success') throw new Error(`expected a token, got ${result.kind}`);
  return result.token.accessToken;
}

describe('the testkit Kimi account answers the real OAuth and managed clients', () => {
  it('device sign-in: pending until the test approves, then a token the managed API accepts', async () => {
    const device = await requestDeviceAuthorization(flow, {});
    expect(device.interval).toBe(1);
    expect(device.verificationUriComplete).toBe(`${account.oauthHost}/device?user_code=${device.userCode}`);

    expect(await pollDeviceToken(flow, device.deviceCode, {})).toMatchObject({ kind: 'pending', errorCode: 'authorization_pending' });
    account.approve(device.userCode);
    const result = await pollDeviceToken(flow, device.deviceCode, {});

    expect(result).toMatchObject({ kind: 'success', token: { accessToken: account.accessToken, expiresIn: 3600 } });
    expect(account.logins()).toEqual([expect.objectContaining({ userCode: device.userCode, state: 'signed-in', accessToken: account.accessToken })]);
    account.verify();
  });

  it('a declined sign-in', async () => {
    const device = await requestDeviceAuthorization(flow, {});
    account.deny();
    account.declineNext();
    const declinedAhead = await requestDeviceAuthorization(flow, {});

    expect(await pollDeviceToken(flow, device.deviceCode, {})).toEqual({ kind: 'denied', description: 'The user declined the sign-in.' });
    expect(await pollDeviceToken(flow, declinedAhead.deviceCode, {})).toEqual({ kind: 'denied', description: 'The user declined the sign-in.' });
    expect(account.logins().map((login) => login.state)).toEqual(['denied', 'denied']);
    account.verify();
  });

  it('the model catalog, profile, workspaces and usage a signed-in member sees', async () => {
    const accessToken = await signIn();

    const models = await fetchManagedKimiCodeModels({ baseUrl: account.baseUrl, accessToken });
    const config: ManagedKimiConfigShape = { providers: {}, models: {} };
    const applied = applyManagedKimiCodeConfig(config, { models, baseUrl: account.baseUrl, oauthHost: account.oauthHost });
    const profile = await fetchManagedUserInfo(`${account.baseUrl}/me`, accessToken);
    const workspaces = await fetchManagedWorkspaces(`${account.baseUrl}/workspaces`, accessToken);
    const usage = await fetchManagedUsage(`${account.baseUrl}/usages`, accessToken);

    expect(models.map((entry) => entry.id)).toEqual([account.modelName]);
    expect(applied.defaultModel).toBe(`kimi-code/${account.modelName}`);
    expect(config.providers['managed:kimi-code']).toMatchObject({ type: 'kimi', baseUrl: account.baseUrl });
    expect(profile).toMatchObject({ kind: 'ok', userInfo: { userId: 'testkit-user', userLevel: 30 } });
    expect(workspaces).toMatchObject({ kind: 'ok' });
    expect(usage).toMatchObject({ kind: 'ok' });
    account.verify();
  });

  it('an expired access token is refused until the client refreshes it', async () => {
    const first = await signIn();
    const refreshToken = 'testkit-refresh-1';
    account.expireAccessToken();

    await expect(fetchManagedKimiCodeModels({ baseUrl: account.baseUrl, accessToken: first })).rejects.toMatchObject({ status: 401 });
    const refreshed = await refreshAccessToken(flow, refreshToken, { maxRetries: 1 });
    const models = await fetchManagedKimiCodeModels({ baseUrl: account.baseUrl, accessToken: refreshed.accessToken });

    expect(refreshed.accessToken).not.toBe(first);
    expect(models).toHaveLength(1);
    await expect(refreshAccessToken(flow, refreshToken, { maxRetries: 1 })).rejects.toThrow('The refresh token is not the one the account issued last.');
    expect(account.requests('refresh').map((request) => request.accepted)).toEqual([true, true]);
    account.verify();
  });

  it('chat requests reach the fake model only with the current access token', async () => {
    const accessToken = await signIn();
    const body = JSON.stringify({ model: account.modelName, stream: false, messages: [{ role: 'user', content: 'Hi' }] });

    const refused = await fetch(`${account.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const answered = await fetch(`${account.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body });

    expect(refused.status).toBe(401);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ object: 'chat.completion', model: account.modelName });
    expect(model.requests()).toHaveLength(1);
    expect(account.requests('model').map((request) => request.accepted)).toEqual([false, true]);
    account.verify();
  });
});
