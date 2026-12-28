<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  MANAGED_MODEL_CAPABILITIES,
  normalizeEfforts,
  setManagedCapabilities,
  type ManagedModelCapability,
  type ModelRow,
} from '../../core/lib';
import { Button, Dialog, FormField, Icon, IconButton, Input, isImeKeyEvent, Switch } from '../../ui';

type ModelAdvancedPatch = Pick<
  ModelRow,
  'model' | 'maxContextSize' | 'maxOutputSize' | 'supportEfforts' | 'capabilities'
>;

const props = defineProps<{
  open: boolean;
  row: ModelRow | null;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [patch: ModelAdvancedPatch];
}>();

const { t } = useI18n();

const CAPABILITY_LABEL_KEYS: Record<ManagedModelCapability, string> = {
  image_in: 'providers.advanced.capImageIn',
  video_in: 'providers.advanced.capVideoIn',
  dynamically_loaded_tools: 'providers.advanced.capDynamicTools',
};

interface EffortDraft {
  id: number;
  value: string;
}

const model = ref('');
const maxContextSize = ref('');
const maxOutputSize = ref('');
const efforts = ref<EffortDraft[]>([]);
const enabled = ref<Set<string>>(new Set());
const modelError = ref('');
const contextError = ref('');
const outputError = ref('');
const effortInputs = new Map<number, InstanceType<typeof Input>>();
let effortSeq = 0;

function effortDraft(value: string): EffortDraft {
  effortSeq += 1;
  return { id: effortSeq, value };
}

watch(
  () => props.open,
  (isOpen) => {
    const row = props.row;
    if (!isOpen || row === null) return;
    model.value = row.model;
    maxContextSize.value = row.maxContextSize;
    maxOutputSize.value = row.maxOutputSize === undefined ? '' : String(row.maxOutputSize);
    efforts.value = row.supportEfforts.map(effortDraft);
    enabled.value = new Set(row.capabilities);
    modelError.value = '';
    contextError.value = '';
    outputError.value = '';
  },
  { immediate: true },
);

function setEffortInput(id: number, el: unknown): void {
  if (el === null) effortInputs.delete(id);
  else effortInputs.set(id, el as InstanceType<typeof Input>);
}

function focusEffort(id: number): void {
  void nextTick(() => effortInputs.get(id)?.focus());
}

function addEffort(): void {
  const item = effortDraft('');
  efforts.value = [...efforts.value, item];
  focusEffort(item.id);
}

function splitEffort(id: number): void {
  const index = efforts.value.findIndex((item) => item.id === id);
  const item = efforts.value[index];
  if (item === undefined) return;
  const [first = '', ...rest] = item.value.split(/[,，]/);
  const added = rest
    .map((part, i) => ({ part: part.trim(), last: i === rest.length - 1 }))
    .filter(({ part, last }) => part !== '' || last)
    .map(({ part }) => effortDraft(part));
  efforts.value = [
    ...efforts.value.slice(0, index),
    { ...item, value: first.trim() },
    ...added,
    ...efforts.value.slice(index + 1),
  ];
  const tail = added[added.length - 1];
  if (tail !== undefined) focusEffort(tail.id);
}

function setEffortValue(item: EffortDraft, value: string): void {
  item.value = value;
  if (/[,，]/.test(value)) void nextTick(() => splitEffort(item.id));
}

function removeEffort(id: number): void {
  efforts.value = efforts.value.filter((item) => item.id !== id);
}

function onEffortBlur(item: EffortDraft): void {
  if (item.value.trim() === '') removeEffort(item.id);
  else item.value = item.value.trim().toLowerCase();
}

function onEffortKeydown(event: KeyboardEvent, item: EffortDraft): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    effortInputs.get(item.id)?.el?.blur();
  } else if (event.key === 'Backspace' && item.value === '') {
    event.preventDefault();
    removeEffort(item.id);
  }
}

function setCapability(cap: ManagedModelCapability, on: boolean): void {
  const next = new Set(enabled.value);
  if (on) next.add(cap);
  else next.delete(cap);
  enabled.value = next;
}

function confirm(): void {
  const row = props.row;
  if (row === null) return;
  modelError.value = '';
  contextError.value = '';
  outputError.value = '';
  if (model.value.trim() === '') {
    modelError.value = t('providers.error.modelRequired');
    return;
  }
  const size = maxContextSize.value.trim();
  if (size === '') {
    contextError.value = t('providers.error.contextSizeRequired');
    return;
  }
  if (!/^\d+$/.test(size) || Number(size) < 1) {
    contextError.value = t('providers.error.contextSizeInvalid');
    return;
  }
  const output = maxOutputSize.value.trim();
  if (output !== '' && (!/^\d+$/.test(output) || Number(output) < 1)) {
    outputError.value = t('providers.error.maxOutputSizeInvalid');
    return;
  }
  emit('confirm', {
    model: model.value.trim(),
    maxContextSize: size,
    maxOutputSize: output === '' ? undefined : Number(output),
    supportEfforts: normalizeEfforts(efforts.value.map((item) => item.value)),
    capabilities: setManagedCapabilities(row.capabilities, enabled.value),
  });
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('providers.advanced.title')"
    size="md"
    panel-class="pmad-panel"
    @close="emit('close')"
  >
    <div class="pmad provider-form">
      <FormField :label="t('providers.colModelId')" :error="modelError || undefined">
        <Input
          v-model="model"
          size="sm"
          :placeholder="t('providers.modelIdPlaceholder')"
          :error="modelError !== ''"
          autocomplete="off"
          spellcheck="false"
        />
      </FormField>
      <div class="pmad-grid2">
        <FormField :label="t('providers.colContext')" :error="contextError || undefined">
          <Input
            v-model="maxContextSize"
            size="sm"
            inputmode="numeric"
            :placeholder="t('providers.modelContextPlaceholder')"
            :error="contextError !== ''"
            autocomplete="off"
            spellcheck="false"
          />
        </FormField>
        <FormField :label="t('providers.advanced.maxOutputSize')" :error="outputError || undefined">
          <Input
            v-model="maxOutputSize"
            size="sm"
            inputmode="numeric"
            :placeholder="t('providers.optional')"
            :error="outputError !== ''"
            autocomplete="off"
            spellcheck="false"
          />
        </FormField>
      </div>
      <FormField group :reserve-message="false" :label="t('providers.advanced.supportEfforts')">
        <div class="pmad-efforts">
          <div v-for="(item, index) in efforts" :key="item.id" class="pmad-effort">
            <Input
              :ref="(el) => setEffortInput(item.id, el)"
              :model-value="item.value"
              size="sm"
              :aria-label="t('providers.advanced.effortLabel', { index: index + 1 })"
              autocomplete="off"
              spellcheck="false"
              @update:model-value="setEffortValue(item, $event)"
              @blur="onEffortBlur(item)"
              @keydown="onEffortKeydown($event, item)"
            />
            <button
              type="button"
              class="pmad-effort-remove"
              tabindex="-1"
              :aria-label="t('providers.advanced.removeEffort')"
              @mousedown.prevent
              @click="removeEffort(item.id)"
            >
              <Icon name="close" size="sm" />
            </button>
          </div>
          <IconButton
            size="sm"
            :label="t('providers.advanced.addEffort')"
            :tooltip="t('providers.advanced.addEffort')"
            @click="addEffort"
          >
            <Icon name="plus" size="md" />
          </IconButton>
        </div>
      </FormField>
      <FormField group :reserve-message="false" :label="t('providers.advanced.capabilities')">
        <div class="pmad-caps">
          <div v-for="cap in MANAGED_MODEL_CAPABILITIES" :key="cap" class="pmad-cap">
            <span>{{ t(CAPABILITY_LABEL_KEYS[cap]) }}</span>
            <Switch
              :model-value="enabled.has(cap)"
              :label="t(CAPABILITY_LABEL_KEYS[cap])"
              @update:model-value="setCapability(cap, $event)"
            />
          </div>
        </div>
      </FormField>
    </div>

    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('common.cancel') }}</Button>
      <Button variant="primary" @click="confirm">{{ t('common.confirm') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped src="./provider-form.css"></style>

<style scoped>
.pmad {
  gap: 0;
  padding-top: 4px;
}
.pmad :deep(.ui-form-field) {
  padding-bottom: var(--space-2);
}
.pmad :deep(.ui-form-field:last-child) {
  padding-bottom: 0;
}
.pmad-grid2 {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-3);
}
.pmad-efforts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.pmad-effort {
  position: relative;
  flex: none;
  width: 86px;
}
.pmad-effort-remove {
  position: absolute;
  top: -6px;
  right: -6px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-text);
  color: var(--color-bg);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.pmad-effort:hover .pmad-effort-remove {
  opacity: 1;
  pointer-events: auto;
}
.pmad-effort-remove :deep(svg) {
  width: 10px;
  height: 10px;
}
.pmad-caps {
  display: flex;
  flex-direction: column;
}
.pmad-cap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-6);
  min-height: 42px;
  padding: var(--space-3) 0;
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
}
</style>
