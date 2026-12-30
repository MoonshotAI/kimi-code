import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ManagedUserInfo,
  ManagedUserInfoResult,
  ManagedWorkspacesResult,
  ManagedWorkspaceSwitchResult,
} from '../../../src/renderer/core/api';
import { BUSINESS_WORKSPACE_DISABLED_ERROR_CODE, DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { authStore, setAuthHooks } from '../../../src/renderer/client/stores/auth';
import { modelsStore } from '../../../src/renderer/client/stores/models';


const profile: ManagedUserInfo = {
  userId: 'u_1',
  nickname: 'Kimi User',
  status: 'active',
  region: 'mainland-cn',
  userLevel: 30,
  userLevelName: 'Vivace',
  domain: 1,
  domainName: 'DOMAIN_EXAMPLE',
  avatar: 'https://cdn.example/avatar.png',
};

const AUTHENTICATED = { modelsReady: true, providersCount: 1, managedProvider: { status: 'authenticated' } };
const ANONYMOUS = { modelsReady: true, providersCount: 1, managedProvider: null };
const REJECTED = { modelsReady: true, providersCount: 1, managedProvider: { status: 'revoked' } };

function flushUserInfo(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function mockApi(getAuth: unknown, getUserInfo?: unknown): void {
  initClientApi(createFakeKimiWebApi({
    getAuth,
    getUserInfo: getUserInfo ?? vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
  } as never));
}

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  authStore().resetAuth();
  authStore().connectIssue = null;
  modelsStore().setModelsReady(false);
  modelsStore().setDefaultModel(null);
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

describe('kimi.auth — checkAuth snapshot', () => {
  it('stores the managed status, marks authChecked, and transcribes modelsReady into kimi.models', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED));

    await expect(authStore().checkAuth()).resolves.toBe('proceed');

    const auth = authStore();
    expect(auth.managedProviderStatus).toBe('authenticated');
    expect(auth.signedIn).toBe(true);
    expect(auth.authChecked).toBe(true);
    expect(modelsStore().modelsReady).toBe(true);
    expect(modelsStore().defaultModel).toBeNull();
  });

  it('modelsReady:false transcribes too (the gate depends on the explicit false)', async () => {
    modelsStore().setModelsReady(true);
    mockApi(vi.fn().mockResolvedValue({ ...ANONYMOUS, modelsReady: false }));

    await authStore().checkAuth();

    expect(modelsStore().modelsReady).toBe(false);
  });

  it('stores the profile after an authenticated checkAuth (fire-and-forget /oauth/userinfo)', async () => {
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile });
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);

    await expect(authStore().checkAuth()).resolves.toBe('proceed');
    await flushUserInfo();

    expect(getUserInfo).toHaveBeenCalledTimes(1);
    expect(authStore().managedUserInfo).toEqual(profile);
  });

  it('clears the profile when /oauth/userinfo answers the error shape', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'error', message: 'endpoint unavailable' }));
    authStore().managedUserInfo = profile;

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedUserInfo).toBeNull();
  });

  it('clears the profile when /oauth/userinfo rejects (older daemon / transient failure)', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockRejectedValue(new Error('404')));
    authStore().managedUserInfo = profile;

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedUserInfo).toBeNull();
  });

  it('skips /oauth/userinfo and clears the profile when not authenticated', async () => {
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile });
    mockApi(vi.fn().mockResolvedValue(ANONYMOUS), getUserInfo);
    authStore().managedUserInfo = profile;
    authStore().managedMembership = 'member';

    await authStore().checkAuth();
    await flushUserInfo();

    expect(getUserInfo).not.toHaveBeenCalled();
    expect(authStore().managedUserInfo).toBeNull();
    expect(authStore().managedMembership).toBeNull();
    expect(authStore().signedIn).toBe(false);
  });

  it('does not resurrect the profile when a logout lands while /oauth/userinfo is in flight', async () => {
    let resolveUserInfo!: (value: ManagedUserInfoResult) => void;
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((done) => {
          resolveUserInfo = done;
        }),
    );
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);

    await authStore().checkAuth();
    authStore().managedProviderStatus = null;
    authStore().managedUserInfo = null;
    resolveUserInfo({ kind: 'ok', userInfo: profile });
    await flushUserInfo();

    expect(authStore().managedUserInfo).toBeNull();
  });

  it('does not discard the in-flight profile fetch when a later /auth fails transiently', async () => {
    let resolveUserInfo!: (value: ManagedUserInfoResult) => void;
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((done) => {
          resolveUserInfo = done;
        }),
    );
    let authCall = 0;
    const getAuth = vi.fn().mockImplementation(() => {
      authCall += 1;
      if (authCall === 1) return Promise.resolve(AUTHENTICATED);
      return Promise.reject(new Error('connection refused'));
    });
    mockApi(getAuth, getUserInfo);

    await expect(authStore().checkAuth()).resolves.toBe('proceed');
    await expect(authStore().checkAuth()).resolves.toBe('retry');
    resolveUserInfo({ kind: 'ok', userInfo: profile });
    await flushUserInfo();

    expect(authStore().managedUserInfo).toEqual(profile);
    expect(authStore().managedMembership).toBe('member');
  });

  it('lets the newest request win when overlapping profile fetches race', async () => {
    const deferreds: Array<{
      resolve: (value: ManagedUserInfoResult) => void;
      reject: (err: Error) => void;
    }> = [];
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((resolve, reject) => {
          deferreds.push({ resolve, reject });
        }),
    );
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);
    const newestProfile = { ...profile, nickname: 'Newest' };

    await authStore().checkAuth();
    await authStore().checkAuth();
    expect(getUserInfo).toHaveBeenCalledTimes(2);
    const [stale, newest] = deferreds;
    if (!stale || !newest) throw new Error('expected two in-flight requests');

    newest.resolve({ kind: 'ok', userInfo: newestProfile });
    await flushUserInfo();
    expect(authStore().managedUserInfo).toEqual(newestProfile);

    stale.resolve({ kind: 'ok', userInfo: profile });
    await flushUserInfo();
    expect(authStore().managedUserInfo).toEqual(newestProfile);
  });

  it('does not let a superseded rejection clear the profile written by the newest request', async () => {
    const deferreds: Array<{
      resolve: (value: ManagedUserInfoResult) => void;
      reject: (err: Error) => void;
    }> = [];
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((resolve, reject) => {
          deferreds.push({ resolve, reject });
        }),
    );
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);

    await authStore().checkAuth();
    await authStore().checkAuth();
    const [stale, newest] = deferreds;
    if (!stale || !newest) throw new Error('expected two in-flight requests');

    newest.resolve({ kind: 'ok', userInfo: profile });
    await flushUserInfo();
    expect(authStore().managedUserInfo).toEqual(profile);

    stale.reject(new Error('404'));
    await flushUserInfo();
    expect(authStore().managedUserInfo).toEqual(profile);
  });
});

describe('kimi.auth — rejected login', () => {
  it('raises the notice once when the server reports the login as revoked', async () => {
    mockApi(vi.fn().mockResolvedValue(REJECTED));
    const auth = authStore();

    await auth.checkAuth();
    expect(auth.signedIn).toBe(false);
    expect(auth.loginRejected).toBe(true);
    expect(auth.loginRejectedNotice).toBe(true);

    auth.dismissLoginRejectedNotice();
    await auth.checkAuth();
    expect(auth.loginRejected).toBe(true);
    expect(auth.loginRejectedNotice).toBe(false);
  });

  it('raises the notice again when a later login is rejected too', async () => {
    const getAuth = vi
      .fn()
      .mockResolvedValueOnce(REJECTED)
      .mockResolvedValueOnce(AUTHENTICATED)
      .mockResolvedValueOnce(REJECTED);
    mockApi(getAuth);
    const auth = authStore();

    await auth.checkAuth();
    auth.dismissLoginRejectedNotice();
    await auth.checkAuth();
    expect(auth.loginRejected).toBe(false);
    await auth.checkAuth();

    expect(auth.loginRejectedNotice).toBe(true);
  });

  it('drops a pending notice once the user is signed in again', async () => {
    const getAuth = vi.fn().mockResolvedValueOnce(REJECTED).mockResolvedValueOnce(AUTHENTICATED);
    mockApi(getAuth);
    const auth = authStore();

    await auth.checkAuth();
    await auth.checkAuth();

    expect(auth.loginRejectedNotice).toBe(false);
  });

  it('stays quiet for a plain signed-out account', async () => {
    mockApi(
      vi.fn().mockResolvedValue({
        modelsReady: false,
        providersCount: 1,
        managedProvider: { status: 'unauthenticated' },
      }),
    );
    const auth = authStore();

    await auth.checkAuth();

    expect(auth.loginRejected).toBe(false);
    expect(auth.loginRejectedNotice).toBe(false);
  });

  it('leaves the removed-from-workspace dialog as the only prompt', async () => {
    mockApi(vi.fn().mockResolvedValue(REJECTED));
    const auth = authStore();

    await auth.handleBusinessMembershipRevoked();

    expect(auth.businessMembershipRevokedOpen).toBe(true);
    expect(auth.loginRejectedNotice).toBe(false);
  });
});

describe('kimi.auth — membership derivation', () => {
  beforeEach(() => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED));
  });

  it('derives member when the profile loads', async () => {
    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBe('member');
    expect(authStore().isFree).toBe(false);
  });

  it('derives free when the loaded profile reports the free user level', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'ok', userInfo: { ...profile, userLevel: 10 } }));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBe('free');
    expect(authStore().isFree).toBe(true);
  });

  it('derives free on the v2 plan when the level is at or below 15', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'ok', userInfo: { ...profile, userLevel: 15, goodsVersion: 2 } }));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBe('free');
    expect(authStore().isFree).toBe(true);
  });

  it('derives member on the v2 plan when the level is above 15', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'ok', userInfo: { ...profile, userLevel: 16, goodsVersion: 2 } }));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBe('member');
    expect(authStore().isFree).toBe(false);
  });

  it('derives free when userinfo is rejected with 402 (the non-member signal)', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'error', message: 'payment required', status: 402 }));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBe('free');
  });

  it.each([403, 500])(
    'stays unknown when userinfo fails with %i (not the non-member signal)',
    async (status) => {
      mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockResolvedValue({ kind: 'error', message: 'boom', status }));

      await authStore().checkAuth();
      await flushUserInfo();

      expect(authStore().managedMembership).toBeNull();
    },
  );

  it('stays unknown when userinfo rejects (a transient failure must not be mislabeled)', async () => {
    authStore().managedMembership = 'free';
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), vi.fn().mockRejectedValue(new Error('network down')));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(authStore().managedMembership).toBeNull();
  });

  it('probeMembership joins the in-flight profile fetch instead of refetching', async () => {
    const deferreds: Array<{ resolve: (value: ManagedUserInfoResult) => void }> = [];
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((resolve) => {
          deferreds.push({ resolve });
        }),
    );
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);
    authStore().managedMembership = 'member';
    await authStore().checkAuth();

    let settled = false;
    const probe = authStore().probeMembership().then(() => {
      settled = true;
    });
    expect(getUserInfo).toHaveBeenCalledTimes(1);
    await flushUserInfo();
    expect(settled).toBe(false);

    deferreds[0]?.resolve({ kind: 'error', message: 'payment required', status: 402 });
    await probe;
    expect(settled).toBe(true);
    expect(authStore().managedMembership).toBe('free');
  });

  it('probeMembership fetches fresh when no profile fetch is in flight', async () => {
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile });
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED), getUserInfo);
    await authStore().checkAuth();
    await flushUserInfo();

    await authStore().probeMembership();

    expect(getUserInfo).toHaveBeenCalledTimes(2);
    expect(authStore().managedMembership).toBe('member');
  });

  it('probeMembership is a no-op when not authenticated', async () => {
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile });
    mockApi(vi.fn().mockResolvedValue(ANONYMOUS), getUserInfo);

    await authStore().probeMembership();

    expect(getUserInfo).not.toHaveBeenCalled();
  });
});

describe('kimi.auth — failure outcomes + connectIssue', () => {
  it.each([401, 40101])('returns server-auth-required on a %i rejection', async (code) => {
    mockApi(vi.fn().mockRejectedValue(new DaemonApiError({ code, msg: 'Unauthorized', requestId: 'req_1' })));

    await expect(authStore().checkAuth()).resolves.toBe('server-auth-required');
    expect(authStore().connectIssue).toBeNull();
    expect(authStore().authChecked).toBe(false);
  });

  it('returns retry and surfaces the reason on a transient failure', async () => {
    mockApi(vi.fn().mockRejectedValue(new Error('connection refused')));

    await expect(authStore().checkAuth()).resolves.toBe('retry');
    expect(authStore().connectIssue).toEqual({ kind: 'unknown', message: 'connection refused' });
    expect(authStore().authChecked).toBe(false);
  });

  it('clears connectIssue once a check gets through', async () => {
    authStore().connectIssue = { kind: 'unknown', message: 'connection refused' };
    mockApi(vi.fn().mockResolvedValue(ANONYMOUS));

    await authStore().checkAuth();

    expect(authStore().connectIssue).toBeNull();
  });
});

describe('kimi.auth — single-flight with trailing + epoch', () => {
  it('an explicit mid-flight call joins the trailing probe instead of sharing the stale flight', async () => {
    let resolveAuth!: (value: typeof ANONYMOUS) => void;
    const getAuth = vi.fn(
      () =>
        new Promise<typeof ANONYMOUS>((done) => {
          resolveAuth = done;
        }),
    );
    mockApi(getAuth);

    const first = authStore().checkAuth();
    const second = authStore().checkAuth();
    expect(getAuth).toHaveBeenCalledTimes(1);

    resolveAuth(ANONYMOUS);
    await expect(first).resolves.toBe('proceed');
    await vi.waitFor(() => expect(getAuth).toHaveBeenCalledTimes(2));
    resolveAuth(ANONYMOUS);
    await expect(second).resolves.toBe('proceed');
    await flushUserInfo();
    expect(getAuth).toHaveBeenCalledTimes(2);
  });

  it('re-flies once when a call arrives mid-flight (trailing edge)', async () => {
    let resolveFirst!: (value: typeof ANONYMOUS) => void;
    const getAuth = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<typeof ANONYMOUS>((done) => {
            resolveFirst = done;
          }),
      )
      .mockResolvedValue(ANONYMOUS);
    mockApi(getAuth);

    const first = authStore().checkAuth();
    const shared = authStore().checkAuth();
    resolveFirst(ANONYMOUS);
    await expect(first).resolves.toBe('proceed');
    await expect(shared).resolves.toBe('proceed');
    expect(getAuth).toHaveBeenCalledTimes(2);
    await flushUserInfo();
    expect(getAuth).toHaveBeenCalledTimes(2);
  });

  it('markAuthDirty joins only an in-flight probe; with none it schedules nothing', async () => {
    const getAuth = vi.fn().mockResolvedValue(ANONYMOUS);
    mockApi(getAuth);

    authStore().markAuthDirty();
    await flushUserInfo();
    expect(getAuth).not.toHaveBeenCalled();

    let resolveFirst!: (value: typeof ANONYMOUS) => void;
    getAuth.mockImplementationOnce(
      () =>
        new Promise<typeof ANONYMOUS>((done) => {
          resolveFirst = done;
        }),
    );
    const first = authStore().checkAuth();
    authStore().markAuthDirty();
    resolveFirst(ANONYMOUS);
    await first;
    expect(getAuth).toHaveBeenCalledTimes(2);
  });

  it('discards a pre-resetAuth flight result — a logout can never be resurrected by a late /auth', async () => {
    let resolveAuth!: (value: typeof AUTHENTICATED) => void;
    const getAuth = vi.fn(
      () =>
        new Promise<typeof AUTHENTICATED>((done) => {
          resolveAuth = done;
        }),
    );
    mockApi(getAuth);

    const pending = authStore().checkAuth();
    authStore().resetAuth();
    resolveAuth(AUTHENTICATED);
    await expect(pending).resolves.toBe('retry');
    await flushUserInfo();

    const auth = authStore();
    expect(auth.managedProviderStatus).toBeNull();
    expect(auth.managedUserInfo).toBeNull();
    expect(auth.authChecked).toBe(false);
    expect(modelsStore().modelsReady).toBe(false);
  });

  it('a stale FAILURE writes neither the store nor the splash diagnostic (epoch covers the catch path)', async () => {
    let rejectAuth!: (err: Error) => void;
    const getAuth = vi.fn(
      () =>
        new Promise<typeof ANONYMOUS>((_done, reject) => {
          rejectAuth = reject;
        }),
    );
    mockApi(getAuth);

    const pending = authStore().checkAuth();
    authStore().resetAuth();
    rejectAuth(new Error('connection refused'));
    await expect(pending).resolves.toBe('retry');

    expect(authStore().connectIssue).toBeNull();
    expect(authStore().authChecked).toBe(false);
  });

  it('starts a NEW generation flight on the first checkAuth after resetAuth (no stale-flight join)', async () => {
    let resolveStale!: (value: typeof ANONYMOUS) => void;
    const getAuth = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<typeof ANONYMOUS>((done) => {
            resolveStale = done;
          }),
      )
      .mockResolvedValue(ANONYMOUS);
    mockApi(getAuth);

    const staleFlight = authStore().checkAuth();
    authStore().resetAuth();
    const fresh = authStore().checkAuth();
    expect(getAuth).toHaveBeenCalledTimes(2);
    resolveStale(ANONYMOUS);
    await staleFlight;
    await expect(fresh).resolves.toBe('proceed');
    expect(authStore().authChecked).toBe(true);
  });

  it('resetAuth clears the managed trio + authChecked but keeps the model domain', async () => {
    mockApi(vi.fn().mockResolvedValue(AUTHENTICATED));
    await authStore().checkAuth();
    await flushUserInfo();
    modelsStore().setDefaultModel('openai/gpt-4o');
    modelsStore().setModels([{ id: 'openai/gpt-4o' } as never]);

    authStore().resetAuth();

    const auth = authStore();
    expect(auth.managedProviderStatus).toBeNull();
    expect(auth.managedUserInfo).toBeNull();
    expect(auth.managedMembership).toBeNull();
    expect(auth.authChecked).toBe(false);
    expect(modelsStore().defaultModel).toBe('openai/gpt-4o');
    expect(modelsStore().models).toHaveLength(1);
  });
});

describe('kimi.auth — enterprise workspaces and membership revocation', () => {
  it('keeps hasBusinessWorkspace false for pure personal accounts', async () => {
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces: vi.fn().mockResolvedValue({
        kind: 'ok',
        workspaces: [
          {
            kind: 'personal',
            key: 'personal',
            name: 'Personal',
            current: true,
            disabled: false,
            switchable: true,
            roles: ['ROLE_OWNER'],
          },
        ],
      }),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();

    const auth = authStore();
    expect(auth.hasBusinessWorkspace).toBe(false);
    expect(auth.managedWorkspaces[0]?.name).toBe('Kimi User');
  });

  it('switches workspace, reports identity_switch telemetry, and reloads auth + models', async () => {
    const tracked: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const { setProductTracker } = await import('../../../src/renderer/client/contracts');
    const { setAuthHooks } = await import('../../../src/renderer/client/stores/auth');
    const reload = vi.fn().mockResolvedValue(undefined);
    setProductTracker({
      track: (event, payload) => {
        tracked.push({ event, payload });
      },
    });
    setAuthHooks({ reload });

    let inBusiness = false;
    const switchManagedWorkspace = vi.fn().mockImplementation(async () => {
      inBusiness = true;
      return {
        kind: 'ok',
        provider: 'managed:kimi-code',
        target: { kind: 'business', businessId: 'biz_42' },
      };
    });
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockImplementation(async () => ({
        kind: 'ok',
        userInfo: inBusiness
          ? { ...profile, userLevelName: 'Premium', workspaceName: 'Acme Studio' }
          : profile,
      })),
      listManagedWorkspaces: vi.fn().mockImplementation(async () => ({
        kind: 'ok',
        workspaces: [
          {
            kind: 'personal',
            key: 'personal',
            name: 'Kimi User',
            current: !inBusiness,
            disabled: false,
            switchable: true,
            roles: ['ROLE_OWNER'],
          },
          {
            kind: 'business',
            key: 'business:biz_42',
            businessId: 'biz_42',
            name: 'Acme Studio',
            status: 'STATUS_ACTIVE',
            current: inBusiness,
            disabled: false,
            switchable: true,
            roles: ['ROLE_MEMBER'],
          },
        ],
      })),
      switchManagedWorkspace,
    } as never));

    try {
      await authStore().checkAuth();
      await flushUserInfo();
      expect(authStore().hasBusinessWorkspace).toBe(true);
      expect(authStore().currentManagedWorkspace?.key).toBe('personal');

      const outcome = await authStore().switchManagedWorkspace(
        { kind: 'business', businessId: 'biz_42' },
        'Acme Studio',
      );
      expect(outcome).toEqual({ ok: true });
      expect(tracked).toEqual([
        {
          event: 'identity_switch',
          payload: {
            from_type: 'personal',
            to_type: 'enterprise',
            enterprise_id: 'biz_42',
          },
        },
      ]);
      expect(authStore().currentManagedWorkspace?.key).toBe('business:biz_42');
      expect(authStore().managedUserInfo?.userLevelName).toBe('Premium');
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      setProductTracker({ track: () => {} });
      setAuthHooks(null);
    }
  });

  it('signs out once and opens the membership-revoked modal when REASON_BUSINESS_MEMBER_REMOVED arrives', async () => {
    let loggedOut = false;
    const logout = vi.fn().mockImplementation(async () => {
      loggedOut = true;
      return { loggedOut: true };
    });
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockImplementation(async () => (loggedOut ? ANONYMOUS : AUTHENTICATED)),
      getUserInfo: vi.fn().mockResolvedValue({
        kind: 'error',
        status: 401,
        errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: 'Removed.',
      }),
      listManagedWorkspaces: vi.fn().mockResolvedValue({
        kind: 'error',
        status: 401,
        errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: 'Removed.',
      }),
      logout,
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();

    expect(logout).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledWith({ reason: 'revoked' });
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    expect(authStore().signedIn).toBe(false);

    await authStore().acknowledgeBusinessMembershipRevoked();
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
  });

  it('does not let reloadManagedWorkspaces clobber an in-flight userInfo fetch', async () => {
    let resolveUserInfo!: (value: ManagedUserInfoResult) => void;
    const getUserInfo = vi.fn().mockImplementation(
      () =>
        new Promise<ManagedUserInfoResult>((resolve) => {
          resolveUserInfo = resolve;
        }),
    );
    const listManagedWorkspaces = vi.fn().mockResolvedValue({
      kind: 'ok',
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          name: 'Personal',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['ROLE_OWNER'],
        },
      ],
    });
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo,
      listManagedWorkspaces,
    } as never));

    await authStore().checkAuth();
    await authStore().reloadManagedWorkspaces();
    resolveUserInfo({ kind: 'ok', userInfo: profile });
    await flushUserInfo();

    expect(authStore().managedUserInfo).toEqual(profile);
    expect(authStore().managedMembership).toBe('member');
  });

  it('waits for in-flight revocation logout before acknowledgeBusinessMembershipRevoked resolves', async () => {
    let resolveLogout!: (value: { loggedOut: boolean }) => void;
    let logoutSettled = false;
    const logout = vi.fn().mockImplementation(
      () =>
        new Promise<{ loggedOut: boolean }>((resolve) => {
          resolveLogout = (val) => {
            logoutSettled = true;
            resolve(val);
          };
        }),
    );
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(ANONYMOUS),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'error', status: 401, message: 'Unauthorized' }),
      logout,
    } as never));

    void authStore().handleBusinessMembershipRevoked();
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    expect(authStore().signedIn).toBe(false);

    let ackResolved = false;
    const ackPromise = authStore().acknowledgeBusinessMembershipRevoked().then(() => {
      ackResolved = true;
    });
    await flushUserInfo();
    expect(ackResolved).toBe(false);

    resolveLogout({ loggedOut: true });
    await ackPromise;
    expect(logoutSettled).toBe(true);
    expect(ackResolved).toBe(true);
  });

  it('updates current workspace selection and surfaces a warning when post-switch listManagedWorkspaces fails', async () => {
    let listCalls = 0;
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({
        kind: 'ok',
        userInfo: { ...profile, workspaceName: 'Acme Studio' },
      }),
      listManagedWorkspaces: vi.fn().mockImplementation(async () => {
        listCalls += 1;
        if (listCalls === 1) {
          return {
            kind: 'ok',
            workspaces: [
              {
                kind: 'personal',
                key: 'personal',
                name: 'Personal',
                current: true,
                disabled: false,
                switchable: true,
                roles: ['ROLE_OWNER'],
              },
              {
                kind: 'business',
                key: 'business:biz_42',
                businessId: 'biz_42',
                name: 'Acme Studio',
                status: 'STATUS_ACTIVE',
                current: false,
                disabled: false,
                switchable: true,
                roles: ['ROLE_MEMBER'],
              },
            ],
          };
        }
        return {
          kind: 'error',
          status: 503,
          message: 'Workspace directory temporarily unavailable',
        };
      }),
      switchManagedWorkspace: vi.fn().mockResolvedValue({
        kind: 'ok',
        provider: 'managed:kimi-code',
        target: { kind: 'business', businessId: 'biz_42' },
      }),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(authStore().currentManagedWorkspace?.key).toBe('personal');

    const outcome = await authStore().switchManagedWorkspace(
      { kind: 'business', businessId: 'biz_42' },
      'Acme Studio',
    );

    expect(outcome).toEqual({
      ok: true,
      warning: 'Workspace directory temporarily unavailable',
    });
    expect(authStore().currentManagedWorkspace?.key).toBe('business:biz_42');
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'personal')?.current).toBe(false);
    expect(authStore().managedWorkspacesError).toBe('Workspace directory temporarily unavailable');
  });

  it('drops the team name of the account when the user goes back to the personal workspace', async () => {
    const entry = (key: string, name: string, current: boolean) => ({
      key, kind: key === 'personal' ? 'personal' : 'business', name, current, disabled: false, switchable: true, roles: [],
    });
    let answer!: (result: ManagedUserInfoResult) => void;
    const getUserInfo = vi.fn()
      .mockResolvedValueOnce({ kind: 'ok', userInfo: { ...profile, workspaceName: 'Acme Studio' } })
      .mockImplementationOnce(() => new Promise<ManagedUserInfoResult>((resolve) => { answer = resolve; }))
      .mockResolvedValue({ kind: 'ok', userInfo: profile });
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo,
      listManagedWorkspaces: vi.fn().mockResolvedValue({
        kind: 'ok', workspaces: [entry('personal', 'Personal', false), entry('business:biz_42', 'Acme Studio', true)],
      }),
      switchManagedWorkspace: vi.fn().mockResolvedValue({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'personal' } }),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(authStore().managedUserInfo).toMatchObject({ workspaceName: 'Acme Studio' });
    const switching = authStore().switchManagedWorkspace({ kind: 'personal' }, 'Personal');
    await vi.waitFor(() => expect(getUserInfo).toHaveBeenCalledTimes(2));
    expect(authStore().managedUserInfo).toEqual(profile);
    answer({ kind: 'ok', userInfo: profile });
    await expect(switching).resolves.toMatchObject({ ok: true });
  });

  it('knows the user is signed out right after signing out, and says so when signing out fails', async () => {
    let signedIn = true;
    const logout = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async () => {
      signedIn = false;
      return { loggedOut: true };
    });
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockImplementation(async () => (signedIn ? AUTHENTICATED : ANONYMOUS)),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      logout,
    } as never));
    await authStore().checkAuth();
    await flushUserInfo();

    await authStore().logout();
    expect(authStore().signedIn).toBe(true);
    await authStore().logout();
    expect(authStore()).toMatchObject({ authChecked: true, signedIn: false, managedUserInfo: null });
  });

  it('resolves probeMembership as soon as getUserInfo finishes without waiting on a slow listManagedWorkspaces call', async () => {
    let resolveWorkspaces!: (value: ManagedWorkspacesResult) => void;
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces: vi.fn().mockImplementation(
        () =>
          new Promise<ManagedWorkspacesResult>((resolve) => {
            resolveWorkspaces = resolve;
          }),
      ),
    } as never));

    await authStore().checkAuth();
    await authStore().probeMembership();

    expect(authStore().managedMembership).toBe('member');
    expect(authStore().managedWorkspacesLoading).toBe(true);

    resolveWorkspaces({
      kind: 'ok',
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          name: 'Personal',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['ROLE_OWNER'],
        },
      ],
    });
    await flushUserInfo();
    expect(authStore().managedWorkspacesLoading).toBe(false);
    expect(authStore().managedWorkspaces[0]?.name).toBe('Kimi User');
  });

  it('keeps the revocation modal open and retries logout on confirm when initial revocation logout fails', async () => {
    let shouldFailLogout = true;
    const logout = vi.fn().mockImplementation(async () => {
      if (shouldFailLogout) {
        throw new Error('remote-control logout gate busy');
      }
      return { loggedOut: true };
    });
    const getAuth = vi.fn().mockResolvedValue(ANONYMOUS);
    initClientApi(createFakeKimiWebApi({
      getAuth,
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'error', status: 401, message: 'Unauthorized' }),
      logout,
    } as never));

    await authStore().handleBusinessMembershipRevoked();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(getAuth).not.toHaveBeenCalled();
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    expect(authStore().signedIn).toBe(false);

    await expect(authStore().acknowledgeBusinessMembershipRevoked()).resolves.toBe(false);
    expect(logout).toHaveBeenCalledTimes(2);
    expect(authStore().businessMembershipRevokedOpen).toBe(true);

    shouldFailLogout = false;
    await expect(authStore().acknowledgeBusinessMembershipRevoked()).resolves.toBe(true);
    expect(logout).toHaveBeenCalledTimes(3);
    expect(getAuth).toHaveBeenCalledTimes(1);
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
  });

  it('silently refreshes workspaces on probeMembership after initial load, drops removed workspaces, and coalesces concurrent silent calls', async () => {
    const personalWs = {
      kind: 'personal' as const,
      key: 'personal',
      name: 'Personal',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    };
    const acmeWs = {
      kind: 'business' as const,
      key: 'business:biz_42',
      businessId: 'biz_42',
      name: 'Acme Studio',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };

    let resolveSilent!: (value: ManagedWorkspacesResult) => void;
    let listCalls = 0;
    const listManagedWorkspaces = vi.fn().mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        return Promise.resolve({ kind: 'ok', workspaces: [personalWs, acmeWs] });
      }
      return new Promise<ManagedWorkspacesResult>((resolve) => {
        resolveSilent = resolve;
      });
    });

    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces,
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(authStore().managedWorkspaces.map((ws) => ws.key)).toEqual(['personal', 'business:biz_42']);
    expect(authStore().managedWorkspacesLoading).toBe(false);

    const firstProbe = authStore().probeMembership();
    const secondProbe = authStore().probeMembership();
    const concurrentSilent = authStore().reloadManagedWorkspaces({ silent: true });

    await Promise.all([firstProbe, secondProbe]);
    expect(authStore().managedWorkspacesLoading).toBe(false);
    expect(listManagedWorkspaces).toHaveBeenCalledTimes(2);

    resolveSilent({ kind: 'ok', workspaces: [personalWs] });
    await concurrentSilent;

    expect(authStore().managedWorkspacesLoading).toBe(false);
    expect(authStore().managedWorkspaces.map((ws) => ws.key)).toEqual(['personal']);
    expect(authStore().managedWorkspaces[0]?.name).toBe('Kimi User');
    expect(authStore().hasBusinessWorkspace).toBe(false);
  });

  it('triggers revocation on silent refresh revocation error while preserving cached workspaces on transient silent errors', async () => {
    const personalWs = {
      kind: 'personal' as const,
      key: 'personal',
      name: 'Personal',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    };
    const acmeWs = {
      kind: 'business' as const,
      key: 'business:biz_42',
      businessId: 'biz_42',
      name: 'Acme Studio',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };

    let loggedOut = false;
    const logout = vi.fn().mockImplementation(async () => {
      loggedOut = true;
      return { loggedOut: true };
    });
    const listManagedWorkspaces = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'ok', workspaces: [personalWs, acmeWs] })
      .mockResolvedValueOnce({
        kind: 'error',
        status: 503,
        message: 'Temporary directory outage',
      })
      .mockRejectedValueOnce(new Error('network reset'))
      .mockResolvedValueOnce({
        kind: 'error',
        status: 401,
        errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: 'Removed.',
      });

    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockImplementation(async () => (loggedOut ? ANONYMOUS : AUTHENTICATED)),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces,
      logout,
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(authStore().managedWorkspaces.map((ws) => ws.key)).toEqual(['personal', 'business:biz_42']);

    await authStore().reloadManagedWorkspaces({ silent: true });
    expect(authStore().managedWorkspaces.map((ws) => ws.key)).toEqual(['personal', 'business:biz_42']);
    expect(authStore().managedWorkspacesError).toBeNull();
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
    expect(logout).not.toHaveBeenCalled();

    await authStore().reloadManagedWorkspaces({ silent: true });
    expect(authStore().managedWorkspaces.map((ws) => ws.key)).toEqual(['personal', 'business:biz_42']);
    expect(authStore().managedWorkspacesError).toBeNull();
    expect(logout).not.toHaveBeenCalled();

    await authStore().reloadManagedWorkspaces({ silent: true });
    await flushUserInfo();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    expect(authStore().signedIn).toBe(false);
  });

  it('propagates business_workspace_disabled errorCode and silently refreshes workspaces after switchingWorkspaceKey clears', async () => {
    const personalWs = {
      kind: 'personal' as const,
      key: 'personal',
      name: 'Personal',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    };
    const activeAcmeWs = {
      kind: 'business' as const,
      key: 'business:biz_42',
      businessId: 'biz_42',
      name: 'Acme Studio',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };
    const disabledAcmeWs = {
      ...activeAcmeWs,
      status: 'STATUS_DISABLED',
      disabled: true,
      switchable: false,
    };

    const observedSwitchingKeyAtRefresh: Array<string | null> = [];
    const observedLoadingAtRefresh: boolean[] = [];
    let listCalls = 0;
    const listManagedWorkspaces = vi.fn().mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) {
        return { kind: 'ok', workspaces: [personalWs, activeAcmeWs] };
      }
      observedSwitchingKeyAtRefresh.push(authStore().switchingWorkspaceKey);
      observedLoadingAtRefresh.push(authStore().managedWorkspacesLoading);
      return { kind: 'ok', workspaces: [personalWs, disabledAcmeWs] };
    });

    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces,
      switchManagedWorkspace: vi.fn().mockResolvedValue({
        kind: 'error',
        status: 403,
        errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        message: 'This business workspace is disabled. Contact your workspace administrator.',
      }),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'business:biz_42')?.disabled).toBe(false);

    const outcome = await authStore().switchManagedWorkspace(
      { kind: 'business', businessId: 'biz_42' },
      'Acme Studio',
    );
    expect(outcome).toEqual({
      ok: false,
      errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
      message: 'This business workspace is disabled. Contact your workspace administrator.',
    });
    expect(authStore().switchingWorkspaceKey).toBeNull();

    await flushUserInfo();
    expect(listManagedWorkspaces).toHaveBeenCalledTimes(2);
    expect(observedSwitchingKeyAtRefresh).toEqual([null]);
    expect(observedLoadingAtRefresh).toEqual([false]);
    expect(authStore().managedWorkspacesLoading).toBe(false);
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'business:biz_42')?.disabled).toBe(true);
  });

  it('discards a pre-switch in-flight silent workspaces fetch once switchManagedWorkspace starts', async () => {
    const personalWs = {
      kind: 'personal' as const,
      key: 'personal',
      name: 'Personal',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    };
    const acmeWs = {
      kind: 'business' as const,
      key: 'business:biz_42',
      businessId: 'biz_42',
      name: 'Acme Studio',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };

    let resolveStaleSilent!: (value: ManagedWorkspacesResult) => void;
    let resolveSwitch!: (value: ManagedWorkspaceSwitchResult) => void;
    let listCalls = 0;
    const listManagedWorkspaces = vi.fn().mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        return Promise.resolve({ kind: 'ok', workspaces: [personalWs, acmeWs] });
      }
      if (listCalls === 2) {
        return new Promise<ManagedWorkspacesResult>((resolve) => {
          resolveStaleSilent = resolve;
        });
      }
      return Promise.resolve({
        kind: 'ok',
        workspaces: [
          { ...personalWs, current: false },
          { ...acmeWs, current: true },
        ],
      });
    });

    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile }),
      listManagedWorkspaces,
      switchManagedWorkspace: vi.fn().mockImplementation(
        () =>
          new Promise<ManagedWorkspaceSwitchResult>((resolve) => {
            resolveSwitch = resolve;
          }),
      ),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();

    const silentFlight = authStore().reloadManagedWorkspaces({ silent: true });
    expect(listManagedWorkspaces).toHaveBeenCalledTimes(2);

    const switchPromise = authStore().switchManagedWorkspace(
      { kind: 'business', businessId: 'biz_42' },
      'Acme Studio',
    );
    expect(authStore().switchingWorkspaceKey).toBe('business:biz_42');

    resolveStaleSilent({
      kind: 'ok',
      workspaces: [
        { ...personalWs, current: true },
        { ...acmeWs, name: 'Stale Acme Snapshot', current: false },
      ],
    });
    await silentFlight;
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'business:biz_42')?.name).toBe('Acme Studio');

    resolveSwitch({
      kind: 'ok',
      provider: 'managed:kimi-code',
      target: { kind: 'business', businessId: 'biz_42' },
    });
    await expect(switchPromise).resolves.toEqual({ ok: true });
    expect(authStore().currentManagedWorkspace?.key).toBe('business:biz_42');
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'business:biz_42')?.name).toBe('Acme Studio');
  });

  it('does not start a foreground workspaces reload when checkAuth resolves mid-switch and still runs post-failure silent refresh', async () => {
    const personalWs = {
      kind: 'personal' as const,
      key: 'personal',
      name: 'Personal',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    };
    const activeAcmeWs = {
      kind: 'business' as const,
      key: 'business:biz_42',
      businessId: 'biz_42',
      name: 'Acme Studio',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };
    const disabledAcmeWs = {
      ...activeAcmeWs,
      status: 'STATUS_DISABLED',
      disabled: true,
      switchable: false,
    };

    let resolveMidSwitchAuth!: (value: typeof AUTHENTICATED) => void;
    let resolveSwitch!: (value: ManagedWorkspaceSwitchResult) => void;
    let authCalls = 0;
    const getAuth = vi.fn().mockImplementation(() => {
      authCalls += 1;
      if (authCalls === 1) return Promise.resolve(AUTHENTICATED);
      return new Promise<typeof AUTHENTICATED>((resolve) => {
        resolveMidSwitchAuth = resolve;
      });
    });
    const getUserInfo = vi.fn().mockResolvedValue({ kind: 'ok', userInfo: profile });
    const observedSwitchingKeyAtRefresh: Array<string | null> = [];
    const observedLoadingAtRefresh: boolean[] = [];
    let listCalls = 0;
    const listManagedWorkspaces = vi.fn().mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        return Promise.resolve({ kind: 'ok', workspaces: [personalWs, activeAcmeWs] });
      }
      observedSwitchingKeyAtRefresh.push(authStore().switchingWorkspaceKey);
      observedLoadingAtRefresh.push(authStore().managedWorkspacesLoading);
      return Promise.resolve({ kind: 'ok', workspaces: [personalWs, disabledAcmeWs] });
    });

    initClientApi(createFakeKimiWebApi({
      getAuth,
      getUserInfo,
      listManagedWorkspaces,
      switchManagedWorkspace: vi.fn().mockImplementation(
        () =>
          new Promise<ManagedWorkspaceSwitchResult>((resolve) => {
            resolveSwitch = resolve;
          }),
      ),
    } as never));

    await authStore().checkAuth();
    await flushUserInfo();
    expect(listManagedWorkspaces).toHaveBeenCalledTimes(1);
    expect(getUserInfo).toHaveBeenCalledTimes(1);

    const midSwitchAuth = authStore().checkAuth();
    const switchPromise = authStore().switchManagedWorkspace(
      { kind: 'business', businessId: 'biz_42' },
      'Acme Studio',
    );
    expect(authStore().switchingWorkspaceKey).toBe('business:biz_42');

    resolveMidSwitchAuth(AUTHENTICATED);
    await expect(midSwitchAuth).resolves.toBe('proceed');
    await flushUserInfo();

    expect(listManagedWorkspaces).toHaveBeenCalledTimes(1);
    expect(getUserInfo).toHaveBeenCalledTimes(1);
    expect(authStore().managedWorkspacesLoading).toBe(false);

    resolveSwitch({
      kind: 'error',
      status: 403,
      errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
      message: 'This business workspace is disabled. Contact your workspace administrator.',
    });
    await expect(switchPromise).resolves.toEqual({
      ok: false,
      errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
      message: 'This business workspace is disabled. Contact your workspace administrator.',
    });
    await flushUserInfo();

    expect(listManagedWorkspaces).toHaveBeenCalledTimes(2);
    expect(observedSwitchingKeyAtRefresh).toEqual([null]);
    expect(observedLoadingAtRefresh).toEqual([false]);
    expect(authStore().managedWorkspacesLoading).toBe(false);
    expect(authStore().managedWorkspaces.find((ws) => ws.key === 'business:biz_42')?.disabled).toBe(true);
  });
});

describe('signing out and switching workspaces when something goes wrong', () => {
  const PERSONAL = { key: 'personal', kind: 'personal', name: 'Kimi User', disabled: false } as const;
  const ACME = { key: 'business:biz_42', kind: 'business', businessId: 'biz_42', name: 'Acme Studio', disabled: false } as const;
  const REVOKED = { kind: 'error', status: 401, errorCode: 'REASON_BUSINESS_MEMBER_REMOVED', message: 'Removed.' } as const;
  const reload = vi.fn(async () => {});
  const pushOperationFailure = vi.fn();

  function account(current: 'personal' | 'business', calls: Record<string, unknown>, authAfter: () => Promise<unknown> = async () => ANONYMOUS) {
    const state = { signedIn: true };
    const logout = vi.fn(async () => {
      state.signedIn = false;
      return { loggedOut: true };
    });
    const switchManagedWorkspace = vi.fn(async (): Promise<ManagedWorkspaceSwitchResult> => ({ kind: 'ok' } as ManagedWorkspaceSwitchResult));
    initClientApi(createFakeKimiWebApi({
      getAuth: async () => (state.signedIn ? AUTHENTICATED : authAfter()),
      getUserInfo: async () => ({ kind: 'ok', userInfo: current === 'business' ? { ...profile, workspaceName: ACME.name } : profile }),
      listManagedWorkspaces: async () => ({
        kind: 'ok',
        workspaces: [{ ...PERSONAL, current: current === 'personal' }, { ...ACME, current: current === 'business' }],
      }),
      logout,
      switchManagedWorkspace,
      ...calls,
    } as never));
    return { state, logout, switchManagedWorkspace };
  }

  async function signIn(): Promise<void> {
    await authStore().checkAuth();
    await vi.waitFor(() => expect([authStore().userInfoStatus, authStore().workspacesStatus]).toEqual(['ready', 'ready']));
  }

  beforeEach(() => {
    reload.mockReset().mockResolvedValue(undefined);
    pushOperationFailure.mockReset();
    setAuthHooks({ reload, pushOperationFailure });
  });

  afterEach(() => setAuthHooks(null));

  it.each([
    { name: 'the server confirms it', authAfter: async () => ANONYMOUS },
    { name: 'the server cannot be asked again', authAfter: async () => { throw new Error('offline'); } },
  ])('stays signed in when a sign-out is refused, and forgets the account once it went through and $name', async ({ authAfter }) => {
    const refusal = new Error('keychain is locked');
    const { logout } = account('personal', {}, authAfter);
    logout.mockRejectedValueOnce(refusal);
    await signIn();

    await authStore().logout();
    expect(pushOperationFailure.mock.calls).toEqual([['logout', refusal]]);
    expect(authStore().signedIn).toBe(true);
    expect(authStore().managedUserInfo).toEqual(profile);
    expect(reload).not.toHaveBeenCalled();

    await authStore().logout();
    expect(pushOperationFailure).toHaveBeenCalledTimes(1);
    expect(authStore()).toMatchObject({ signedIn: false, managedUserInfo: null, managedWorkspaces: [], recentWorkspaceKeys: [] });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('starts no switch while signed out or while another one is running', async () => {
    let finish!: (result: ManagedWorkspaceSwitchResult) => void;
    const { switchManagedWorkspace } = account('personal', {});
    switchManagedWorkspace.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await expect(authStore().switchManagedWorkspace({ kind: 'personal' })).resolves.toEqual({ ok: false });
    expect(switchManagedWorkspace).not.toHaveBeenCalled();

    await signIn();
    const first = authStore().switchManagedWorkspace({ kind: 'business', businessId: 'biz_42' }, ACME.name);
    await expect(authStore().switchManagedWorkspace({ kind: 'personal' })).resolves.toEqual({ ok: false });
    expect(switchManagedWorkspace.mock.calls).toEqual([[{ kind: 'business', businessId: 'biz_42' }]]);
    expect(authStore().switchingWorkspaceKey).toBe('business:biz_42');

    authStore().resetAuth();
    finish({ kind: 'ok' } as ManagedWorkspaceSwitchResult);
    await expect(first).resolves.toEqual({ ok: false, revoked: false });
    expect(authStore()).toMatchObject({ signedIn: false, managedWorkspaces: [], switchingWorkspaceKey: null });
    expect(reload).not.toHaveBeenCalled();
  });

  it('drops the company name on the way back to the personal account and passes a failed refresh on', async () => {
    const seen: unknown[] = [];
    let switched = false;
    account('business', {
      getUserInfo: async () => {
        if (switched) seen.push([authStore().managedUserInfo?.workspaceName, authStore().currentManagedWorkspace?.key]);
        return { kind: 'ok', userInfo: switched ? profile : { ...profile, workspaceName: ACME.name } };
      },
      switchManagedWorkspace: async () => {
        switched = true;
        return { kind: 'ok', warning: 'Restart open sessions.' };
      },
      listManagedWorkspaces: async () => ({ kind: 'ok', workspaces: [{ ...PERSONAL, current: switched }, { ...ACME, current: !switched }] }),
    });
    await signIn();
    expect(authStore().managedUserInfo?.workspaceName).toBe('Acme Studio');
    reload.mockRejectedValueOnce(new Error('sessions did not load'));

    await expect(authStore().switchManagedWorkspace({ kind: 'personal' })).resolves.toEqual({
      ok: true, warning: 'Restart open sessions. sessions did not load',
    });
    expect(seen).toEqual([[undefined, 'personal']]);
    expect(authStore().recentWorkspaceKeys).toEqual(['personal', 'business:biz_42']);
  });

  it('keeps the current workspace and gives the reason when the request does not get through', async () => {
    account('personal', { switchManagedWorkspace: async () => { throw new Error('connection reset'); } });
    await signIn();
    await expect(authStore().switchManagedWorkspace({ kind: 'business', businessId: 'biz_42' })).resolves.toEqual({
      ok: false, message: 'connection reset',
    });
    expect(authStore().currentManagedWorkspace?.key).toBe('personal');
    expect(authStore().switchingWorkspaceKey).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'the switch itself', calls: { switchManagedWorkspace: async () => REVOKED } },
    { name: 'the profile read after it', later: { getUserInfo: async () => REVOKED } },
  ])('signs out a removed company member when $name says so', async ({ calls = {}, later = {} }) => {
    const { logout, state } = account('personal', calls);
    await signIn();
    if ('getUserInfo' in later) {
      initClientApi(createFakeKimiWebApi({
        getAuth: async () => (state.signedIn ? AUTHENTICATED : ANONYMOUS),
        listManagedWorkspaces: async () => ({ kind: 'ok', workspaces: [{ ...PERSONAL, current: true }] }),
        switchManagedWorkspace: async () => ({ kind: 'ok' }),
        logout,
        ...later,
      } as never));
    }
    await expect(authStore().switchManagedWorkspace({ kind: 'business', businessId: 'biz_42' }, ACME.name)).resolves.toEqual({
      ok: false, revoked: true,
    });
    await vi.waitFor(() => expect(authStore().authChecked).toBe(true));
    expect(logout.mock.calls).toEqual([[{ reason: 'revoked' }]]);
    expect(authStore()).toMatchObject({ signedIn: false, businessMembershipRevokedOpen: true, managedWorkspaces: [] });
  });
});
