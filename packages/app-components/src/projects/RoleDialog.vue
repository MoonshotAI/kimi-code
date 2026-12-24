<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel, AppProjectColor, AppProjectRole, PutProjectRoleInput } from '@moonshot-ai/app-core/api';
import { effortLabel, segmentsFor } from '@moonshot-ai/app-core/lib';
import { Button, Dialog, Field, Input, Select, Textarea } from '@moonshot-ai/app-ui';
import ConflictChoice from './ConflictChoice.vue';
import IconColorButton from './IconColorButton.vue';
import { reportFailure } from './reportFailure';
import { useDiscardQuestion } from './useDiscardQuestion';
import { DEFAULT_ROLE_COLOR, DEFAULT_ROLE_ICON, isRoleIconId, suggestRoleLook } from './roleIcons';

const props = defineProps<{
  open: boolean;
  role?: AppProjectRole;
  models: AppModel[];
  roles?: AppProjectRole[];
  saving?: boolean;
  refresh?: () => Promise<unknown>;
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

const FIELDS = ['name', 'icon', 'color', 'whenToUse', 'model', 'thinking', 'prompt'] as const;
type Field = (typeof FIELDS)[number];

const draft = reactive<Draft>(draftOf(props.role));
const base = reactive<Draft>({ ...draft });
const theirs = ref<Partial<Draft>>({});
const checking = ref(false);

watch(
  [() => props.open, () => props.role?.id] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    Object.assign(draft, draftOf(props.role));
    Object.assign(base, draft);
    theirs.value = {};
  },
  { immediate: true },
);

watch(
  () => props.role,
  (role) => {
    if (!props.open || role === undefined) return;
    const latest = draftOf(role);
    const conflicts: Partial<Draft> = {};
    for (const field of FIELDS) {
      const untouched = draft[field] === base[field];
      if (untouched) Object.assign(draft, { [field]: latest[field] });
      if (untouched || draft[field] === latest[field]) Object.assign(base, { [field]: latest[field] });
      else if (latest[field] !== base[field]) Object.assign(conflicts, { [field]: latest[field] });
    }
    theirs.value = conflicts;
  },
);

function resolve(field: Field, use: 'theirs' | 'mine'): void {
  const { [field]: latest, ...rest } = theirs.value;
  Object.assign(base, { [field]: latest });
  if (use === 'theirs') Object.assign(draft, { [field]: latest });
  theirs.value = rest;
}

function theirText(field: Field): string {
  const value = theirs.value[field] ?? '';
  if (field === 'icon') return isRoleIconId(value) ? t(`projectDetails.roleIcons.${value}`) : value;
  if (field === 'color') return t(`projectDetails.roleColors.${value}`);
  if (field === 'model') {
    if (value === '') return t('projectDetails.roleDialog.defaultModel');
    const model = props.models.find((m) => m.id === value);
    return model?.displayName || model?.model || value;
  }
  if (field === 'thinking') return value === '' ? t('projectDetails.roleDialog.defaultEffort') : effortLabel(value);
  return value;
}

const conflicting = computed(() => FIELDS.filter((field) => theirs.value[field] !== undefined));
const changed = computed(() => FIELDS.some((field) => draft[field] !== base[field]));
const ready = computed(() => draft.name.trim() !== '' && conflicting.value.length === 0);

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

async function refreshed(): Promise<boolean> {
  if (props.role === undefined || props.refresh === undefined) return true;
  checking.value = true;
  try {
    await props.refresh();
    await nextTick();
    return conflicting.value.length === 0;
  } catch (error) {
    reportFailure(t, error);
    return false;
  } finally {
    checking.value = false;
  }
}

async function save(): Promise<void> {
  if (!ready.value || props.saving || checking.value) return;
  if (props.refresh !== undefined && !(await refreshed())) return;
  if (!props.open) return;
  if (props.role !== undefined && !changed.value) {
    emit('close');
    return;
  }
  const edited = FIELDS.filter((field) => props.role === undefined || draft[field] !== base[field]);
  const input: PutProjectRoleInput = Object.fromEntries(edited.map((field) => [field, draft[field]]));
  if (input.name !== undefined) input.name = input.name.trim();
  if (input.whenToUse !== undefined) input.whenToUse = input.whenToUse.trim();
  emit('save', input);
}

const leave = useDiscardQuestion(
  () => changed.value,
  () => emit('close'),
);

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
    @close="leave"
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
      <template v-for="name in (['icon', 'color', 'name'] as const)" :key="name">
        <ConflictChoice
          v-if="theirs[name] !== undefined"
          class="role-conflict"
          :theirs="theirText(name)"
          @theirs="resolve(name, 'theirs')"
          @mine="resolve(name, 'mine')"
        />
      </template>
      <Field :label="t('projectDetails.roleDialog.whenToUse')">
        <Textarea
          v-model="draft.whenToUse"
          class="role-when"
          :rows="2"
          :resize="false"
          :aria-label="t('projectDetails.roleDialog.whenToUse')"
          :placeholder="t('projectDetails.roleDialog.whenToUsePlaceholder')"
        />
        <ConflictChoice
          v-if="theirs.whenToUse !== undefined"
          class="role-conflict"
          :theirs="theirText('whenToUse')"
          @theirs="resolve('whenToUse', 'theirs')"
          @mine="resolve('whenToUse', 'mine')"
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
          <ConflictChoice
            v-if="theirs.model !== undefined"
            class="role-conflict"
            :theirs="theirText('model')"
            @theirs="resolve('model', 'theirs')"
            @mine="resolve('model', 'mine')"
          />
        </Field>
        <Field :label="t('projectDetails.roleDialog.effort')">
          <Select v-model="draft.thinking" :options="effortOptions" :aria-label="t('projectDetails.roleDialog.effort')" />
          <ConflictChoice
            v-if="theirs.thinking !== undefined"
            class="role-conflict"
            :theirs="theirText('thinking')"
            @theirs="resolve('thinking', 'theirs')"
            @mine="resolve('thinking', 'mine')"
          />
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
        <ConflictChoice
          v-if="theirs.prompt !== undefined"
          class="role-conflict"
          :theirs="theirText('prompt')"
          @theirs="resolve('prompt', 'theirs')"
          @mine="resolve('prompt', 'mine')"
        />
      </Field>
    </div>
    <template #foot>
      <button v-if="role" type="button" class="role-delete" @click="emit('delete')">
        {{ t('projectDetails.roleDialog.deleteRole') }}
      </button>
      <Button variant="secondary" @click="emit('close')">{{ t('projectDetails.roleDialog.cancel') }}</Button>
      <Button :disabled="!ready" :loading="saving || checking" @click="save">{{ t('projectDetails.roleDialog.save') }}</Button>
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
.role-conflict { margin-top: 0; }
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
