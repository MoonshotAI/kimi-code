<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppCatalogModel } from '../../core/api';
import {
  applyCatalogDefaults,
  emptyModelRow,
  findCatalogModel,
  type ModelRow,
} from '../../core/lib';
import { Icon, IconButton, Input } from '../../ui';
import ProviderModelAdvancedDialog from './ProviderModelAdvancedDialog.vue';
import { ExpandToggle } from './ui';

const CATALOG_FILL_DELAY_MS = 300;
const COLLAPSED_ROW_COUNT = 10;

interface ModelTableError {
  row: number;
  field: 'model' | 'maxContextSize';
  message: string;
}

const props = withDefaults(
  defineProps<{
    managed?: boolean;
    catalogModels?: readonly AppCatalogModel[];
    error?: ModelTableError | null;
  }>(),
  { managed: false, catalogModels: () => [], error: null },
);

const rows = defineModel<ModelRow[]>({ required: true });
const emit = defineEmits<{ change: [] }>();

const { t } = useI18n();

const rowKeys = new WeakMap<ModelRow, number>();
const freshRows = new WeakSet<ModelRow>();
let rowKeySeq = 0;
function rowKey(row: ModelRow): number {
  let key = rowKeys.get(row);
  if (key === undefined) {
    key = ++rowKeySeq;
    rowKeys.set(row, key);
    if (row.model.trim() === '') freshRows.add(row);
  }
  return key;
}

const expanded = ref(false);
const collapsible = computed(() => rows.value.length > COLLAPSED_ROW_COUNT);
const showAll = computed(
  () => expanded.value || (props.error !== null && props.error.row >= COLLAPSED_ROW_COUNT),
);
const visibleRows = computed(() =>
  showAll.value ? rows.value : rows.value.slice(0, COLLAPSED_ROW_COUNT),
);
const visibleEntries = computed(() => visibleRows.value.map((row, index) => ({ row, index })));

const rootRef = ref<HTMLElement | null>(null);

async function addRow(): Promise<void> {
  rows.value = [...rows.value, emptyModelRow()];
  expanded.value = true;
  emit('change');
  await nextTick();
  const inputs = rootRef.value?.querySelectorAll<HTMLInputElement>('input[data-pmt-model]');
  inputs?.[inputs.length - 1]?.focus();
}

function removeRow(row: ModelRow): void {
  if (rows.value.length <= 1) return;
  rows.value = rows.value.filter((item) => item !== row);
  emit('change');
}

const fillTimers = new Map<ModelRow, ReturnType<typeof setTimeout>>();

function fillFromCatalog(row: ModelRow): void {
  const match = findCatalogModel(props.catalogModels, row.model);
  if (match === undefined) return;
  Object.assign(row, applyCatalogDefaults(row, match, { capabilities: freshRows.has(row) }));
}

function cancelFill(row: ModelRow): boolean {
  const pending = fillTimers.get(row);
  if (pending === undefined) return false;
  clearTimeout(pending);
  fillTimers.delete(row);
  return true;
}

function onModelInput(row: ModelRow): void {
  emit('change');
  cancelFill(row);
  fillTimers.set(
    row,
    setTimeout(() => {
      fillTimers.delete(row);
      fillFromCatalog(row);
    }, CATALOG_FILL_DELAY_MS),
  );
}

onBeforeUnmount(() => {
  for (const timer of fillTimers.values()) clearTimeout(timer);
  fillTimers.clear();
});

const editingRow = ref<ModelRow | null>(null);

function openAdvanced(row: ModelRow): void {
  if (cancelFill(row)) fillFromCatalog(row);
  editingRow.value = row;
}

function closeAdvanced(): void {
  editingRow.value = null;
}

function confirmAdvanced(
  patch: Pick<ModelRow, 'model' | 'maxContextSize' | 'maxOutputSize' | 'supportEfforts' | 'capabilities'>,
): void {
  const row = editingRow.value;
  if (row === null) return;
  cancelFill(row);
  Object.assign(row, patch);
  freshRows.delete(row);
  editingRow.value = null;
  emit('change');
}
</script>

<template>
  <div ref="rootRef" class="pmt">
    <div class="pmt-grid pmt-head">
      <span>{{ t('providers.colModelId') }}<span class="req"> *</span></span>
      <span>{{ t('providers.colContext') }}<span class="req"> *</span></span>
      <span>{{ t('providers.colDisplayName') }}</span>
      <span />
    </div>
    <div v-for="{ row, index } in visibleEntries" :key="rowKey(row)" class="pmt-row">
      <div class="pmt-grid">
        <Input
          v-model="row.model"
          data-pmt-model
          size="sm"
          :placeholder="t('providers.modelIdPlaceholder')"
          :disabled="managed"
          :error="error?.row === index && error.field === 'model'"
          autocomplete="off"
          spellcheck="false"
          @input="onModelInput(row)"
        />
        <Input
          v-model="row.maxContextSize"
          size="sm"
          inputmode="numeric"
          :placeholder="t('providers.modelContextPlaceholder')"
          :disabled="managed"
          :error="error?.row === index && error.field === 'maxContextSize'"
          autocomplete="off"
          spellcheck="false"
          @input="emit('change')"
        />
        <Input
          v-model="row.displayName"
          size="sm"
          :placeholder="t('providers.modelNamePlaceholder')"
          :disabled="managed"
          autocomplete="off"
          spellcheck="false"
          @input="emit('change')"
        />
        <span v-if="!managed" class="pmt-actions">
          <IconButton
            size="sm"
            :label="t('providers.advanced.button')"
            :tooltip="t('providers.advanced.button')"
            @click="openAdvanced(row)"
          >
            <Icon name="sliders" size="sm" />
          </IconButton>
          <IconButton
            size="sm"
            :label="t('providers.removeModel')"
            :tooltip="t('providers.removeModel')"
            :disabled="rows.length <= 1"
            @click="removeRow(row)"
          >
            <Icon name="trash" size="sm" />
          </IconButton>
        </span>
        <span v-else />
      </div>
      <p v-if="error?.row === index" class="pmt-error">{{ error.message }}</p>
    </div>
    <div v-if="collapsible" class="pmt-fold">
      <ExpandToggle
        :expanded="showAll"
        :label="showAll ? t('providers.collapseModels') : t('providers.expandAllModels', { count: rows.length })"
        @update:expanded="expanded = $event"
      />
    </div>
    <div v-if="!managed">
      <button type="button" class="provider-form__ghost" @click="addRow">
        <Icon name="plus" size="md" />
        {{ t('providers.addModel') }}
      </button>
    </div>
    <ProviderModelAdvancedDialog
      :open="editingRow !== null"
      :row="editingRow"
      @close="closeAdvanced"
      @confirm="confirmAdvanced"
    />
  </div>
</template>

<style scoped src="./provider-form.css"></style>

<style scoped>
.pmt { display: flex; flex-direction: column; gap: var(--space-2); }
.pmt-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pmt-grid {
  display: grid;
  grid-template-columns: 260px 140px minmax(0, 1fr) 56px;
  gap: var(--space-2);
  align-items: center;
}
.pmt-head {
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.pmt-error {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-danger);
}
.pmt-fold { padding: 2px 0; }
.pmt-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
.req { color: var(--color-danger); }

@media (max-width: 640px) {
  .pmt-grid { grid-template-columns: minmax(0, 1fr) auto; }
}
</style>
