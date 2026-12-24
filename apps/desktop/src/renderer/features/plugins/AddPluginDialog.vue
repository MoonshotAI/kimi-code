<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, IconButton, Input } from '../../ui';
import {
  canPickLocalPluginDirectory,
  CUSTOM_INSTALL_ROW_ID,
  pickLocalPluginDirectory,
  usePlugins,
  buildPluginOverwriteComparison,
  classifyPluginFailure,
  classifyPluginSourceType,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  type PluginInstallConflict,
  type PluginSourceType,
} from '../../client/composables';
import type {
  AppPluginSummary,
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '../../core/api';
import {
  canDropWorkspaceFolders,
  isPluginVersionAhead,
  partitionDroppedItems,
} from '../../core/lib';
import PluginOverwriteDialog from './PluginOverwriteDialog.vue';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import { describeCustomPluginInstallError } from './pluginErrorMessage';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [name: string];
}>();

const { t, locale } = useI18n();
const {
  state,
  installedRows,
  installSource,
  previewSource,
  remove,
  busyKey,
  lastErrorFor,
  lastInstalledFor,
} = usePlugins({ locale });

interface InstallGrant {
  grantPermissions?: boolean;
  trustLocalProcess?: boolean;
}

interface PendingPermissionConfirm {
  source: string;
  pluginDisplayName: string;
  iconUrl?: string;
  installed?: AppPluginSummary;
  wasPreviouslyInstalled: boolean;
  preInstallOnly: boolean;
  overwriteWarning: boolean;
  permissions: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  trustLevel?: AppPluginTrustLevel;
}

const source = ref('');
const dragOver = ref(false);
let dragDepth = 0;
const dropError = ref<'file' | 'multiple' | undefined>(undefined);
const pendingOverwrite = ref<{ source: string; conflict: PluginInstallConflict; grant: InstallGrant } | null>(null);
const pendingConfirm = ref<PendingPermissionConfirm | null>(null);
const previewPending = ref(false);
const canBrowseFolder = canPickLocalPluginDirectory();
let settled = false;
let preExistingIds: ReadonlySet<string> = new Set();
let lastSourceType: PluginSourceType = 'local_path';
const canDrop = canDropWorkspaceFolders();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const overwriteComparison = computed(() =>
  pendingOverwrite.value === null
    ? undefined
    : buildPluginOverwriteComparison(
        pendingOverwrite.value.conflict,
        { kind: 'custom', source: pendingOverwrite.value.source },
        installedRows.value,
      ),
);
const failure = computed(() => {
  if (dropError.value !== undefined) {
    return t(
      dropError.value === 'multiple'
        ? 'settings.plugins.customInstallDropMultipleError'
        : 'settings.plugins.customInstallDropFileError',
    );
  }
  return describeCustomPluginInstallError(state.rowErrors[CUSTOM_INSTALL_ROW_ID], source.value, t);
});

watch(
  () => props.open,
  (open) => {
    if (open) {
      settled = false;
      return;
    }
    if (!settled) {
      trackExtensionManageCustomAddFinished({
        objectType: 'plugin',
        sourceType: source.value.trim() === '' ? lastSourceType : classifyPluginSourceType(source.value),
        outcome: 'cancelled',
      });
    }
    source.value = '';
    dragDepth = 0;
    dragOver.value = false;
    dropError.value = undefined;
    pendingOverwrite.value = null;
    pendingConfirm.value = null;
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  },
);

watch(source, () => {
  dropError.value = undefined;
  if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] !== undefined) {
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  }
});

function finishInstalled(displayName: string): void {
  settled = true;
  trackExtensionManageCustomAddFinished({ objectType: 'plugin', sourceType: lastSourceType, outcome: 'ok' });
  source.value = '';
  emit('installed', displayName);
}

function needsPermissionConfirm(installed: AppPluginSummary): boolean {
  const trustLevel = installed.trustLevel ?? installed.uiGovernance?.trustLevel ?? installed.ui?.trustLevel;
  const needsLocalTrust = trustLevel === 'local-process' && installed.uiGovernance?.localProcessTrusted !== true;
  return installed.uiGovernance?.hasPendingPermissions === true || needsLocalTrust;
}

async function runInstall(
  value: string,
  overwrite: boolean,
  grant: InstallGrant,
): Promise<void> {
  lastSourceType = classifyPluginSourceType(value);
  const options = { ...(overwrite ? { overwrite: true } : {}), ...grant };
  const result = Object.keys(options).length === 0
    ? await installSource(value)
    : await installSource(value, options);
  if (result.status === 'conflict') {
    pendingOverwrite.value = { source: value, conflict: result.conflict, grant };
    return;
  }
  pendingOverwrite.value = null;
  if (result.status === 'installed') {
    const installed = state.uiPluginsEnabled && grant.grantPermissions === false
      ? lastInstalledFor(CUSTOM_INSTALL_ROW_ID)
      : undefined;
    if (installed !== undefined && needsPermissionConfirm(installed)) {
      pendingConfirm.value = {
        source: value,
        pluginDisplayName: result.displayName,
        iconUrl: installed.icon ?? installed.ui?.icon,
        installed,
        wasPreviouslyInstalled: preExistingIds.has(installed.id),
        preInstallOnly: false,
        overwriteWarning: false,
        permissions: installed.uiGovernance?.pendingPermissions ?? {},
        ui: installed.ui,
        trustLevel: installed.trustLevel ?? installed.uiGovernance?.trustLevel ?? installed.ui?.trustLevel,
      };
      return;
    }
    finishInstalled(result.displayName);
    return;
  }
  settled = true;
  trackExtensionManageCustomAddFinished({
    objectType: 'plugin',
    sourceType: lastSourceType,
    outcome: 'error',
    attribution: classifyPluginFailure(lastErrorFor(CUSTOM_INSTALL_ROW_ID)),
  });
}

function initialGrant(): InstallGrant {
  return state.uiPluginsEnabled ? { grantPermissions: false, trustLocalProcess: false } : {};
}

async function findLocalDivergence(value: string): Promise<PendingPermissionConfirm | null> {
  if (!state.installed.some((item) => item.locallyModified === true || item.version !== undefined)) {
    return null;
  }
  previewPending.value = true;
  try {
    const preview = await Promise.resolve()
      .then(() => previewSource(value))
      .catch(() => undefined);
    const targetId = preview?.target?.id;
    const existing = targetId ? state.installed.find((item) => item.id === targetId) : undefined;
    if (
      existing === undefined ||
      (existing.locallyModified !== true && !isPluginVersionAhead(existing.version, preview?.target?.version))
    ) {
      return null;
    }
    const previewTrust = preview?.trustLevel ?? preview?.ui?.trustLevel;
    const needsLocalTrust =
      state.uiPluginsEnabled &&
      previewTrust === 'local-process' &&
      existing.uiGovernance?.localProcessTrusted !== true;
    return {
      source: value,
      pluginDisplayName: preview?.target?.displayName || existing.displayName || existing.id,
      iconUrl: preview?.target?.icon ?? preview?.ui?.icon ?? existing.icon ?? existing.ui?.icon,
      wasPreviouslyInstalled: true,
      preInstallOnly: true,
      overwriteWarning: true,
      permissions: state.uiPluginsEnabled ? (preview?.ui?.permissions ?? {}) : {},
      trustLevel: needsLocalTrust ? 'local-process' : 'sandbox',
    };
  } finally {
    previewPending.value = false;
  }
}

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value || previewPending.value) return;
  lastSourceType = classifyPluginSourceType(value);
  trackExtensionManageCustomAddSubmit('plugin', lastSourceType);
  preExistingIds = new Set(state.installed.map((item) => item.id));
  const divergence = await findLocalDivergence(value);
  if (divergence !== null) {
    pendingConfirm.value = divergence;
    return;
  }
  await runInstall(value, false, initialGrant());
}

async function confirmOverwrite(): Promise<void> {
  const pending = pendingOverwrite.value;
  if (pending === null || busy.value) return;
  await runInstall(pending.source, true, pending.grant);
}

async function confirmPermissions(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const pending = pendingConfirm.value;
  if (pending === null || busy.value) return;
  pendingConfirm.value = null;
  const grant: InstallGrant = state.uiPluginsEnabled
    ? {
        grantPermissions: true,
        trustLocalProcess: pending.trustLevel === 'local-process' ? payload?.trustLocalProcess === true : false,
      }
    : {};
  await runInstall(pending.source, true, grant);
}

async function cancelPermissions(): Promise<void> {
  const pending = pendingConfirm.value;
  pendingConfirm.value = null;
  if (pending === null || pending.preInstallOnly) return;
  if (!pending.wasPreviouslyInstalled && pending.installed !== undefined) {
    await remove(pending.installed.id);
    return;
  }
  finishInstalled(pending.pluginDisplayName);
}

async function browseLocalFolder(): Promise<void> {
  if (busy.value || previewPending.value) return;
  const picked = await pickLocalPluginDirectory(t('settings.plugins.customInstall'));
  if (picked) source.value = picked;
}

function onDragEnter(event: DragEvent): void {
  event.preventDefault();
  if (busy.value || !canDrop) return;
  dragDepth += 1;
  dragOver.value = true;
}

function onDragOver(event: DragEvent): void {
  event.preventDefault();
  if (busy.value || !canDrop) return;
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  dragOver.value = true;
}

function onDragLeave(event: DragEvent): void {
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOver.value = false;
}

function onDrop(event: DragEvent): void {
  event.preventDefault();
  dragDepth = 0;
  dragOver.value = false;
  if (busy.value || !canDrop) return;
  const { folderPaths, files } = partitionDroppedItems(event);
  if (folderPaths.length + files.length > 1) {
    dropError.value = 'multiple';
    return;
  }
  const folder = folderPaths[0];
  if (folder !== undefined) {
    dropError.value = undefined;
    source.value = folder;
    return;
  }
  if (files.length > 0) dropError.value = 'file';
}
</script>

<template>
  <Dialog
    v-if="open && pendingOverwrite === null && pendingConfirm === null"
    :open="true"
    :title="t('settings.plugins.customInstall')"
    size="md"
    :panel-style="{ width: 'min(560px, 100%)' }"
    initial-focus="input"
    :close-on-overlay="!busy"
    :close-on-esc="!busy"
    :hide-close="busy"
    @close="emit('close')"
  >
    <form
      id="plugin-custom-install-form"
      class="pp-custom-form"
      :class="{ 'pp-custom-form--drag': dragOver }"
      @submit.prevent="submit"
      @dragenter="onDragEnter"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <label class="pp-custom-label" for="plugin-custom-source">{{ t('plugins.addPluginSourceLabel') }}</label>
      <div class="pp-input-row">
        <Input
          id="plugin-custom-source"
          v-model="source"
          :disabled="busy"
          :error="failure !== undefined"
          :placeholder="t('settings.plugins.customInstallPlaceholder')"
          :aria-label="t('settings.plugins.customInstall')"
        />
        <IconButton
          v-if="canBrowseFolder"
          type="button"
          class="pp-browse-btn"
          :label="t('settings.plugins.browseFolder')"
          :tooltip="t('settings.plugins.browseFolder')"
          :disabled="busy || previewPending"
          @click="browseLocalFolder"
        >
          <Icon name="folder" />
        </IconButton>
      </div>
      <p v-if="failure" class="pp-error" role="alert">{{ failure }}</p>
      <p v-else class="pp-custom-hint">{{ t('settings.plugins.customInstallHint') }}</p>
    </form>
    <template #foot>
      <Button variant="secondary" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="plugin-custom-install-form"
        :loading="busy || previewPending"
        :disabled="source.trim() === ''"
      >
        {{ t('settings.plugins.install') }}
      </Button>
    </template>
  </Dialog>
  <PluginOverwriteDialog
    :open="open && pendingOverwrite !== null"
    :comparison="overwriteComparison"
    :busy="busy"
    @confirm="confirmOverwrite"
    @cancel="pendingOverwrite = null"
  />
  <PluginPermissionDialog
    :open="open && pendingConfirm !== null"
    :plugin-name="pendingConfirm?.pluginDisplayName ?? ''"
    :icon-url="pendingConfirm?.iconUrl"
    :permissions="pendingConfirm?.permissions"
    :ui="pendingConfirm?.ui"
    :trust-level="pendingConfirm?.trustLevel"
    :overwrite-warning="pendingConfirm?.overwriteWarning ?? false"
    :loading="busy || previewPending"
    @confirm="confirmPermissions"
    @cancel="cancelPermissions"
  />
</template>

<style scoped>
.pp-custom-form {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-md);
}

.pp-custom-form--drag :deep(.ui-input) {
  border-color: var(--color-accent);
  box-shadow: var(--p-focus-ring);
}

.pp-custom-label {
  margin-bottom: 6px;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.pp-input-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.pp-input-row > :first-child {
  flex: 1;
  min-width: 0;
}

.pp-browse-btn {
  flex: none;
}

.pp-custom-hint,
.pp-error {
  margin: 6px 0 0;
  font-size: var(--text-xs);
  line-height: 18px;
}

.pp-custom-hint {
  color: var(--color-text-faint);
}

.pp-error {
  color: var(--color-danger);
}
</style>
