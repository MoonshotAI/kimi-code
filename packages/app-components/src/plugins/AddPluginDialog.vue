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
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  type PluginInstallConflict,
  type PluginSourceType,
} from '@moonshot-ai/app-client/composables';
import { canDropWorkspaceFolders, partitionDroppedItems, resolveFilePath } from '@moonshot-ai/app-core/lib';
import PluginOverwriteDialog from './PluginOverwriteDialog.vue';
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
    : buildPluginOverwriteComparison(
        pendingOverwrite.value.conflict,
        { kind: 'custom', source: pendingOverwrite.value.source },
        installedRows.value,
      ),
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
      trackExtensionManageCustomAddFinished({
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
    trackExtensionManageCustomAddFinished({ objectType: 'plugin', sourceType: lastSourceType, outcome: 'ok' });
    source.value = '';
    emit('installed', result.displayName);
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

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  lastSourceType = classifyPluginSourceType(value);
  trackExtensionManageCustomAddSubmit('plugin', lastSourceType);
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
  <PluginOverwriteDialog
    :open="open && pendingOverwrite !== null"
    :comparison="overwriteComparison"
    :busy="busy"
    @confirm="confirmOverwrite"
    @cancel="pendingOverwrite = null"
  />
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
</style>
