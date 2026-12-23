import { computed, nextTick, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { PromptEnvelope } from '../client';
import { registerArchivedSettingsOpener, registerModelPickerOpener } from '../contracts';
import { workspacesStore } from '../stores/workspaces';
import { useIsMobile } from './useIsMobile';
import { useOnboarding } from './useOnboarding';
import { useWorkspaceActions } from './useWorkspaceActions';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';
import { registerWorktreeSettingsOpener } from './useWorktreeManageDialogs';
import { openDialogCount } from '../../ui';
import { resolveUpgradeRegion } from '../../core/lib';
import type { AttachmentEntry } from '../../editor/features/attachment';
import { configStore } from '../stores/config';
import { hostsStore } from '../stores/hosts';
import { uiPreferencesStore } from '../stores/uiPreferences';
import {
  requestMarketplaceFocus,
  requestPluginDetailsFocus,
  requestPluginsInstalledListFocus,
} from './plugins/pluginDetailsFocus';
import { getStandaloneMainViewRoute } from '../client/sessionRoute';
import { useWorkspaceBoot } from './useWorkspaceBoot';
import { useActiveSession } from './useActiveSession';
import { deliverFirstPrompt } from '../lib/firstPromptDrafts';
import { promptStore } from '../stores/prompt';
import { usePromptPipeline } from './usePromptPipeline';
import { authStore } from '../stores/auth';
import { useModelProvider } from './useModelProvider';

export type PendingWorkspaceSubmit = {
  prompt: PromptEnvelope;
  restoreText?: string;
  editText?: string;
  restoreEntries?: AttachmentEntry[];
};

export type AppDialogsDeps = {
  restorePendingComposer: (pending: PendingWorkspaceSubmit, sessionId?: string) => void;
  beforePendingPromptSend?: (pending: PendingWorkspaceSubmit) => void;
  onWorkspaceAdded?: () => void;
  openQuickModelMenu?: (targetSid?: string) => void;
};

const showOnboarding = ref(false);
const showMobileSwitcher = ref(false);
const showMobileSettings = ref(false);
const showLogin = ref(false);
const showAddWorkspace = ref(false);
const showSettings = ref(false);
const authRequired = ref(false);

export type SettingsHighlightKey = 'running-send-mode';

const settingsInitialTab = ref<
  | 'account'
  | 'general'
  | 'providers'
  | 'archived'
  | 'agent'
  | 'hosts'
  | 'worktrees'
  | 'shortcuts'
  | 'lab'
  | undefined
>(undefined);
const mobileSettingsInitialTab = ref<'providers' | undefined>(undefined);
const settingsHighlightKey = ref<SettingsHighlightKey | undefined>(undefined);
const configSaving = ref(false);
const addWorkspaceError = ref<string | null>(null);
const pendingWorkspaceSubmit = ref<PendingWorkspaceSubmit | null>(null);

watch(showMobileSettings, (open) => {
  if (!open) mobileSettingsInitialTab.value = undefined;
});

let loginSuccessContinuation: (() => void) | null = null;

watch(showLogin, (open) => {
  if (!open) loginSuccessContinuation = null;
});

watch([showSettings, showMobileSettings], ([settingsOpen, mobileOpen]) => {
  if (!settingsOpen && !mobileOpen) {
    settingsHighlightKey.value = undefined;
    hostsStore().requestFocus(null);
  }
});

const anyOverlayOpen = computed<boolean>(
  () =>
    openDialogCount.value > 0 ||
    showLogin.value ||
    showAddWorkspace.value ||
    showSettings.value ||
    showOnboarding.value ||
    showMobileSwitcher.value ||
    showMobileSettings.value,
);

let deps: AppDialogsDeps | null = null;
let stateInitialized = false;
let dialogOpenSeq = 0;

export function openAgentSettings(mobile = false): void {
  const seq = ++dialogOpenSeq;
  if (mobile) {
    showSettings.value = false;
    mobileSettingsInitialTab.value = undefined;
    if (showMobileSettings.value) {
      showMobileSettings.value = false;
      void nextTick(() => {
        if (seq !== dialogOpenSeq) return;
        settingsHighlightKey.value = 'running-send-mode';
        showMobileSettings.value = true;
      });
    } else {
      settingsHighlightKey.value = 'running-send-mode';
      showMobileSettings.value = true;
    }
  } else {
    showMobileSettings.value = false;
    if (showSettings.value) {
      showSettings.value = false;
      void nextTick(() => {
        if (seq !== dialogOpenSeq) return;
        settingsInitialTab.value = 'agent';
        settingsHighlightKey.value = 'running-send-mode';
        showSettings.value = true;
      });
    } else {
      settingsInitialTab.value = 'agent';
      settingsHighlightKey.value = 'running-send-mode';
      showSettings.value = true;
    }
  }
}

function openWorktreeSettingsTab(): void {
  const seq = ++dialogOpenSeq;
  showMobileSettings.value = false;
  settingsHighlightKey.value = undefined;
  settingsInitialTab.value = 'worktrees';
  if (!showSettings.value) {
    showSettings.value = true;
    return;
  }
  showSettings.value = false;
  void nextTick(() => {
    if (seq !== dialogOpenSeq) return;
    settingsInitialTab.value = 'worktrees';
    showSettings.value = true;
  });
}

registerWorktreeSettingsOpener(openWorktreeSettingsTab);

export function openLoginDialog(options?: { onSuccess?: () => void }): void {
  loginSuccessContinuation = options?.onSuccess ?? null;
  showLogin.value = true;
}

export function openHostSettings(hostId?: string, options?: { addIfEmpty?: boolean }): void {
  const seq = ++dialogOpenSeq;
  showMobileSettings.value = false;
  settingsHighlightKey.value = undefined;
  hostsStore().requestFocus(hostId ?? null, options);
  settingsInitialTab.value = 'hosts';
  if (showSettings.value) {
    showSettings.value = false;
    void nextTick(() => {
      if (seq !== dialogOpenSeq) return;
      hostsStore().requestFocus(hostId ?? null, options);
      settingsInitialTab.value = 'hosts';
      showSettings.value = true;
    });
  } else {
    showSettings.value = true;
  }
}

function openExtensionsPage(): void {
  dialogOpenSeq += 1;
  showSettings.value = false;
  showMobileSettings.value = false;
  settingsHighlightKey.value = undefined;
  settingsInitialTab.value = undefined;
  getStandaloneMainViewRoute()?.open('extensions');
}

export function openPluginSettings(pluginId?: string): void {
  if (pluginId) requestPluginDetailsFocus(pluginId);
  else requestPluginsInstalledListFocus();
  openExtensionsPage();
}

export function openAllPluginsManager(): void {
  requestPluginsInstalledListFocus();
  openExtensionsPage();
}

export function openMarketplacePlugins(): void {
  requestMarketplaceFocus();
  openExtensionsPage();
}

export function useAppDialogs(dialogDeps?: AppDialogsDeps) {
  const { activeSessionId } = useActiveSession();
  const { load } = useWorkspaceBoot();
  const { startSessionAndSendPrompt } = usePromptPipeline();
  const { refreshAllProviders, getOAuthRegion } = useModelProvider();
  const { checkAuth } = authStore();
  const { onboarded, setOnboarded } = useOnboarding();
  const { dangerousBypassAuth } = storeToRefs(configStore());
  const { activeWorkspaceId } = useWorkspaceViews();
  const { activeWorkspaceTrust, ensureWorkspaceTrust } = useWorkspaceTrustState();
  const { addWorkspaceByPath } = useWorkspaceActions();
  const isMobile = useIsMobile();
  if (!stateInitialized) {
    stateInitialized = true;
    const preferences = uiPreferencesStore();
    let decided = false;
    const stop = watch(
      () => preferences.synced,
      (synced) => {
        if (!synced || decided) return;
        decided = true;
        showOnboarding.value = onboarded.value === false;
      },
      { immediate: true },
    );
    if (decided) stop();
  }
  if (dialogDeps !== undefined) deps = dialogDeps;

  const showServerAuth = computed(
    () => dangerousBypassAuth.value !== true && authRequired.value,
  );

  function completeOnboarding(): void {
    setOnboarded(true);
    showOnboarding.value = false;
  }

  function handleWizardAddProvider(): void {
    ++dialogOpenSeq;
    completeOnboarding();
    settingsHighlightKey.value = undefined;
    settingsInitialTab.value = 'providers';
    showSettings.value = true;
  }

  async function openModelPicker(targetSid?: string): Promise<void> {
    if (deps?.openQuickModelMenu !== undefined) {
      deps.openQuickModelMenu(targetSid);
      return;
    }
    await (targetSid === undefined ? refreshAllProviders() : refreshAllProviders(targetSid));
  }

  registerModelPickerOpener(openModelPicker);

  function openLogin(): void {
    showLogin.value = true;
  }

  function openAddWorkspace(): void {
    showAddWorkspace.value = true;
  }

  function openProviderSettings(): void {
    const seq = ++dialogOpenSeq;
    settingsHighlightKey.value = undefined;
    if (isMobile.value) {
      showSettings.value = false;
      mobileSettingsInitialTab.value = 'providers';
      showMobileSettings.value = true;
    } else {
      showMobileSettings.value = false;
      settingsInitialTab.value = 'providers';
      if (showSettings.value) {
        showSettings.value = false;
        void nextTick(() => {
          if (seq !== dialogOpenSeq) return;
          showSettings.value = true;
        });
      } else {
        showSettings.value = true;
      }
    }
  }

  function openArchivedSettings(): void {
    ++dialogOpenSeq;
    settingsHighlightKey.value = undefined;
    settingsInitialTab.value = 'archived';
    showSettings.value = true;
  }

  registerArchivedSettingsOpener(openArchivedSettings);

  function dropPendingWorkspaceSubmit(): void {
    const pending = pendingWorkspaceSubmit.value;
    pendingWorkspaceSubmit.value = null;
    if (pending) deps?.restorePendingComposer(pending);
  }

  async function completeWorkspaceCreation(): Promise<boolean> {
    deps?.onWorkspaceAdded?.();
    showAddWorkspace.value = false;
    const pending = pendingWorkspaceSubmit.value;
    pendingWorkspaceSubmit.value = null;
    const wsId = activeWorkspaceId.value;
    if (pending && wsId) {
      await ensureWorkspaceTrust(wsId, { background: false });
      if (activeSessionId.value || activeWorkspaceId.value !== wsId || activeWorkspaceTrust.value !== true) {
        deps?.restorePendingComposer(pending);
        return true;
      }
      if (pending.prompt.snapshot) {
        await deliverFirstPrompt(
          wsId,
          promptStore().draftEntryNonce,
          { text: pending.restoreText ?? pending.prompt.text, snapshot: pending.prompt.snapshot },
          () => deps?.beforePendingPromptSend?.(pending),
          first => startSessionAndSendPrompt(wsId, pending.prompt, first),
        );
        return true;
      }
      deps?.beforePendingPromptSend?.(pending);
      const started = await startSessionAndSendPrompt(wsId, pending.prompt);
      if (started.promptRejected || started.promptStopped === true || (started.sessionId === null && started.concurrent !== true)) {
        deps?.restorePendingComposer(pending, started.sessionId ?? undefined);
      }
    }
    return true;
  }

  async function addWorkspace(root: string): Promise<boolean> {
    addWorkspaceError.value = null;
    const added = await addWorkspaceByPath(root);
    if (!added) return workspacesStore().takeAddWorkspaceCancelled();
    return completeWorkspaceCreation();
  }

  function handleCloseAddWorkspace(): void {
    dropPendingWorkspaceSubmit();
    addWorkspaceError.value = null;
    showAddWorkspace.value = false;
  }

  async function handleLoginSuccess(): Promise<void> {
    const continuation = loginSuccessContinuation;
    loginSuccessContinuation = null;
    showLogin.value = false;
    await checkAuth();
    await load();
    void resolveUpgradeRegion(() => getOAuthRegion());
    continuation?.();
  }

  return {
    showOnboarding,
    showMobileSwitcher,
    showMobileSettings,
    showLogin,
    showAddWorkspace,
    showSettings,
    authRequired,
    showServerAuth,
    settingsInitialTab,
    mobileSettingsInitialTab,
    settingsHighlightKey,
    configSaving,
    addWorkspaceError,
    pendingWorkspaceSubmit,
    anyOverlayOpen,
    completeOnboarding,
    handleWizardAddProvider,
    openModelPicker,
    openLogin,
    openAddWorkspace,
    openProviderSettings,
    openArchivedSettings,
    openHostSettings,
    openPluginSettings,
    openAllPluginsManager,
    openAgentSettings: () => openAgentSettings(isMobile.value),
    dropPendingWorkspaceSubmit,
    completeWorkspaceCreation,
    addWorkspace,
    handleCloseAddWorkspace,
    handleLoginSuccess,
  };
}
