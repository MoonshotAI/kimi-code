import { computed, ref, watch, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { AppPluginCapabilities } from '../../../core/api';
import {
  isCapabilityRepairNeeded,
  isKimiCuPermissionMissing,
  isMembershipCreditPlugin,
  isWebBridgeExtensionDisconnected,
  pluginUsesInstalledCapabilities,
  type PluginViewModel,
  type usePlugins,
} from './usePlugins';
import type { McpAuthorizationTarget, useMcpAuthorization } from '../mcp/useMcpAuthorization';
import { notifyMcpAuthOutcome, useMcpAuthFlow } from '../mcp/useMcpAuthFlow';
import { formatPluginVersion } from './pluginPresentation';
import { pluginOriginOf, pluginTargetId, trackExtensionManageOAuthFinished } from './pluginsTelemetry';
import type { PluginSourceView } from './usePluginDetails';

export function usePluginDetailsView(options: {
  row: Ref<PluginViewModel>;
  sourceView: Ref<PluginSourceView>;
  locale: Ref<string>;
  plugins: Pick<ReturnType<typeof usePlugins>, 'loadPluginCapabilities'> &
    Partial<Pick<ReturnType<typeof usePlugins>, 'approvePendingPermissions' | 'state' | 'busyKey'>>;
  authorization: ReturnType<typeof useMcpAuthorization>;
  onOpenWebbridgeGuide: () => void;
  onRequestCuPermissions: () => void;
}) {
  const { row, sourceView, locale, authorization } = options;
  const { t } = useKimiI18n();

  const originLabel = computed(() => {
    if (sourceView.value === 'installed' && row.value.installedPlugin?.origin === 'custom') {
      return t('settings.plugins.custom');
    }
    if (row.value.official) return t('settings.plugins.official');
    if (row.value.catalogEntry !== undefined) return t('settings.plugins.curated');
    if (row.value.installedPlugin?.origin === 'marketplace') {
      return t('settings.plugins.marketplaceGroup');
    }
    return t('settings.plugins.custom');
  });
  const officialBadge = computed(() => originLabel.value === t('settings.plugins.official'));
  const membershipPlugin = computed(() => isMembershipCreditPlugin(row.value));
  const installedVersion = computed(() => row.value.installedPlugin?.version);
  const catalogVersion = computed(
    () => row.value.catalogEntry?.version ?? row.value.capability?.version ?? row.value.customVersion,
  );
  const broken = computed(() => row.value.installedPlugin?.state === 'error');
  const repairNeeded = computed(() => isCapabilityRepairNeeded(row.value));
  const updateVersionLabel = computed(() => {
    if (
      !broken.value &&
      !repairNeeded.value &&
      row.value.updateAvailable &&
      installedVersion.value &&
      catalogVersion.value &&
      installedVersion.value !== catalogVersion.value
    ) {
      return t('plugins.updateToVersion', { version: formatPluginVersion(catalogVersion.value) });
    }
    return '';
  });
  const currentVersionLabel = computed(() => {
    const current = installedVersion.value ?? catalogVersion.value;
    return current ? formatPluginVersion(current) : '';
  });
  const hasTagline = computed(() => Boolean(row.value.shortDescription && row.value.shortDescription !== '-'));
  const localPath = computed(() => {
    const plugin = row.value.installedPlugin;
    if (plugin?.origin !== 'custom' || plugin.source !== 'local-path' || !plugin.originalSource) return '';
    return plugin.originalSource.replace(/^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\]+(?=[/\\]|$)/, '~');
  });
  const webBridgeDisconnected = computed(() => isWebBridgeExtensionDisconnected(row.value));
  const cuPermissionMissing = computed(() => isKimiCuPermissionMissing(row.value));
  const needsConfig = computed(() => webBridgeDisconnected.value || cuPermissionMissing.value);
  const showPendingConfig = computed(() => needsConfig.value || repairNeeded.value);

  function onConfigure(): void {
    if (webBridgeDisconnected.value) {
      options.onOpenWebbridgeGuide();
      return;
    }
    options.onRequestCuPermissions();
  }

  const capabilities = ref<AppPluginCapabilities>();
  const capabilitiesLoading = ref(false);
  const capabilitiesError = ref<string>();
  let capabilitiesGeneration = 0;
  const capabilitiesKey = computed(() =>
    [
      row.value.id,
      row.value.installedPlugin?.id ?? '',
      row.value.installedPlugin?.version ?? '',
      row.value.catalogEntry?.version ?? '',
      row.value.customVersion ?? '',
      sourceView.value,
      locale.value,
    ].join(':'),
  );

  async function loadCapabilities(): Promise<void> {
    const generation = ++capabilitiesGeneration;
    capabilitiesLoading.value = true;
    capabilitiesError.value = undefined;
    capabilities.value = undefined;
    try {
      const result = await options.plugins.loadPluginCapabilities(row.value, sourceView.value);
      if (generation === capabilitiesGeneration) capabilities.value = result;
    } catch (error) {
      if (generation !== capabilitiesGeneration) return;
      capabilitiesError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (generation === capabilitiesGeneration) capabilitiesLoading.value = false;
    }
  }

  watch(capabilitiesKey, loadCapabilities, { immediate: true });

  const pluginId = computed(() =>
    pluginUsesInstalledCapabilities(row.value, sourceView.value)
      ? row.value.installedPlugin!.id
      : undefined,
  );
  const authorizationRefreshError = ref<string>();
  const authorizationError = computed(() =>
    authorizationRefreshError.value ??
    (pluginId.value === undefined ? undefined : authorization.states[pluginId.value]?.discoveryError),
  );

  async function refreshAuthorizationStatuses(): Promise<void> {
    authorizationRefreshError.value = undefined;
    if (pluginId.value === undefined) return;
    try {
      await authorization.refresh(pluginId.value);
    } catch (error) {
      authorizationRefreshError.value = error instanceof Error ? error.message : String(error);
    }
  }

  watch([pluginId, () => row.value.installedPlugin?.version], () => {
    void refreshAuthorizationStatuses();
  }, { immediate: true });

  type HooksRuntimeState = 'market' | 'active' | 'disabled' | 'untrusted';
  const hooksRuntimeState = computed<HooksRuntimeState>(() => {
    const id = pluginId.value;
    const installed = row.value.installedPlugin;
    if (id === undefined || installed === undefined) return 'market';
    if (!installed.enabled) return 'disabled';
    const governance = installed.uiGovernance;
    const trustLevel =
      installed.trustLevel ??
      governance?.trustLevel ??
      installed.ui?.trustLevel ??
      capabilities.value?.trustLevel ??
      'sandbox';
    const localProcessTrusted =
      governance !== undefined ? governance.localProcessTrusted : installed.ui === undefined;
    if (trustLevel === 'local-process' && !localProcessTrusted && installed.managed !== true) {
      return 'untrusted';
    }
    return 'active';
  });

  const hooksStatus = computed(() => {
    switch (hooksRuntimeState.value) {
      case 'active':
        return { tone: 'success' as const, text: t('settings.plugins.hooksStatusActive') };
      case 'disabled':
        return { tone: 'muted' as const, text: t('settings.plugins.hooksStatusDisabled') };
      case 'untrusted':
        return { tone: 'danger' as const, text: t('settings.plugins.hooksStatusUntrusted') };
      case 'market':
        return undefined;
    }
  });

  const hooksHint = computed(() => {
    switch (hooksRuntimeState.value) {
      case 'market':
        return { kind: 'market' as const, text: t('settings.plugins.hooksMarketHint') };
      case 'active':
        return { kind: 'active' as const, text: t('settings.plugins.hooksActiveHint') };
      case 'disabled':
        return { kind: 'disabled' as const, text: t('settings.plugins.hooksDisabledHint') };
      case 'untrusted':
        return { kind: 'untrusted' as const, text: t('settings.plugins.hooksUntrustedHint') };
    }
  });

  const hooksApproveOpen = ref(false);
  const hooksGovernanceBusy = computed(() => {
    const id = pluginId.value;
    if (id === undefined) return false;
    const busyKey = options.plugins.busyKey?.(id, 'governance') ?? `${id}:governance`;
    return options.plugins.state?.busy?.[busyKey] === true;
  });

  function onHooksAuthorizeLocalProcess(): void {
    hooksApproveOpen.value = true;
  }

  async function onConfirmHooksLocalProcess(payload?: { trustLocalProcess: boolean }): Promise<void> {
    const id = pluginId.value;
    if (id === undefined || options.plugins.approvePendingPermissions === undefined) return;
    const updated = await options.plugins.approvePendingPermissions(id, {
      localProcessTrusted: payload?.trustLocalProcess === true,
    });
    if (updated !== undefined) hooksApproveOpen.value = false;
  }

  const authFlow = useMcpAuthFlow({
    authorization,
    onSettled: ({ target, outcome, error, errorKind }) => {
      trackExtensionManageOAuthFinished({
        objectType: 'plugin',
        entry: 'detail_button',
        targetId: pluginTargetId(row.value),
        origin: pluginOriginOf(row.value),
        outcome,
      });
      notifyMcpAuthOutcome(t, outcome, 'name' in target ? target.name : target.serverName, error, errorKind);
    },
  });

  return {
    originLabel,
    officialBadge,
    membershipPlugin,
    updateVersionLabel,
    currentVersionLabel,
    hasTagline,
    localPath,
    cuPermissionMissing,
    needsConfig,
    showPendingConfig,
    onConfigure,
    capabilities,
    capabilitiesLoading,
    capabilitiesError,
    loadCapabilities,
    pluginId,
    authorizationStates: authorization.states,
    authorizationError,
    refreshAuthorizationStatuses,
    onAuthorize: (target: McpAuthorizationTarget) => authFlow.start(target),
    onCancelAuthorization: (runtimeName: string) => void authFlow.cancel(runtimeName),
    onResetAuthorization: (target: McpAuthorizationTarget) => authFlow.resetWithToast(target),
    hooksStatus,
    hooksHint,
    hooksApproveOpen,
    hooksGovernanceBusy,
    onHooksAuthorizeLocalProcess,
    onConfirmHooksLocalProcess,
  };
}
