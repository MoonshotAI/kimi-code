<script lang="ts">
import type {
  AppPluginCapabilities,
  AppPluginSummary,
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '../../core/api';

export interface CustomPluginConfirmRequest {
  source: string;
  pluginDisplayName: string;
  version?: string;
  description?: string;
  iconUrl?: string;
  preview?: AppPluginCapabilities;
  existing?: AppPluginSummary;
  permissions?: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  trustLevel?: AppPluginTrustLevel;
  overwriteWarning: boolean;
  overwriteExistingVersion: string | boolean;
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, DropOverlay, Icon, IconButton, Input, useFileDrop } from '../../ui';
import {
  canPickLocalPluginDirectory,
  CUSTOM_INSTALL_ROW_ID,
  pickLocalPluginDirectory,
  usePlugins,
  classifyPluginFailure,
  classifyPluginSourceType,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  type PluginSourceType,
} from '../../client/composables';
import {
  canDropWorkspaceFolders,
  hasDeclaredPluginUiPermissions,
  isPluginVersionAhead,
  partitionDroppedItems,
  resolveFilePath,
} from '../../core/lib';
import { describeCustomPluginInstallError } from './pluginErrorMessage';
import { extractExtraCapabilitiesFromPreview } from './pluginUiPermissions';

const props = withDefaults(
  defineProps<{
    open: boolean;
    suspended?: boolean;
  }>(),
  {
    suspended: false,
  },
);

const emit = defineEmits<{
  close: [];
  installed: [name: string];
  confirmInstall: [payload: CustomPluginConfirmRequest];
}>();

const { t, locale } = useI18n();
const {
  state,
  rows,
  installSource,
  previewSource,
  busyKey,
  lastErrorFor,
} = usePlugins({ locale });

function findExistingInstalled(pluginId: string | undefined): AppPluginSummary | undefined {
  if (!pluginId) return undefined;
  return (
    state.installed.find((item) => item.id === pluginId) ??
    rows?.value.find((item) => item.installedPlugin?.id === pluginId)?.installedPlugin
  );
}

const source = ref('');
const previewPending = ref(false);
const canBrowseFolder = canPickLocalPluginDirectory();
let settled = false;
let lastSourceType: PluginSourceType = 'local_path';
const canDrop = canDropWorkspaceFolders();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const {
  isDragging: dragOver,
  reset: resetFileDrop,
  onDragEnter: onFileDragEnter,
  onDragOver: onFileDragOver,
  onDragLeave: onFileDragLeave,
  onDrop: onFileDrop,
} = useFileDrop({
  enabled: () => canDrop && !busy.value && !previewPending.value,
  onDrop: (event) => {
    if (busy.value || previewPending.value || !canDrop) return;
    const { folderPaths, files } = partitionDroppedItems(event);
    const folder = folderPaths[0];
    if (folder !== undefined) {
      source.value = folder;
      return;
    }
    const file = files[0];
    if (file !== undefined && file.name.toLowerCase().endsWith('.zip')) {
      const path = resolveFilePath(file);
      if (path) source.value = path;
    }
  },
});

const failure = computed(() =>
  describeCustomPluginInstallError(state.rowErrors[CUSTOM_INSTALL_ROW_ID], source.value, t),
);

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
    resetFileDrop();
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  },
);

watch(source, () => {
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

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value || previewPending.value) return;
  lastSourceType = classifyPluginSourceType(value);
  trackExtensionManageCustomAddSubmit('plugin', lastSourceType);
  state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;

  let preview: AppPluginCapabilities | undefined;
  if (typeof previewSource === 'function') {
    previewPending.value = true;
    try {
      preview = await Promise.resolve()
        .then(() => previewSource(value))
        .catch(() => undefined);
    } finally {
      previewPending.value = false;
    }
  }

  if (preview !== undefined) {
    const targetId = preview.target?.id;
    const existing = findExistingInstalled(targetId);
    const previewTrust = preview.trustLevel ?? preview.ui?.trustLevel;
    const needsLocalTrust =
      state.uiPluginsEnabled &&
      previewTrust === 'local-process' &&
      existing?.uiGovernance?.localProcessTrusted !== true;
    const permissions = state.uiPluginsEnabled ? preview.ui?.permissions : undefined;
    const extra = extractExtraCapabilitiesFromPreview(preview, existing);
    const hasExtraAccess =
      state.uiPluginsEnabled &&
      (extra?.hasBackend === true ||
        (extra?.hookCount ?? 0) > 0 ||
        (extra?.remoteMcpNames?.length ?? 0) > 0);
    const overwriteWarning =
      existing !== undefined &&
      (existing.locallyModified === true || isPluginVersionAhead(existing.version, preview.target?.version));
    const needsConfirm =
      existing !== undefined ||
      needsLocalTrust ||
      hasExtraAccess ||
      (state.uiPluginsEnabled && hasDeclaredPluginUiPermissions(permissions));

    if (needsConfirm) {
      emit('confirmInstall', {
        source: value,
        pluginDisplayName:
          preview.target?.displayName || existing?.displayName || targetId || value.split('/').at(-1) || value,
        version: preview.target?.version,
        description: preview.target?.description,
        iconUrl: preview.target?.icon ?? preview.ui?.icon ?? existing?.icon ?? existing?.ui?.icon,
        preview,
        existing,
        permissions,
        ui: state.uiPluginsEnabled ? preview.ui : undefined,
        trustLevel: needsLocalTrust ? 'local-process' : previewTrust,
        overwriteWarning,
        overwriteExistingVersion:
          existing !== undefined && !overwriteWarning ? (existing.version ?? true) : false,
      });
      return;
    }
  }

  const options = state.uiPluginsEnabled ? { grantPermissions: true, trustLocalProcess: false } : undefined;
  const result = options === undefined ? await installSource(value) : await installSource(value, options);
  if (result.status === 'conflict') {
    const existing = findExistingInstalled(result.conflict.pluginId);
    emit('confirmInstall', {
      source: value,
      pluginDisplayName: result.conflict.incomingDisplayName ?? result.conflict.displayName,
      version: result.conflict.incomingVersion,
      existing,
      overwriteWarning: false,
      overwriteExistingVersion: existing?.version ?? true,
    });
    return;
  }
  if (result.status === 'installed') {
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

async function browseLocalFolder(): Promise<void> {
  if (busy.value || previewPending.value) return;
  const picked = await pickLocalPluginDirectory(t('settings.plugins.customInstall'));
  if (picked) source.value = picked;
}
</script>

<template>
  <Dialog
    v-if="open && !suspended"
    :open="true"
    :title="t('settings.plugins.customInstall')"
    size="md"
    initial-focus="input"
    :close-on-overlay="!busy && !previewPending"
    :close-on-esc="!busy && !previewPending"
    :hide-close="busy || previewPending"
    @close="emit('close')"
  >
    <form
      id="plugin-custom-install-form"
      class="pp-custom-form"
      @submit.prevent="submit"
      @dragenter="onFileDragEnter"
      @dragover.prevent="onFileDragOver"
      @dragleave="onFileDragLeave"
      @drop.prevent="onFileDrop"
    >
      <label class="pp-custom-label" for="plugin-custom-source">{{ t('plugins.addPluginSourceLabel') }}</label>
      <div class="pp-input-row">
        <Input
          id="plugin-custom-source"
          v-model="source"
          size="sm"
          :disabled="busy || previewPending"
          :error="failure !== undefined"
          :placeholder="t('settings.plugins.customInstallPlaceholder')"
          :aria-label="t('settings.plugins.customInstall')"
        />
        <IconButton
          v-if="canBrowseFolder"
          size="md"
          class="pp-browse-btn"
          :label="t('settings.plugins.browseFolder')"
          :tooltip="t('settings.plugins.browseFolder')"
          tooltip-arrow
          :disabled="busy || previewPending"
          @click="browseLocalFolder"
        >
          <Icon name="folder-jump" />
        </IconButton>
      </div>
      <p v-if="failure" class="pp-error" role="alert">{{ failure }}</p>
      <p v-else class="pp-custom-hint">{{ t('settings.plugins.customInstallHint') }}</p>
      <DropOverlay :active="dragOver" icon="folder" :label="t('settings.plugins.dropToInstall')" />
    </form>
    <template #foot>
      <Button variant="secondary" :disabled="busy || previewPending" @click="emit('close')">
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
</template>

<style scoped>
.pp-custom-form {
  position: relative;
  display: flex;
  flex-direction: column;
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

.pp-input-row .pp-browse-btn {
  color: var(--color-text);
}

.pp-input-row .pp-browse-btn:disabled {
  opacity: 1;
  color: var(--color-text-quaternary);
}

.pp-input-row .pp-browse-btn :deep(svg) {
  width: 18px;
  height: 18px;
}

.pp-custom-hint,
.pp-error {
  margin: var(--space-3) 0 0;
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
