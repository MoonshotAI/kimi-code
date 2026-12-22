<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Input } from '@moonshot-ai/app-ui';
import {
  canPickLocalPluginDirectory,
  CUSTOM_INSTALL_ROW_ID,
  pickLocalPluginDirectory,
  usePlugins,
} from '@moonshot-ai/app-client/composables';
import type {
  AppPluginSummary,
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '@moonshot-ai/app-core/api';
import { pluginErrorMessage } from './pluginErrorMessage';
import PluginPermissionDialog from './PluginPermissionDialog.vue';

defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [];
}>();

const { t } = useI18n();
const { state, installSource, remove, busyKey } = usePlugins();

const source = ref('');
const canBrowseFolder = canPickLocalPluginDirectory();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const error = computed(() => pluginErrorMessage(state.rowErrors[CUSTOM_INSTALL_ROW_ID], t));

const pendingConfirm = ref<{
  source: string;
  installed: AppPluginSummary;
  wasPreviouslyInstalled: boolean;
  permissions: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  trustLevel?: AppPluginTrustLevel;
} | null>(null);

async function browseLocalFolder(): Promise<void> {
  if (busy.value) return;
  const picked = await pickLocalPluginDirectory(t('settings.plugins.customInstall'));
  if (picked) {
    source.value = picked;
  }
}

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  if (!state.uiPluginsEnabled) {
    await installSource(value);
    if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] === undefined) {
      source.value = '';
      emit('installed');
    }
    return;
  }
  const preExistingIds = new Set(state.installed.map((item) => item.id));
  const installed = await installSource(value, {
    grantPermissions: false,
    trustLocalProcess: false,
  });
  if (installed === undefined || state.rowErrors[CUSTOM_INSTALL_ROW_ID] !== undefined) {
    return;
  }
  const trustLevel =
    installed.trustLevel ?? installed.uiGovernance?.trustLevel ?? installed.ui?.trustLevel;
  const needsLocalTrust =
    trustLevel === 'local-process' && installed.uiGovernance?.localProcessTrusted !== true;
  const pending = installed.uiGovernance?.pendingPermissions ?? {};
  if (installed.uiGovernance?.hasPendingPermissions || needsLocalTrust) {
    pendingConfirm.value = {
      source: value,
      installed,
      wasPreviouslyInstalled: preExistingIds.has(installed.id),
      permissions: pending,
      ui: installed.ui,
      trustLevel,
    };
    return;
  }
  source.value = '';
  emit('installed');
}

async function confirmPermissions(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const pending = pendingConfirm.value;
  if (!pending) return;
  await installSource(pending.source, {
    grantPermissions: true,
    trustLocalProcess:
      pending.trustLevel === 'local-process' ? payload?.trustLocalProcess === true : false,
  });
  pendingConfirm.value = null;
  if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] === undefined) {
    source.value = '';
    emit('installed');
  }
}

async function cancelPermissions(): Promise<void> {
  const pending = pendingConfirm.value;
  pendingConfirm.value = null;
  if (!pending) return;
  if (!pending.wasPreviouslyInstalled) {
    await remove(pending.installed.id);
    return;
  }
  source.value = '';
  emit('installed');
}
</script>

<template>
  <Dialog
    v-if="open"
    :open="true"
    :title="t('settings.plugins.customInstall')"
    size="md"
    initial-focus="input"
    :close-on-overlay="!busy && pendingConfirm === null"
    :close-on-esc="!busy && pendingConfirm === null"
    :hide-close="busy"
    @close="emit('close')"
  >
    <form id="plugin-custom-install-form" class="pp-custom-form" @submit.prevent="submit">
      <div class="pp-input-row">
        <Input
          v-model="source"
          :disabled="busy"
          :placeholder="t('settings.plugins.customInstallPlaceholder')"
          :aria-label="t('settings.plugins.customInstall')"
        />
        <Button
          v-if="canBrowseFolder"
          type="button"
          variant="secondary"
          size="sm"
          class="pp-browse-btn"
          :disabled="busy"
          @click="browseLocalFolder"
        >
          {{ t('settings.plugins.browseFolder') }}
        </Button>
      </div>
      <p class="pp-custom-hint">{{ t('settings.plugins.customInstallHint') }}</p>
      <p v-if="error" class="pp-error" role="alert">{{ error }}</p>
    </form>
    <template #foot>
      <Button variant="secondary" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="plugin-custom-install-form"
        :loading="busy"
        :disabled="source.trim() === ''"
      >
        {{ t('settings.plugins.install') }}
      </Button>
    </template>
  </Dialog>

  <PluginPermissionDialog
    :open="pendingConfirm !== null"
    :plugin-name="pendingConfirm?.installed.displayName ?? ''"
    :permissions="pendingConfirm?.permissions"
    :ui="pendingConfirm?.ui"
    :trust-level="pendingConfirm?.trustLevel"
    :loading="busy"
    @confirm="confirmPermissions"
    @cancel="cancelPermissions"
  />
</template>

<style scoped>
.pp-custom-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.pp-input-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.pp-browse-btn {
  flex: none;
}

.pp-custom-hint,
.pp-error {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
}

.pp-custom-hint {
  color: var(--color-text-faint);
}

.pp-error {
  color: var(--color-danger);
}
</style>
