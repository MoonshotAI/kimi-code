<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppCatalogProvider, AppProvider } from '../../core/api';
import { useConfirmDialog, useProviderRegistryActions, useModelProvider } from '../../client/composables';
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
  validateProviderForm,
  type ProviderFormError,
  type ProviderFormState,
  type ProviderPreset,
} from '../../core/lib';
import { Badge, Banner, Button, Dialog, Icon, IconButton, Input, Select, Spinner } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import ProviderIdField from './ProviderIdField.vue';
import ProviderModelTable from './ProviderModelTable.vue';
import SettingsSubpage from './SettingsSubpage.vue';
import { ExpandToggle } from './ui';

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
  importCustomRegistry,
  fetchProviderModels,
} = useModelProvider();
const { catalogProviders: catalogItems, catalogState } = storeToRefs(modelsStore());
const { loadCatalogProviders: loadPresetCatalog } = modelsStore();
const { config } = storeToRefs(configStore());
const { pushWarning } = warningsStore();
const { confirm } = useConfirmDialog();
const { deleteProviderRegistry } = useProviderRegistryActions();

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
const registryModelCount = computed(() =>
  registryProviders.value.reduce(
    (total, p) => total + providerModelRows(p, config.value?.models).length,
    0,
  ),
);

const hiddenOpen = ref(false);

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
const idEdited = ref(false);

const existingProvider = computed(() => {
  const id = form.id.trim();
  return providers.value.find((p) => p.id === id);
});

function onIdEdited(): void {
  idEdited.value = true;
}

function onIdCancel(): void {
  idEdited.value = false;
  if (validationError.value === 'idRequired' || validationError.value === 'idInvalid') {
    validationError.value = null;
    error.value = '';
  }
  if (props.mode === 'add') {
    form.id = providerIdFromName(
      form.displayName ?? '',
      new Set(providers.value.map((p) => p.id)),
    );
    return;
  }
  if (props.mode === 'preset' && preset.value !== undefined) {
    form.id = presetProviderId(preset.value, catalogEntry.value);
  }
}

function onNameInput(): void {
  nameEdited.value = true;
  if (props.mode === 'add' && !idEdited.value) {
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
    form.id = presetProviderId(p, entry);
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
  idEdited.value = false;
}

watch(
  () => props.presetKey,
  () => {
    if (props.mode === 'preset') fill();
  },
);

watch(catalogEntry, (entry, prev) => {
  if (entry === undefined || entry === prev || props.mode !== 'preset' || contentTouched.value || idEdited.value) return;
  const p = preset.value;
  if (p === undefined) return;
  const override = kimiCodingProviderFor(p.catalogId);
  if (form.id === p.catalogId && !idEdited.value) form.id = presetProviderId(p, entry);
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
      pushWarning({ severity: 'info', title: t('providers.fetchModels.empty') });
      return;
    }
    const existing = new Set(
      form.models.map((row) => row.model.trim()).filter((id) => id !== ''),
    );
    const adding = result.models.filter((m) => !existing.has(m.id));
    if (adding.length === 0) {
      pushWarning({ severity: 'info', title: t('providers.fetchModels.noNew') });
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
    pushWarning({
      severity: 'success',
      title: t('providers.fetchModels.done', { count: adding.length }),
    });
  } finally {
    if (seq === fetchSeq) fetchingModels.value = false;
  }
}

/* ================= 提交 / 删除 ================= */

const error = ref('');
const validationError = ref<ProviderFormError | null>(null);
const submitting = ref(false);
const confirmingDelete = ref(false);
const deleting = ref(false);
const restoring = ref(false);
const showApiKey = ref(false);

const errorBox = ref<HTMLElement>();
function showError(message: string, code: ProviderFormError | null = null): void {
  error.value = message;
  validationError.value = code;
  void nextTick(() => errorBox.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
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

const idError = computed(() =>
  validationError.value === 'idRequired' || validationError.value === 'idInvalid'
    ? t(`providers.error.${validationError.value}`)
    : '',
);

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
  if (invalid !== null) return showError(t(`providers.error.${invalid}`), invalid);

  error.value = '';
  validationError.value = null;
  submitting.value = true;
  try {
    if (props.mode === 'preset') {
      const p = preset.value;
      if (p === undefined) return;
      const id = form.id.trim();
      if (!contentTouched.value && !idEdited.value && kimiCodingProviderFor(p.catalogId) === null) {
        const displayName = importedProviderDisplayName(form.displayName ?? '', id, {
          existing: existingProvider.value !== undefined,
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
      pushWarning({ severity: 'success', title: t('providers.added') });
      emit('added', id);
      return;
    }
    if (props.mode === 'add') {
      const message = await addProvider(buildAddProviderInput(form));
      if (message !== null) return showError(message);
      pushWarning({ severity: 'success', title: t('providers.added') });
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
    pushWarning({
      severity: 'success',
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
  const id = providerDisplayName(p.id, t, [p]);
  const ok = await confirm({
    title: t('providers.deleteProvider'),
    message: isLastOfRegistry.value
      ? t('providers.registry.deleteLastConfirm', { id })
      : t('providers.registry.deleteConfirm', { id }),
    confirmLabel: t('providers.deleteConfirmYes'),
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

async function confirmRemoveRegistry(): Promise<void> {
  const p = props.provider;
  const r = registry.value;
  if (p === undefined || r === undefined || deleting.value) return;
  const ok = await confirm({
    title: t('providers.registry.remove'),
    message: t('providers.registry.removeConfirm', { count: registryProviders.value.length, models: registryModelCount.value }),
    confirmLabel: t('providers.registry.removeConfirmYes'),
    variant: 'danger',
  });
  if (!ok) return;
  deleting.value = true;
  emit('deleting');
  try {
    if (!(await deleteProviderRegistry(r.id))) return;
    pushWarning({ severity: 'success', title: t('providers.registry.removed', { host: registryHost.value }) });
    emit('deleted', p.id);
  } finally {
    deleting.value = false;
  }
}

async function restoreRegistry(): Promise<void> {
  const r = registry.value;
  if (r === undefined || restoring.value) return;
  restoring.value = true;
  try {
    const result = await importCustomRegistry({ url: r.url });
    if (typeof result === 'string') return showError(result);
    pushWarning({ severity: 'success', title: t('providers.registry.restored', { count: r.excluded.length }) });
  } finally {
    restoring.value = false;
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
      <Badge variant="neutral" size="sm">{{ props.provider.type }}</Badge>
      <Badge v-if="registry !== undefined" variant="neutral" size="sm">
        {{ t('providers.registry.badge', { host: registryHost }) }}
      </Badge>
    </template>

    <div class="pf">
      <div v-if="error" ref="errorBox">
        <Banner variant="danger">
          <template #icon><Icon name="exclamation" size="md" /></template>
          {{ error }}
        </Banner>
      </div>

      <div v-if="preset !== undefined" class="pf-brand">
        <ProviderBrandIcon :id="preset.catalogId" size="sm" />
        <span class="pf-brand-name">{{ presetName }}</span>
        <span class="pf-brand-tag">{{ t(preset.tagKey) }}</span>
        <Badge v-if="registry !== undefined" variant="neutral" size="sm">{{ t('providers.registry.badge', { host: registryHost }) }}</Badge>
      </div>

      <Banner v-if="registry !== undefined" variant="info">
        <span class="pf-registry-banner">
          <span>{{ t('providers.registry.managedBy', { host: registryHost }) }}</span>
          <template v-if="registry.excluded.length > 0">
            <ExpandToggle
              class="pf-registry-toggle"
              :expanded="hiddenOpen"
              :label="t('providers.registry.showHidden', { count: registry.excluded.length })"
              @update:expanded="hiddenOpen = $event"
            />
            <span v-if="hiddenOpen" class="pf-registry-hidden">
              <span class="pf-registry-hidden-list">
                <span v-for="id in registry.excluded" :key="id">{{ id }}</span>
              </span>
              <Button variant="outline" size="xs" :loading="restoring" @click="restoreRegistry">
                {{ t('providers.registry.restore') }}
              </Button>
            </span>
          </template>
        </span>
      </Banner>

      <div class="pf-field">
        <label class="pf-label">{{ t('providers.fieldId') }}<span class="req"> *</span></label>
        <Input
          v-model="form.displayName"
          size="sm"
          placeholder="My OpenAI"
          :disabled="managed"
          :error="validationError === 'nameRequired'"
          autocomplete="off"
          spellcheck="false"
          @input="onNameInput"
        />
        <p v-if="validationError === 'nameRequired'" class="pf-error">{{ t('providers.error.nameRequired') }}</p>
        <ProviderIdField
          v-if="!managed"
          v-model="form.id"
          :editable="props.mode !== 'edit'"
          :error="idError"
          @edited="onIdEdited"
          @cancel="onIdCancel"
        />
      </div>

      <div class="pf-field">
        <label class="pf-label">
          {{ t('providers.fieldType') }}<span class="req"> *</span>
          <span v-if="registry !== undefined" class="pf-hint-inline">{{ t('providers.registry.lockedHint') }}</span>
        </label>
        <Select
          :model-value="form.type"
          :options="typeOptions"
          :disabled="registryLocked"
          size="sm"
          @update:model-value="onTypeChange"
        />
      </div>

      <div class="pf-field">
        <label class="pf-label">{{ t('providers.fieldApiKey') }}<span class="req"> *</span></label>
        <div class="pf-key-wrap">
          <Input
            v-model="form.apiKey"
            size="sm"
            :type="showApiKey ? 'text' : 'password'"
            :placeholder="apiKeyPlaceholder"
            :disabled="managed"
            :error="validationError === 'apiKeyRequired'"
            autocomplete="off"
            spellcheck="false"
          />
          <IconButton
            v-if="!managed"
            class="pf-key-eye"
            size="sm"
            :label="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            :tooltip="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            @click="showApiKey = !showApiKey"
          >
            <Icon :name="showApiKey ? 'eye-off' : 'eye'" size="sm" />
          </IconButton>
        </div>
        <p v-if="validationError === 'apiKeyRequired'" class="pf-error">{{ t('providers.error.apiKeyRequired') }}</p>
        <div v-if="registry !== undefined && registryProviders.length > 1" class="pf-help">
          {{ t('providers.registry.keyShared') }}
        </div>
      </div>

      <div class="pf-field">
        <label class="pf-label">
          {{ t('providers.fieldBaseUrl') }}<span class="req"> *</span>
          <span v-if="registry !== undefined" class="pf-hint-inline">{{ t('providers.registry.lockedHint') }}</span>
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
        <p v-if="validationError === 'baseUrlRequired'" class="pf-error">{{ t('providers.error.baseUrlRequired') }}</p>
      </div>

      <div class="pf-field">
        <div class="pf-label">
          {{ t('providers.fieldModels') }}<span class="req"> *</span>
          <span class="pf-hint-inline">{{ t('providers.modelCount', { count: form.models.length }) }}</span>
          <span class="spacer" />
          <Button
            v-if="!registryLocked"
            variant="outline"
            size="xs"
            :loading="fetchingModels"
            :disabled="!canFetchModels"
            :title="form.type === 'vertexai' ? t('providers.fetchModels.unsupportedType') : undefined"
            @click="runFetchModels"
          >
            {{ t('providers.fetchModels.button') }}
          </Button>
        </div>
        <div v-if="props.mode === 'preset' && catalogState === 'loading'" class="pf-pool-state">
          <Spinner size="sm" />
        </div>
        <div v-else-if="props.mode === 'preset' && catalogState === 'error'" class="pf-pool-state">
          <Banner variant="danger">{{ t('providers.catalog.loadError') }}</Banner>
          <Button variant="secondary" @click="loadCatalog">{{ t('providers.catalog.retry') }}</Button>
        </div>
        <ProviderModelTable
          v-else
          v-model="form.models"
          :managed="registryLocked"
          :catalog-models="catalogModels"
          :error="modelTableError"
          @change="contentTouched = true"
        />
      </div>

      <div class="pf-foot">
        <Button v-if="props.mode === 'edit'" variant="secondary" danger :disabled="deleting" @click="requestDelete">
          {{ t('providers.deleteProvider') }}
        </Button>
        <Button v-if="registry !== undefined" variant="secondary" danger :disabled="deleting" @click="confirmRemoveRegistry">
          {{ t('providers.registry.remove') }}
        </Button>
        <span class="spacer" />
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

<style scoped>
.pf { display: flex; flex-direction: column; gap: var(--space-4); }

.pf-brand {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.pf-brand-name {
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.pf-brand-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border-radius: var(--radius-full);
  background: var(--color-accent-soft);
  color: var(--color-link);
  font-size: 11px;
}

.pf-field { display: flex; flex-direction: column; gap: var(--space-1); }
.pf-label {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.req { color: var(--color-danger); }
.pf-hint-inline {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}
.pf-error {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-danger);
}
.pf-key-wrap { position: relative; }
.pf-key-wrap :deep(.ui-input) { padding-right: calc(var(--icon-button-sm) + var(--space-2)); }
.pf-key-eye { position: absolute; right: var(--space-1); top: 50%; transform: translateY(-50%); }

.pf-pool-state {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) 0;
}

.pf-label .spacer { flex: 1; }

.pf-foot {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding-top: var(--space-4);
  padding-bottom: var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
  box-shadow: 0 var(--space-5) 0 var(--color-bg);
}
.pf-foot .spacer { flex: 1; }
.pf-foot > * { flex-shrink: 0; }
.pf-delete-msg {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
}
.pf-help {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.pf-registry-banner {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.pf-registry-toggle { align-self: flex-start; }
.pf-registry-hidden {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.pf-registry-hidden-list {
  display: flex;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
  gap: var(--space-1) var(--space-2);
  font-size: var(--text-xs);
}
</style>
