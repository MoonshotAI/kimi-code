<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel, AppProjectColor, AppProjectRole, PutProjectRoleInput } from '@moonshot-ai/app-core/api';
import { effortLabel, segmentsFor } from '@moonshot-ai/app-core/lib';
import { Button, Dialog, Field, Input, Select, Textarea } from '@moonshot-ai/app-ui';
import IconColorButton from './IconColorButton.vue';
import { DEFAULT_ROLE_COLOR, DEFAULT_ROLE_ICON, suggestRoleLook } from './roleIcons';

const props = defineProps<{
  open: boolean;
  role?: AppProjectRole;
  models: AppModel[];
  roles?: AppProjectRole[];
  saving?: boolean;
}>();
const emit = defineEmits<{ save: [input: PutProjectRoleInput]; delete: []; close: [] }>();

const { t } = useI18n();

interface Draft {
  name: string;
  icon: string;
  color: AppProjectColor;
  whenToUse: string;
  model: string;
  thinking: string;
  prompt: string;
}

function draftOf(role: AppProjectRole | undefined): Draft {
  const look = role ?? suggestRoleLook(props.roles ?? []);
  return {
    name: role?.name ?? '',
    icon: look.icon ?? DEFAULT_ROLE_ICON,
    color: look.color ?? DEFAULT_ROLE_COLOR,
    whenToUse: role?.whenToUse ?? role?.description ?? '',
    model: role?.model ?? '',
    thinking: role?.thinking ?? '',
    prompt: role?.prompt ?? '',
  };
}

const draft = reactive<Draft>(draftOf(props.role));
const opened = ref('');

watch(
  () => [props.open, props.role?.id] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    Object.assign(draft, draftOf(props.role));
    opened.value = JSON.stringify(draft);
  },
  { immediate: true },
);

const changed = computed(() => JSON.stringify(draft) !== opened.value);
const ready = computed(() => draft.name.trim() !== '');

const modelOptions = computed(() => {
  const options = props.models.map((m) => ({ value: m.id, label: m.displayName || m.model }));
  if (draft.model !== '' && !options.some((o) => o.value === draft.model)) {
    options.push({ value: draft.model, label: draft.model });
  }
  return [{ value: '', label: t('projectDetails.roleDialog.defaultModel') }, ...options];
});

const effortOptions = computed(() => {
  const efforts =
    draft.model === ''
      ? ['low', 'medium', 'high']
      : [...segmentsFor(props.models.find((m) => m.id === draft.model))];
  if (draft.thinking !== '' && !efforts.includes(draft.thinking)) efforts.push(draft.thinking);
  return [
    { value: '', label: t('projectDetails.roleDialog.defaultEffort') },
    ...efforts.map((value) => ({ value, label: effortLabel(value) })),
  ];
});

function pickModel(id: string): void {
  draft.model = id;
  const model = props.models.find((m) => m.id === id);
  if (model !== undefined && !segmentsFor(model).includes(draft.thinking)) draft.thinking = '';
}

function save(): void {
  if (!ready.value || props.saving) return;
  emit('save', { ...draft, name: draft.name.trim(), whenToUse: draft.whenToUse.trim() });
}

function keepEscapeInSelect(event: KeyboardEvent): void {
  if (event.defaultPrevented) event.stopPropagation();
}
</script>

<template>
  <Dialog
    :open="open"
    size="lg"
    :title="role ? t('projectDetails.roleDialog.editTitle') : t('projectDetails.roleDialog.newTitle')"
    initial-focus=".role-name-input"
    :close-on-overlay="!changed"
    @close="emit('close')"
  >
    <div class="role-form">
      <div class="role-name">
        <IconColorButton v-model:icon="draft.icon" v-model:color="draft.color" />
        <Field class="role-grow" :label="t('projectDetails.roleDialog.name')">
          <Input
            v-model="draft.name"
            class="role-name-input"
            :aria-label="t('projectDetails.roleDialog.name')"
            :placeholder="t('projectDetails.roleDialog.name')"
          />
        </Field>
      </div>
      <Field :label="t('projectDetails.roleDialog.whenToUse')">
        <Textarea
          v-model="draft.whenToUse"
          class="role-when"
          :rows="2"
          :resize="false"
          :aria-label="t('projectDetails.roleDialog.whenToUse')"
          :placeholder="t('projectDetails.roleDialog.whenToUsePlaceholder')"
        />
      </Field>
      <div class="role-two" @keydown.esc="keepEscapeInSelect">
        <Field :label="t('projectDetails.roleDialog.model')">
          <Select
            :model-value="draft.model"
            :options="modelOptions"
            :aria-label="t('projectDetails.roleDialog.model')"
            @update:model-value="pickModel"
          />
        </Field>
        <Field :label="t('projectDetails.roleDialog.effort')">
          <Select v-model="draft.thinking" :options="effortOptions" :aria-label="t('projectDetails.roleDialog.effort')" />
        </Field>
      </div>
      <Field :label="t('projectDetails.roleDialog.instructions')">
        <Textarea
          v-model="draft.prompt"
          class="role-text"
          :rows="11"
          :resize="false"
          :aria-label="t('projectDetails.roleDialog.instructions')"
          :placeholder="t('projectDetails.roleDialog.instructionsPlaceholder')"
        />
      </Field>
    </div>
    <template #foot>
      <button v-if="role" type="button" class="role-delete" @click="emit('delete')">
        {{ t('projectDetails.roleDialog.deleteRole') }}
      </button>
      <Button variant="secondary" @click="emit('close')">{{ t('projectDetails.roleDialog.cancel') }}</Button>
      <Button :disabled="!ready" :loading="saving" @click="save">{{ t('projectDetails.roleDialog.save') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.role-form { display: flex; flex-direction: column; gap: 16px; }
.role-form :deep(.ui-field__label) { line-height: var(--leading-tight); }
.role-name { display: flex; align-items: flex-end; gap: 10px; }
.role-grow { flex: 1; min-width: 0; }
.role-two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.role-two > * { min-width: 0; }
.ui-textarea.role-when,
.ui-textarea.role-text { display: block; padding: 8px 12px; line-height: 21px; }
.ui-textarea.role-when { min-height: 0; }
.ui-textarea.role-text { min-height: 249px; max-height: 336px; field-sizing: content; overflow: hidden auto; }
.role-delete {
  margin-right: auto;
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-base);
  cursor: pointer;
}
.role-delete:hover { color: var(--color-text); }
.role-delete:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
</style>
