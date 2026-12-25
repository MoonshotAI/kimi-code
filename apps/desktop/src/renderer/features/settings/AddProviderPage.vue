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
import { Button, Icon, IconButton, Input, isImeKeyEvent, Link, Select } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import ProviderForm from './ProviderForm.vue';
import ProviderIdField from './ProviderIdField.vue';
import ProviderModelTable from './ProviderModelTable.vue';
import { BackLink, BlockState, InlineNotice, SettingsRow, SettingsSection } from './ui';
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

const sourceOptions = computed(() => {
  const presetGroup = t('providers.sourceGroupPreset');
  const otherGroup = t('providers.sourceGroupOther');
  return [
    ...visiblePresets.value.map((p) => ({
      value: `${PRESET_VALUE_PREFIX}${p.key}`,
      label: presetLabel(p),
      group: presetGroup,
    })),
    ...(catalogState.value === 'unsupported'
      ? []
      : [{ value: 'catalog', label: t('providers.catalog.sourceCatalog'), group: otherGroup }]),
    { value: 'registry', label: 'api.json', group: otherGroup },
    { value: 'manual', label: t('providers.chipManual'), group: otherGroup },
  ];
});

const SOURCE_ICONS: Record<Exclude<Source, 'preset'>, string> = {
  catalog: 'layout-grid',
  registry: 'code',
  manual: 'tool',
};

function presetIconId(value: string): string | null {
  if (!value.startsWith(PRESET_VALUE_PREFIX)) return null;
  const key = value.slice(PRESET_VALUE_PREFIX.length);
  return PROVIDER_PRESETS.find((p) => p.key === key)?.catalogId ?? null;
}

function sourceIconName(value: string): string | null {
  return SOURCE_ICONS[value as Exclude<Source, 'preset'>] ?? null;
}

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
        <span class="settings-subpage-sep" aria-hidden="true">/</span>
        <h3 v-if="selected === null" class="settings-subpage-title">
          {{ t('providers.addProvider') }}
        </h3>
        <template v-else>
          <Link variant="muted" class="ap-crumb" @click="backToCatalog">
            {{ t('providers.addProvider') }}
          </Link>
          <span class="settings-subpage-sep" aria-hidden="true">/</span>
          <h3 class="settings-subpage-title">{{ selected.name }}</h3>
        </template>
      </div>
    </header>

    <div v-show="selected === null" class="ap provider-form">
      <div class="ap-source">
        <label class="provider-form__label">{{ t('providers.fieldSource') }}</label>
        <Select
          :model-value="sourceValue"
          :options="sourceOptions"
          :aria-label="t('providers.fieldSource')"
          size="sm"
          @update:model-value="onSourceChange"
        >
          <template #icon="{ option }">
            <ProviderBrandIcon
              v-if="option && presetIconId(String(option.value)) !== null"
              :id="presetIconId(String(option.value))!"
              size="xs"
            />
            <Icon
              v-else-if="option && sourceIconName(String(option.value)) !== null"
              :name="sourceIconName(String(option.value))!"
              size="md"
              class="ap-source-icon"
            />
          </template>
          <template #option-icon="{ option }">
            <ProviderBrandIcon
              v-if="presetIconId(String(option.value)) !== null"
              :id="presetIconId(String(option.value))!"
              size="xs"
            />
            <Icon
              v-else-if="sourceIconName(String(option.value)) !== null"
              :name="sourceIconName(String(option.value))!"
              size="md"
            />
          </template>
        </Select>
        <p v-if="source === 'registry'" class="provider-form__help">{{ t('providers.catalog.registryHint') }}</p>
      </div>

      <ProviderForm
        v-show="source === 'preset'"
        mode="preset"
        :preset-key="presetKey"
        @added="emit('added', $event)"
        @cancel="emit('cancel')"
      />

      <div v-show="source === 'catalog'" class="ap-catalog">
        <BlockState v-if="catalogState === 'loading'" state="loading" />
        <BlockState
          v-else-if="catalogState === 'error'"
          state="error"
          :title="t('providers.catalog.loadError')"
          :retry-label="t('providers.catalog.retry')"
          @retry="loadCatalog"
        />
        <template v-else>
          <label class="settings-search-field">
            <Icon name="search" size="md" />
            <input
              v-model="search"
              class="settings-search-input"
              type="search"
              :aria-label="t('providers.catalog.searchPlaceholder')"
              :placeholder="t('providers.catalog.searchPlaceholder')"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <div v-if="filtered.length === 0" class="ap-empty">
            <Icon name="search" size="lg" class="ap-empty-icon" />
            <div class="ap-empty-title">{{ t('providers.catalog.empty') }}</div>
            <div class="ap-empty-hint">{{ t('providers.catalog.emptyHint') }}</div>
          </div>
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
                  <Icon name="chevron-right" size="lg" class="ap-chev" />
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
        </template>
      </div>

      <div v-show="source === 'registry'" class="provider-form">
        <div class="provider-form__field">
          <label class="provider-form__label">{{ t('providers.catalog.registryUrlLabel') }}<span class="provider-form__req">*</span></label>
          <Input
            v-model="registryForm.url"
            size="sm"
            placeholder="https://example.com/api.json"
            :error="registryError !== ''"
            autocomplete="off"
            spellcheck="false"
          />
          <p v-if="registryError" ref="registryErrorBox" class="provider-form__error">{{ registryError }}</p>
        </div>
        <div class="provider-form__field">
          <label class="provider-form__label">{{ t('providers.fieldApiKey') }}</label>
          <div class="provider-form__key-wrap">
            <Input
              v-model="registryForm.apiKey"
              size="sm"
              :type="showRegistryKey ? 'text' : 'password'"
              :placeholder="t('providers.modelNamePlaceholder')"
              autocomplete="off"
              spellcheck="false"
            />
            <IconButton
              class="provider-form__key-eye"
              size="sm"
              :label="t(showRegistryKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
              :tooltip="t(showRegistryKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
              @click="showRegistryKey = !showRegistryKey"
            >
              <Icon :name="showRegistryKey ? 'eye-off' : 'eye'" size="md" />
            </IconButton>
          </div>
        </div>
        <div class="provider-form__foot">
          <span class="provider-form__spacer" />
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

    <div v-if="selected !== null" class="ap-import provider-form">
      <div class="provider-form__field">
        <label class="provider-form__label">{{ t('providers.fieldId') }}<span class="provider-form__req">*</span></label>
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
      <div class="provider-form__field">
        <label class="provider-form__label">{{ t('providers.fieldApiKey') }}<span class="provider-form__req">*</span></label>
        <div class="provider-form__key-wrap">
          <Input
            v-model="importForm.apiKey"
            size="sm"
            :type="showApiKey ? 'text' : 'password'"
            placeholder="sk-…"
            :error="importError !== ''"
            autocomplete="off"
            spellcheck="false"
          />
          <IconButton
            class="provider-form__key-eye"
            size="sm"
            :label="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            :tooltip="t(showApiKey ? 'providers.hideApiKey' : 'providers.showApiKey')"
            @click="showApiKey = !showApiKey"
          >
            <Icon :name="showApiKey ? 'eye-off' : 'eye'" size="md" />
          </IconButton>
        </div>
        <p v-if="importError" ref="importErrorBox" class="provider-form__error">{{ importError }}</p>
      </div>
      <div class="provider-form__field">
        <label class="provider-form__label">
          {{ t('providers.fieldBaseUrl') }}<span v-if="selected.needsBaseUrl" class="provider-form__req">*</span>
        </label>
        <Input
          v-model="importForm.baseUrl"
          size="sm"
          :placeholder="t('providers.baseUrlPlaceholder')"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="provider-form__field">
        <div class="provider-form__label">
          {{ t('providers.fieldModels') }}<span class="provider-form__req">*</span>
          <span class="provider-form__hint-inline">{{ t('providers.modelCount', { count: importForm.models.length }) }}</span>
        </div>
        <ProviderModelTable
          v-model="importForm.models"
          :catalog-models="selectedCatalogModels"
          @change="tableTouched = true"
        />
      </div>
      <div class="provider-form__foot">
        <span class="provider-form__spacer" />
        <Button variant="primary" :disabled="importing" @click="submitImport">
          {{ t('providers.catalog.importAction') }}
        </Button>
      </div>
    </div>
  </section>
</template>

<style scoped src="./settings-heading.css"></style>

<style scoped src="./provider-form.css"></style>

<style scoped src="./search-field.css"></style>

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
  min-height: var(--space-8);
}
.ap-back {
  flex: none;
  margin-left: calc(-1 * var(--space-1));
}
.ap-crumb {
  flex: none;
  height: 26px;
  padding-right: var(--space-2);
  font-size: var(--text-base);
  line-height: 20px;
  white-space: nowrap;
}
.ap-crumb:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.ap-source {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-bottom: var(--space-4);
}
.ap-source :deep(.ui-select__value) { gap: var(--space-1-5); }
.ap-source-icon {
  width: 18px;
  height: 18px;
  color: var(--color-text-muted);
}

.ap-catalog { display: flex; flex-direction: column; gap: var(--space-3); }
.ap-catalog > .settings-search-field { flex: none; }
.ap-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px var(--space-4) var(--space-10);
  text-align: center;
}
.ap-empty-icon {
  width: 24px;
  height: 24px;
  margin-bottom: 10px;
  color: var(--color-text-faint);
}
.ap-empty-title {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
}
.ap-empty-hint {
  margin-top: var(--space-1-5);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}

.ap-row {
  gap: var(--space-2);
  min-height: 0;
  padding: 11px var(--space-2);
}
.ap-row::before {
  inset: 0;
  border-radius: 0;
}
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
.ap-rejected {
  margin-top: var(--space-2);
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
.ap-rejected-title {
  margin: 0;
  padding: 20px var(--space-2) var(--space-1-5);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  font-weight: var(--weight-regular);
  color: var(--color-text-muted);
}
.ap-rejected-list > * + * { border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent); }
</style>
