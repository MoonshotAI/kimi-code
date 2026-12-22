<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useUiPlugins } from '@moonshot-ai/app-client/plugins';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import { buildPluginHumanSummaryItems } from './pluginUiPermissions';

const { t } = useI18n();
const { pendingRuntimePermissionRequest } = useUiPlugins();

const hasSummaryList = computed(() => {
  const req = pendingRuntimePermissionRequest.value;
  if (!req) return false;
  const built = buildPluginHumanSummaryItems({
    permissions: req.permissions,
    ui: req.ui,
    t,
  });
  return built.length + (req.extraSummaryItems?.length ?? 0) > 0;
});

const dialogLeadText = computed(() => {
  const req = pendingRuntimePermissionRequest.value;
  if (!req) return '';
  const requester = req.requesterDisplayName ?? req.requesterPluginId ?? '';
  const name = req.pluginDisplayName;
  const versionSuffix = req.targetVersion ? ` (${req.targetVersion})` : '';
  if (req.kind === 'plugin-install') {
    return t(
      hasSummaryList.value
        ? 'settings.plugins.pluginRequestedInstallLead'
        : 'settings.plugins.pluginRequestedInstallMinimalLead',
      { requester, name, version: versionSuffix },
    );
  }
  if (req.kind === 'plugin-upgrade') {
    const fromVersion = req.previousVersion ?? '0.0.0';
    const toVersion = req.targetVersion ?? fromVersion;
    if (hasSummaryList.value) {
      return t('settings.plugins.pluginRequestedUpgradePermissionsLead', {
        requester,
        name,
        fromVersion,
        toVersion,
      });
    }
    if (req.previousVersion && req.targetVersion && req.previousVersion !== req.targetVersion) {
      return t('settings.plugins.pluginRequestedUpgradeMinimalLead', {
        requester,
        name,
        fromVersion,
        toVersion,
      });
    }
    return t('settings.plugins.pluginRequestedReinstallLead', {
      requester,
      name,
      version: versionSuffix,
    });
  }
  if (req.kind === 'plugin-activate') {
    return hasSummaryList.value
      ? t('settings.plugins.permissionConfirmMessage', { name })
      : '';
  }
  return t('settings.plugins.runtimePermissionDialogLead', { name });
});

const dialogConfirmLabel = computed(() => {
  const req = pendingRuntimePermissionRequest.value;
  if (!req) return t('settings.plugins.permissionApproveAction');
  if (req.kind === 'plugin-activate') {
    return t('settings.plugins.permissionGateApproveRun');
  }
  if (req.kind === 'plugin-install') {
    return hasSummaryList.value || req.requireLocalProcessConfirm || req.trustLevel === 'local-process'
      ? t('settings.plugins.permissionConfirmAction')
      : t('settings.plugins.install');
  }
  if (req.kind === 'plugin-upgrade') {
    if (hasSummaryList.value || req.requireLocalProcessConfirm) {
      return t('settings.plugins.permissionConfirmAction');
    }
    if (req.previousVersion && req.targetVersion && req.previousVersion !== req.targetVersion) {
      return t('settings.plugins.update');
    }
    return t('settings.plugins.reinstall');
  }
  return t('settings.plugins.permissionApproveAction');
});

function onConfirm(payload: { trustLocalProcess: boolean }): void {
  pendingRuntimePermissionRequest.value?.resolve(true, payload);
}

function onCancel(): void {
  pendingRuntimePermissionRequest.value?.resolve(false);
}
</script>

<template>
  <PluginPermissionDialog
    :open="pendingRuntimePermissionRequest !== null"
    :plugin-name="pendingRuntimePermissionRequest?.pluginDisplayName ?? ''"
    :icon-url="pendingRuntimePermissionRequest?.iconUrl"
    :permissions="pendingRuntimePermissionRequest?.permissions"
    :ui="pendingRuntimePermissionRequest?.ui"
    :extra-items="pendingRuntimePermissionRequest?.extraSummaryItems"
    :trust-level="pendingRuntimePermissionRequest?.trustLevel"
    :require-local-process-confirm="pendingRuntimePermissionRequest?.requireLocalProcessConfirm ?? false"
    :overwrite-warning="pendingRuntimePermissionRequest?.overwriteLocalChanges ?? false"
    :lead-text="dialogLeadText"
    :confirm-label="dialogConfirmLabel"
    @confirm="onConfirm"
    @cancel="onCancel"
  />
</template>
