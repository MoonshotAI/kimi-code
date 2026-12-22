import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedUserInfo, ManagedWorkspace, ManagedWorkspacesResult } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useAccount } from '../../../src/renderer/client/composables/useAccount';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const profile: ManagedUserInfo = {
  userId: 'u_1',
  nickname: 'Kimi User',
  status: 'active',
  region: 'REGION_CN',
  userLevel: 20,
  userLevelName: 'Allegretto',
  domain: 1,
  domainName: 'DOMAIN_EXAMPLE',
};

const personal: ManagedWorkspace = {
  kind: 'personal',
  key: 'personal',
  name: 'Personal',
  current: true,
  disabled: false,
  switchable: true,
  roles: ['ROLE_OWNER'],
};

function business(overrides: Partial<Extract<ManagedWorkspace, { kind: 'business' }>> = {}): ManagedWorkspace {
  return {
    kind: 'business',
    key: 'business:biz-1',
    businessId: 'biz-1',
    name: 'Acme',
    status: 'STATUS_ACTIVE',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_MEMBER'],
    ...overrides,
  };
}

const AUTHENTICATED = { modelsReady: true, providersCount: 1, managedProvider: { status: 'authenticated' } };
const ANONYMOUS = { modelsReady: true, providersCount: 1, managedProvider: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function mockApi(options: {
  auth?: unknown;
  userInfo?: ManagedUserInfo;
  workspaces?: Promise<ManagedWorkspacesResult> | ManagedWorkspacesResult;
}): void {
  initClientApi(createFakeKimiWebApi({
    getAuth: vi.fn().mockResolvedValue(options.auth ?? AUTHENTICATED),
    getUserInfo: vi.fn().mockResolvedValue({ kind: 'ok', userInfo: options.userInfo ?? profile }),
    listManagedWorkspaces: vi.fn().mockImplementation(() =>
      Promise.resolve(options.workspaces ?? { kind: 'ok', workspaces: [personal] }),
    ),
  } as never));
}

let scope = effectScope();

function account() {
  return scope.run(() => useAccount())!;
}

beforeEach(() => {
  scope = effectScope();
  setKimiClientDeps({ t: (key) => key });
  authStore().resetAuth();
});

afterEach(() => {
  scope.stop();
  resetClientApi();
  resetKimiClientDeps();
});

describe('useAccount', () => {
  it('treats a signed-out user as settled and not a business member', async () => {
    mockApi({ auth: ANONYMOUS });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.signedIn.value).toBe(false);
    expect(state.userInfoStatus.value).toBe('idle');
    expect(state.workspacesStatus.value).toBe('idle');
    expect(state.businessMember.value).toBe(false);
    expect(state.inBusinessWorkspace.value).toBe(false);
  });

  it('settles a personal account once both the profile and the workspaces load', async () => {
    mockApi({});
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.userInfo.value).toEqual(profile);
    expect(state.userInfoStatus.value).toBe('ready');
    expect(state.workspacesStatus.value).toBe('ready');
    expect(state.businessMember.value).toBe(false);
    expect(state.inBusinessWorkspace.value).toBe(false);
  });

  it('waits for a slow workspaces list before settling', async () => {
    const workspaces = deferred<ManagedWorkspacesResult>();
    mockApi({ workspaces: workspaces.promise });
    const state = account();
    let settled = false;

    await authStore().checkAuth();
    const whenSettled = state.whenSettled().then(() => { settled = true; });
    await vi.waitFor(() => expect(state.userInfoStatus.value).toBe('ready'));

    expect(state.workspacesStatus.value).toBe('loading');
    expect(settled).toBe(false);

    workspaces.resolve({ kind: 'ok', workspaces: [personal, business()] });
    await whenSettled;

    expect(settled).toBe(true);
    expect(state.businessMember.value).toBe(true);
  });

  it.each([
    ['while working in the personal workspace', [personal, business()]],
    ['when the account only has business workspaces', [business({ current: true })]],
    ['when the business is disabled', [personal, business({ status: 'STATUS_DISABLED', disabled: true, switchable: false })]],
  ])('counts a business member %s', async (_case, workspaces) => {
    mockApi({ workspaces: { kind: 'ok', workspaces } });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.businessMember.value).toBe(true);
  });

  it('cannot tell business membership when the workspaces list fails', async () => {
    mockApi({ workspaces: { kind: 'error', message: 'workspaces unavailable' } });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.workspacesStatus.value).toBe('error');
    expect(state.businessMember.value).toBeNull();
    expect(state.inBusinessWorkspace.value).toBeNull();
  });

  it('falls back to the business workspace name on the profile when the workspaces list fails', async () => {
    mockApi({
      userInfo: { ...profile, workspaceName: 'Acme' },
      workspaces: { kind: 'error', message: 'workspaces unavailable' },
    });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.businessMember.value).toBe(true);
    expect(state.inBusinessWorkspace.value).toBe(true);
  });

  it('is in a business workspace only while a business workspace is current', async () => {
    mockApi({ workspaces: { kind: 'ok', workspaces: [{ ...personal, current: false }, business({ current: true })] } });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.inBusinessWorkspace.value).toBe(true);
  });

  it('is not in a business workspace when a business member works in the personal workspace', async () => {
    mockApi({ workspaces: { kind: 'ok', workspaces: [personal, business()] } });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.businessMember.value).toBe(true);
    expect(state.inBusinessWorkspace.value).toBe(false);
  });

  it('is not in a business workspace when the list marks no current entry and has no business', async () => {
    mockApi({ workspaces: { kind: 'ok', workspaces: [{ ...personal, current: false }] } });
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.inBusinessWorkspace.value).toBe(false);
  });

  it('reports a failed profile fetch', async () => {
    initClientApi(createFakeKimiWebApi({
      getAuth: vi.fn().mockResolvedValue(AUTHENTICATED),
      getUserInfo: vi.fn().mockResolvedValue({ kind: 'error', message: 'profile unavailable' }),
      listManagedWorkspaces: vi.fn().mockResolvedValue({ kind: 'ok', workspaces: [personal] }),
    } as never));
    const state = account();

    await authStore().checkAuth();
    await state.whenSettled();

    expect(state.userInfo.value).toBeNull();
    expect(state.userInfoStatus.value).toBe('error');
  });
});
