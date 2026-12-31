<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon, Input, Select, Switch } from '../../ui';
import { usePlugins, type PluginViewModel } from '../../client/composables';
import type { AppPluginUiSetting } from '../../core/api';
import {
  buildPluginEntryOverview,
  buildPluginHumanSummaryItems,
  formatPluginBytes,
  type PluginHumanSummaryItem,
} from './pluginUiPermissions';

const props = defineProps<{
  row: PluginViewModel;
}>();

const { t } = useI18n();
const {
  state,
  getGovernance,
  clearPluginData,
  updatePluginSettings,
  busyKey,
} = usePlugins();

const stringDrafts = reactive<Record<string, string>>({});
const numberDrafts = reactive<Record<string, string>>({});
const secretDrafts = reactive<Record<string, string>>({});
const savedFeedbackKey = ref<string | null>(null);

const installed = computed(() => props.row.installedPlugin);
const pluginId = computed(() => installed.value?.id);
const managed = computed(() => installed.value?.managed === true);
const governance = computed(() => installed.value?.uiGovernance);

const governanceBusy = computed(() =>
  pluginId.value ? state.busy[busyKey(pluginId.value, 'governance')] === true : false,
);
const settingsBusy = computed(() =>
  pluginId.value ? state.busy[busyKey(pluginId.value, 'settings')] === true : false,
);

const settingsSchema = computed<readonly AppPluginUiSetting[]>(
  () =>
    governance.value?.settingsSchema ??
    installed.value?.ui?.settings ??
    [],
);

const declaredPermissions = computed(
  () => governance.value?.declaredPermissions ?? installed.value?.ui?.permissions,
);

const entryOverviewText = computed(() => {
  const plugin = installed.value;
  if (!plugin) return '';
  return buildPluginEntryOverview({
    permissions: declaredPermissions.value,
    ui: plugin.ui,
    extra: {
      skillCount: plugin.skillCount,
      mcpServerCount: plugin.mcpServerCount,
      commandCount: plugin.commandCount,
      staticAgentCount: plugin.staticAgents?.length ?? 0,
    },
    t,
  }).join(' · ');
});

const summaryItems = computed<PluginHumanSummaryItem[]>(() => {
  const plugin = installed.value;
  if (!plugin) return [];
  return buildPluginHumanSummaryItems({
    permissions: declaredPermissions.value,
    ui: plugin.ui,
    extra: {
      hasBackend: plugin.hasBackend === true,
      hookCount: plugin.hookCount,
    },
    t,
  });
});

const dataDirBytes = computed(() => governance.value?.dataDirBytes ?? 0);
const showDataUsageRow = computed(() => !managed.value && dataDirBytes.value > 0);
const hasOverviewSection = computed(
  () => Boolean(entryOverviewText.value) || summaryItems.value.length > 0 || showDataUsageRow.value,
);

const secretSetKeys = computed(() => new Set(governance.value?.secretSetKeys ?? []));

const showSection = computed(
  () =>
    installed.value !== undefined &&
    (settingsSchema.value.length > 0 || hasOverviewSection.value),
);

watch(
  [pluginId, () => installed.value?.version],
  ([id]) => {
    if (id && installed.value?.ui !== undefined && installed.value.uiGovernance === undefined) {
      void getGovernance(id);
    }
  },
  { immediate: true },
);

watch(
  [settingsSchema, () => governance.value?.settings],
  ([schema, values]) => {
    for (const item of schema) {
      if (item.type === 'string') {
        const current = values?.[item.key];
        stringDrafts[item.key] =
          typeof current === 'string'
            ? current
            : typeof item.default === 'string'
              ? item.default
              : '';
      } else if (item.type === 'number') {
        const current = values?.[item.key];
        numberDrafts[item.key] =
          typeof current === 'number'
            ? String(current)
            : typeof item.default === 'number'
              ? String(item.default)
              : '0';
      }
    }
  },
  { immediate: true },
);

function booleanValue(setting: AppPluginUiSetting): boolean {
  const raw = governance.value?.settings[setting.key];
  if (typeof raw === 'boolean') return raw;
  return typeof setting.default === 'boolean' ? setting.default : false;
}

function selectValue(setting: AppPluginUiSetting): string {
  const raw = governance.value?.settings[setting.key];
  if (typeof raw === 'string') return raw;
  if (typeof setting.default === 'string') return setting.default;
  return setting.options?.[0]?.value ?? '';
}

function isStringDirty(setting: AppPluginUiSetting): boolean {
  const persisted = governance.value?.settings[setting.key];
  const baseline =
    typeof persisted === 'string'
      ? persisted
      : typeof setting.default === 'string'
        ? setting.default
        : '';
  return (stringDrafts[setting.key] ?? '') !== baseline;
}

function isNumberDirty(setting: AppPluginUiSetting): boolean {
  const rawDraft = (numberDrafts[setting.key] ?? '').trim();
  if (rawDraft.length === 0) return false;
  const parsed = Number(rawDraft);
  if (!Number.isFinite(parsed)) return false;
  const persisted = governance.value?.settings[setting.key];
  const baseline =
    typeof persisted === 'number'
      ? persisted
      : typeof setting.default === 'number'
        ? setting.default
        : 0;
  return parsed !== baseline;
}

async function saveSettingValue(key: string, value: unknown): Promise<void> {
  const id = pluginId.value;
  if (!id || managed.value) return;
  const updated = await updatePluginSettings(id, { [key]: value });
  if (updated) {
    savedFeedbackKey.value = key;
  }
}

async function saveStringSetting(setting: AppPluginUiSetting): Promise<void> {
  await saveSettingValue(setting.key, stringDrafts[setting.key] ?? '');
}

async function saveNumberSetting(setting: AppPluginUiSetting): Promise<void> {
  const parsed = Number((numberDrafts[setting.key] ?? '').trim());
  if (!Number.isFinite(parsed)) return;
  await saveSettingValue(setting.key, parsed);
}

async function saveSecretSetting(setting: AppPluginUiSetting): Promise<void> {
  const raw = (secretDrafts[setting.key] ?? '').trim();
  if (!raw) return;
  await saveSettingValue(setting.key, raw);
  secretDrafts[setting.key] = '';
}

async function clearSecretSetting(setting: AppPluginUiSetting): Promise<void> {
  secretDrafts[setting.key] = '';
  await saveSettingValue(setting.key, null);
}

async function onClearData(): Promise<void> {
  const id = pluginId.value;
  if (!id || managed.value || typeof clearPluginData !== 'function') return;
  await clearPluginData(id);
}
</script>

<template>
  <div v-if="showSection" class="pugs">
    <section v-if="settingsSchema.length > 0" class="pugs-section">
      <h4 class="pugs-section-title">{{ t('settings.plugins.settingsSection') }}</h4>
      <div class="pugs-rows">
        <div
          v-for="setting in settingsSchema"
          :key="setting.key"
          class="pugs-row"
          :data-plugin-setting="setting.key"
        >
          <div class="pugs-row-info">
            <div class="pugs-row-head">
              <span class="pugs-row-title">{{ setting.title }}</span>
              <Badge
                v-if="setting.type === 'secret'"
                size="sm"
                :tone="secretSetKeys.has(setting.key) ? 'success' : 'neutral'"
              >
                {{
                  secretSetKeys.has(setting.key)
                    ? t('settings.plugins.secretConfigured')
                    : t('settings.plugins.secretNotConfigured')
                }}
              </Badge>
              <span
                v-if="savedFeedbackKey === setting.key"
                class="pugs-saved-hint"
              >
                {{ t('settings.plugins.settingsSaved') }}
              </span>
            </div>
            <p v-if="setting.description" class="pugs-row-desc">{{ setting.description }}</p>
          </div>

          <div class="pugs-row-control">
            <Switch
              v-if="setting.type === 'boolean'"
              :model-value="booleanValue(setting)"
              :disabled="settingsBusy || managed"
              :label="setting.title"
              @update:model-value="saveSettingValue(setting.key, $event)"
            />

            <div v-else-if="setting.type === 'select'" class="pugs-select-wrap">
              <Select
                size="sm"
                :model-value="selectValue(setting)"
                :options="setting.options ?? []"
                :disabled="settingsBusy || managed"
                @update:model-value="saveSettingValue(setting.key, $event)"
              />
            </div>

            <form
              v-else-if="setting.type === 'number'"
              class="pugs-inline-form"
              @submit.prevent="saveNumberSetting(setting)"
            >
              <Input
                :model-value="numberDrafts[setting.key] ?? '0'"
                type="number"
                size="sm"
                :disabled="settingsBusy || managed"
                :aria-label="setting.title"
                @update:model-value="numberDrafts[setting.key] = String($event)"
              />
              <Button
                size="xs"
                variant="secondary"
                type="submit"
                :disabled="settingsBusy || managed || !isNumberDirty(setting)"
              >
                {{ t('settings.plugins.saveSettings') }}
              </Button>
            </form>

            <form
              v-else-if="setting.type === 'string'"
              class="pugs-inline-form"
              @submit.prevent="saveStringSetting(setting)"
            >
              <Input
                :model-value="stringDrafts[setting.key] ?? ''"
                size="sm"
                :disabled="settingsBusy || managed"
                :aria-label="setting.title"
                @update:model-value="stringDrafts[setting.key] = String($event)"
              />
              <Button
                size="xs"
                variant="secondary"
                type="submit"
                :disabled="settingsBusy || managed || !isStringDirty(setting)"
              >
                {{ t('settings.plugins.saveSettings') }}
              </Button>
            </form>

            <form
              v-else-if="setting.type === 'secret'"
              class="pugs-inline-form"
              @submit.prevent="saveSecretSetting(setting)"
            >
              <Input
                :model-value="secretDrafts[setting.key] ?? ''"
                type="password"
                size="sm"
                :placeholder="t('settings.plugins.secretPlaceholder')"
                :disabled="settingsBusy || managed"
                :aria-label="setting.title"
                @update:model-value="secretDrafts[setting.key] = String($event)"
              />
              <Button
                size="xs"
                variant="secondary"
                type="submit"
                :disabled="settingsBusy || managed || !(secretDrafts[setting.key] ?? '').trim()"
              >
                {{ t('settings.plugins.saveSettings') }}
              </Button>
              <Button
                v-if="secretSetKeys.has(setting.key)"
                size="xs"
                variant="secondary"
                type="button"
                :disabled="settingsBusy || managed"
                @click="clearSecretSetting(setting)"
              >
                {{ t('settings.plugins.clearSecret') }}
              </Button>
            </form>
          </div>
        </div>
      </div>
    </section>

    <section v-if="hasOverviewSection" class="pugs-section">
      <h4 class="pugs-section-title">{{ t('settings.plugins.includedAndPermissions') }}</h4>
      <div class="pugs-overview">
        <p v-if="entryOverviewText" class="pugs-entries" data-testid="plugin-details-entry-overview">
          <span class="pugs-entries__prefix">{{ t('settings.plugins.entryOverviewPrefix') }}</span>
          <span>{{ entryOverviewText }}</span>
        </p>
        <ul v-if="summaryItems.length > 0" class="pugs-perm-list" role="list">
          <li
            v-for="item in summaryItems"
            :key="item.key"
            class="pugs-perm-item"
            :title="item.title"
          >
            <span class="pugs-perm-icon" aria-hidden="true">
              <Icon :name="item.icon" size="md" />
            </span>
            <span class="pugs-perm-label">{{ item.label }}</span>
          </li>
        </ul>
        <div v-if="showDataUsageRow" class="pugs-data-row" data-testid="plugin-data-usage-row">
          <span class="pugs-data-label">
            {{ t('settings.plugins.dataDirUsageLabel') }} ·
            <span class="pugs-metric">{{ formatPluginBytes(dataDirBytes) }}</span>
          </span>
          <Button
            size="xs"
            variant="secondary"
            :loading="governanceBusy"
            :disabled="governanceBusy"
            data-testid="plugin-clear-data-btn"
            @click="onClearData"
          >
            {{ t('settings.plugins.clearData') }}
          </Button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.pugs {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.pugs-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pugs-section-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.pugs-rows {
  display: flex;
  flex-direction: column;
}

.pugs-rows > .pugs-row + .pugs-row {
  border-top: var(--p-hairline) solid var(--color-separator);
}

.pugs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-4);
  padding: 10px 0;
}

.pugs-row-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 180px;
}

.pugs-row-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.pugs-row-title {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}

.pugs-row-desc {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pugs-saved-hint {
  color: var(--color-success);
  font-size: var(--text-xs);
}

.pugs-row-control {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 0 1 auto;
}

.pugs-select-wrap {
  min-width: 180px;
}

.pugs-inline-form {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 240px;
}

.pugs-overview {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pugs-entries {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
}

.pugs-entries__prefix {
  color: var(--color-text-faint);
}

.pugs-perm-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pugs-perm-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.pugs-perm-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 20px;
  color: var(--color-text-faint);
}

.pugs-perm-label {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.pugs-data-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-top: 10px;
  border-top: var(--p-hairline) solid var(--color-separator);
}

.pugs-data-label {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
}

.pugs-metric {
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
</style>
