<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Input } from '@moonshot-ai/app-ui';
import {
  CUSTOM_INSTALL_ROW_ID,
  usePlugins,
  buildPluginOverwriteComparison,
  classifyPluginFailure,
  classifyPluginSourceType,
  formatPluginOverwriteMeta,
  trackPluginManageCustomAddFinished,
  trackPluginManageCustomAddSubmit,
  type PluginInstallConflict,
  type PluginSourceType,
} from '@moonshot-ai/app-client/composables';
import { canDropWorkspaceFolders, partitionDroppedItems, resolveFilePath } from '@moonshot-ai/app-core/lib';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import ItemIcon from './ItemIcon.vue';
import { describeCustomPluginInstallError } from './pluginErrorMessage';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [name: string];
}>();

const { t, locale } = useI18n();
const { state, installedRows, installSource, busyKey, lastErrorFor } = usePlugins({ locale });

const source = ref('');
const dragOver = ref(false);
const pendingOverwrite = ref<{ source: string; conflict: PluginInstallConflict } | null>(null);
let settled = false;
let lastSourceType: PluginSourceType = 'local_path';
const canDrop = canDropWorkspaceFolders();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const overwriteComparison = computed(() =>
  pendingOverwrite.value === null
    ? undefined
    : buildPluginOverwriteComparison(pendingOverwrite.value.conflict, pendingOverwrite.value.source, installedRows.value),
);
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
      trackPluginManageCustomAddFinished({
        objectType: 'plugin',
        sourceType: source.value.trim() === '' ? lastSourceType : classifyPluginSourceType(source.value),
        outcome: 'cancelled',
      });
    }
    source.value = '';
    dragOver.value = false;
    pendingOverwrite.value = null;
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  },
);

watch(source, () => {
  if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] !== undefined) {
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  }
});

async function runInstall(value: string, overwrite: boolean): Promise<void> {
  lastSourceType = classifyPluginSourceType(value);
  const result = overwrite
    ? await installSource(value, { overwrite: true })
    : await installSource(value);
  if (result.status === 'conflict') {
    pendingOverwrite.value = { source: value, conflict: result.conflict };
    return;
  }
  pendingOverwrite.value = null;
  if (result.status === 'installed') {
    settled = true;
    trackPluginManageCustomAddFinished({ objectType: 'plugin', sourceType: lastSourceType, outcome: 'ok' });
    source.value = '';
    emit('installed', result.displayName);
    return;
  }
  settled = true;
  trackPluginManageCustomAddFinished({
    objectType: 'plugin',
    sourceType: lastSourceType,
    outcome: 'error',
    attribution: classifyPluginFailure(lastErrorFor(CUSTOM_INSTALL_ROW_ID)),
  });
}

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  lastSourceType = classifyPluginSourceType(value);
  trackPluginManageCustomAddSubmit('plugin', lastSourceType);
  await runInstall(value, false);
}

async function confirmOverwrite(): Promise<void> {
  const pending = pendingOverwrite.value;
  if (pending === null || busy.value) return;
  await runInstall(pending.source, true);
}

function onDrop(event: DragEvent): void {
  dragOver.value = false;
  if (busy.value || !canDrop) return;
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
}
</script>

<template>
  <Dialog
    v-if="open && pendingOverwrite === null"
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
      @dragover.prevent="canDrop && (dragOver = true)"
      @dragleave.prevent="dragOver = false"
      @drop.prevent="onDrop"
    >
      <label class="pp-custom-label" for="plugin-custom-source">{{ t('plugins.addPluginSourceLabel') }}</label>
      <Input
        id="plugin-custom-source"
        v-model="source"
        :disabled="busy"
        :error="failure !== undefined"
        :placeholder="t('settings.plugins.customInstallPlaceholder')"
        :aria-label="t('settings.plugins.customInstall')"
      />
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
        :loading="busy"
        :disabled="source.trim() === ''"
      >
        {{ t('settings.plugins.install') }}
      </Button>
    </template>
  </Dialog>
  <ConfirmDialog
    :open="open && pendingOverwrite !== null"
    :title="t('plugins.addPluginOverwriteTitle')"
    :message="t('plugins.addPluginOverwriteMessage')"
    :confirm-label="t('plugins.addPluginOverwriteAction')"
    :loading="busy"
    variant="danger"
    size="md"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(value) => { if (!value) pendingOverwrite = null; }"
    @confirm="confirmOverwrite"
    @cancel="pendingOverwrite = null"
  >
    <div v-if="overwriteComparison" class="pp-overwrite">
      <div class="pp-overwrite__item">
        <span class="pp-overwrite__label">{{ t('plugins.addPluginOverwriteIncoming') }}</span>
        <div class="pp-overwrite__row">
          <ItemIcon :src="overwriteComparison.incoming.iconUrl" size="sm" />
          <span class="pp-overwrite__text">
            <span class="pp-overwrite__name">{{ overwriteComparison.incoming.name }}</span>
            <span class="pp-overwrite__meta">{{ formatPluginOverwriteMeta(overwriteComparison.incoming, t) }}</span>
          </span>
        </div>
      </div>
      <div class="pp-overwrite__item">
        <span class="pp-overwrite__label">{{ t('plugins.addPluginOverwriteExisting') }}</span>
        <div class="pp-overwrite__row">
          <ItemIcon :src="overwriteComparison.existing.iconUrl" size="sm" />
          <span class="pp-overwrite__text">
            <span class="pp-overwrite__name">{{ overwriteComparison.existing.name }}</span>
            <span class="pp-overwrite__meta">{{ formatPluginOverwriteMeta(overwriteComparison.existing, t) }}</span>
          </span>
        </div>
      </div>
    </div>
  </ConfirmDialog>
</template>

<style scoped>
.pp-custom-form {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-md);
}

.pp-custom-form--drag {
  outline: 2px dashed var(--color-accent);
  outline-offset: 6px;
}

.pp-custom-label {
  margin-bottom: 6px;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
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

.pp-overwrite {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
}

.pp-overwrite__item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.pp-overwrite__label {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pp-overwrite__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.pp-overwrite__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.pp-overwrite__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-overwrite__meta {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
