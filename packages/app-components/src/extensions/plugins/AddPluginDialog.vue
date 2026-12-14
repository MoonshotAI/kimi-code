<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, Input } from '@moonshot-ai/app-ui';
import { CUSTOM_INSTALL_ROW_ID, usePlugins } from '@moonshot-ai/app-client/composables';
import { canDropWorkspaceFolders, partitionDroppedItems, resolveFilePath } from '@moonshot-ai/app-core/lib';
import { describeCustomPluginInstallError } from './pluginErrorMessage';
import { trackCustomAddResult } from '../extensionsTelemetry';
import '../extensionsError.css';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [];
}>();

const { t } = useI18n();
const { state, installSource, busyKey } = usePlugins();

const source = ref('');
const dragOver = ref(false);
const detailsOpen = ref(false);
const canDrop = canDropWorkspaceFolders();
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const failure = computed(() =>
  describeCustomPluginInstallError(state.rowErrors[CUSTOM_INSTALL_ROW_ID], source.value, t),
);

watch(
  () => props.open,
  (open) => {
    if (open) return;
    source.value = '';
    dragOver.value = false;
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  },
);

watch(source, () => {
  if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] !== undefined) {
    state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  }
});

watch(() => [props.open, state.rowErrors[CUSTOM_INSTALL_ROW_ID]], () => {
  detailsOpen.value = false;
});

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  await installSource(value);
  const error = state.rowErrors[CUSTOM_INSTALL_ROW_ID];
  trackCustomAddResult('plugin', error === undefined ? 'success' : 'failed', error);
  if (error === undefined) {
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
        :error="failure !== undefined"
        :placeholder="t('extensions.addPluginPlaceholder')"
        :aria-label="t('extensions.addPluginTitle')"
      />
      <p v-if="failure" class="pp-error" role="alert">{{ failure.message }}</p>
      <p v-else class="pp-custom-hint">{{ t(canDrop ? 'extensions.addPluginHint' : 'extensions.addPluginHintWeb') }}</p>
      <div v-if="failure?.expandable" class="pp-error-disclosure">
        <button
          type="button"
          class="pp-error-toggle"
          :aria-expanded="detailsOpen"
          @click="detailsOpen = !detailsOpen"
        >
          <span>{{ t('extensions.errorDetailsTitle') }}</span>
          <Icon :name="detailsOpen ? 'chevron-down' : 'chevron-right'" size="sm" />
        </button>
        <pre v-if="detailsOpen" class="pp-error-details ext-error-raw">{{ failure.raw }}</pre>
      </div>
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

.pp-error-disclosure {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  width: 100%;
  margin-top: var(--space-4);
}

.pp-error-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  cursor: pointer;
}

.pp-error-toggle:hover {
  color: var(--color-text-muted);
}

.pp-error-toggle :deep(svg) {
  width: 14px;
  height: 14px;
}

.pp-error-details {
  max-height: 160px;
}
</style>
