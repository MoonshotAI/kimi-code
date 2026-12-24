<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppCatalogProvider } from '../../core/api';
import {
  buildAddProviderInput,
  catalogModelToRow,
  catalogNameToProviderId,
  flattenCatalogModels,
  importedProviderDisplayName,
  kimiCodingProviderFor,
  presetCatalogEntry,
  presetDisplayName,
  PROVIDER_ID_PATTERN,
  PROVIDER_PRESETS,
  providerDisplayName,
  type ModelRow,
} from '../../core/lib';
import { warningsStore, modelsStore } from '../../client/stores';
import { useModelProvider } from '../../client/composables';
import { splitSearchMatches } from '../../lib/highlightMatch';
import { Banner, Button, Icon, IconButton, Input, isImeKeyEvent, Link, Select } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import ProviderForm from './ProviderForm.vue';
import ProviderIdField from './ProviderIdField.vue';
import ProviderModelTable from './ProviderModelTable.vue';
import { BackLink, BlockState, InlineNotice, ListSectionSkeleton, SettingsRow, SettingsSection } from './ui';
import { SettingsSubpageDepthKey } from './useSettingsSubpage';

const emit = defineEmits<{
  added: [id: string];
  cancel: [];
}>();

type Source = 'preset' | 'catalog' | 'registry' | 'manual';

const PRESET_VALUE_PREFIX = 'preset:';

const { t, te } = useI18n();
const {
  providers,
  addProvider,
  updateProvider,
  loadCatalogProviders,
  importCatalogProvider,
  importCustomRegistry,
} = useModelProvider();
const { catalogProviders: presetCatalogItems, catalogState: presetCatalogState } = storeToRefs(modelsStore());
const { loadCatalogProviders: loadPresetCatalog } = modelsStore();
const { pushWarning } = warningsStore();

const subpageDepth = inject(SettingsSubpageDepthKey, null);
const backRef = ref<InstanceType<typeof BackLink>>();

const source = ref<Source>('preset');
const presetKey = ref<string>(PROVIDER_PRESETS[0]?.key ?? '');

function selectSource(next: Source): void {
  source.value = next;
}

function selectPreset(key: string): void {
  presetKey.value = key;
  source.value = 'preset';
}

const visiblePresets = computed(() => {
  if (presetCatalogState.value !== 'ready') return PROVIDER_PRESETS;
  return PROVIDER_PRESETS.filter(
    (p) => presetCatalogEntry(p, presetCatalogItems.value) !== undefined,
  );
});

watch(
  visiblePresets,
  (presets) => {
    if (presets.some((p) => p.key === presetKey.value)) return;
    if (presets.length > 0) selectPreset(presets[0]!.key);
    else selectSource('manual');
  },
  { immediate: true },
);

function presetLabel(p: (typeof PROVIDER_PRESETS)[number]): string {
  return presetDisplayName(p, presetCatalogEntry(p, presetCatalogItems.value), t(p.nameKey));
}

const sourceValue = computed(() =>
  source.value === 'preset' ? `${PRESET_VALUE_PREFIX}${presetKey.value}` : source.value,
);

const sourceOptions = computed(() => [
  ...visiblePresets.value.map((p) => ({
    value: `${PRESET_VALUE_PREFIX}${p.key}`,
    label: presetLabel(p),
  })),
  ...(catalogState.value === 'unsupported'
    ? []
    : [{ value: 'catalog', label: t('providers.catalog.sourceCatalog') }]),
  { value: 'registry', label: 'api.json' },
  { value: 'manual', label: t('providers.chipManual') },
]);

function onSourceChange(value: string): void {
  if (value.startsWith(PRESET_VALUE_PREFIX)) {
    selectPreset(value.slice(PRESET_VALUE_PREFIX.length));
    return;
  }
  selectSource(value as Source);
}

/* ================= catalog ================= */

const catalogState = ref<'loading' | 'ready' | 'error' | 'unsupported'>('loading');
const catalogItems = ref<AppCatalogProvider[]>([]);

async function loadCatalog(): Promise<void> {
  catalogState.value = 'loading';
  void loadPresetCatalog();
  const result = await loadCatalogProviders();
  if (result.kind === 'ok') {
    catalogItems.value = result.items;
    catalogState.value = 'ready';
  } else if (result.kind === 'unsupported') {
    catalogState.value = 'unsupported';
  } else {
    catalogState.value = 'error';
  }
}

onMounted(() => {
  if (subpageDepth) subpageDepth.value += 1;
  backRef.value?.el?.focus({ preventScroll: true });
  void loadCatalog();
});

onBeforeUnmount(() => {
  if (subpageDepth) subpageDepth.value -= 1;
});

const search = ref('');
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (q === '') return catalogItems.value;
  return catalogItems.value.filter(
    (entry) => entry.name.toLowerCase().includes(q) || entry.id.toLowerCase().includes(q),
  );
});
const importableEntries = computed(() => filtered.value.filter((entry) => !entry.rejected));
const rejectedEntries = computed(() => filtered.value.filter((entry) => entry.rejected));

function rejectReasonText(entry: AppCatalogProvider): string {
  const reason = entry.rejectReason;
  if (reason !== null && te(`providers.catalog.rejectReason.${reason}`)) {
    return t(`providers.catalog.rejectReason.${reason}`);
  }
  return t('providers.catalog.rejected');
}

const selected = ref<AppCatalogProvider | null>(null);
const selectedCatalogModels = computed(() =>
  flattenCatalogModels(catalogItems.value, selected.value?.id),
);
const importForm = ref({ name: '', id: '', apiKey: '', baseUrl: '', models: [] as ModelRow[] });
const nameEdited = ref(false);
const tableTouched = ref(false);
const showApiKey = ref(false);
const importing = ref(false);
const importError = ref('');

function selectEntry(entry: AppCatalogProvider): void {
  selected.value = entry;
  importForm.value = {
    name: entry.name,
    id: catalogNameToProviderId(entry.name, entry.id),
    apiKey: '',
    baseUrl: kimiCodingProviderFor(entry.id)?.baseUrl ?? entry.baseUrl ?? '',
    models: entry.models.map(catalogModelToRow),
  };
  nameEdited.value = false;
  tableTouched.value = false;
  importError.value = '';
  showApiKey.value = false;
}

function backToCatalog(): void {
  selected.value = null;
  importError.value = '';
}

function resetImportId(): void {
  const entry = selected.value;
  if (entry === null) return;
  importForm.value.id = catalogNameToProviderId(entry.name, entry.id);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || isImeKeyEvent(event)) return;
  event.preventDefault();
  if (selected.value !== null) backToCatalog();
  else emit('cancel');
}

const overwritten = computed(() => {
  if (selected.value === null) return undefined;
  const id = importForm.value.id.trim();
  return id === '' ? undefined : providers.value.find((p) => p.id === id);
});

const importErrorBox = ref<HTMLElement>();
function showImportError(message: string): void {
  importError.value = message;
  void nextTick(() =>
    importErrorBox.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
  );
}

function validateImport(): string | null {
  const form = importForm.value;
  const id = form.id.trim();
  if (form.name.trim() === '') return t('providers.error.nameRequired');
  if (id === '') return t('providers.error.idRequired');
  if (!PROVIDER_ID_PATTERN.test(id)) return t('providers.error.idInvalid');
  if (form.apiKey.trim() === '') return t('providers.error.apiKeyRequired');
  if (selected.value?.needsBaseUrl === true && form.baseUrl.trim() === '') {
    return t('providers.error.baseUrlRequired');
  }
  if (form.models.length === 0) {
    return t('providers.error.modelRequired');
  }
  return null;
}

async function submitImport(): Promise<void> {
  const entry = selected.value;
  if (entry === null || importing.value) return;
  const invalid = validateImport();
  if (invalid !== null) {
    showImportError(invalid);
    return;
  }
  importError.value = '';
  importing.value = true;
  try {
    const form = importForm.value;
    const id = form.id.trim();
    const baseUrl = form.baseUrl.trim();
    const displayName = importedProviderDisplayName(form.name, id, {
      existing: overwritten.value !== undefined,
      nameEdited: nameEdited.value,
    });
    const kimiOverride = kimiCodingProviderFor(entry.id);
    if (kimiOverride !== null) {
      if (baseUrl === '') {
        showImportError(t('providers.error.baseUrlRequired'));
        return;
      }
      const message = await addProvider(
        buildAddProviderInput({
          id,
          displayName: form.name,
          type: kimiOverride.type,
          apiKey: form.apiKey,
          baseUrl,
          models: form.models,
        }),
      );
      if (message !== null) {
        showImportError(message);
        return;
      }
      pushWarning({ severity: 'success', title: t('providers.added') });
      emit('added', id);
      return;
    }
    const message = await importCatalogProvider({
      catalogId: entry.id,
      apiKey: form.apiKey.trim(),
      ...(baseUrl === '' ? {} : { baseUrl }),
      ...(id === entry.id ? {} : { id }),
      ...(displayName === undefined ? {} : { displayName }),
    });
    if (message !== null) {
      showImportError(message);
      return;
    }
    if (tableTouched.value) {
      const imported = providers.value.find((item) => item.id === id);
      const pruneMessage = await updateProvider(id, {
        type: imported?.type ?? entry.wireType ?? 'openai',
        models: buildAddProviderInput({
          id,
          type: imported?.type ?? entry.wireType ?? 'openai',
          apiKey: '',
          baseUrl: '',
          models: form.models,
        }).models ?? [],
      });
      if (pruneMessage !== null) {
        showImportError(pruneMessage);
        return;
      }
    }
    pushWarning({ severity: 'success', title: t('providers.added') });
    emit('added', id);
  } finally {
    importing.value = false;
  }
}

/* ================= registry ================= */

const registryForm = ref({ url: '', apiKey: '' });
const showRegistryKey = ref(false);
const importingRegistry = ref(false);
const registryError = ref('');

const registryErrorBox = ref<HTMLElement>();
function showRegistryError(message: string): void {
  registryError.value = message;
  void nextTick(() =>
    registryErrorBox.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
  );
}

async function submitRegistry(): Promise<void> {
  if (importingRegistry.value) return;
  const url = registryForm.value.url.trim();
  if (url === '') {
    showRegistryError(t('providers.error.registryUrlRequired'));
    return;
  }
  registryError.value = '';
  importingRegistry.value = true;
  try {
    const apiKey = registryForm.value.apiKey.trim();
    const result = await importCustomRegistry({
      url,
      ...(apiKey === '' ? {} : { apiKey }),
    });
    if (typeof result === 'string') {
      showRegistryError(result);
      return;
    }
    pushWarning({
      severity: 'success',
      title: t('providers.catalog.registryImported', { count: result.providers.length }),
    });
    const first = result.providers[0];
    if (first !== undefined) emit('added', first.id);
    else emit('cancel');
  } finally {
    importingRegistry.value = false;
  }
}
</script>

<template>
  <section
    class="ap-page"
    :aria-label="selected === null ? t('providers.addProvider') : selected.name"
    @keydown="onKeydown"
  >
    <header class="ap-head">
      <div class="ap-headline">
        <BackLink
          ref="backRef"
          class="ap-back"
          :label="t('settings.tabs.providers')"
          :aria-label="t('settings.backTo', { page: t('settings.tabs.providers') })"
          @click="emit('cancel')"
        />
        <h3 v-if="selected === null" class="ap-title settings-heading">
          {{ t('providers.addProvider') }}
        </h3>
        <template v-else>
          <Link variant="muted" class="ap-crumb" @click="backToCatalog">
            {{ t('providers.addProvider') }}
          </Link>
          <h3 class="ap-title settings-heading">{{ selected.name }}</h3>
        </template>
      </div>
    </header>

    <div v-show="selected === null" class="ap">
      <div class="ap-field">
        <label class="ap-label">{{ t('providers.fieldSource') }}</label>
        <Select
          :model-value="sourceValue"
          :options="sourceOptions"
          :aria-label="t('providers.fieldSource')"
          size="sm"
          @update:model-value="onSourceChange"
        />
        <p v-if="source === 'registry'" class="ap-hint">{{ t('providers.catalog.registryHint') }}</p>
      </div>

      <ProviderForm
        v-show="source === 'preset'"
        mode="preset"
        :preset-key="presetKey"
        @added="emit('added', $event)"
        @cancel="emit('cancel')"
      />

      <div v-show="source === 'catalog'" class="ap-catalog">
        <Input
          v-model="search"
          type="search"
          size="sm"
          :aria-label="t('providers.catalog.searchPlaceholder')"
          :placeholder="t('providers.catalog.searchPlaceholder')"
          autocomplete="off"
          spellcheck="false"
        />
        <ListSectionSkeleton v-if="catalogState === 'loading'" :rows="4" />
        <BlockState
          v-else-if="catalogState === 'error'"
          state="error"
          :title="t('providers.catalog.loadError')"
          :retry-label="t('providers.catalog.retry')"
          @retry="loadCatalog"
        />
        <BlockState
          v-else-if="filtered.length === 0"
          state="empty"
          :title="t('providers.catalog.empty')"
          :hint="t('providers.catalog.emptyHint')"
        >
          <template #icon>
            <Icon name="search" />
          </template>
        </BlockState>
        <template v-else>
          <SettingsSection v-if="importableEntries.length > 0">
            <SettingsRow
              v-for="entry in importableEntries"
              :key="entry.id"
              class="ap-row"
              interactive
              @click="selectEntry(entry)"
            >
              <template #lead>
                <ProviderBrandIcon :id="entry.id" size="xs" />
              </template>
              <span class="ap-name">
                <template v-for="(segment, index) in splitSearchMatches(entry.name, search)" :key="index">
                  <mark v-if="segment.match" class="ap-match">{{ segment.text }}</mark>
                  <template v-else>{{ segment.text }}</template>
                </template>
              </span>
              <template #trail>
                <span class="ap-count">{{ t('providers.modelCount', { count: entry.models.length }) }}</span>
                <Icon name="chevron-right" size="md" class="ap-chev" />
              </template>
            </SettingsRow>
          </SettingsSection>
          <section v-if="rejectedEntries.length > 0" class="ap-rejected">
            <h4 class="ap-rejected-title">{{ t('providers.catalog.rejected') }}</h4>
            <div class="ap-rejected-list">
              <SettingsRow v-for="entry in rejectedEntries" :key="entry.id" class="ap-row">
                <template #lead>
                  <ProviderBrandIcon :id="entry.id" size="xs" />
                </template>
                <span class="ap-name ap-name--faint">
                  <template v-for="(segment, index) in splitSearchMatches(entry.name, search)" :key="index">
                    <mark v-if="segment.match" class="ap-match">{{ segment.text }}</mark>
                    <template v-else>{{ segment.text }}</template>
                  </template>
                </span>
                <template #trail>
                  <span class="ap-reason">{{ rejectReasonText(entry) }}</span>
                </template>
              </SettingsRow>
            </div>
          </section>
        </template>
      </div>

      <div v-show="source === 'registry'" class="ap-registry">
        <div class="ap-field">
          <label class="ap-label">{{ t('providers.catalog.registryUrlLabel') }}<span class="req"> *</span></label>
          <Input
            v-model="registryForm.url"
            size="sm"
            placeholder="https://example.com/api.json"
            autocomplete="off"
            spellcheck="false"
          />
        </div>
        <div class="ap-field">
          <label class="ap-label">{{ t('providers.fieldApiKey') }}</label>
          <div class="ap-key-wrap">
            <Input
              v-model="registryForm.apiKey"
              size="sm"
              :type="showRegistryKey ? 'text' : 'password'"
              :placeholder="t('providers.modelNamePlaceholder')"
              autocomplete="off"
              spellcheck="false"
            />
            <IconButton
              class="ap-key-eye"
              size="sm"
              :label="t(showRegistryKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
              :tooltip="t(showRegistryKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
              @click="showRegistryKey = !showRegistryKey"
            >
              <Icon :name="showRegistryKey ? 'eye-off' : 'eye'" size="sm" />
            </IconButton>
          </div>
        </div>
        <div v-if="registryError" ref="registryErrorBox">
          <Banner variant="danger">{{ registryError }}</Banner>
        </div>
        <div class="ap-foot">
          <Button variant="primary" :disabled="importingRegistry" @click="submitRegistry">
            {{ t('providers.catalog.importAction') }}
          </Button>
        </div>
      </div>

      <ProviderForm
        v-show="source === 'manual'"
        mode="add"
        @added="emit('added', $event)"
        @cancel="emit('cancel')"
      />
    </div>

    <div v-if="selected !== null" class="ap-import">
      <div class="ap-field">
        <label class="ap-label">{{ t('providers.fieldId') }}<span class="req"> *</span></label>
        <Input
          v-model="importForm.name"
          size="sm"
          autocomplete="off"
          spellcheck="false"
          @input="nameEdited = true"
        />
        <ProviderIdField v-model="importForm.id" editable @cancel="resetImportId" />
        <InlineNotice v-if="overwritten !== undefined" tone="warning">
          {{ t('providers.catalog.overwriteWarning', { name: providerDisplayName(overwritten.id, t, [overwritten]) }) }}
        </InlineNotice>
      </div>
      <div class="ap-field">
        <label class="ap-label">{{ t('providers.fieldApiKey') }}<span class="req"> *</span></label>
        <div class="ap-key-wrap">
          <Input
            v-model="importForm.apiKey"
            size="sm"
            :type="showApiKey ? 'text' : 'password'"
            placeholder="sk-…"
            autocomplete="off"
            spellcheck="false"
          />
          <IconButton
            class="ap-key-eye"
            size="sm"
            :label="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            :tooltip="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            @click="showApiKey = !showApiKey"
          >
            <Icon :name="showApiKey ? 'eye-off' : 'eye'" size="sm" />
          </IconButton>
        </div>
      </div>
      <div class="ap-field">
        <label class="ap-label">
          {{ t('providers.fieldBaseUrl') }}<span v-if="selected.needsBaseUrl" class="req"> *</span>
        </label>
        <Input
          v-model="importForm.baseUrl"
          size="sm"
          :placeholder="t('providers.baseUrlPlaceholder')"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="ap-field">
        <label class="ap-label">
          {{ t('providers.fieldModels') }}<span class="req"> *</span>
          <span class="ap-hint-inline">{{ t('providers.modelCount', { count: importForm.models.length }) }}</span>
        </label>
        <ProviderModelTable
          v-model="importForm.models"
          :catalog-models="selectedCatalogModels"
          @change="tableTouched = true"
        />
      </div>
      <div v-if="importError" ref="importErrorBox">
        <Banner variant="danger">{{ importError }}</Banner>
      </div>
      <div class="ap-foot">
        <Button variant="primary" :disabled="importing" @click="submitImport">
          {{ t('providers.catalog.importAction') }}
        </Button>
      </div>
    </div>
  </section>
</template>

<style scoped src="./settings-heading.css"></style>

<style scoped>
.ap-page {
  display: flex;
  flex: none;
  flex-direction: column;
  min-width: 0;
}
.ap-head { margin-bottom: var(--space-6); }
.ap-headline {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--space-8);
}
.ap-back {
  flex: none;
  margin-left: calc(-1 * var(--space-1));
}
.ap-crumb {
  flex: none;
  height: 26px;
  font-size: var(--text-base);
  line-height: 20px;
  white-space: nowrap;
}
.ap-crumb:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.ap { display: flex; flex-direction: column; gap: var(--space-4); }
.ap-catalog { display: flex; flex-direction: column; gap: var(--space-3); }
.ap-row :deep(.settings-row__main) { gap: var(--space-2); }
.ap-name {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ap-name--faint { color: var(--color-text-faint); }
.ap-match {
  background: transparent;
  color: var(--color-accent);
}
.ap-count,
.ap-reason {
  flex: none;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
  white-space: nowrap;
}
.ap-chev {
  flex: none;
  color: var(--color-text-faint);
}
.ap-rejected { margin-top: var(--space-3); }
.ap-rejected-title {
  margin: 0 0 var(--space-2);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  font-weight: var(--weight-regular);
  color: var(--color-text-muted);
}
.ap-rejected-list > * + * { border-top: var(--p-hairline) solid var(--color-line); }

.ap-import { display: flex; flex-direction: column; gap: var(--space-4); }
.ap-registry { display: flex; flex-direction: column; gap: var(--space-4); }
.ap-hint {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.ap-field { display: flex; flex-direction: column; gap: var(--space-1); }
.ap-label {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.req { color: var(--color-danger); }
.ap-key-wrap { position: relative; }
.ap-key-wrap :deep(.ui-input) { padding-right: calc(var(--icon-button-sm) + var(--space-2)); }
.ap-key-eye { position: absolute; right: var(--space-1); top: 50%; transform: translateY(-50%); }
.ap-hint-inline {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}
.ap-foot {
  position: sticky;
  bottom: 0;
  z-index: 5;
  background: var(--color-bg);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  padding-top: var(--space-3);
  padding-bottom: var(--space-2);
  box-shadow: 0 var(--space-5) 0 var(--color-bg);
  border-top: var(--p-hairline) solid var(--color-subtle);
}
</style>
