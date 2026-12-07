<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, SegmentedControl, Textarea } from '@moonshot-ai/app-ui';
import {
  formatRuntimeEnvironmentOverrides,
  parseDraftOverridesPreview,
  RUNTIME_ENVIRONMENT_KEYS,
  RUNTIME_ENVIRONMENT_PLACEHOLDER_JSON,
  useRuntimeEnvironment,
  type RuntimeEnvironmentOverrides,
  type RuntimeEnvironmentSaveResult,
} from '../../composables/useRuntimeEnvironment';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
}>();

const { t } = useI18n();
const runtimeEnv = useRuntimeEnvironment();

const mode = ref<'default' | 'custom'>('default');
const jsonText = ref('');
const errorMessage = ref<string | null>(null);
const editorRef = ref<InstanceType<typeof Textarea> | null>(null);

async function initializeFromState(): Promise<void> {
  errorMessage.value = null;
  await runtimeEnv.refreshState();
  if (runtimeEnv.rawJsonOnError.value !== null) {
    mode.value = 'custom';
    jsonText.value = runtimeEnv.rawJsonOnError.value;
    if (runtimeEnv.loadError.value !== null) {
      errorMessage.value = t('settings.runtimeEnvironmentLoadFailed', { error: runtimeEnv.loadError.value });
    }
    return;
  }
  mode.value = runtimeEnv.enabled.value ? 'custom' : 'default';
  jsonText.value = formatRuntimeEnvironmentOverrides(runtimeEnv.overrides.value);
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    void initializeFromState();
  },
  { immediate: true },
);

watch(mode, (nextMode) => {
  errorMessage.value = null;
  if (nextMode === 'custom') {
    void nextTick(() => editorRef.value?.el?.focus());
  }
});

watch(jsonText, () => {
  errorMessage.value = null;
});

function sameOverrides(
  left: RuntimeEnvironmentOverrides | null,
  right: RuntimeEnvironmentOverrides,
): boolean {
  if (left === null) return false;
  return RUNTIME_ENVIRONMENT_KEYS.every((key) => left[key] === right[key]);
}

const willRelaunch = computed(() => {
  const nextEnabled = mode.value === 'custom';
  if (nextEnabled !== runtimeEnv.appliedEnabled.value) return true;
  if (!nextEnabled) return false;
  if (runtimeEnv.loadError.value !== null) return true;
  const draftOverrides = parseDraftOverridesPreview(jsonText.value);
  return !sameOverrides(draftOverrides, runtimeEnv.overrides.value);
});

function formatFailure(result: RuntimeEnvironmentSaveResult): string {
  if (result.status === 'unavailable') {
    return t('settings.runtimeEnvironmentUnavailable');
  }
  if (result.status === 'error') {
    return t('settings.runtimeEnvironmentSaveFailed', { error: result.error });
  }
  if (result.status !== 'invalid') return '';
  const field = result.field ?? '';
  switch (result.code) {
    case 'invalid-json':
      return t('settings.runtimeEnvironmentErrInvalidJson', { detail: result.message });
    case 'invalid-shape':
      return t('settings.runtimeEnvironmentErrInvalidShape');
    case 'empty-overrides':
      return t('settings.runtimeEnvironmentErrEmpty');
    case 'unknown-key':
      return t('settings.runtimeEnvironmentErrUnknownKey', { field });
    case 'invalid-home':
      return t('settings.runtimeEnvironmentErrInvalidHome');
    case 'invalid-url':
      return t('settings.runtimeEnvironmentErrInvalidUrl', { field });
  }
}

async function onSave(): Promise<void> {
  if (runtimeEnv.busy.value) return;
  errorMessage.value = null;
  const result = await runtimeEnv.save(mode.value === 'custom', jsonText.value);
  if (result.status === 'relaunching' || result.status === 'saved') {
    emit('update:open', false);
    return;
  }
  if (result.status === 'cancelled') return;
  errorMessage.value = formatFailure(result);
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('settings.runtimeEnvironmentTitle')"
    :close-on-esc="!runtimeEnv.busy.value"
    :close-on-overlay="!runtimeEnv.busy.value"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <form class="re-form" @submit.prevent="onSave">
      <SegmentedControl
        v-model="mode"
        class="re-mode"
        :options="[
          { value: 'default', label: t('settings.runtimeEnvironmentDefaultLabel') },
          { value: 'custom', label: t('settings.runtimeEnvironmentCustomLabel') },
        ]"
        :disabled="runtimeEnv.busy.value"
      />

      <Textarea
        ref="editorRef"
        v-model="jsonText"
        class="re-editor"
        size="sm"
        :rows="7"
        :placeholder="RUNTIME_ENVIRONMENT_PLACEHOLDER_JSON"
        :disabled="mode === 'default' || runtimeEnv.busy.value"
        :error="errorMessage !== null"
        :resize="false"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
      />

      <p v-if="errorMessage !== null" class="re-error" role="alert">
        {{ errorMessage }}
      </p>

      <div class="re-actions">
        <Button
          variant="primary"
          type="submit"
          :loading="runtimeEnv.busy.value"
          :disabled="runtimeEnv.busy.value"
        >
          {{ willRelaunch ? t('settings.runtimeEnvironmentSave') : t('settings.runtimeEnvironmentSaveOnly') }}
        </Button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.re-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.re-mode {
  display: flex;
  width: 100%;
}

.re-editor {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 1.55;
  tab-size: 2;
}

.re-error {
  margin: 0;
  color: var(--color-danger);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.re-actions {
  display: flex;
  justify-content: flex-end;
  padding-top: var(--space-1);
}
</style>
