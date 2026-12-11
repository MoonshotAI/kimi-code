<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Input } from '@moonshot-ai/app-ui';
import { CUSTOM_INSTALL_ROW_ID, usePlugins } from '@moonshot-ai/app-client/composables';
import { canDropWorkspaceFolders, partitionDroppedItems, resolveFilePath } from '@moonshot-ai/app-core/lib';
import { pluginErrorMessage } from './pluginErrorMessage';
import { trackCustomAddResult } from '../extensionsTelemetry';

defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [];
}>();

const { t } = useI18n();
const { state, installSource, busyKey } = usePlugins();

const source = ref('');
const dragOver = ref(false);
const canDrop = canDropWorkspaceFolders();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const error = computed(() => pluginErrorMessage(state.rowErrors[CUSTOM_INSTALL_ROW_ID], t));

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  await installSource(value);
  const failure = state.rowErrors[CUSTOM_INSTALL_ROW_ID];
  trackCustomAddResult('plugin', failure === undefined ? 'success' : 'failed', failure);
  if (failure === undefined) {
    source.value = '';
    emit('installed');
  }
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
    v-if="open"
    :open="true"
    :title="t('extensions.addPluginTitle')"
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
      <label class="pp-custom-label" for="plugin-custom-source">{{ t('extensions.addPluginSourceLabel') }}</label>
      <Input
        id="plugin-custom-source"
        v-model="source"
        :disabled="busy"
        :placeholder="t('extensions.addPluginPlaceholder')"
        :aria-label="t('extensions.addPluginTitle')"
      />
      <p class="pp-custom-hint">{{ t(canDrop ? 'extensions.addPluginHint' : 'extensions.addPluginHintWeb') }}</p>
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
        {{ t('extensions.addPluginAction') }}
      </Button>
    </template>
  </Dialog>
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
  margin: 12px 0 0;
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
