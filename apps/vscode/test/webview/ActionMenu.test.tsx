import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  formatBusinessMembershipRevokedMessage,
} from "shared/errors";
import type { AccountProfileResponse, AccountProfileSnapshot, SwitchWorkspaceResponse } from "shared/types";

const bridgeMock = vi.hoisted(() => ({
  openSettings: vi.fn(async () => ({ ok: true })),
  reloadWebview: vi.fn(async () => ({ ok: true })),
  showLogs: vi.fn(async () => ({ ok: true })),
  login: vi.fn(async () => ({ success: true })),
  logout: vi.fn(async () => ({ success: true })),
  getAccountProfile: vi.fn<() => Promise<AccountProfileResponse>>(),
  switchWorkspace: vi.fn<() => Promise<SwitchWorkspaceResponse>>(),
  saveConfig: vi.fn(async () => ({ ok: true })),
}));

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/services", () => ({
  bridge: bridgeMock,
  Events: {
    ExtensionConfigChanged: "extensionConfigChanged",
    ModelCatalogChanged: "modelCatalogChanged",
    BusinessMembershipRevoked: "businessMembershipRevoked",
  },
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: toastMock,
}));

import { ActionMenu } from "@/components/ActionMenu";
import { BusinessMembershipRevokedDialog } from "@/components/BusinessMembershipRevokedDialog";
import { DEFAULT_EXTENSION_CONFIG, useSettingsStore } from "@/stores/settings.store";

const PERSONAL_PROFILE: AccountProfileSnapshot = {
  nickname: "Alex Chen",
  userLevelName: "Go",
  hasBusinessWorkspace: false,
  activeWorkspaceName: "Personal workspace",
  workspaces: [
    {
      kind: "personal",
      key: "personal",
      name: "Alex Chen",
      current: true,
      disabled: false,
      switchable: true,
      roles: ["ROLE_OWNER"],
    },
  ],
};

const BUSINESS_PROFILE: AccountProfileSnapshot = {
  nickname: "Alex Chen",
  userLevelName: "Go",
  hasBusinessWorkspace: true,
  activeWorkspaceName: "Personal workspace",
  workspaces: [
    {
      kind: "personal",
      key: "personal",
      name: "Alex Chen",
      current: true,
      disabled: false,
      switchable: true,
      roles: ["ROLE_OWNER"],
    },
    {
      kind: "business",
      key: "business:biz_acme",
      businessId: "biz_acme",
      name: "Acme AI",
      status: "STATUS_ACTIVE",
      current: false,
      disabled: false,
      switchable: true,
      roles: ["ROLE_MEMBER"],
    },
  ],
};

describe("ActionMenu and BusinessMembershipRevokedDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      isLoggedIn: true,
      extensionConfig: { ...DEFAULT_EXTENSION_CONFIG, version: "0.10.0" },
      accountProfile: null,
      accountProfileLoading: false,
      accountProfileError: null,
      recentWorkspaceKeys: [],
      switchingWorkspaceKey: null,
      membershipRevokedOpen: false,
      membershipRevokedMessage: formatBusinessMembershipRevokedMessage(),
    });
  });

  it("keeps baseline menu without Workspace section for pure personal accounts", async () => {
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: "ok", profile: PERSONAL_PROFILE });
    useSettingsStore.setState({ accountProfile: PERSONAL_PROFILE });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));

    await waitFor(() => expect(screen.getByText("Working Directory")).toBeTruthy());
    expect(screen.queryByText("Workspace")).toBeNull();
    expect(screen.queryByTestId("account-identity-row")).toBeNull();
    expect(screen.getByText("Sign out")).toBeTruthy();
  });

  it("keeps the settings menu open for signed-out users and signs in from it", async () => {
    useSettingsStore.setState({ isLoggedIn: false });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));

    expect(await screen.findByText("Working Directory")).toBeTruthy();
    expect(screen.getByText("MCP Servers")).toBeTruthy();
    expect(screen.getByText("General Config")).toBeTruthy();
    expect(screen.getByText("Show Logs")).toBeTruthy();
    expect(screen.getByText("Reset Kimi")).toBeTruthy();
    expect(screen.queryByText("Workspace")).toBeNull();
    expect(bridgeMock.getAccountProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Sign in"));

    await waitFor(() => expect(bridgeMock.login).toHaveBeenCalledTimes(1));
  });

  it("closes the settings menu when the membership revoked dialog opens", async () => {
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: "ok", profile: PERSONAL_PROFILE });
    useSettingsStore.setState({ accountProfile: PERSONAL_PROFILE });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));
    expect(await screen.findByText("Working Directory")).toBeTruthy();

    act(() => {
      useSettingsStore.setState({ membershipRevokedOpen: true });
    });

    await waitFor(() => expect(screen.queryByText("Working Directory")).toBeNull());
  });

  it("renders Workspace section and Account plan row for business accounts and switches silently", async () => {
    const switchedProfile: AccountProfileSnapshot = {
      ...BUSINESS_PROFILE,
      userLevelName: "Premium",
      activeWorkspaceName: "Acme AI",
      workspaces: BUSINESS_PROFILE.workspaces.map((ws) => ({
        ...ws,
        current: ws.key === "business:biz_acme",
      })),
    };
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: "ok", profile: BUSINESS_PROFILE });
    bridgeMock.switchWorkspace.mockResolvedValue({
      kind: "ok",
      target: { kind: "business", businessId: "biz_acme" },
      profile: switchedProfile,
    });
    useSettingsStore.setState({ accountProfile: BUSINESS_PROFILE });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));

    await waitFor(() => expect(screen.getByText("Workspace")).toBeTruthy());
    expect(screen.getByText("Personal workspace")).toBeTruthy();
    expect(screen.getByText("Business workspace")).toBeTruthy();
    expect(screen.getByTestId("account-identity-row").textContent).toContain("Go");

    const acmeBtn = screen.getByText("Acme AI").closest("button");
    if (!acmeBtn) throw new Error("Missing Acme AI workspace button");
    await act(async () => {
      fireEvent.click(acmeBtn);
    });

    expect(bridgeMock.switchWorkspace).toHaveBeenCalledWith(
      {
        kind: "business",
        businessId: "biz_acme",
      },
      "personal",
    );
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().accountProfile?.userLevelName).toBe("Premium");
  });

  it("supports View all workspaces search subview, Escape back-navigation, and disabled workspace rows", async () => {
    const manyProfile: AccountProfileSnapshot = {
      nickname: "Alex Chen",
      userLevelName: "Premium",
      hasBusinessWorkspace: true,
      activeWorkspaceName: "Acme AI",
      workspaces: [
        {
          kind: "personal",
          key: "personal",
          name: "Alex Chen",
          current: false,
          disabled: false,
          switchable: true,
          roles: ["ROLE_OWNER"],
        },
        {
          kind: "business",
          key: "business:biz_acme",
          businessId: "biz_acme",
          name: "Acme AI",
          current: true,
          disabled: false,
          switchable: true,
          roles: ["ROLE_MEMBER"],
        },
        {
          kind: "business",
          key: "business:biz_archived",
          businessId: "biz_archived",
          name: "Archived Corp",
          status: "STATUS_DISABLED",
          current: false,
          disabled: true,
          switchable: false,
          roles: ["ROLE_MEMBER"],
        },
        {
          kind: "business",
          key: "business:biz_lab01",
          businessId: "biz_lab01",
          name: "Research Lab",
          current: false,
          disabled: false,
          switchable: true,
          roles: ["ROLE_MEMBER"],
        },
        {
          kind: "business",
          key: "business:biz_lab02",
          businessId: "biz_lab02",
          name: "Research Lab",
          current: false,
          disabled: false,
          switchable: true,
          roles: ["ROLE_MEMBER"],
        },
      ],
    };
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: "ok", profile: manyProfile });
    useSettingsStore.setState({ accountProfile: manyProfile });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));

    const viewAllBtn = await screen.findByText("View all workspaces");
    fireEvent.click(viewAllBtn.closest("button")!);

    const searchInput = await screen.findByPlaceholderText("Search workspaces…");
    expect(screen.getByText("Disabled · Contact admin")).toBeTruthy();
    const disabledBtn = screen.getByText("Archived Corp").closest("button") as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    expect(screen.getAllByText("Business workspace")).toHaveLength(3);
    expect(screen.queryByText(/#ab0/)).toBeNull();

    fireEvent.change(searchInput, { target: { value: "biz_lab01" } });
    expect(await screen.findByText("No matching workspaces")).toBeTruthy();

    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(await screen.findByText("View all workspaces")).toBeTruthy();
  });

  it("renders Not set for unnamed business workspaces and matches the fallback in workspace search", async () => {
    const personal = BUSINESS_PROFILE.workspaces[0]!;
    const acme = BUSINESS_PROFILE.workspaces[1]!;
    const profile: AccountProfileSnapshot = {
      ...BUSINESS_PROFILE,
      workspaces: [
        personal,
        { ...acme, name: "" },
        { ...acme, key: "business:biz_blank", businessId: "biz_blank", name: "   " },
        { ...acme, key: "business:biz_extra", businessId: "biz_extra", name: "Extra Org" },
      ],
    };
    bridgeMock.getAccountProfile.mockResolvedValue({ kind: "ok", profile });
    useSettingsStore.setState({ accountProfile: profile });

    render(<ActionMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Settings and account" }));

    await waitFor(() => expect(screen.getByText("Not set")).toBeTruthy());
    expect(screen.queryByText("Acme AI")).toBeNull();

    fireEvent.click((await screen.findByText("View all workspaces")).closest("button")!);
    const searchInput = await screen.findByPlaceholderText("Search workspaces…");
    fireEvent.change(searchInput, { target: { value: "not set" } });

    const matches = await screen.findAllByText("Not set");
    expect(matches).toHaveLength(2);
    expect(screen.queryByText("Extra Org")).toBeNull();
    expect(matches[0]!.closest("button")?.title).toContain("Not set · Business workspace");
  });

  it("blocks Escape dismissal on BusinessMembershipRevokedDialog, renders fallback copy without a profile, and confirms relogin", async () => {
    const onConfirm = vi.fn();
    useSettingsStore.getState().triggerMembershipRevoked();

    render(<BusinessMembershipRevokedDialog onConfirm={onConfirm} />);

    expect(await screen.findByText("Removed from Business Workspace")).toBeTruthy();
    expect(
      screen.getByText(
        "You have been removed from your business workspace. Sign in to another workspace, or contact your workspace administrator.",
      ),
    ).toBeTruthy();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(useSettingsStore.getState().membershipRevokedOpen).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(useSettingsStore.getState().membershipRevokedOpen).toBe(false);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("renders workspace-specific copy when triggered while active in a business workspace or with a host-formatted message", async () => {
    const activeBusinessProfile: AccountProfileSnapshot = {
      ...BUSINESS_PROFILE,
      activeWorkspaceName: "Acme AI",
      workspaces: BUSINESS_PROFILE.workspaces.map((ws) => ({
        ...ws,
        current: ws.key === "business:biz_acme",
      })),
    };
    const expectedAcmeCopy =
      "You have been removed from Acme AI. Sign in to another workspace, or contact your workspace administrator.";

    useSettingsStore.setState({ accountProfile: activeBusinessProfile });
    useSettingsStore.getState().triggerMembershipRevoked();

    const { rerender } = render(<BusinessMembershipRevokedDialog onConfirm={vi.fn()} />);
    expect(await screen.findByText(expectedAcmeCopy)).toBeTruthy();

    act(() => {
      useSettingsStore.setState({
        accountProfile: activeBusinessProfile,
        membershipRevokedOpen: false,
      });
      useSettingsStore.getState().triggerMembershipRevoked(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
    });
    rerender(<BusinessMembershipRevokedDialog onConfirm={vi.fn()} />);
    expect(await screen.findByText(expectedAcmeCopy)).toBeTruthy();

    const hostFormattedMessage =
      "You have been removed from Beta Labs. Sign in to another workspace, or contact your workspace administrator.";
    act(() => {
      useSettingsStore.setState({
        accountProfile: null,
        membershipRevokedOpen: false,
      });
      useSettingsStore.getState().triggerMembershipRevoked(hostFormattedMessage);
    });
    rerender(<BusinessMembershipRevokedDialog onConfirm={vi.fn()} />);
    expect(await screen.findByText(hostFormattedMessage)).toBeTruthy();
  });

  it("falls back to generic business wording when triggered while Personal workspace is active", async () => {
    useSettingsStore.setState({ accountProfile: BUSINESS_PROFILE });
    useSettingsStore.getState().triggerMembershipRevoked();

    render(<BusinessMembershipRevokedDialog onConfirm={vi.fn()} />);

    const expectedFallback =
      "You have been removed from your business workspace. Sign in to another workspace, or contact your workspace administrator.";
    expect(await screen.findByText(expectedFallback)).toBeTruthy();
    expect(screen.queryByText(/Personal workspace/)).toBeNull();
  });
});
