<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Input } from '@moonshot-ai/app-ui';
import { CUSTOM_INSTALL_ROW_ID, usePlugins } from '@moonshot-ai/app-client/composables';
import { pluginErrorMessage } from './pluginErrorMessage';

defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  installed: [];
}>();

const { t } = useI18n();
const { state, installSource, busyKey } = usePlugins();

const source = ref('');
const busy = computed(() => state.busy[busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true);
const error = computed(() => pluginErrorMessage(state.rowErrors[CUSTOM_INSTALL_ROW_ID], t));

async function submit(): Promise<void> {
  const value = source.value.trim();
  if (value === '' || busy.value) return;
  await installSource(value);
  if (state.rowErrors[CUSTOM_INSTALL_ROW_ID] === undefined) {
    source.value = '';
    emit('installed');
  }
}
</script>

<template>
  <Dialog
    v-if="open"
    :open="true"
    :title="t('settings.plugins.customInstall')"
    size="md"
    initial-focus="input"
    :close-on-overlay="!busy"
    :close-on-esc="!busy"
    :hide-close="busy"
    @close="emit('close')"
  >
    <form id="plugin-custom-install-form" class="pp-custom-form" @submit.prevent="submit">
      <Input
        v-model="source"
        :disabled="busy"
        :placeholder="t('settings.plugins.customInstallPlaceholder')"
        :aria-label="t('settings.plugins.customInstall')"
      />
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
</template>

<style scoped>
.pp-custom-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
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
