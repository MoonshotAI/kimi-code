import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import {
  canReinstallBrokenPlugin,
  isCapabilityRepairNeeded,
  isMembershipCreditPlugin,
  type PluginViewModel,
  type useCodeMembership,
  type usePlugins,
} from './usePlugins';
import type { useMcpAuthorization } from '../mcp/useMcpAuthorization';
import { openUpgrade } from '@moonshot-ai/app-core/lib';
import {
  pluginTargetId,
  trackPluginInstallFinished,
  trackPluginInstallGateClick,
  trackPluginInstallGateView,
  trackPluginUpdateFinished,
  type PluginInstallGateType,
} from './pluginsTelemetry';
import { showRetryToast, showSuccessToast } from './retryToast';
import { formatPluginVersion } from './pluginPresentation';

export function usePluginInstallFlow(options: {
  row: Ref<PluginViewModel>;
  installDisabled: ComputedRef<boolean>;
  installBusy: ComputedRef<boolean>;
  running: ComputedRef<boolean>;
  plugins: Pick<ReturnType<typeof usePlugins>, 'state' | 'installRow' | 'lastErrorFor'>;
  authorizePlugin: ReturnType<typeof useMcpAuthorization>['authorizePlugin'];
  membership: ReturnType<typeof useCodeMembership>;
  onInstalled: (row: PluginViewModel) => void;
}) {
  const { row, installDisabled, installBusy, running, authorizePlugin, membership, onInstalled } = options;
  const { t } = useKimiI18n();
  const { state, installRow, lastErrorFor } = options.plugins;
  const { signedIn, hasCodeMembership, refreshMembership, openLogin } = membership;

  const creditConfirmOpen = ref(false);
  const creditProbePending = ref(false);
  const stopProcessesConfirmOpen = ref(false);
  let resolveStopProcesses: ((confirmed: boolean) => void) | undefined;
  let disposed = false;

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

  onBeforeUnmount(() => {
    disposed = true;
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
    if (installDisabled.value || installBusy.value || running.value || creditProbePending.value) return;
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
    await install();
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
    await install();
  }

  async function continueInstallAfterLogin(rowId: string): Promise<void> {
    await refreshMembership();
    if (disposed || row.value.id !== rowId || row.value.installedPlugin !== undefined || installDisabled.value) return;
    if (hasCodeMembership.value) {
      await install();
      return;
    }
    openCreditGate();
  }

  async function install(): Promise<void> {
    const firstInstall = row.value.installedPlugin === undefined;
    const reinstalling = canReinstallBrokenPlugin(row.value);
    const repairing = !reinstalling && isCapabilityRepairNeeded(row.value);
    const isCu = row.value.capability?.id === 'kimi-cu' || row.value.catalogEntry?.capabilityId === 'kimi-cu';
    const result = await installRow(row.value, { confirmStopProcesses });
    const errorKey = row.value.catalogEntry?.capabilityId ?? row.value.catalogEntry?.id ?? row.value.installId;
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
        install,
      );
      return;
    }
    if (!firstInstall && result !== 'installed') {
      if (result === 'failed') trackPluginUpdateFinished(row.value, 'error', lastErrorFor(errorKey));
      clearInlineError();
      const failureTitle = reinstalling || repairing
        ? t(isCu ? 'plugins.cuInstallFailed' : 'plugins.installFailed')
        : t('plugins.updateFailed');
      showRetryToast(failureTitle, t('plugins.retry'), install);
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
    const entry = row.value.catalogEntry;
    if (entry === undefined || entry.capabilityId !== undefined) return;
    if (state.rowErrors[entry.id] !== undefined) return;
    const installed = state.installed.find((plugin) => plugin.catalogId === entry.id) ??
      state.installed.find((plugin) => plugin.id === entry.id);
    if (installed === undefined) return;
    await authorizePlugin(installed.id);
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
  };
}
