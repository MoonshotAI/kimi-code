<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon, Input, Select, Switch } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import type { AppPluginUiSetting } from '@moonshot-ai/app-core/api';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import { buildPluginPermissionRows, type PluginUiCapabilityRow } from './pluginUiPermissions';

const props = defineProps<{
  row: PluginViewModel;
}>();

const { t } = useI18n();
const {
  state,
  getGovernance,
  approvePendingPermissions,
  updateDisabledCapabilities,
  updatePluginSettings,
  busyKey,
} = usePlugins();

const approveDialogOpen = ref(false);
const stringDrafts = reactive<Record<string, string>>({});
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
  () => governance.value?.settingsSchema ?? installed.value?.ui?.settings ?? [],
);

const declaredPermissions = computed(
  () => governance.value?.declaredPermissions ?? installed.value?.ui?.permissions,
);

const capabilityRows = computed<PluginUiCapabilityRow[]>(() =>
  buildPluginPermissionRows(declaredPermissions.value, t, governance.value?.grantedPermissions),
);

const hasPendingPermissions = computed(
  () => governance.value?.hasPendingPermissions === true,
);

const secretSetKeys = computed(() => new Set(governance.value?.secretSetKeys ?? []));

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

function isCapabilityEnabled(item: PluginUiCapabilityRow): boolean {
  if (!item.granted) return false;
  const disabled = new Set(governance.value?.disabledCapabilities ?? []);
  if (item.capabilityKey.startsWith('network:') && disabled.has('network')) {
    return false;
  }
  return !disabled.has(item.capabilityKey);
}

async function toggleCapability(item: PluginUiCapabilityRow, enabled: boolean): Promise<void> {
  const id = pluginId.value;
  if (!id || managed.value || !item.granted) return;
  const current = new Set(governance.value?.disabledCapabilities ?? []);
  if (item.capabilityKey.startsWith('network:') && current.has('network')) {
    current.delete('network');
    for (const origin of declaredPermissions.value?.network ?? []) {
      current.add(`network:${origin}`);
    }
  }
  if (enabled) {
    current.delete(item.capabilityKey);
  } else {
    current.add(item.capabilityKey);
  }
  await updateDisabledCapabilities(id, [...current]);
}

async function confirmApprovePending(): Promise<void> {
  const id = pluginId.value;
  if (!id) return;
  const updated = await approvePendingPermissions(id);
  if (updated) {
    approveDialogOpen.value = false;
  }
}
</script>

<template>
  <div
    v-if="installed && (hasPendingPermissions || settingsSchema.length > 0 || capabilityRows.length > 0)"
    class="pugs"
  >
    <div
      v-if="hasPendingPermissions"
      class="pugs-pending-banner"
      role="status"
      data-testid="plugin-pending-permissions-banner"
    >
      <Icon name="alert-triangle" size="md" class="pugs-pending-icon" />
      <span class="pugs-pending-text">{{ t('settings.plugins.pendingPermissionsBanner') }}</span>
      <Button
        v-if="!managed"
        size="xs"
        variant="secondary"
        class="pugs-pending-btn"
        :loading="governanceBusy"
        data-testid="plugin-authorize-pending-btn"
        @click="approveDialogOpen = true"
      >
        {{ t('settings.plugins.authorizePermissions') }}
      </Button>
    </div>

    <section v-if="settingsSchema.length > 0" class="pugs-section">
      <h4 class="pugs-section-title">{{ t('settings.plugins.settingsSection') }}</h4>
      <div class="pugs-card">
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
                :variant="secretSetKeys.has(setting.key) ? 'success' : 'neutral'"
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

    <section v-if="capabilityRows.length > 0" class="pugs-section">
      <div class="pugs-section-header">
        <h4 class="pugs-section-title">{{ t('settings.plugins.uiAndPermissions') }}</h4>
        <p class="pugs-section-hint">{{ t('settings.plugins.uiAndPermissionsHint') }}</p>
      </div>
      <div class="pugs-card">
        <div
          v-for="item in capabilityRows"
          :key="item.capabilityKey"
          class="pugs-row pugs-row--switch"
          :data-plugin-capability="item.capabilityKey"
        >
          <div class="pugs-row-info">
            <div class="pugs-row-head">
              <span class="pugs-row-title">{{ item.label }}</span>
              <code class="pugs-code">{{ item.code }}</code>
              <Badge v-if="!item.granted" size="sm" variant="warning">
                {{ t('settings.plugins.pendingPermissionsBadge') }}
              </Badge>
            </div>
          </div>
          <Switch
            :model-value="isCapabilityEnabled(item)"
            :disabled="governanceBusy || managed || !item.granted"
            :label="item.label"
            @update:model-value="toggleCapability(item, $event)"
          />
        </div>
      </div>
    </section>

    <PluginPermissionDialog
      :open="approveDialogOpen"
      :plugin-name="row.displayName"
      :icon-url="row.iconUrl"
      :permissions="governance?.pendingPermissions"
      :confirm-label="t('settings.plugins.permissionApproveAction')"
      :loading="governanceBusy"
      @confirm="confirmApprovePending"
      @cancel="approveDialogOpen = false"
    />
  </div>
</template>

<style scoped>
.pugs {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.pugs-pending-banner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
  color: var(--color-text);
  font-size: var(--text-sm);
}

.pugs-pending-icon {
  flex: none;
  color: var(--color-warning);
}

.pugs-pending-text {
  flex: 1;
  min-width: 0;
  line-height: var(--leading-relaxed);
}

.pugs-pending-btn {
  flex: none;
}

.pugs-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.pugs-section-header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.pugs-section-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
}

.pugs-section-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
}

.pugs-card {
  display: flex;
  flex-direction: column;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  overflow: hidden;
}

.pugs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
}

.pugs-row + .pugs-row {
  border-top: var(--p-hairline) solid var(--color-line);
}

.pugs-row--switch {
  flex-wrap: nowrap;
}

.pugs-row-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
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
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
}

.pugs-row-desc {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
}

.pugs-saved-hint {
  color: var(--color-success);
  font-size: var(--text-xs);
}

.pugs-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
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
</style>
