import './setup';

import { beforeEach, describe, expect, it, jest, mock } from 'bun:test';
import * as React from 'react';

import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE, formatBusinessMembershipRevokedMessage } from 'shared/errors';
import type {
  AccountProfileResponse,
  AccountProfileSnapshot,
  SwitchWorkspaceResponse,
} from 'shared/types';

import { ActionMenu } from '@/components/ActionMenu';
import { BusinessMembershipRevokedDialog } from '@/components/BusinessMembershipRevokedDialog';
import { t } from '@/i18n';
import { DEFAULT_EXTENSION_CONFIG, useSettingsStore } from '@/stores/settings.store';

const bridgeMock = {
  openSettings: jest.fn(() => ({ ok: true })),
  reloadWebview: jest.fn(() => ({ ok: true })),
  showLogs: jest.fn(() => ({ ok: true })),
  login: jest.fn(() => ({ success: true })),
  logout: jest.fn(() => ({ success: true })),
  getAccountProfile: jest.fn<() => Promise<AccountProfileResponse>>(),
  switchWorkspace: jest.fn<() => Promise<SwitchWorkspaceResponse>>(),
  saveConfig: jest.fn(() => ({ ok: true })),
};

const toastMock = {
  error: jest.fn(),
  warning: jest.fn(),
  success: jest.fn(),
  info: jest.fn(),
};

void mock.module('@/services', () => ({
  bridge: bridgeMock,
  Events: {
    ExtensionConfigChanged: 'extensionConfigChanged',
    ModelCatalogChanged: 'modelCatalogChanged',
    BusinessMembershipRevoked: 'businessMembershipRevoked',
  },
}));
void mock.module('@/components/ui/sonner', () => ({
  toast: toastMock,
}));


const { act, fireEvent, render, screen, waitFor } = await import('@testing-library/react');

function workspaceButton(label: string): HTMLButtonElement {
  const button = screen.getByText(label).closest('button');
  if (!button) throw new Error(`Missing ${label} workspace button`);
  return button;
}

const PERSONAL_PROFILE: AccountProfileSnapshot = {
  nickname: 'Alex Chen',
  userLevelName: 'Go',
  hasBusinessWorkspace: false,
  activeWorkspaceName: 'Personal workspace',
  workspaces: [
    {
      kind: 'personal',
      key: 'personal',
      name: 'Alex Chen',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    },
  ],
};

const BUSINESS_PROFILE: AccountProfileSnapshot = {
  nickname: 'Alex Chen',
  userLevelName: 'Go',
  hasBusinessWorkspace: true,
  activeWorkspaceName: 'Personal workspace',
  workspaces: [
    {
      kind: 'personal',
      key: 'personal',
      name: 'Alex Chen',
      current: true,
      disabled: false,
      switchable: true,
      roles: ['ROLE_OWNER'],
    },
    {
      kind: 'business',
      key: 'business:biz_acme',
      businessId: 'biz_acme',
      name: 'Acme AI',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    },
  ],
};

describe('ActionMenu and BusinessMembershipRevokedDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.setState({
      isLoggedIn: true,
      extensionConfig: { ...DEFAULT_EXTENSION_CONFIG, version: '0.10.0' },
      accountProfile: null,
      accountProfileLoading: false,
      accountProfileError: null,
      recentWorkspaceKeys: [],
      switchingWorkspaceKey: null,
      membershipRevokedOpen: false,
      membershipRevokedMessage: formatBusinessMembershipRevokedMessage(),
    });
  });

  it('keeps baseline menu without Workspace section for pure personal accounts', async () => {
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: 'ok', profile: PERSONAL_PROFILE });
    useSettingsStore.setState({ accountProfile: PERSONAL_PROFILE });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));

    await waitFor(() => {
      expect(screen.getByText('Working Directory')).toBeTruthy();
    });
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(screen.queryByTestId('account-identity-row')).toBeNull();
    expect(screen.getByText(t('actionMenu.signOut'))).toBeTruthy();
  });

  it('renders Workspace section and Account plan row for business accounts and switches silently', async () => {
    const switchedProfile: AccountProfileSnapshot = {
      ...BUSINESS_PROFILE,
      userLevelName: 'Premium',
      activeWorkspaceName: 'Acme AI',
      workspaces: BUSINESS_PROFILE.workspaces.map((ws) => ({
        ...ws,
        current: ws.key === 'business:biz_acme',
      })),
    };
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: 'ok', profile: BUSINESS_PROFILE });
    bridgeMock.switchWorkspace.mockResolvedValue({
      kind: 'ok',
      target: { kind: 'business', businessId: 'biz_acme' },
      profile: switchedProfile,
    });
    useSettingsStore.setState({ accountProfile: BUSINESS_PROFILE });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));

    await waitFor(() => {
      expect(screen.getByText('Workspace')).toBeTruthy();
    });
    expect(screen.getByText(t('actionMenu.personalWorkspace'))).toBeTruthy();
    expect(screen.getByText(t('actionMenu.businessWorkspace'))).toBeTruthy();
    expect(screen.getByTestId('account-identity-row').textContent).toContain('Go');

    const acmeBtn = workspaceButton('Acme AI');
    await act(async () => {
      fireEvent.click(acmeBtn);
      await Promise.resolve();
    });

    expect(bridgeMock.switchWorkspace).toHaveBeenCalledWith(
      {
        kind: 'business',
        businessId: 'biz_acme',
      },
      'personal',
    );
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().accountProfile?.userLevelName).toBe('Premium');
  });

  it('supports View all workspaces search subview, Escape back-navigation, and disabled workspace rows', async () => {
    const manyProfile: AccountProfileSnapshot = {
      nickname: 'Alex Chen',
      userLevelName: 'Premium',
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme AI',
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          name: 'Alex Chen',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['ROLE_OWNER'],
        },
        {
          kind: 'business',
          key: 'business:biz_acme',
          businessId: 'biz_acme',
          name: 'Acme AI',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['ROLE_MEMBER'],
        },
        {
          kind: 'business',
          key: 'business:biz_archived',
          businessId: 'biz_archived',
          name: 'Archived Corp',
          status: 'STATUS_DISABLED',
          current: false,
          disabled: true,
          switchable: false,
          roles: ['ROLE_MEMBER'],
        },
        {
          kind: 'business',
          key: 'business:biz_lab01',
          businessId: 'biz_lab01',
          name: 'Research Lab',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['ROLE_MEMBER'],
        },
        {
          kind: 'business',
          key: 'business:biz_lab02',
          businessId: 'biz_lab02',
          name: 'Research Lab',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['ROLE_MEMBER'],
        },
      ],
    };
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: 'ok', profile: manyProfile });
    useSettingsStore.setState({ accountProfile: manyProfile });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));

    const viewAllBtn = await screen.findByText('View all workspaces');
    fireEvent.click(viewAllBtn.closest('button')!);

    const searchInput = await screen.findByPlaceholderText(t('actionMenu.searchWorkspaces'));
    expect(screen.getByText(t('actionMenu.disabledContactAdmin'))).toBeTruthy();
    const disabledBtn = screen.getByText('Archived Corp').closest('button') as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    expect(screen.getAllByText(t('actionMenu.businessWorkspace'))).toHaveLength(3);
    expect(screen.queryByText(/#ab0/)).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'biz_lab01' } });
    expect(await screen.findByText('No matching workspaces')).toBeTruthy();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(await screen.findByText('View all workspaces')).toBeTruthy();
  });

  it('blocks Escape dismissal on BusinessMembershipRevokedDialog, renders fallback copy without a profile, and confirms relogin', async () => {
    const onConfirm = jest.fn();
    useSettingsStore.getState().triggerMembershipRevoked();

    render(<BusinessMembershipRevokedDialog onConfirm={onConfirm} />);

    expect(await screen.findByText('Removed from Business Workspace')).toBeTruthy();
    expect(
      screen.getByText(
        'You have been removed from your business workspace. Sign in to another workspace, or contact your workspace administrator.',
      ),
    ).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useSettingsStore.getState().membershipRevokedOpen).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(useSettingsStore.getState().membershipRevokedOpen).toBe(false);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('renders workspace-specific copy when triggered while active in a business workspace or with a host-formatted message', async () => {
    const activeBusinessProfile: AccountProfileSnapshot = {
      ...BUSINESS_PROFILE,
      activeWorkspaceName: 'Acme AI',
      workspaces: BUSINESS_PROFILE.workspaces.map((ws) => ({
        ...ws,
        current: ws.key === 'business:biz_acme',
      })),
    };
    const expectedAcmeCopy =
      'You have been removed from Acme AI. Sign in to another workspace, or contact your workspace administrator.';

    useSettingsStore.setState({ accountProfile: activeBusinessProfile });
    useSettingsStore.getState().triggerMembershipRevoked();

    const { rerender } = render(<BusinessMembershipRevokedDialog onConfirm={jest.fn()} />);
    expect(await screen.findByText(expectedAcmeCopy)).toBeTruthy();

    act(() => {
      useSettingsStore.setState({
        accountProfile: activeBusinessProfile,
        membershipRevokedOpen: false,
      });
      useSettingsStore.getState().triggerMembershipRevoked(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
    });
    rerender(<BusinessMembershipRevokedDialog onConfirm={jest.fn()} />);
    expect(await screen.findByText(expectedAcmeCopy)).toBeTruthy();

    const hostFormattedMessage =
      'You have been removed from Beta Labs. Sign in to another workspace, or contact your workspace administrator.';
    act(() => {
      useSettingsStore.setState({
        accountProfile: null,
        membershipRevokedOpen: false,
      });
      useSettingsStore.getState().triggerMembershipRevoked(hostFormattedMessage);
    });
    rerender(<BusinessMembershipRevokedDialog onConfirm={jest.fn()} />);
    expect(await screen.findByText(hostFormattedMessage)).toBeTruthy();
  });

  it('falls back to generic business wording when triggered while Personal workspace is active', async () => {
    useSettingsStore.setState({ accountProfile: BUSINESS_PROFILE });
    useSettingsStore.getState().triggerMembershipRevoked();

    render(<BusinessMembershipRevokedDialog onConfirm={jest.fn()} />);

    const expectedFallback =
      'You have been removed from your business workspace. Sign in to another workspace, or contact your workspace administrator.';
    expect(await screen.findByText(expectedFallback)).toBeTruthy();
    expect(screen.queryByText(new RegExp(t('actionMenu.personalWorkspace')))).toBeNull();
  });
});
