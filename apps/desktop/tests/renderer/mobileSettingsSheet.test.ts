// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { clientPinia, type SwitchManagedWorkspaceOutcome } from '@moonshot-ai/app-client/stores';
import type { ManagedUserInfo, ManagedWorkspace, ManagedWorkspaceTarget } from '../../src/renderer/api/types';
import type { ConversationStatus } from '../../src/renderer/types';

const mockConfig = ref<{ autoSessionTitle?: boolean } | null>({ autoSessionTitle: true });
const mockManagedProviderStatus = ref<string | null>('authenticated');
const mockManagedUserInfo = ref<ManagedUserInfo | null>(null);
const mockManagedWorkspaces = ref<readonly ManagedWorkspace[]>([]);
const mockManagedWorkspacesLoading = ref(false);
const mockManagedWorkspacesError = ref<string | null>(null);
const mockSwitchingWorkspaceKey = ref<string | null>(null);
const mockHasBusinessWorkspace = computed(
  () =>
    mockManagedWorkspaces.value.some((entry) => entry.kind === 'business') ||
    Boolean(mockManagedUserInfo.value?.workspaceName),
);

const mockToast = vi.fn();
const mockProbeManagedMembership = vi.fn().mockResolvedValue(undefined);
const mockReloadManagedWorkspaces = vi.fn().mockResolvedValue(undefined);
const mockSwitchManagedWorkspace = vi.fn<
  (target: ManagedWorkspaceTarget, displayName?: string) => Promise<SwitchManagedWorkspaceOutcome>
>();
const mockGetUsage = vi.fn().mockResolvedValue({ kind: 'ok', quota: { usages: {}, extraUsage: null } });
const mockUpdateConfig = vi.fn().mockResolvedValue(undefined);
const mockNotify = vi.fn();

vi.mock('@moonshot-ai/app-client/client', () => ({
  toast: (...args: unknown[]) => mockToast(...args),
  useKimiWebClient: () => ({
    config: mockConfig,
    managedProviderStatus: mockManagedProviderStatus,
    managedUserInfo: mockManagedUserInfo,
    managedWorkspaces: mockManagedWorkspaces,
    managedWorkspacesLoading: mockManagedWorkspacesLoading,
    managedWorkspacesError: mockManagedWorkspacesError,
    hasBusinessWorkspace: mockHasBusinessWorkspace,
    switchingWorkspaceKey: mockSwitchingWorkspaceKey,
    probeManagedMembership: mockProbeManagedMembership,
    reloadManagedWorkspaces: mockReloadManagedWorkspaces,
    switchManagedWorkspace: mockSwitchManagedWorkspace,
    getUsage: mockGetUsage,
    updateConfig: mockUpdateConfig,
    notify: mockNotify,
  }),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
  };
});

vi.mock('@moonshot-ai/app-client/contracts', () => ({
  track: vi.fn(),
}));

import MobileSettingsSheet from '../../src/renderer/components/mobile/MobileSettingsSheet.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const baseUserInfo: ManagedUserInfo = {
  userId: 'u_alice',
  nickname: 'Alice',
  status: 'active',
  region: 'mainland-cn',
  userLevel: 30,
  userLevelName: 'Pro',
  domain: 1,
  domainName: 'DOMAIN_EXAMPLE',
  avatar: 'https://example.com/avatar.png',
};

const baseStatus: ConversationStatus = {
  model: 'kimi-k2',
  modelId: 'kimi-k2',
  ctxUsed: 0,
  ctxMax: 128_000,
  permission: 'manual',
  branch: 'main',
  cwd: '/workspace',
  isGitRepo: true,
};

const personalWorkspace: ManagedWorkspace = {
  kind: 'personal',
  key: 'personal',
  name: 'Alice',
  current: true,
  disabled: false,
  switchable: true,
  roles: ['ROLE_OWNER'],
};

const businessWorkspace: ManagedWorkspace = {
  kind: 'business',
  key: 'business:biz_acme_991',
  businessId: 'biz_acme_991',
  name: 'Acme Studio',
  status: 'STATUS_ACTIVE',
  current: false,
  disabled: false,
  switchable: true,
  roles: ['ROLE_MEMBER'],
};

function mountMobileSettingsSheet(locale: 'zh' | 'en' = 'zh'): {
  el: HTMLDivElement;
  open: Ref<boolean>;
  onUpdateModelValue: ReturnType<typeof vi.fn>;
} {
  host = document.createElement('div');
  document.body.append(host);
  const open = ref(true);
  const onUpdateModelValue = vi.fn((value: boolean) => {
    open.value = value;
  });
  app = createApp({
    render: () =>
      h(MobileSettingsSheet, {
        modelValue: open.value,
        'onUpdate:modelValue': onUpdateModelValue,
        status: baseStatus,
        managedProviderStatus: mockManagedProviderStatus.value,
        managedUserInfo: mockManagedUserInfo.value,
      }),
  });
  app.use(createKimiI18n({ locale }));
  app.use(clientPinia);
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({
      setup: () => () => h('svg', { 'data-icon': name }),
    }),
  );
  app.mount(host);
  return { el: host, open, onUpdateModelValue };
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  mockConfig.value = { autoSessionTitle: true };
  mockManagedProviderStatus.value = 'authenticated';
  mockManagedUserInfo.value = baseUserInfo;
  mockManagedWorkspaces.value = [];
  mockManagedWorkspacesLoading.value = false;
  mockManagedWorkspacesError.value = null;
  mockSwitchingWorkspaceKey.value = null;
  mockToast.mockReset();
  mockProbeManagedMembership.mockClear();
  mockReloadManagedWorkspaces.mockClear();
  mockSwitchManagedWorkspace.mockReset();
  mockGetUsage.mockClear();
  mockUpdateConfig.mockClear();
  mockNotify.mockReset();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('MobileSettingsSheet enterprise workspace behavior', () => {
  it('renders workspace switching, closes sheet with a success toast on switch, and hides sign out in Remote Control (?rc=1) mode', async () => {
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockSwitchManagedWorkspace.mockResolvedValueOnce({ ok: true });

    window.history.replaceState({}, '', '/devices/dev-1/?rc=1');
    try {
      const { el, open, onUpdateModelValue } = mountMobileSettingsSheet('zh');
      await nextTick();
      await nextTick();

      const groupTitles = [...el.querySelectorAll<HTMLElement>('.group-title')].map((node) =>
        node.textContent?.trim(),
      );
      expect(groupTitles).toContain('工作空间');
      expect(el.textContent).not.toContain('退出登录');
      expect(el.querySelector('.srow.acct.out')).toBeNull();
      expect(el.textContent).not.toContain('biz_acme_991');

      const workspaceRows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
      expect(workspaceRows).toHaveLength(2);
      const businessRow = workspaceRows.find((row) => row.textContent?.includes('Acme Studio'));
      if (!businessRow) throw new Error('Expected business workspace row in RC mode');

      businessRow.click();
      await Promise.resolve();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_acme_991' },
        'Acme Studio',
      );
      expect(onUpdateModelValue).toHaveBeenCalledExactlyOnceWith(false);
      expect(open.value).toBe(false);
      expect(mockToast).toHaveBeenCalledExactlyOnceWith({
        variant: 'success',
        position: 'bottom-right',
        title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
      });
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
  });

  it('does not render the workspace section for a pure personal account', async () => {
    mockManagedWorkspaces.value = [personalWorkspace];

    const { el } = mountMobileSettingsSheet('zh');
    await nextTick();
    await nextTick();

    expect(mockHasBusinessWorkspace.value).toBe(false);
    const groupTitles = [...el.querySelectorAll<HTMLElement>('.group-title')].map((node) =>
      node.textContent?.trim(),
    );
    expect(groupTitles).not.toContain('工作空间');
    expect(el.querySelectorAll('.mobile-ws-row')).toHaveLength(0);
    expect(el.querySelector('.srow.acct.out')?.textContent).toContain('退出登录');
  });
});
