<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppCatalogProvider, AppProvider } from '../../core/api';
import { useConfirmDialog, useModelProvider } from '../../client/composables';
import { showBarToast } from '../../client/client';
import { configStore, warningsStore, modelsStore } from '../../client/stores';
import {
  adaptBaseUrlForType,
  applyCatalogDefaults,
  buildAddProviderInput,
  buildUpdateProviderInput,
  catalogModelToRow,
  emptyModelRow,
  findCatalogModel,
  flattenCatalogModels,
  importedProviderDisplayName,
  isManagedOAuthProvider,
  kimiCodingProviderFor,
  matchProviderPreset,
  presetCatalogEntry,
  presetCatalogId,
  presetDisplayName,
  presetProviderId,
  PROVIDER_PRESETS,
  PROVIDER_TYPES,
  providerDisplayName,
  providerIdFromName,
  providerModelRows,
  providerRegistryHost,
  uniqueProviderId,
  validateProviderForm,
  type ProviderFormError,
  type ProviderFormState,
  type ProviderPreset,
} from '../../core/lib';
import { Badge, Button, Dialog, IconButton, Input, Select, Spinner } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import ProviderModelTable from './ProviderModelTable.vue';
import SettingsSubpage from './SettingsSubpage.vue';
import { BlockState, ExpandToggle, formatModelContext, ModelChip, SettingsRow, SettingsSection } from './ui';

const props = defineProps<{
  mode: 'preset' | 'edit' | 'add';
  presetKey?: string;
  provider?: AppProvider;
}>();

const emit = defineEmits<{
  added: [id: string];
  saved: [id: string];
  deleting: [];
  deleted: [id: string];
  cancel: [];
}>();

const { t } = useI18n();
const {
  providers,
  addProvider,
  updateProvider,
  getProvider,
  deleteProvider,
  loadCatalogProviders,
  importCatalogProvider,
  fetchProviderModels,
} = useModelProvider();
const { catalogProviders: catalogItems, catalogState } = storeToRefs(modelsStore());
const { loadCatalogProviders: loadPresetCatalog } = modelsStore();
const { config } = storeToRefs(configStore());
const { pushWarning } = warningsStore();
const { confirm } = useConfirmDialog();

const managed = computed(
  () => props.provider !== undefined && isManagedOAuthProvider(props.provider),
);

/* ================= api.json 源（registry）托管 ================= */

const registry = computed(() => (props.mode === 'edit' ? props.provider?.registry : undefined));
const registryLocked = computed(() => managed.value || registry.value !== undefined);
const registryHost = computed(() =>
  registry.value === undefined ? '' : providerRegistryHost(registry.value.url),
);
const registryProviders = computed(() => {
  const id = registry.value?.id;
  return id === undefined ? [] : providers.value.filter((p) => p.registry?.id === id);
});
const isLastOfRegistry = computed(() => registry.value !== undefined && registryProviders.value.length <= 1);
const READONLY_MODEL_LIMIT = 10;
const registryModelsExpanded = ref(false);
const visibleRegistryModels = computed(() =>
  registryModelsExpanded.value ? form.models : form.models.slice(0, READONLY_MODEL_LIMIT),
);

/* ================= preset 元信息（新建预填 + 页头） ================= */


async function loadCatalog(): Promise<void> {
  await loadPresetCatalog();
}

const editPresetMatch = computed(() => {
  if (props.mode !== 'edit' || props.provider === undefined) return null;
  return matchProviderPreset(props.provider.id, catalogItems.value);
});

const preset = computed<ProviderPreset | undefined>(() => {
  if (props.mode === 'preset') {
    return PROVIDER_PRESETS.find((p) => p.key === props.presetKey);
  }
  return editPresetMatch.value?.preset;
});

const catalogEntry = computed(() =>
  preset.value === undefined ? undefined : presetCatalogEntry(preset.value, catalogItems.value),
);

const presetName = computed(() =>
  preset.value === undefined
    ? ''
    : presetDisplayName(preset.value, catalogEntry.value, t(preset.value.nameKey)),
);

const allCatalogProviders = ref<AppCatalogProvider[]>([]);
const catalogModels = computed(() =>
  flattenCatalogModels(allCatalogProviders.value, catalogEntry.value?.id ?? form.id.trim()),
);

async function loadAllCatalogProviders(): Promise<void> {
  const result = await loadCatalogProviders();
  if (result.kind === 'ok') allCatalogProviders.value = result.items;
}

/* ================= 表单状态（全模式统一） ================= */

const form = reactive<ProviderFormState>({
  id: '',
  displayName: '',
  type: 'openai',
  apiKey: '',
  baseUrl: '',
  models: [emptyModelRow()],
});

const contentTouched = ref(false);
const nameEdited = ref(false);

const takenIds = computed(() => new Set(providers.value.map((p) => p.id)));

function onNameInput(): void {
  nameEdited.value = true;
  if (props.mode === 'add') {
    form.id = providerIdFromName(
      form.displayName ?? '',
      new Set(providers.value.map((p) => p.id)),
    );
  }
}

const typeOptions = computed(() =>
  PROVIDER_TYPES.map((type) => ({ value: type, label: t(`providers.types.${type}`) })),
);

function fill(): void {
  if (props.mode === 'preset') {
    const p = preset.value;
    if (p === undefined) return;
    const override = kimiCodingProviderFor(p.catalogId);
    const entry = catalogEntry.value;
    form.id = uniqueProviderId(presetProviderId(p, entry), takenIds.value);
    form.displayName = presetName.value;
    form.type = override?.type ?? entry?.wireType ?? 'openai';
    form.baseUrl = override?.baseUrl ?? entry?.baseUrl ?? '';
    form.apiKey = '';
    form.models = entry !== undefined && entry.models.length > 0
      ? entry.models.map(catalogModelToRow)
      : [emptyModelRow()];
  } else if (props.mode === 'edit' && props.provider !== undefined) {
    const p = props.provider;
    form.id = p.id;
    form.displayName = p.displayName ?? p.id;
    form.type = p.type;
    form.apiKey = '';
    form.baseUrl = p.baseUrl ?? '';
    const rows = providerModelRows(p, config.value?.models);
    form.models = rows.length > 0 ? rows : [emptyModelRow()];
  } else {
    form.id = '';
    form.displayName = '';
    form.type = 'openai';
    form.apiKey = '';
    form.baseUrl = '';
    form.models = [emptyModelRow()];
  }
  contentTouched.value = false;
  nameEdited.value = false;
}

watch(
  () => props.presetKey,
  () => {
    if (props.mode === 'preset') fill();
  },
);

watch(catalogEntry, (entry, prev) => {
  if (entry === undefined || entry === prev || props.mode !== 'preset' || contentTouched.value) return;
  const p = preset.value;
  if (p === undefined) return;
  const override = kimiCodingProviderFor(p.catalogId);
  form.id = uniqueProviderId(presetProviderId(p, entry), takenIds.value);
  if (!nameEdited.value) form.displayName = presetName.value;
  form.type = override?.type ?? entry.wireType ?? 'openai';
  form.baseUrl = override?.baseUrl ?? entry.baseUrl ?? '';
  form.models = entry.models.length > 0 ? entry.models.map(catalogModelToRow) : [emptyModelRow()];
});

function onTypeChange(type: string): void {
  form.type = type;
  contentTouched.value = true;
  if (form.baseUrl.trim() !== '') {
    form.baseUrl = adaptBaseUrlForType(form.baseUrl.trim(), type);
  }
}

/* ================= apiKey 载入（edit） ================= */

const keyLoaded = ref(false);
const loadedApiKey = ref('');
async function loadApiKey(): Promise<void> {
  const p = props.provider;
  if (props.mode !== 'edit' || p === undefined || managed.value || p.hasApiKey !== true) return;
  try {
    const detail = await getProvider(p.id);
    if (detail.apiKey !== undefined && detail.apiKey !== '') {
      form.apiKey = detail.apiKey;
      loadedApiKey.value = detail.apiKey;
      keyLoaded.value = true;
    }
  } catch {
    // keep the "set — enter to replace" placeholder; saving preserves the stored key
  }
}

watch(
  () => [registry.value, props.provider, config.value?.models] as const,
  () => {
    const p = props.provider;
    if (registry.value === undefined || p === undefined) return;
    form.type = p.type;
    form.baseUrl = p.baseUrl ?? '';
    const rows = providerModelRows(p, config.value?.models);
    form.models = rows.length > 0 ? rows : [emptyModelRow()];
  },
);

onMounted(() => {
  fill();
  void loadCatalog();
  if (!managed.value) void loadAllCatalogProviders();
  void loadApiKey();
});

const FETCH_MODELS_CONTEXT_SIZE = '256000';

const fetchingModels = ref(false);
let fetchSeq = 0;
let fetchDisposed = false;

const canFetchModels = computed(
  () =>
    !registryLocked.value &&
    form.type !== 'vertexai' &&
    form.baseUrl.trim() !== '' &&
    !fetchingModels.value,
);

watch(
  () => [form.type, form.baseUrl, form.apiKey],
  () => {
    fetchSeq += 1;
    fetchingModels.value = false;
  },
);

onUnmounted(() => {
  fetchDisposed = true;
  fetchSeq += 1;
  fetchingModels.value = false;
});

async function runFetchModels(): Promise<void> {
  if (!canFetchModels.value) return;
  if (props.mode === 'edit' && form.apiKey.trim() === '' && !keyLoaded.value) {
    await loadApiKey();
    if (fetchDisposed) return;
  }
  const seq = ++fetchSeq;
  fetchingModels.value = true;
  try {
    const result = await fetchProviderModels({
      type: form.type,
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      ...(props.mode === 'edit' && props.provider !== undefined
        ? { providerId: props.provider.id }
        : {}),
    });
    if (seq !== fetchSeq) return;
    if (!result.ok) {
      pushWarning({
        severity: 'error',
        title:
          result.kind === 'http'
            ? result.status !== undefined
              ? t('providers.fetchModels.error.http', { status: result.status })
              : t('providers.fetchModels.error.request')
            : t(`providers.fetchModels.error.${result.kind}`),
        ...(result.detail !== undefined && result.detail !== ''
          ? { message: result.detail }
          : {}),
      });
      return;
    }
    if (result.models.length === 0) {
      showBarToast({ tone: 'info', title: t('providers.fetchModels.empty') });
      return;
    }
    const existing = new Set(
      form.models.map((row) => row.model.trim()).filter((id) => id !== ''),
    );
    const adding = result.models.filter((m) => !existing.has(m.id));
    if (adding.length === 0) {
      showBarToast({ tone: 'info', title: t('providers.fetchModels.noNew') });
      return;
    }
    const kept = form.models.filter(
      (row) =>
        row.model.trim() !== '' ||
        row.maxContextSize.trim() !== '' ||
        row.displayName.trim() !== '',
    );
    form.models = [
      ...kept,
      ...adding.map((m) => {
        const row = { ...emptyModelRow(), model: m.id };
        const match = findCatalogModel(catalogModels.value, m.id);
        const filled = match === undefined ? row : applyCatalogDefaults(row, match, { capabilities: true });
        return filled.maxContextSize === ''
          ? { ...filled, maxContextSize: FETCH_MODELS_CONTEXT_SIZE }
          : filled;
      }),
    ];
    contentTouched.value = true;
    showBarToast({
      tone: 'success',
      title: t('providers.fetchModels.done', { count: adding.length }),
    });
  } finally {
    if (seq === fetchSeq) fetchingModels.value = false;
  }
}

/* ================= 提交 / 删除 ================= */

const validationError = ref<ProviderFormError | null>(null);
const submitting = ref(false);
const confirmingDelete = ref(false);
const deleting = ref(false);

const formRoot = ref<HTMLElement>();
function showValidationError(code: ProviderFormError): void {
  validationError.value = code;
  void nextTick(() =>
    formRoot.value
      ?.querySelector<HTMLElement>('.provider-form__error, .pmt-error, [aria-invalid="true"]')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
  );
}

function showError(message: string): void {
  showBarToast({ tone: 'danger', title: message });
}

const modelTableError = computed(() => {
  const code = validationError.value;
  if (code !== 'modelRequired' && code !== 'contextSizeRequired' && code !== 'contextSizeInvalid') {
    return null;
  }
  const index = form.models.findIndex((row) => {
    if (code === 'modelRequired') return row.model.trim() === '';
    if (row.model.trim() === '') return false;
    const size = row.maxContextSize.trim();
    if (code === 'contextSizeRequired') return size === '';
    return size !== '' && (!/^\d+$/.test(size) || Number(size) < 1);
  });
  if (index < 0) return null;
  return {
    row: index,
    field: code === 'modelRequired' ? ('model' as const) : ('maxContextSize' as const),
    message: t(`providers.error.${code}`),
  };
});

const nameError = computed(() => {
  const code = validationError.value;
  return code === 'nameRequired' || code === 'idRequired' || code === 'idInvalid'
    ? t(`providers.error.${code}`)
    : '';
});

const apiKeyPlaceholder = computed(() => {
  if (managed.value) return t('providers.apiKeyManaged');
  if (props.mode === 'edit' && props.provider?.hasApiKey === true) return t('providers.apiKeySet');
  return 'sk-…';
});

async function submit(): Promise<void> {
  if (submitting.value) return;
  const invalid = validateProviderForm(form, {
    requireApiKey: props.mode !== 'edit',
    requireBaseUrl: true,
    editing: props.mode === 'edit',
  });
  if (invalid !== null) return showValidationError(invalid);

  validationError.value = null;
  submitting.value = true;
  try {
    if (props.mode === 'preset') {
      const p = preset.value;
      if (p === undefined) return;
      const id = form.id.trim();
      if (!contentTouched.value && kimiCodingProviderFor(p.catalogId) === null) {
        const displayName = importedProviderDisplayName(form.displayName ?? '', id, {
          existing: false,
          nameEdited: nameEdited.value,
        });
        const message = await importCatalogProvider({
          catalogId: presetCatalogId(p, catalogItems.value),
          apiKey: form.apiKey.trim(),
          ...(id === p.catalogId ? {} : { id }),
          ...(displayName === undefined ? {} : { displayName }),
        });
        if (message !== null) return showError(message);
      } else {
        const message = await addProvider(buildAddProviderInput(form));
        if (message !== null) return showError(message);
      }
      showBarToast({ tone: 'success', title: t('providers.added') });
      emit('added', id);
      return;
    }
    if (props.mode === 'add') {
      const message = await addProvider(buildAddProviderInput(form));
      if (message !== null) return showError(message);
      showBarToast({ tone: 'success', title: t('providers.added') });
      emit('added', form.id.trim());
      return;
    }
    const p = props.provider;
    if (p === undefined) return;
    const configuredDefault = config.value?.providers?.[p.id]?.defaultModel;
    const message = await updateProvider(
      p.id,
      buildUpdateProviderInput(form, p, {
        includeBlankApiKey: keyLoaded.value,
        existingDefaultModel: configuredDefault,
      }),
    );
    if (message !== null) return showError(message);
    const keyChanged = registry.value !== undefined && form.apiKey.trim() !== loadedApiKey.value;
    showBarToast({
      tone: 'success',
      title: keyChanged
        ? t('providers.registry.keySaved', { count: registryProviders.value.length })
        : t('providers.saved'),
    });
    emit('saved', form.id.trim());
  } finally {
    submitting.value = false;
  }
}

async function requestDelete(): Promise<void> {
  const p = props.provider;
  if (p === undefined || deleting.value) return;
  if (registry.value === undefined) {
    confirmingDelete.value = true;
    return;
  }
  const name = providerDisplayName(p.id, t, [p]);
  const host = registryHost.value;
  const ok = await confirm({
    title: t('providers.deleteProvider'),
    message: isLastOfRegistry.value
      ? t('providers.registry.deleteLastConfirm', { name, host })
      : t('providers.registry.deleteConfirm', { name, count: persistedModelCount.value, host }),
    confirmLabel: t('providers.registry.deleteConfirmYes'),
    variant: 'danger',
  });
  if (ok) await confirmDelete();
}

async function confirmDelete(): Promise<void> {
  const p = props.provider;
  if (p === undefined || deleting.value) return;
  deleting.value = true;
  emit('deleting');
  try {
    const result = await deleteProvider(p.id);
    if (result === null) {
      confirmingDelete.value = false;
      return;
    }
    emit('deleted', p.id);
  } finally {
    deleting.value = false;
  }
}

const persistedModelCount = computed(() => {
  const p = props.provider;
  if (p === undefined) return 0;
  return providerModelRows(p, config.value?.models).length;
});

const editTitle = computed(() =>
  props.provider === undefined ? '' : providerDisplayName(props.provider.id, t, [props.provider]),
);
</script>

<template>
  <component
    :is="props.mode === 'edit' ? SettingsSubpage : 'div'"
    v-bind="
      props.mode === 'edit'
        ? { parentTitle: t('settings.tabs.providers'), title: editTitle }
        : {}
    "
    @back="emit('cancel')"
  >
    <template v-if="props.mode === 'edit' && props.provider !== undefined" #lead>
      <ProviderBrandIcon :id="props.provider.id" :base-url="props.provider.baseUrl" size="sm" />
    </template>
    <template v-if="props.mode === 'edit' && props.provider !== undefined" #title-trail>
      <Badge size="sm">{{ props.provider.type }}</Badge>
    </template>

    <div ref="formRoot" class="pf provider-form">
      <div class="provider-form__field">
        <label class="provider-form__label">{{ t('providers.fieldId') }}<span class="provider-form__req">*</span></label>
        <Input
          v-model="form.displayName"
          size="sm"
          placeholder="My OpenAI"
          :disabled="managed"
          :error="nameError !== ''"
          autocomplete="off"
          spellcheck="false"
          @input="onNameInput"
        />
        <p v-if="nameError !== ''" class="provider-form__error">{{ nameError }}</p>
      </div>

      <div v-if="registry === undefined" class="provider-form__field">
        <label class="provider-form__label">
          {{ t('providers.fieldType') }}<span class="provider-form__req">*</span>
        </label>
        <Select
          :model-value="form.type"
          :options="typeOptions"
          :disabled="registryLocked"
          size="sm"
          @update:model-value="onTypeChange"
        />
      </div>

      <div class="provider-form__field">
        <label class="provider-form__label">{{ t('providers.fieldApiKey') }}<span class="provider-form__req">*</span></label>
        <Input
          v-model="form.apiKey"
          size="sm"
          type="password"
          show-password
          :show-password-label="t('providers.showApiKey')"
          :hide-password-label="t('providers.hideApiKey')"
          :placeholder="apiKeyPlaceholder"
          :disabled="managed"
          :error="validationError === 'apiKeyRequired'"
          autocomplete="off"
          spellcheck="false"
        />
        <p v-if="validationError === 'apiKeyRequired'" class="provider-form__error">{{ t('providers.error.apiKeyRequired') }}</p>
        <p v-else-if="registry !== undefined && registryProviders.length > 1" class="provider-form__help">
          {{ t('providers.registry.keyShared', { host: registryHost, count: registryProviders.length }) }}
        </p>
      </div>

      <div v-if="registry === undefined" class="provider-form__field">
        <label class="provider-form__label">
          {{ t('providers.fieldBaseUrl') }}<span class="provider-form__req">*</span>
        </label>
        <Input
          v-model="form.baseUrl"
          size="sm"
          :placeholder="t('providers.baseUrlPlaceholder')"
          :disabled="registryLocked"
          :error="validationError === 'baseUrlRequired'"
          autocomplete="off"
          spellcheck="false"
          @input="contentTouched = true"
        />
        <p v-if="validationError === 'baseUrlRequired'" class="provider-form__error">{{ t('providers.error.baseUrlRequired') }}</p>
      </div>

      <div v-if="registry === undefined" class="provider-form__field">
        <div class="provider-form__label">
          {{ t('providers.fieldModels') }}<span class="provider-form__req">*</span>
          <span class="provider-form__hint-inline">{{ t('providers.modelCount', { count: form.models.length }, form.models.length) }}</span>
          <span class="provider-form__spacer" />
          <button
            v-if="!registryLocked"
            type="button"
            class="provider-form__ghost"
            :class="{ 'is-loading': fetchingModels }"
            :disabled="!canFetchModels"
            :title="form.type === 'vertexai' ? t('providers.fetchModels.unsupportedType') : undefined"
            @click="runFetchModels"
          >
            <Spinner v-if="fetchingModels" size="xs" />
            {{ t('providers.fetchModels.button') }}
          </button>
        </div>
        <BlockState
          v-if="props.mode === 'preset' && catalogState === 'loading'"
          status="loading"
        />
        <BlockState
          v-else-if="props.mode === 'preset' && catalogState === 'error'"
          status="error"
          :title="t('providers.catalog.loadError')"
          :retry-label="t('providers.catalog.retry')"
          @retry="loadCatalog"
        />
        <ProviderModelTable
          v-else
          v-model="form.models"
          :managed="registryLocked"
          :catalog-models="catalogModels"
          :error="modelTableError"
          @change="contentTouched = true"
        />
      </div>

      <SettingsSection
        v-if="registry !== undefined"
        class="pf-source"
        :title="t('providers.registry.sourceTitle')"
        :description="t('providers.registry.sourceDesc', { host: registryHost })"
      >
        <SettingsRow :label="t('providers.fieldType')">
          <template #trail>
            <span class="pf-source-value">{{ t(`providers.types.${form.type}`) }}</span>
          </template>
        </SettingsRow>
        <SettingsRow :label="t('providers.fieldBaseUrl')">
          <template #trail>
            <span class="pf-source-value">{{ form.baseUrl }}</span>
          </template>
        </SettingsRow>
        <div class="pf-source-models">
          <div class="pf-source-models-title">
            {{ t('providers.fieldModels') }}（{{ form.models.length }}）
          </div>
          <div class="pf-source-chips">
            <ModelChip
              v-for="row in visibleRegistryModels"
              :key="row.model"
              :name="row.model"
              :context="formatModelContext(row.maxContextSize) || undefined"
            />
          </div>
          <ExpandToggle
            v-if="form.models.length > READONLY_MODEL_LIMIT"
            :expanded="registryModelsExpanded"
            :label="registryModelsExpanded ? t('providers.collapseModels') : t('providers.expandAllModels', { count: form.models.length })"
            @update:expanded="registryModelsExpanded = $event"
          />
        </div>
      </SettingsSection>

      <div class="provider-form__foot">
        <Button v-if="props.mode === 'edit'" variant="secondary" danger :disabled="deleting" @click="requestDelete">
          {{ t('providers.deleteProvider') }}
        </Button>
        <span class="provider-form__spacer" />
        <Button variant="secondary" @click="emit('cancel')">{{ t('common.cancel') }}</Button>
        <Button variant="primary" :disabled="submitting" @click="submit">
          {{ t('providers.save') }}
        </Button>
      </div>
    </div>

    <Dialog
      :open="confirmingDelete"
      :title="t('providers.deleteProvider')"
      size="sm"
      @close="confirmingDelete = false"
    >
      <p class="pf-delete-msg">
        {{ t('providers.deleteConfirm', { id: editTitle, count: persistedModelCount }) }}
      </p>
      <template #foot>
        <Button variant="secondary" :disabled="deleting" @click="confirmingDelete = false">
          {{ t('common.cancel') }}
        </Button>
        <Button variant="primary" danger :disabled="deleting" @click="confirmDelete">
          {{ t('providers.deleteConfirmYes') }}
        </Button>
      </template>
    </Dialog>
  </component>
</template>

<style scoped src="./provider-form.css"></style>

<style scoped>
.provider-form__ghost.is-loading:disabled { color: var(--color-text-muted); }
.pf-delete-msg {
  margin: 0;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.pf-source {
  margin-top: var(--space-6);
}
.pf-source-value {
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
  word-break: break-all;
}
.pf-source-models {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
.pf-source-models-title {
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.pf-source-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
}
</style>
