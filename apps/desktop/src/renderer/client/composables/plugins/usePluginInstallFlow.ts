import { computed, onBeforeUnmount, reactive, ref, watch, type ComputedRef, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import {
  beginForegroundPluginInstallFlow,
  canReinstallBrokenPlugin,
  isCapabilityRepairNeeded,
  isMembershipCreditPlugin,
  type PluginInstallConflict,
  type PluginViewModel,
  type useCodeMembership,
  type usePlugins,
} from './usePlugins';
import type { useMcpAuthorization } from '../mcp/useMcpAuthorization';
import {
  hasDeclaredPluginUiPermissions,
  isPluginVersionAhead,
  openUpgrade,
} from '../../../core/lib';
import type {
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '../../../core/api';
import {
  pluginTargetId,
  trackPluginInstallFinished,
  trackPluginInstallGateClick,
  trackPluginInstallGateView,
  trackPluginUpdateFinished,
  type PluginInstallGateType,
} from './pluginsTelemetry';
import { showRetryToast, showSuccessToast } from './retryToast';
import { buildPluginOverwriteComparison, formatPluginVersion } from './pluginPresentation';

export type PluginPermissionDialogMode = 'install' | 'approve' | 'enable' | 'reinstall';

export interface PluginPermissionDialogState {
  open: boolean;
  mode: PluginPermissionDialogMode;
  permissions: AppPluginUiPermissions | undefined;
  ui: AppPluginUiManifest | undefined;
  trustLevel: AppPluginTrustLevel | undefined;
  overwriteWarning: boolean;
}

interface PluginInstallGrant {
  grantPermissions?: boolean;
  trustLocalProcess?: boolean;
}

export function usePluginInstallFlow(options: {
  row: Ref<PluginViewModel>;
  installDisabled: ComputedRef<boolean>;
  installBusy: ComputedRef<boolean>;
  running: ComputedRef<boolean>;
  plugins: Pick<
    ReturnType<typeof usePlugins>,
    'state' | 'installRow' | 'lastErrorFor' | 'lastConflictFor' | 'installedRows' | 'loadPluginCapabilities'
  >;
  authorizePlugin: ReturnType<typeof useMcpAuthorization>['authorizePlugin'];
  membership: ReturnType<typeof useCodeMembership>;
  onInstalled: (row: PluginViewModel) => void;
}) {
  const { row, installDisabled, installBusy, running, authorizePlugin, membership, onInstalled } = options;
  const { t } = useKimiI18n();
  const { state, installRow, lastErrorFor, lastConflictFor, installedRows, loadPluginCapabilities } = options.plugins;
  const { signedIn, hasCodeMembership, refreshMembership, openLogin } = membership;

  const creditConfirmOpen = ref(false);
  const creditProbePending = ref(false);
  const stopProcessesConfirmOpen = ref(false);
  const pendingOverwrite = ref<PluginInstallConflict | null>(null);
  const overwriteComparison = computed(() =>
    pendingOverwrite.value === null
      ? undefined
      : buildPluginOverwriteComparison(
          pendingOverwrite.value,
          {
            kind: 'marketplace',
            ...(row.value.iconUrl === undefined ? {} : { iconUrl: row.value.iconUrl }),
          },
          installedRows.value,
        ),
  );
  let resolveStopProcesses: ((confirmed: boolean) => void) | undefined;
  let disposed = false;
  let lastGrant: PluginInstallGrant = {};

  const permissionProbePending = ref(false);
  const permissionDialog = reactive<PluginPermissionDialogState>({
    open: false,
    mode: 'install',
    permissions: undefined,
    ui: undefined,
    trustLevel: undefined,
    overwriteWarning: false,
  });

  function openPermissionDialog(
    mode: PluginPermissionDialogMode,
    config: {
      permissions?: AppPluginUiPermissions;
      ui?: AppPluginUiManifest;
      trustLevel?: AppPluginTrustLevel;
      overwriteWarning?: boolean;
    } = {},
  ): void {
    permissionDialog.mode = mode;
    permissionDialog.permissions = config.permissions;
    permissionDialog.ui = config.ui;
    permissionDialog.trustLevel = config.trustLevel;
    permissionDialog.overwriteWarning = config.overwriteWarning === true;
    permissionDialog.open = true;
  }

  function closePermissionDialog(): void {
    permissionDialog.open = false;
    permissionDialog.overwriteWarning = false;
  }

  const hasLocalDivergence = computed(() => {
    const installed = row.value.installedPlugin;
    if (installed === undefined) return false;
    if (installed.locallyModified === true) return true;
    return isPluginVersionAhead(
      installed.version,
      row.value.catalogEntry?.version ?? row.value.customVersion,
    );
  });

  function defaultGrant(): PluginInstallGrant {
    return state.uiPluginsEnabled ? { grantPermissions: true, trustLocalProcess: false } : {};
  }

  async function installWithPermissionCheck(): Promise<void> {
    const entry = row.value.catalogEntry;
    const warnOverwrite = row.value.installedPlugin !== undefined && hasLocalDivergence.value;
    if (
      state.uiPluginsEnabled &&
      (row.value.customInstallSource !== undefined ||
        (entry !== undefined && entry.capabilityId === undefined && !row.value.capabilityRequired))
    ) {
      permissionProbePending.value = true;
      try {
        const preview = await loadPluginCapabilities(row.value, 'marketplace');
        const previewTrust = preview.trustLevel ?? preview.ui?.trustLevel;
        const previewWarn =
          warnOverwrite ||
          (row.value.installedPlugin !== undefined &&
            isPluginVersionAhead(row.value.installedPlugin.version, preview.target?.version));
        if (
          hasDeclaredPluginUiPermissions(preview.ui?.permissions) ||
          previewTrust === 'local-process' ||
          previewWarn
        ) {
          openPermissionDialog('install', {
            permissions: preview.ui?.permissions,
            ui: preview.ui,
            trustLevel: previewTrust,
            overwriteWarning: previewWarn,
          });
          return;
        }
      } catch {
        if (warnOverwrite) {
          openPermissionDialog('install', { overwriteWarning: true });
          return;
        }
        await install(false, { grantPermissions: false, trustLocalProcess: false });
        return;
      } finally {
        permissionProbePending.value = false;
      }
    } else if (warnOverwrite) {
      openPermissionDialog('install', { overwriteWarning: true });
      return;
    }
    await install(false, defaultGrant());
  }

  async function confirmPermissionInstall(payload?: { trustLocalProcess: boolean }): Promise<void> {
    const trustLocal = payload?.trustLocalProcess === true;
    const trustLevel = permissionDialog.trustLevel;
    closePermissionDialog();
    await install(false, {
      ...defaultGrant(),
      ...(trustLevel === 'local-process' ? { trustLocalProcess: trustLocal } : {}),
    });
  }

  const creditDialogCopy = computed(() => {
    if (!signedIn.value) {
      return {
        message: t('settings.plugins.creditLoginMessage'),
        action: t('settings.plugins.creditLoginAction'),
      };
    }
    if (!hasCodeMembership.value) {
      return {
        message: t('settings.plugins.creditUpgradeMessage'),
        action: t('settings.plugins.creditUpgradeAction'),
      };
    }
    return {
      message: t('settings.plugins.creditInstallConfirmMessage'),
      action: t('settings.plugins.install'),
    };
  });

  const creditGateType = computed<PluginInstallGateType>(() => {
    if (!signedIn.value) return 'login_required';
    if (!hasCodeMembership.value) return 'upgrade_required';
    return 'quota_ok';
  });

  const stopProcessesConfirmCopy = computed(() => {
    const webbridge = row.value.updateAvailable && row.value.capability?.id === 'kimi-webbridge';
    return {
      title: t(webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmTitle'
        : 'settings.plugins.stopProcessesConfirmTitle'),
      message: t(webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmMessage'
        : 'settings.plugins.stopProcessesConfirmMessage', { name: row.value.displayName }),
      action: t(webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmAction'
        : 'settings.plugins.stopProcessesConfirmAction'),
    };
  });

  function confirmStopProcesses(): Promise<boolean> {
    stopProcessesConfirmOpen.value = true;
    return new Promise((resolve) => { resolveStopProcesses = resolve; });
  }

  function finishStopProcessesConfirmation(confirmed: boolean): void {
    stopProcessesConfirmOpen.value = false;
    resolveStopProcesses?.(confirmed);
    resolveStopProcesses = undefined;
  }

  let releaseForegroundFlow: (() => void) | null = null;

  function setForegroundFlowActive(active: boolean): void {
    if (active) {
      if (releaseForegroundFlow === null && typeof beginForegroundPluginInstallFlow === 'function') {
        releaseForegroundFlow = beginForegroundPluginInstallFlow();
      }
      return;
    }
    releaseForegroundFlow?.();
    releaseForegroundFlow = null;
  }

  watch(
    () =>
      creditConfirmOpen.value ||
      creditProbePending.value ||
      stopProcessesConfirmOpen.value ||
      permissionProbePending.value ||
      permissionDialog.open ||
      pendingOverwrite.value !== null,
    (active) => {
      setForegroundFlowActive(active);
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    disposed = true;
    setForegroundFlowActive(false);
    finishStopProcessesConfirmation(false);
  });

  function openCreditGate(): void {
    creditConfirmOpen.value = true;
    trackPluginInstallGateView(pluginTargetId(row.value), creditGateType.value);
  }

  function cancelCreditGate(): void {
    if (!creditConfirmOpen.value) return;
    creditConfirmOpen.value = false;
    trackPluginInstallGateClick(pluginTargetId(row.value), creditGateType.value, 'cancel');
  }

  async function requestInstall(): Promise<void> {
    if (
      installDisabled.value ||
      installBusy.value ||
      running.value ||
      creditProbePending.value ||
      permissionProbePending.value
    ) {
      return;
    }
    const firstInstall = row.value.installedPlugin === undefined && !row.value.updateAvailable;
    if (firstInstall && isMembershipCreditPlugin(row.value)) {
      creditProbePending.value = true;
      try {
        await refreshMembership();
      } finally {
        creditProbePending.value = false;
      }
      openCreditGate();
      return;
    }
    await installWithPermissionCheck();
  }

  async function confirmCreditAction(): Promise<void> {
    creditConfirmOpen.value = false;
    const targetId = pluginTargetId(row.value);
    if (!signedIn.value) {
      trackPluginInstallGateClick(targetId, 'login_required', 'login');
      const rowId = row.value.id;
      openLogin({
        onSuccess: () => {
          void continueInstallAfterLogin(rowId);
        },
      });
      return;
    }
    if (!hasCodeMembership.value) {
      trackPluginInstallGateClick(targetId, 'upgrade_required', 'upgrade');
      openUpgrade('pricing');
      return;
    }
    if (installBusy.value) return;
    trackPluginInstallGateClick(targetId, 'quota_ok', 'install');
    await installWithPermissionCheck();
  }

  async function continueInstallAfterLogin(rowId: string): Promise<void> {
    await refreshMembership();
    if (disposed || row.value.id !== rowId || row.value.installedPlugin !== undefined || installDisabled.value) return;
    if (hasCodeMembership.value) {
      await installWithPermissionCheck();
      return;
    }
    openCreditGate();
  }

  async function install(overwrite = false, grant: PluginInstallGrant = lastGrant): Promise<void> {
    lastGrant = grant;
    const firstInstall = row.value.installedPlugin === undefined;
    const reinstalling = canReinstallBrokenPlugin(row.value);
    const repairing = !reinstalling && isCapabilityRepairNeeded(row.value);
    const isCu = row.value.capability?.id === 'kimi-cu' || row.value.catalogEntry?.capabilityId === 'kimi-cu';
    const result = await installRow(row.value, {
      confirmStopProcesses,
      ...(overwrite ? { overwrite: true } : {}),
      ...(grant.grantPermissions === undefined ? {} : { grantPermissions: grant.grantPermissions }),
      ...(grant.trustLocalProcess === undefined ? {} : { trustLocalProcess: grant.trustLocalProcess }),
    });
    const errorKey = row.value.catalogEntry?.capabilityId ?? row.value.catalogEntry?.id ?? row.value.installId;
    if (result === 'conflict') {
      pendingOverwrite.value = lastConflictFor(errorKey) ?? null;
      return;
    }
    pendingOverwrite.value = null;
    const clearInlineError = (): void => {
      if (row.value.catalogEntry !== undefined) state.rowErrors[row.value.catalogEntry.id] = undefined;
      state.rowErrors[row.value.installId] = undefined;
    };
    if (firstInstall && row.value.catalogEntry !== undefined && result !== 'cancelled') {
      trackPluginInstallFinished(row.value, result === 'installed' ? 'ok' : 'error', lastErrorFor(errorKey));
    }
    if (firstInstall && result === 'installed') {
      onInstalled(row.value);
      showSuccessToast(t('plugins.installSucceeded', { name: row.value.displayName }));
    }
    if (firstInstall && result === 'failed') {
      clearInlineError();
      showRetryToast(
        t(isCu ? 'plugins.cuInstallFailed' : 'plugins.installFailed'),
        t('plugins.retry'),
        () => install(false, grant),
      );
      return;
    }
    if (!firstInstall && result !== 'installed') {
      if (result === 'failed') trackPluginUpdateFinished(row.value, 'error', lastErrorFor(errorKey));
      clearInlineError();
      const failureTitle = reinstalling || repairing
        ? t(isCu ? 'plugins.cuInstallFailed' : 'plugins.installFailed')
        : t('plugins.updateFailed');
      showRetryToast(failureTitle, t('plugins.retry'), () => install(false, grant));
      return;
    }
    if (!firstInstall) {
      trackPluginUpdateFinished(row.value, 'ok');
      if (reinstalling) {
        showSuccessToast(t('plugins.reinstallSucceeded', { name: row.value.displayName }));
        return;
      }
      if (repairing) {
        showSuccessToast(t('plugins.repairSucceeded', { name: row.value.displayName }));
        return;
      }
      const version = row.value.installedPlugin?.version ?? row.value.catalogEntry?.version;
      showSuccessToast(version === undefined
        ? t('plugins.installSucceeded', { name: row.value.displayName })
        : t('plugins.updatedTo', { name: row.value.displayName, version: formatPluginVersion(version) }));
      return;
    }
    if (result !== 'installed') return;
    if (row.value.customInstallSource !== undefined) {
      if (state.installed.some((plugin) => plugin.id === row.value.id)) await authorizePlugin(row.value.id);
      return;
    }
    const entry = row.value.catalogEntry;
    if (entry === undefined || entry.capabilityId !== undefined) return;
    if (state.rowErrors[entry.id] !== undefined) return;
    const installed = state.installed.find((plugin) => plugin.catalogId === entry.id) ??
      state.installed.find((plugin) => plugin.id === entry.id);
    if (installed === undefined) return;
    await authorizePlugin(installed.id);
  }

  async function confirmOverwrite(): Promise<void> {
    if (pendingOverwrite.value === null || installBusy.value || running.value) return;
    await install(true, lastGrant);
  }

  function cancelOverwrite(): void {
    pendingOverwrite.value = null;
  }

  return {
    creditConfirmOpen,
    creditProbePending,
    creditDialogCopy,
    cancelCreditGate,
    confirmCreditAction,
    requestInstall,
    stopProcessesConfirmOpen,
    stopProcessesConfirmCopy,
    finishStopProcessesConfirmation,
    permissionProbePending,
    permissionDialog,
    openPermissionDialog,
    closePermissionDialog,
    confirmPermissionInstall,
    overwriteDialogOpen: computed(() => pendingOverwrite.value !== null),
    overwriteComparison,
    confirmOverwrite,
    cancelOverwrite,
  };
}
