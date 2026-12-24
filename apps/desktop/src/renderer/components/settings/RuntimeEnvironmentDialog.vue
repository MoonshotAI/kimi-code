<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Dialog, Icon } from '../../ui';
import {
  formatRuntimeEnvironmentOverrides,
  parseDraftOverridesPreview,
  RUNTIME_ENVIRONMENT_KEYS,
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

const jsonText = ref('');
const errorMessage = ref<string | null>(null);
const errorKind = ref<'load' | 'field' | null>(null);
const savingAction = ref<'enable' | 'prod' | null>(null);
const editorEl = ref<HTMLTextAreaElement | null>(null);

async function initializeFromState(): Promise<void> {
  errorMessage.value = null;
  errorKind.value = null;
  await runtimeEnv.refreshState();
  if (runtimeEnv.rawJsonOnError.value !== null) {
    jsonText.value = runtimeEnv.rawJsonOnError.value;
    if (runtimeEnv.loadError.value !== null) {
      errorMessage.value = t('settings.runtimeEnvironmentLoadFailed', { error: runtimeEnv.loadError.value });
      errorKind.value = 'load';
    }
    return;
  }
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

watch(jsonText, () => {
  errorMessage.value = null;
  errorKind.value = null;
});

function sameOverrides(
  left: RuntimeEnvironmentOverrides | null,
  right: RuntimeEnvironmentOverrides,
): boolean {
  if (left === null) return false;
  return RUNTIME_ENVIRONMENT_KEYS.every((key) => left[key] === right[key]);
}

const hasDraftChanges = computed(() => {
  if (!runtimeEnv.appliedEnabled.value) return true;
  if (runtimeEnv.loadError.value !== null) return true;
  const draftOverrides = parseDraftOverridesPreview(jsonText.value);
  return !sameOverrides(draftOverrides, runtimeEnv.overrides.value);
});

const submitDisabled = computed(
  () => runtimeEnv.busy.value || jsonText.value.trim() === '' || !hasDraftChanges.value,
);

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

async function runSaveAction(
  action: 'enable' | 'prod',
  task: () => Promise<RuntimeEnvironmentSaveResult>,
): Promise<void> {
  errorMessage.value = null;
  errorKind.value = null;
  savingAction.value = action;
  try {
    const result = await task();
    if (result.status === 'relaunching' || result.status === 'saved') {
      emit('update:open', false);
      return;
    }
    if (result.status === 'cancelled') return;
    errorMessage.value = formatFailure(result);
    errorKind.value = 'field';
  } finally {
    savingAction.value = null;
  }
}

async function onEnableOrSave(): Promise<void> {
  if (submitDisabled.value) return;
  await runSaveAction('enable', () => runtimeEnv.save(true, jsonText.value));
}

function onEditorKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    void onEnableOrSave();
  }
}

async function onSwitchToProduction(): Promise<void> {
  if (runtimeEnv.busy.value) return;
  await runSaveAction('prod', () => runtimeEnv.switchToProduction(jsonText.value));
}
</script>

<template>
  <Dialog
    :open="open"
    size="md"
    :aria-label="t('settings.runtimeEnvironmentTitle')"
    :close-on-esc="!runtimeEnv.busy.value"
    :close-on-overlay="!runtimeEnv.busy.value"
    :initial-focus="() => editorEl"
    panel-class="re-dialog"
    @update:open="emit('update:open', $event)"
  >
    <template #head>
      <div class="re-head">
        <span class="re-title">{{ t('settings.runtimeEnvironmentTitle') }}</span>
        <Badge v-if="runtimeEnv.appliedEnabled.value" variant="neutral" size="sm" dot>
          {{ t('settings.runtimeEnvironmentActiveBadge') }}
        </Badge>
      </div>
    </template>

    <div class="re-body">
      <div class="re-well" :class="{ 'has-error': errorMessage !== null, 'is-disabled': runtimeEnv.busy.value }">
        <textarea
          ref="editorEl"
          v-model="jsonText"
          class="re-textarea"
          rows="7"
          :placeholder="t('settings.runtimeEnvironmentPlaceholder')"
          :disabled="runtimeEnv.busy.value"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          @keydown="onEditorKeydown"
        />
      </div>

      <p v-if="errorMessage !== null" class="re-error" :class="{ 're-error--load': errorKind === 'load' }" role="alert">
        <span v-if="errorKind === 'load'" class="re-error-icon" aria-hidden="true">
          <Icon name="exclamation" size="md" />
        </span>
        <span>{{ errorMessage }}</span>
      </p>
    </div>

    <template #foot>
      <div class="re-foot">
        <Button
          v-if="runtimeEnv.appliedEnabled.value"
          variant="secondary"
          type="button"
          :loading="savingAction === 'prod' && runtimeEnv.busy.value"
          :disabled="runtimeEnv.busy.value"
          @click="onSwitchToProduction"
        >
          {{ t('settings.runtimeEnvironmentSwitchToProd') }}
        </Button>
        <Button
          class="re-submit"
          variant="primary"
          type="button"
          :loading="savingAction === 'enable' && runtimeEnv.busy.value"
          :disabled="submitDisabled"
          @click="onEnableOrSave"
        >
          {{
            runtimeEnv.appliedEnabled.value
              ? t('settings.runtimeEnvironmentSave')
              : t('settings.runtimeEnvironmentEnable')
          }}
        </Button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
:global(.re-dialog .ui-dialog__body) {
  padding-bottom: 2px;
}

.re-head {
  display: flex;
   flex: 1;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.re-title {
  font-size: var(--text-lg);
  font-weight: 500;
  color: var(--color-text);
  line-height: var(--leading-tight);
}

.re-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.re-well {
  border-radius: var(--radius-lg);
  background: var(--color-well);
  border: var(--p-hairline) solid var(--color-subtle);
  overflow: hidden;
  transition: border-color var(--duration-base) var(--ease-out),
    background var(--duration-base) var(--ease-out);
}
.re-well:focus-within {
  border-color: var(--color-line-strong);
}
.re-well.has-error {
  border-color: var(--color-danger);
}
.re-well.is-disabled {
  opacity: 0.6;
}

.re-textarea {
  box-sizing: border-box;
  display: block;
  width: 100%;
  min-height: 152px;
  padding: 13px 15px;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--color-text);
  font: 12px / 1.65 var(--font-mono);
  tab-size: 2;
  white-space: pre;
  overflow: auto;
}
.re-textarea::placeholder {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text-faint);
}
.re-textarea:disabled {
  cursor: not-allowed;
}

.re-error {
  margin: 0;
  color: var(--color-danger);
  font: var(--text-xs) / var(--leading-normal) var(--font-ui);
}
.re-error--load {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
}
.re-error-icon {
  display: inline-flex;
  align-items: center;
  height: calc(var(--text-xs) * var(--leading-normal));
  flex: none;
}

.re-foot {
  display: flex;
  align-items: center;
  width: 100%;
  gap: var(--space-2);
}

.re-submit {
  margin-inline-start: auto;
}
</style>
