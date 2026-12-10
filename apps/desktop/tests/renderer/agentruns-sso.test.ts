import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { initClientApi } from '@moonshot-ai/app-client/client';
import { useOAuthLoginFlow } from '@moonshot-ai/app-client/composables';
import { agentRunsSsoStore, authStore } from '@moonshot-ai/app-client/stores';
import type { AgentRunsSsoStatus, AgentRunsSsoUserInfoResult, KimiWebApi } from '@moonshot-ai/app-core/api';

const agentRunsUserInfo = {
  sub: 'u-1',
  preferredUsername: 'alice',
  username: 'alice',
  name: 'Alice',
  displayName: 'Alice',
  isPlatformAdmin: false,
  tenantId: 't-1',
  tenantCode: 'default',
  tenantName: 'Example Org',
  roles: ['member'],
};

const signedInStatus: AgentRunsSsoStatus = {
  signedIn: true,
  oauthHost: 'https://sso.example.com',
  clientId: 'kimi-code-desktop',
  userInfo: agentRunsUserInfo,
};

describe('agentRunsSsoStore coexistence with authStore', () => {
  beforeEach(() => {
    agentRunsSsoStore().reset();
    authStore().managedProviderStatus = null;
  });

  it('tracks AgentRuns SSO status and logout independently of Kimi official auth state', async () => {
    const logoutAgentRunsSso = vi.fn().mockResolvedValue({ loggedOut: true });
    const mockApi = {
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({
        signedIn: true,
        oauthHost: 'https://sso.example.com',
        clientId: 'kimi-code-desktop',
        userInfo: null,
      }),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({
        kind: 'ok',
        userInfo: agentRunsUserInfo,
      }),
      logoutAgentRunsSso,
    } as unknown as KimiWebApi;
    initClientApi(mockApi);

    const kimiAuth = authStore();
    kimiAuth.managedProviderStatus = 'authenticated';

    const sso = agentRunsSsoStore();
    await sso.refreshStatus();

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo?.displayName).toBe('Alice');
    expect(sso.userInfo?.tenantName).toBe('Example Org');
    expect(kimiAuth.signedIn).toBe(true);

    await sso.logout();
    expect(logoutAgentRunsSso).toHaveBeenCalledTimes(1);
    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(kimiAuth.signedIn).toBe(true);
  });

  it('retains the signed-in account when the logout request fails', async () => {
    initClientApi({
      logoutAgentRunsSso: vi.fn().mockRejectedValue(new Error('SSO unavailable')),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    sso.signedIn = true;
    sso.userInfo = agentRunsUserInfo;
    authStore().managedProviderStatus = 'authenticated';

    await expect(sso.logout()).rejects.toThrow('SSO unavailable');

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(agentRunsUserInfo);
    expect(authStore().signedIn).toBe(true);
  });

  it('supports AgentRuns-only sign-in and clears state when backend reports unauthenticated', async () => {
    const getAgentRunsSsoUserInfo = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'ok',
        userInfo: {
          sub: 'u-2',
          preferredUsername: 'carol',
          username: 'carol',
          name: 'Carol',
          displayName: 'Carol',
          isPlatformAdmin: false,
          tenantId: 't-2',
          tenantCode: 'team',
          tenantName: 'Example Team',
          roles: ['member'],
        },
      })
      .mockResolvedValueOnce({
        kind: 'unauthenticated',
        reason: 'revoked',
      });

    initClientApi({
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({
        signedIn: true,
        oauthHost: 'https://sso.example.com',
        clientId: 'kimi-code-desktop',
        userInfo: null,
      }),
      getAgentRunsSsoUserInfo,
    } as unknown as KimiWebApi);

    const kimiAuth = authStore();
    const sso = agentRunsSsoStore();
    await sso.refreshStatus();

    expect(kimiAuth.signedIn).toBe(false);
    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo?.displayName).toBe('Carol');
    expect(sso.userInfo?.tenantName).toBe('Example Team');

    await sso.refreshUserInfo();
    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(kimiAuth.signedIn).toBe(false);
  });
});

describe('AgentRuns SSO state read ownership', () => {
  beforeEach(() => {
    const sso = agentRunsSsoStore();
    sso.reset();
    sso.signedIn = true;
    sso.userInfo = agentRunsUserInfo;
  });

  it.each(['logout', 'reset'] as const)('ignores a status response received after %s', async (action) => {
    const status = deferred<AgentRunsSsoStatus>();
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: agentRunsUserInfo });
    initClientApi({
      getAgentRunsSsoStatus: vi.fn(() => status.promise),
      getAgentRunsSsoUserInfo: getUserInfo,
      logoutAgentRunsSso: vi.fn().mockResolvedValue({ loggedOut: true }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const refresh = sso.refreshStatus();

    if (action === 'logout') await sso.logout();
    else sso.reset();
    status.resolve(signedInStatus);
    await refresh;

    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(sso.loading).toBe(false);
    expect(getUserInfo).not.toHaveBeenCalled();
  });

  it.each([
    ['status', 'logout'],
    ['status', 'reset'],
    ['userinfo', 'logout'],
    ['userinfo', 'reset'],
  ] as const)('ignores the profile from %s when it arrives after %s', async (source, action) => {
    const userInfo = deferred<AgentRunsSsoUserInfoResult>();
    const entered = deferred();
    initClientApi({
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue(signedInStatus),
      getAgentRunsSsoUserInfo: vi.fn(() => {
        entered.resolve();
        return userInfo.promise;
      }),
      logoutAgentRunsSso: vi.fn().mockResolvedValue({ loggedOut: true }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const refresh = source === 'status' ? sso.refreshStatus() : sso.refreshUserInfo();
    await entered.promise;

    if (action === 'logout') await sso.logout();
    else sso.reset();
    userInfo.resolve({ kind: 'ok', userInfo: agentRunsUserInfo });
    await refresh;

    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(sso.loading).toBe(false);
  });

  it.each(['status error', 'status signed out', 'userinfo signed out'] as const)(
    'ignores an old %s after reset and a new account refresh',
    async (response) => {
      const status = deferred<AgentRunsSsoStatus>();
      const userInfo = deferred<AgentRunsSsoUserInfoResult>();
      const nextUser = { ...agentRunsUserInfo, sub: 'u-next', displayName: 'Next account' };
      const getStatus = vi.fn().mockResolvedValue({ ...signedInStatus, userInfo: nextUser });
      const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: nextUser });
      if (response.startsWith('status')) getStatus.mockReturnValueOnce(status.promise);
      else getUserInfo.mockReturnValueOnce(userInfo.promise);
      initClientApi({ getAgentRunsSsoStatus: getStatus, getAgentRunsSsoUserInfo: getUserInfo } as unknown as KimiWebApi);
      const sso = agentRunsSsoStore();
      const refresh = response.startsWith('status') ? sso.refreshStatus() : sso.refreshUserInfo();
      sso.reset();
      await sso.refreshStatus();

      if (response === 'status error') status.reject(new Error('Old request failed'));
      else if (response === 'status signed out') status.resolve({ ...signedInStatus, signedIn: false, userInfo: null });
      else userInfo.resolve({ kind: 'unauthenticated' });
      await refresh;

      expect(sso.signedIn).toBe(true);
      expect(sso.userInfo).toEqual(nextUser);
    },
  );

  it.each(['status', 'userinfo'] as const)('retains the account after logout fails and an older %s read reports signed out', async (source) => {
    const status = deferred<AgentRunsSsoStatus>();
    const userInfo = deferred<AgentRunsSsoUserInfoResult>();
    initClientApi({
      getAgentRunsSsoStatus: vi.fn(() => status.promise),
      getAgentRunsSsoUserInfo: vi.fn(() => userInfo.promise),
      logoutAgentRunsSso: vi.fn().mockRejectedValue(new Error('Logout unavailable')),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const refresh = source === 'status' ? sso.refreshStatus() : sso.refreshUserInfo();

    await expect(sso.logout()).rejects.toThrow('Logout unavailable');
    status.resolve({ ...signedInStatus, signedIn: false, userInfo: null });
    userInfo.resolve({ kind: 'unauthenticated' });
    await refresh;

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(agentRunsUserInfo);
    expect(sso.loading).toBe(false);
  });

  it('invalidates reads started while logout is pending when logout completes', async () => {
    const logout = deferred<{ loggedOut: true }>();
    const status = deferred<AgentRunsSsoStatus>();
    initClientApi({
      logoutAgentRunsSso: vi.fn(() => logout.promise),
      getAgentRunsSsoStatus: vi.fn(() => status.promise),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: agentRunsUserInfo }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const pendingLogout = sso.logout();
    const refresh = sso.refreshStatus();

    logout.resolve({ loggedOut: true });
    await pendingLogout;
    status.resolve(signedInStatus);
    await refresh;

    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
  });

  it('does not let an old logout clear an account refreshed after reset', async () => {
    const logout = deferred<{ loggedOut: true }>();
    const nextUser = { ...agentRunsUserInfo, sub: 'u-next', displayName: 'Next account' };
    initClientApi({
      logoutAgentRunsSso: vi.fn(() => logout.promise),
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({ ...signedInStatus, userInfo: nextUser }),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: nextUser }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const pendingLogout = sso.logout();
    sso.reset();
    await sso.refreshStatus();

    logout.resolve({ loggedOut: true });
    await pendingLogout;

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(nextUser);
  });

  it('keeps the latest status request loading when an older request fails', async () => {
    const older = deferred<AgentRunsSsoStatus>();
    const latest = deferred<AgentRunsSsoStatus>();
    initClientApi({
      getAgentRunsSsoStatus: vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: agentRunsUserInfo }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const olderRefresh = sso.refreshStatus();
    const latestRefresh = sso.refreshStatus();

    older.reject(new Error('Stale status failed'));
    await olderRefresh;
    expect(sso.loading).toBe(true);
    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(agentRunsUserInfo);

    latest.resolve(signedInStatus);
    await latestRefresh;
    expect(sso.loading).toBe(false);
  });

  it.each(['status', 'userinfo'] as const)('invalidates an older %s operation when a new login starts', async (source) => {
    const status = deferred<AgentRunsSsoStatus>();
    const userInfo = deferred<AgentRunsSsoUserInfoResult>();
    const start = deferred<Awaited<ReturnType<KimiWebApi['startAgentRunsSsoLogin']>>>();
    initClientApi({
      getAgentRunsSsoStatus: vi.fn(() => status.promise),
      getAgentRunsSsoUserInfo: vi.fn(() => userInfo.promise),
      startAgentRunsSsoLogin: vi.fn(() => start.promise),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const olderOperation = source === 'status' ? sso.refreshStatus() : sso.refreshUserInfo();
    const newLogin = sso.startLogin();

    status.resolve({ ...signedInStatus, signedIn: false, userInfo: null });
    userInfo.resolve({ kind: 'unauthenticated' });
    await olderOperation;
    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(agentRunsUserInfo);
    expect(sso.loading).toBe(false);

    start.resolve({ flowId: 'sso-new', provider: 'agentruns-sso', status: 'authenticated' });
    await expect(newLogin).resolves.toMatchObject({ status: 'authenticated' });
  });

  it('clears the old account when logout finishes during a login that is then cancelled', async () => {
    const logout = deferred<{ loggedOut: true }>();
    const start = deferred<Awaited<ReturnType<KimiWebApi['startAgentRunsSsoLogin']>>>();
    const getStatus = vi.fn().mockResolvedValue({ ...signedInStatus, signedIn: false, userInfo: null });
    const getUserInfo = vi.fn();
    initClientApi({
      logoutAgentRunsSso: vi.fn(() => logout.promise),
      startAgentRunsSsoLogin: vi.fn(() => start.promise),
      cancelAgentRunsSsoLogin: vi.fn().mockResolvedValue({ cancelled: true }),
      getAgentRunsSsoStatus: getStatus,
      getAgentRunsSsoUserInfo: getUserInfo,
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const pendingLogout = sso.logout();
    const pendingLogin = sso.startLogin();

    logout.resolve({ loggedOut: true });
    await pendingLogout;
    await sso.cancelLogin();
    start.reject(new Error('Login cancelled'));
    await expect(pendingLogin).resolves.toEqual({ error: 'Login cancelled' });

    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(sso.loading).toBe(false);
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(getUserInfo).not.toHaveBeenCalled();
  });

  it('retains a newly authenticated account when an older logout finishes', async () => {
    const logout = deferred<{ loggedOut: true }>();
    const nextUser = { ...agentRunsUserInfo, sub: 'u-next', displayName: 'Next account' };
    initClientApi({
      logoutAgentRunsSso: vi.fn(() => logout.promise),
      startAgentRunsSsoLogin: vi.fn().mockResolvedValue({
        flowId: 'sso-next', provider: 'agentruns-sso', status: 'authenticated',
      }),
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({ ...signedInStatus, userInfo: nextUser }),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: nextUser }),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const pendingLogout = sso.logout();
    await sso.startLogin();
    await sso.refreshStatus();

    logout.resolve({ loggedOut: true });
    await pendingLogout;

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(nextUser);
  });

  it('does not refresh an explicitly reset account when an older logout finishes', async () => {
    const logout = deferred<{ loggedOut: true }>();
    const start = deferred<Awaited<ReturnType<KimiWebApi['startAgentRunsSsoLogin']>>>();
    const getStatus = vi.fn().mockResolvedValue(signedInStatus);
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: agentRunsUserInfo });
    initClientApi({
      logoutAgentRunsSso: vi.fn(() => logout.promise),
      startAgentRunsSsoLogin: vi.fn(() => start.promise),
      getAgentRunsSsoStatus: getStatus,
      getAgentRunsSsoUserInfo: getUserInfo,
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const pendingLogout = sso.logout();
    const pendingLogin = sso.startLogin();
    sso.reset();

    logout.resolve({ loggedOut: true });
    await pendingLogout;
    start.reject(new Error('Login cancelled'));
    await pendingLogin;

    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(getStatus).not.toHaveBeenCalled();
    expect(getUserInfo).not.toHaveBeenCalled();
  });
});

describe('AgentRuns SSO login failure recovery', () => {
  let scope: EffectScope;

  beforeEach(() => {
    vi.useFakeTimers();
    scope = effectScope();
    agentRunsSsoStore().reset();
  });

  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
  });

  it('shows the start error and allows a failed AgentRuns login to be retried', async () => {
    const start = vi.fn()
      .mockRejectedValueOnce(new Error('SSO unavailable'))
      .mockResolvedValueOnce({ flowId: 'sso-retry', provider: 'agentruns-sso', status: 'authenticated' });
    initClientApi({
      startAgentRunsSsoLogin: start,
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const flow = scope.run(() => useOAuthLoginFlow({
      onStartOAuthLogin: sso.startLogin,
      onPollOAuthLogin: sso.pollLogin,
      onCancelOAuthLogin: sso.cancelLogin,
    }))!;

    await expect(flow.startFlow()).resolves.toBeUndefined();
    expect(flow.step.value).toBe('error');
    expect(flow.errorMessage.value).toBe('SSO unavailable');

    await flow.startFlow();
    expect(flow.step.value).toBe('success');
    expect(flow.errorMessage.value).toBeNull();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('adapts rejected AgentRuns polls into the shared retry contract', async () => {
    initClientApi({
      pollAgentRunsSsoLogin: vi.fn().mockRejectedValue(new Error('SSO disconnected')),
    } as unknown as KimiWebApi);

    await expect(agentRunsSsoStore().pollLogin()).resolves.toBeNull();
  });
});
