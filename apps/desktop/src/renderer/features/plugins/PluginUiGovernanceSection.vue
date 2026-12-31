<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon, Input, Select, Switch } from '../../ui';
import {
  usePlugins,
  useWorkspaceViews,
  type PluginViewModel,
} from '../../client/composables';
import { useUiPlugins, type UiPluginDiagnosticEntry } from '../../client/plugins';
import type { AppPluginTrustLevel, AppPluginUiSetting } from '../../core/api';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import {
  buildPluginPermissionRows,
  formatPluginBytes,
  type PluginUiCapabilityRow,
} from './pluginUiPermissions';

const props = defineProps<{
  row: PluginViewModel;
}>();

const { t } = useI18n();
const {
  state,
  getGovernance,
  approvePendingPermissions,
  updateWorkspaceScope,
  updateDisabledCapabilities,
  updatePluginSettings,
  busyKey,
} = usePlugins();
const { activeWorkspaceId } = useWorkspaceViews();
const {
  pluginDiagnostics,
  clearPluginDiagnostics,
  pluginBrowserAudioStates,
  setPluginBrowserAudioConsent,
} = useUiPlugins();

const approveDialogOpen = ref(false);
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

const trustLevel = computed<AppPluginTrustLevel>(
  () =>
    installed.value?.trustLevel ??
    governance.value?.trustLevel ??
    installed.value?.ui?.trustLevel ??
    'sandbox',
);

const needsLocalProcessTrust = computed(
  () => trustLevel.value === 'local-process' && governance.value?.localProcessTrusted !== true,
);

const engineIncompatible = computed(() => installed.value?.engineCompatible === false);

const settingsSchema = computed<readonly AppPluginUiSetting[]>(
  () =>
    governance.value?.settingsSchema ??
    installed.value?.ui?.settings ??
    [],
);

const declaredPermissions = computed(
  () => governance.value?.declaredPermissions ?? installed.value?.ui?.permissions,
);

const capabilityRows = computed<PluginUiCapabilityRow[]>(() => {
  const base = buildPluginPermissionRows(
    declaredPermissions.value,
    t,
    governance.value?.grantedPermissions,
    installed.value?.ui,
  );
  const id = pluginId.value;
  const audioConsent = id && pluginBrowserAudioStates ? pluginBrowserAudioStates[id] : undefined;
  if (audioConsent !== undefined) {
    base.push({
      capabilityKey: 'browserAudio',
      label: t('settings.plugins.capBrowserAudio'),
      code: 'browserAudio',
      granted: true,
    });
  }
  return base;
});

const hasPendingPermissions = computed(
  () => governance.value?.hasPendingPermissions === true,
);

const secretSetKeys = computed(() => new Set(governance.value?.secretSetKeys ?? []));

const scopeOptions = computed(() => [
  { label: t('settings.plugins.scopeAllWorkspaces'), value: 'all' },
  { label: t('settings.plugins.scopeCurrentWorkspace'), value: 'workspace' },
]);

const currentScopeValue = computed<'all' | 'workspace'>(() => {
  if (governance.value?.scopeMode !== 'workspace') return 'all';
  const wsId = activeWorkspaceId.value;
  if (!wsId || governance.value.enabledWorkspaceIds.includes(wsId)) return 'workspace';
  return 'workspace';
});

const diagnostics = computed<readonly UiPluginDiagnosticEntry[]>(() => {
  const id = pluginId.value;
  if (!id || !pluginDiagnostics) return [];
  return pluginDiagnostics[id] ?? [];
});

const showSection = computed(
  () =>
    installed.value !== undefined &&
    (engineIncompatible.value ||
      needsLocalProcessTrust.value ||
      hasPendingPermissions.value ||
      settingsSchema.value.length > 0 ||
      capabilityRows.value.length > 0 ||
      installed.value.ui !== undefined ||
      diagnostics.value.length > 0),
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

async function onScopeChange(nextValue: string): Promise<void> {
  const id = pluginId.value;
  if (!id || managed.value || typeof updateWorkspaceScope !== 'function') return;
  if (nextValue === 'workspace') {
    const wsId = activeWorkspaceId.value;
    await updateWorkspaceScope(id, 'workspace', wsId ? [wsId] : []);
  } else {
    await updateWorkspaceScope(id, 'all', []);
  }
}

function isCapabilityEnabled(item: PluginUiCapabilityRow): boolean {
  if (!item.granted) return false;
  if (item.capabilityKey === 'browserAudio') {
    const id = pluginId.value;
    if (!id || !pluginBrowserAudioStates || pluginBrowserAudioStates[id] !== 'granted') {
      return false;
    }
    return !(governance.value?.disabledCapabilities ?? []).includes('browserAudio');
  }
  const disabled = new Set(governance.value?.disabledCapabilities ?? []);
  if (item.capabilityKey.startsWith('network:') && disabled.has('network')) {
    return false;
  }
  return !disabled.has(item.capabilityKey);
}

async function toggleCapability(item: PluginUiCapabilityRow, enabled: boolean): Promise<void> {
  const id = pluginId.value;
  if (!id || managed.value || !item.granted) return;
  if (item.capabilityKey === 'browserAudio' && typeof setPluginBrowserAudioConsent === 'function') {
    setPluginBrowserAudioConsent(id, enabled ? 'granted' : 'revoked');
  }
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

async function confirmApprovePending(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const id = pluginId.value;
  if (!id) return;
  const updated =
    payload?.trustLocalProcess === true
      ? await approvePendingPermissions(id, { localProcessTrusted: true })
      : await approvePendingPermissions(id);
  if (updated) {
    approveDialogOpen.value = false;
  }
}

function onClearDiagnostics(): void {
  const id = pluginId.value;
  if (id && typeof clearPluginDiagnostics === 'function') {
    clearPluginDiagnostics(id);
  }
}
</script>

<template>
  <div v-if="showSection" class="pugs">
    <div
      v-if="engineIncompatible"
      class="pugs-danger-banner"
      role="alert"
      data-testid="plugin-engine-incompatible-banner"
    >
      <Icon name="alert-triangle" size="md" class="pugs-danger-icon" />
      <span class="pugs-pending-text">
        {{
          t('settings.plugins.engineIncompatibleBanner', {
            required: installed?.engineRequired ?? '*',
            current: installed?.hostVersion ?? state.hostVersion ?? '0.0.0',
          })
        }}
      </span>
    </div>

    <div
      v-if="needsLocalProcessTrust"
      class="pugs-danger-banner"
      role="alert"
      data-testid="plugin-local-process-untrusted-banner"
    >
      <Icon name="alert-triangle" size="md" class="pugs-danger-icon" />
      <span class="pugs-pending-text">{{ t('settings.plugins.localProcessUntrustedBanner') }}</span>
      <Button
        v-if="!managed"
        size="xs"
        variant="secondary"
        class="pugs-pending-btn"
        :loading="governanceBusy"
        data-testid="plugin-authorize-local-process-btn"
        @click="approveDialogOpen = true"
      >
        {{ t('settings.plugins.authorizePermissions') }}
      </Button>
    </div>

    <div
      v-else-if="hasPendingPermissions"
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

    <section v-if="installed?.ui && governance" class="pugs-section">
      <h4 class="pugs-section-title">{{ t('settings.plugins.dataAndRuntimeSection') }}</h4>
      <div class="pugs-card">
        <div v-if="!managed" class="pugs-row" data-testid="plugin-workspace-scope-row">
          <div class="pugs-row-info">
            <span class="pugs-row-title">{{ t('settings.plugins.scopeSectionTitle') }}</span>
          </div>
          <div class="pugs-select-wrap">
            <Select
              size="sm"
              :model-value="currentScopeValue"
              :options="scopeOptions"
              :disabled="governanceBusy"
              @update:model-value="onScopeChange(String($event))"
            />
          </div>
        </div>
        <div class="pugs-row" data-testid="plugin-data-usage-row">
          <span class="pugs-row-title">{{ t('settings.plugins.dataDirUsageLabel') }}</span>
          <code class="pugs-metric">{{ formatPluginBytes(governance.dataDirBytes ?? 0) }}</code>
        </div>
      </div>
    </section>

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
              <Badge v-if="!item.granted" size="sm" tone="warning">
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

    <section v-if="installed?.ui || diagnostics.length > 0" class="pugs-section">
      <div class="pugs-diag-header">
        <h4 class="pugs-section-title">{{ t('settings.plugins.diagnosticsSection') }}</h4>
        <Button
          v-if="diagnostics.length > 0"
          size="xs"
          variant="secondary"
          @click="onClearDiagnostics"
        >
          {{ t('settings.plugins.diagnosticsClear') }}
        </Button>
      </div>
      <div class="pugs-card" data-testid="plugin-diagnostics-list">
        <div v-if="diagnostics.length === 0" class="pugs-row pugs-diag-empty">
          {{ t('settings.plugins.diagnosticsEmpty') }}
        </div>
        <div v-for="diag in diagnostics" :key="diag.id" class="pugs-row pugs-diag-item">
          <div class="pugs-row-info">
            <div class="pugs-row-head">
              <Badge
                size="sm"
                :tone="diag.kind === 'runtime-error' || diag.kind === 'callback-error' ? 'danger' : 'warning'"
              >
                {{ diag.kind }}
              </Badge>
              <code v-if="diag.method" class="pugs-code">{{ diag.method }}</code>
              <span class="pugs-diag-time">{{ diag.timestamp }}</span>
            </div>
            <p class="pugs-row-desc">{{ diag.message }}</p>
          </div>
        </div>
      </div>
    </section>

    <PluginPermissionDialog
      :open="approveDialogOpen"
      :plugin-name="row.displayName"
      :icon-url="row.iconUrl"
      :permissions="governance?.pendingPermissions"
      :ui="installed?.ui"
      :trust-level="needsLocalProcessTrust ? 'local-process' : 'sandbox'"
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
  gap: 32px;
}

.pugs-pending-banner,
.pugs-danger-banner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  color: var(--color-text);
  font-size: var(--text-sm);
}

.pugs-pending-banner {
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
}

.pugs-danger-banner {
  border: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
}

.pugs-pending-icon {
  flex: none;
  color: var(--color-warning);
}

.pugs-danger-icon {
  flex: none;
  color: var(--color-danger);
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
  gap: 12px;
}

.pugs-section-header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.pugs-diag-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.pugs-section-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.pugs-section-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pugs-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pugs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  min-height: 28px;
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
  color: var(--color-text-muted);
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

.pugs-code,
.pugs-metric {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.pugs-code {
  color: var(--color-text-faint);
}

.pugs-metric {
  color: var(--color-text);
}

.pugs-diag-empty {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.pugs-diag-time {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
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
