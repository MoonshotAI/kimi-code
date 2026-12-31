import { KIMI_MODELS, kimiModel, kimiModelOptions } from '@moonshot-ai/testkit/model';
import { serviceError, startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  fetchManagedAccountProfile,
  fetchManagedUsage,
  fetchManagedUserInfo,
  pollDeviceToken,
  refreshAccessToken,
  requestDeviceAuthorization,
  type OAuthFlowConfig,
} from '@moonshot-ai/kimi-code-account';
import {
  fetchCompleteFeedbackUpload,
  fetchCreateFeedbackUploadUrl,
} from '#/features/feedback/feedbackUploadClient';
import {
  fetchSubmitFeedback,
  fetchUpdateFeedback,
  kimiCodeFeedbackUrl,
} from '#/features/feedback/feedbackClient';
import { fetchChatTitle, kimiCodeToolsUrl } from '#/features/sessionTitle/titleClient';
import {
  applyManagedKimiCodeConfig,
  fetchManagedKimiCodeModels,
  type ManagedKimiConfigShape,
} from '#/features/providerCatalog/config/managedModels';

const ACCESS_TOKEN = 'contract-token';

let services: KimiServices;

beforeEach(async () => {
  services = await startKimiServices({ accessToken: ACCESS_TOKEN });
});

afterEach(async () => {
  await services.close();
});

function flowOf(): OAuthFlowConfig {
  return { name: 'kimi-code', oauthHost: services.origin, clientId: 'contract-client' };
}

async function signIn(): Promise<{ accessToken: string; refreshToken: string }> {
  const device = await requestDeviceAuthorization(flowOf(), {});
  await fetch(device.verificationUriComplete);
  const result = await pollDeviceToken(flowOf(), device.deviceCode, {});
  if (result.kind !== 'success') throw new Error(`expected a token, got ${result.kind}`);
  return result.token;
}

describe('the testkit Kimi services answer the real managed clients', () => {
  it('device sign-in and the account models', async () => {
    const flow = { name: 'kimi-code', oauthHost: services.origin, clientId: 'contract-client' };

    const device = await requestDeviceAuthorization(flow, {});
    const pending = await pollDeviceToken(flow, device.deviceCode, {});
    await fetch(device.verificationUriComplete);
    const granted = await pollDeviceToken(flow, device.deviceCode, {});

    expect(device).toMatchObject({ userCode: 'TESTKIT-1', interval: 1, expiresIn: 600 });
    expect(pending).toMatchObject({ kind: 'pending', errorCode: 'authorization_pending' });
    if (granted.kind !== 'success') throw new Error(`expected a token, got ${JSON.stringify(granted)}`);
    expect(granted.token).toMatchObject({ accessToken: `${ACCESS_TOKEN}-2`, refreshToken: 'testkit-refresh-token-2', expiresIn: 3600, tokenType: 'Bearer' });
    const models = await fetchManagedKimiCodeModels({ accessToken: granted.token.accessToken, baseUrl: services.baseUrl });
    expect(models).toEqual([expect.objectContaining({ id: services.modelName, displayName: services.modelDisplayName, contextLength: kimiModel('k3.2-flash').limit.context })]);
    const profile = await fetchManagedAccountProfile({
      userInfoUrl: `${services.baseUrl}/me`,
      workspacesUrl: `${services.baseUrl}/workspaces`,
      accessToken: granted.token.accessToken,
    });
    if (profile.kind !== 'ok') throw new Error(profile.message);
    expect(profile.profile).toMatchObject({ userId: 'testkit-user', nickname: 'Testkit User', activeWorkspaceName: 'Personal workspace', hasBusinessWorkspace: false });
    expect(profile.profile.workspaces).toEqual([expect.objectContaining({ kind: 'personal', name: 'Testkit User', current: true })]);
    const userInfo = await fetchManagedUserInfo(`${services.baseUrl}/me`, granted.token.accessToken);
    expect(userInfo).toMatchObject({ kind: 'ok', userInfo: { userId: 'testkit-user', userLevel: 20, userLevelName: 'Member' } });
    expect(services.requests('device-authorization')[0]?.body).toBe('client_id=contract-client');
    services.verify();
  });

  it('a sign-in the user declines in the browser', async () => {
    services.declineNextSignIn();
    const device = await requestDeviceAuthorization(flowOf(), {});
    await fetch(device.verificationUriComplete);

    expect(await pollDeviceToken(flowOf(), device.deviceCode, {})).toEqual({ kind: 'denied', description: 'The user declined the sign-in.' });
    expect(services.signIns().map((entry) => entry.state)).toEqual(['denied']);
    services.verify();
  });

  it('the managed model config and usage a signed-in member gets', async () => {
    const { accessToken } = await signIn();

    const models = await fetchManagedKimiCodeModels({ baseUrl: services.baseUrl, accessToken });
    const config: ManagedKimiConfigShape = { providers: {}, models: {} };
    const applied = applyManagedKimiCodeConfig(config, { models, baseUrl: services.baseUrl, oauthHost: services.origin });
    const usage = await fetchManagedUsage(`${services.baseUrl}/usages`, accessToken);

    expect(applied.defaultModel).toBe(`kimi-code/${services.modelName}`);
    expect(config.providers['managed:kimi-code']).toMatchObject({ type: 'kimi', baseUrl: services.baseUrl });
    expect(usage).toMatchObject({ kind: 'ok' });
    services.verify();
  });

  it('every Kimi model gets from the testkit the config the product writes for it', async () => {
    const account = await startKimiServices({ accessToken: ACCESS_TOKEN, managedModels: KIMI_MODELS });
    try {
      const models = await fetchManagedKimiCodeModels({ baseUrl: account.baseUrl, accessToken: ACCESS_TOKEN });
      const config: ManagedKimiConfigShape = { providers: {}, models: {} };
      applyManagedKimiCodeConfig(config, { models, baseUrl: account.baseUrl, oauthHost: account.origin });

      for (const { id } of KIMI_MODELS) {
        const { type: _type, modelName, ...expected } = kimiModelOptions(id);
        const { model, maxContextSize, capabilities, supportEfforts, defaultEffort } = config.models?.[`kimi-code/${id}`] ?? {};
        expect({ model, maxContextSize, capabilities, supportEfforts, defaultEffort }).toEqual({ model: modelName, ...expected });
      }
    } finally {
      await account.close();
    }
  });

  it('an expired access token is refused until the client refreshes it', async () => {
    const first = await signIn();
    services.expireAccessToken();

    await expect(fetchManagedKimiCodeModels({ baseUrl: services.baseUrl, accessToken: first.accessToken })).rejects.toMatchObject({ status: 401 });
    const refreshed = await refreshAccessToken(flowOf(), first.refreshToken, { maxRetries: 1 });
    const models = await fetchManagedKimiCodeModels({ baseUrl: services.baseUrl, accessToken: refreshed.accessToken });

    expect(refreshed.accessToken).toBe(services.accessToken);
    expect(refreshed.accessToken).not.toBe(first.accessToken);
    expect(models).toHaveLength(1);
    await expect(refreshAccessToken(flowOf(), first.refreshToken, { maxRetries: 1 })).rejects.toThrow('The refresh token is not the one the account issued last.');
    services.verify();
  });

  it('session titles', async () => {
    services.title('Fix the login bug', serviceError(503, 'title service unavailable'));
    const url = kimiCodeToolsUrl(services.baseUrl);

    const ok = await fetchChatTitle(url, ACCESS_TOKEN, 'user: the login page crashes');
    const failed = await fetchChatTitle(url, ACCESS_TOKEN, 'user: again');

    expect(ok).toEqual({ kind: 'ok', title: 'Fix the login bug' });
    expect(failed).toEqual({ kind: 'error', status: 503, message: 'title service unavailable' });
    expect(services.requests('title')[0]?.json).toEqual({ method: 'chat_title', params: { chat_content: 'user: the login page crashes' } });
    services.verify();
  });

  it('a held session title that the caller aborts', async () => {
    services.title('Too late');
    const controller = new AbortController();
    const hold = services.holdNext('title');

    const pending = fetchChatTitle(kimiCodeToolsUrl(services.baseUrl), ACCESS_TOKEN, 'user: hello', { signal: controller.signal });
    await hold.reached();
    controller.abort();

    expect(await pending).toEqual({ kind: 'error', message: 'Failed to generate session title: request aborted.' });
    hold.release();
    services.verify();
  });

  it('feedback with an uploaded attachment', async () => {
    const feedbackUrl = kimiCodeFeedbackUrl(services.baseUrl);
    const attachment = new Uint8Array([80, 75, 3, 4, 0, 255]);

    const submitted = await fetchSubmitFeedback(feedbackUrl, ACCESS_TOKEN, { content: 'it broke', version: '1.0.0', os: 'darwin', model: null, session_id: 's1' });
    expect(submitted).toEqual({ kind: 'ok', feedbackId: 1 });
    expect(await fetchUpdateFeedback(feedbackUrl, ACCESS_TOKEN, { feedback_id: 1, info: { phase: 'uploading' } })).toEqual({ kind: 'ok' });

    const upload = await fetchCreateFeedbackUploadUrl(
      ACCESS_TOKEN,
      { feedback_id: 1, file_name: 'repo.zip', file_hash: 'hash', file_size: attachment.byteLength },
      { feedbackUrl },
    );
    if (upload.kind !== 'ok') throw new Error(upload.message);
    const [part] = upload.parts;
    if (part === undefined) throw new Error('the upload has no parts');
    const stored = await fetch(part.url, { method: part.method, body: attachment });
    const etag = stored.headers.get('etag') ?? '';

    const completed = await fetchCompleteFeedbackUpload(ACCESS_TOKEN, { upload_id: upload.upload_id, parts: [{ part_number: part.part_number, etag }] }, { feedbackUrl });

    expect(completed).toEqual({ kind: 'ok' });
    const [feedback] = services.feedback();
    expect(feedback?.body).toMatchObject({ content: 'it broke', session_id: 's1' });
    expect(feedback?.updates).toEqual([{ feedback_id: 1, info: { phase: 'uploading' } }]);
    expect(feedback?.uploads[0]?.bytes).toEqual(attachment);
    services.verify();
  });

  it('feedback the caller no longer owns', async () => {
    const result = await fetchUpdateFeedback(kimiCodeFeedbackUrl(services.baseUrl), ACCESS_TOKEN, { feedback_id: 404, content: 'late edit' });

    expect(result).toEqual({ kind: 'error', status: 409, message: 'not owned or expired' });
    services.verify();
  });
});
