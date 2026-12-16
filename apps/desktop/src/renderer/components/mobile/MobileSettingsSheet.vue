<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ConversationStatus, PermissionMode } from '../../types';
import type { ManagedUserInfo, ManagedWorkspace, ThinkingLevel } from '../../api/types';
import { showWorkspaceSwitchFailureToast } from '../../lib/workspaceSwitchToast';
import type { ColorScheme, FontScale } from '@moonshot-ai/app-client/client';
import { toast, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { effortSwitchStore } from '@moonshot-ai/app-client/stores';
import { runningSendModeOptions, useConfirmDialog, useRunningSendMode } from '@moonshot-ai/app-client/composables';
import type { RunningSendMode, SettingsHighlightKey } from '@moonshot-ai/app-client/composables';
import {
  hasDesktopBridge,
  isRcLocation,
  managedWorkspaceDisplayName,
  quotaUsageRows,
  usagePercent,
} from '@moonshot-ai/app-core/lib';
import { BottomSheet, FontSettingsPage, FontSettingsRow, ProvidersPanel, useSettingsSubpage } from '@moonshot-ai/app-components';
import type { FontTarget } from '@moonshot-ai/app-core/composables';
import LanguageSwitcher from '../settings/LanguageSwitcher.vue';
import PlanUsageCard from '../settings/PlanUsageCard.vue';
import { Avatar, Button, Icon, SegmentedControl, Spinner, Switch } from '@moonshot-ai/app-ui';

const { t } = useI18n();
const { isConfirmOpen } = useConfirmDialog();

const { runningSendMode, setRunningSendMode } = useRunningSendMode();

function onRunningSendModeChange(mode: RunningSendMode): void {
  setRunningSendMode(mode);
}

const client = useKimiWebClient();
const effortSwitchConfirmPending = computed(() => effortSwitchStore().pending);

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    initialTab?: 'providers';
    highlightKey?: SettingsHighlightKey;
    status: ConversationStatus;
    thinking?: ThinkingLevel;
    planMode?: boolean;
    goalMode?: boolean;
    goalActive?: boolean;
    swarmMode?: boolean;
    towerMode?: boolean;
    towerEnabled?: boolean;
    colorScheme?: ColorScheme;
    fontScale?: FontScale;
    managedProviderStatus?: string | null;
    managedUserInfo?: ManagedUserInfo | null;
    serverVersion?: string;
    models?: unknown[];
    notify?: boolean;
    notifyPermission?: string;
  }>(),
  {
    colorScheme: 'system',
    fontScale: 'medium',
    managedProviderStatus: null,
    managedUserInfo: null,
    serverVersion: '',
    models: () => [],
    initialTab: undefined,
    highlightKey: undefined,
    notify: true,
    notifyPermission: '',
  },
);

type SubpageView =
  | 'main'
  | 'account'
  | 'usage'
  | 'appearance'
  | 'font'
  | 'runningSend'
  | 'providers';

const view = ref<SubpageView>('main');
const fontPage = useSettingsSubpage<FontTarget>();
const fontPageTarget = fontPage.page;

watch(
  [() => props.modelValue, () => props.initialTab],
  ([open]) => {
    view.value = open && props.initialTab === 'providers' ? 'providers' : 'main';
    fontPage.reset();
  },
  { immediate: true },
);

const emit = defineEmits<{
  'update:modelValue': [open: boolean];
  pickModel: [];
  setThinking: [level: ThinkingLevel];
  togglePlan: [];
  toggleGoal: [];
  focusGoal: [];
  toggleSwarm: [];
  toggleTower: [];
  setPermission: [mode: PermissionMode];
  setColorScheme: [colorScheme: ColorScheme];
  setFontScale: [scale: FontScale];
  login: [];
  logout: [];
  setNotify: [enabled: boolean];
}>();

const accountLevel = computed(() => props.managedUserInfo?.userLevelName?.trim() ?? '');
const signedIn = computed(() => props.managedProviderStatus === 'authenticated');
const rcMode = isRcLocation(window.location);
const desktopBridge = hasDesktopBridge();

const sheetTitle = computed(() => {
  if (view.value === 'account') return t('mobile.groupAccount');
  if (view.value === 'usage') return t('settings.planUsage.title');
  if (view.value === 'appearance') return t('theme.colorSchemeLabel');
  if (view.value === 'font') return t('settings.uiFontSize');
  if (view.value === 'runningSend') return t('settings.runningSendMode');
  if (view.value === 'providers') return t('settings.tabs.providers');
  return '';
});

const sheetShowBack = computed(
  () =>
    fontPageTarget.value === null &&
    view.value !== 'main' &&
    view.value !== 'providers',
);

const sheetCloseOnEsc = computed(
  () => !isConfirmOpen.value && effortSwitchConfirmPending.value === null && fontPageTarget.value === null,
);

function onSheetBack(): void {
  view.value = 'main';
}

const themeLabel = computed(() => {
  if (props.colorScheme === 'light') return t('theme.light');
  if (props.colorScheme === 'dark') return t('theme.dark');
  return t('theme.system');
});

const fontScaleLabel = computed(() => {
  switch (props.fontScale) {
    case 'small': return t('settings.uiFontSizeSmall');
    case 'large': return t('settings.uiFontSizeLarge');
    case 'xlarge': return t('settings.uiFontSizeXlarge');
    default: return t('settings.uiFontSizeMedium');
  }
});

const runningSendLabel = computed(() => {
  return runningSendMode.value === 'queue' ? t('settings.runningSendQueue') : t('settings.runningSendSteer');
});

const homeUsagePct = ref<string | null>(null);
let usageSeq = 0;

watch(
  [() => props.modelValue, signedIn],
  ([open, isSignedIn]) => {
    homeUsagePct.value = null;
    if (!open || !isSignedIn) return;
    const seq = ++usageSeq;
    void (async () => {
      try {
        const res = await client.getUsage();
        if (seq !== usageSeq) return;
        if (res.kind === 'ok') {
          const rows = quotaUsageRows(res.quota);
          if (rows.length > 0) {
            homeUsagePct.value = `${usagePercent(rows[0]!.entry.usedRatio)}%`;
          }
        }
      } catch {
        if (seq === usageSeq) homeUsagePct.value = null;
      }
    })();
  },
  { immediate: true },
);

const mobileWorkspaceQuery = ref('');
const showMobileWorkspaceSearch = computed(() => client.managedWorkspaces.value.length > 3);

watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      mobileWorkspaceQuery.value = '';
      return;
    }
    if (signedIn.value && client.switchingWorkspaceKey.value === null) {
      void client.probeManagedMembership();
    }
  },
  { immediate: true },
);

watch(showMobileWorkspaceSearch, (visible) => {
  if (!visible) mobileWorkspaceQuery.value = '';
});

const filteredMobileWorkspaces = computed(() => {
  const all = client.managedWorkspaces.value;
  if (!showMobileWorkspaceSearch.value) return all;
  const query = mobileWorkspaceQuery.value.trim().toLowerCase();
  if (!query) return all;
  return all.filter((item) => managedWorkspaceDisplayName(item, t).toLowerCase().includes(query));
});

function mobileWorkspaceInitial(label: string): string {
  return (Array.from(label.trim())[0] ?? 'W').toUpperCase();
}

function mobileWorkspaceSublabel(item: ManagedWorkspace): string {
  if (item.kind === 'personal') return t('account.personalWorkspace');
  if (item.disabled) return t('account.workspaceDisabledHint');
  return t('account.businessWorkspace');
}

async function onMobileSelectWorkspace(item: ManagedWorkspace): Promise<void> {
  if (item.disabled || client.switchingWorkspaceKey.value !== null) return;
  if (item.current) return;
  const target =
    item.kind === 'personal'
      ? ({ kind: 'personal' } as const)
      : ({ kind: 'business', businessId: item.businessId } as const);
  const res = await client.switchManagedWorkspace(target, item.name);
  if (res.ok) {
    emit('update:modelValue', false);
    toast({
      variant: 'success',
      position: 'bottom-right',
      title: t('account.switchSuccessToast', { name: managedWorkspaceDisplayName(item, t) }),
    });
    if (res.warning) {
      client.notify({ severity: 'warning', title: res.warning });
    }
    return;
  }
  showWorkspaceSwitchFailureToast(res, t);
}

function onColorScheme(v: string): void {
  emit('setColorScheme', v as ColorScheme);
}

function onLogin(): void {
  emit('login');
  emit('update:modelValue', false);
}

function onLogout(): void {
  emit('logout');
  emit('update:modelValue', false);
}
</script>

<template>
  <BottomSheet
    class="m-pref-sheet"
    :model-value="modelValue"
    :title="fontPageTarget ? '' : sheetTitle"
    :show-back="sheetShowBack"
    :close-on-esc="sheetCloseOnEsc"
    @update:model-value="emit('update:modelValue', $event)"
    @back="onSheetBack"
  >
    <div v-if="fontPageTarget" class="font-page">
      <FontSettingsPage :key="fontPageTarget" :target="fontPageTarget" source-panel="mobile_settings" @back="fontPage.back()" />
    </div>

    <template v-else>
      <div v-show="view === 'main'" class="pref-home">
        <div class="pref-topbar">
          <button
            type="button"
            class="pref-close"
            :aria-label="t('mobile.closeSheet')"
            @click="emit('update:modelValue', false)"
          >
            <Icon name="close" size="md" />
          </button>
        </div>

        <div class="pref-card pref-acct">
          <button
            type="button"
            class="pref-row pref-acct-row"
            @click="signedIn ? (view = 'account') : onLogin()"
          >
            <Avatar
              :src="signedIn ? managedUserInfo?.avatar : undefined"
              size="lg"
              shape="circle"
              aria-hidden="true"
            />
            <span class="pref-row-main">
              <span class="pref-row-title">
                {{ signedIn ? (managedUserInfo?.nickname || t('sidebar.defaultUserName')) : t('sidebar.signIn') }}
              </span>
              <span v-if="signedIn && managedUserInfo?.email" class="pref-row-sub">{{ managedUserInfo.email }}</span>
            </span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>

          <div v-if="signedIn" class="pref-inset-sep" />
          <div v-if="signedIn" class="pref-line">
            <span class="pref-line-label">{{ t('mobile.planLabel') }}</span>
            <span class="pref-line-val">{{ accountLevel || '—' }}</span>
          </div>

          <template v-if="signedIn">
            <div class="pref-inset-sep" />
            <button type="button" class="pref-row pref-line-btn" @click="view = 'usage'">
              <span class="pref-row-main row-inline">{{ t('mobile.usageLabel') }}</span>
              <span v-if="homeUsagePct" class="pref-line-val">{{ homeUsagePct }}</span>
              <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
            </button>
          </template>
        </div>

        <div class="pref-card pref-prefs">
          <button
            type="button"
            class="pref-row pref-line-btn"
            role="switch"
            :aria-checked="notify"
            :aria-disabled="notifyPermission === 'denied'"
            @click="notifyPermission !== 'denied' && emit('setNotify', !notify)"
          >
            <span class="pref-row-main row-inline">{{ t('mobile.notifyLabel') }}</span>
            <Switch :model-value="notify && notifyPermission !== 'denied'" size="lg" decorative />
          </button>
          <div class="pref-inset-sep" />

          <button type="button" class="pref-row pref-line-btn" @click="view = 'appearance'">
            <span class="pref-row-main row-inline">{{ t('theme.colorSchemeLabel') }}</span>
            <span class="pref-line-val">{{ themeLabel }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
          <div class="pref-inset-sep" />

          <button type="button" class="pref-row pref-line-btn" @click="view = 'font'">
            <span class="pref-row-main row-inline">{{ t('settings.uiFontSize') }}</span>
            <span class="pref-line-val">{{ fontScaleLabel }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
          <div class="pref-inset-sep" />

          <button type="button" class="pref-row pref-line-btn" @click="view = 'runningSend'">
            <span class="pref-row-main row-inline">{{ t('settings.runningSendMode') }}</span>
            <span class="pref-line-val">{{ runningSendLabel }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
          <div class="pref-inset-sep" />

          <div class="pref-line pref-lang-line">
            <span class="pref-line-label">{{ t('sidebar.language') }}</span>
            <LanguageSwitcher size="sm" panel="mobile_settings" />
          </div>
        </div>
      </div>

      <div v-show="view === 'account'" class="pref-sub">
        <div class="group-title">{{ t('mobile.groupAccount') }}</div>
        <div class="card">
          <template v-if="signedIn">
            <div class="srow read-only acct-profile">
              <Avatar :src="managedUserInfo?.avatar" size="lg" shape="circle" aria-hidden="true" />
              <span class="srow-main">
                <span class="srow-label">{{ managedUserInfo?.nickname || t('sidebar.defaultUserName') }}</span>
                <span v-if="managedUserInfo?.email" class="srow-sub">{{ managedUserInfo.email }}</span>
              </span>
            </div>
            <button
              v-if="!rcMode"
              type="button"
              class="srow acct out"
              :disabled="client.switchingWorkspaceKey.value !== null"
              @click="onLogout"
            >
              <span class="srow-main">
                <span class="srow-label">{{ t('sidebar.signOut') }}</span>
              </span>
            </button>
          </template>
          <button v-else type="button" class="srow acct in" @click="onLogin">
            <span class="srow-main">
              <span class="srow-label">{{ t('sidebar.signIn') }}</span>
            </span>
          </button>
        </div>

        <template v-if="signedIn && client.hasBusinessWorkspace.value">
          <div class="group-title">{{ t('account.workspaceSection') }}</div>
          <div class="card">
            <div v-if="showMobileWorkspaceSearch" class="srow read-only mobile-ws-search-row">
              <input
                v-model="mobileWorkspaceQuery"
                type="search"
                class="mobile-ws-search"
                :placeholder="t('account.searchWorkspaces')"
                :aria-label="t('account.searchWorkspaces')"
              />
            </div>
            <template v-if="filteredMobileWorkspaces.length > 0">
              <button
                v-for="ws in filteredMobileWorkspaces"
                :key="ws.key"
                type="button"
                class="srow mobile-ws-row"
                :disabled="ws.disabled || client.switchingWorkspaceKey.value !== null"
                @click="void onMobileSelectWorkspace(ws)"
              >
                <Avatar
                  :src="ws.kind === 'personal' ? managedUserInfo?.avatar : undefined"
                  size="sm"
                  :shape="ws.kind === 'personal' ? 'circle' : 'square'"
                  aria-hidden="true"
                >
                  <template v-if="ws.kind !== 'personal' || !managedUserInfo?.avatar">
                    {{ mobileWorkspaceInitial(managedWorkspaceDisplayName(ws, t)) }}
                  </template>
                </Avatar>
                <span class="srow-main">
                  <span class="srow-label">{{ managedWorkspaceDisplayName(ws, t) }}</span>
                  <span class="srow-sub">{{ mobileWorkspaceSublabel(ws) }}</span>
                </span>
                <Spinner v-if="client.switchingWorkspaceKey.value === ws.key" size="sm" />
                <Icon v-else-if="ws.current" name="check" size="sm" />
              </button>
            </template>
            <div v-else-if="client.managedWorkspacesLoading.value" class="srow read-only">
              <Spinner size="sm" />
              <span class="srow-main">
                <span class="srow-sub">{{ t('account.loadingWorkspaces') }}</span>
              </span>
            </div>
            <div v-else-if="showMobileWorkspaceSearch && mobileWorkspaceQuery.trim().length > 0" class="srow read-only">
              <span class="srow-main">
                <span class="srow-sub">{{ t('account.noMatchingWorkspaces') }}</span>
              </span>
            </div>
            <div v-if="client.managedWorkspacesError.value && !client.managedWorkspacesLoading.value" class="srow read-only">
              <span class="srow-main">
                <span class="srow-sub">{{ t('account.loadWorkspacesFailed') }}</span>
              </span>
              <Button variant="secondary" :disabled="client.switchingWorkspaceKey.value !== null" @click="void client.reloadManagedWorkspaces()">
                {{ t('account.retryWorkspaces') }}
              </Button>
            </div>
          </div>
        </template>

        <div class="group-title">{{ t('settings.tabs.providers') }}</div>
        <div class="card">
          <button type="button" class="srow" @click="view = 'providers'">
            <span class="srow-main">
              <span class="srow-label">{{ t('settings.tabs.providers') }}</span>
            </span>
            <Icon name="chevron-right" size="sm" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="view === 'usage'" class="pref-usage-sub">
        <PlanUsageCard :on-fetch-usage="client.getUsage" :active="modelValue && view === 'usage'" />
      </div>

      <div v-if="view === 'appearance'" class="pref-sub">
        <div class="group-title">{{ t('theme.colorSchemeLabel') }}</div>
        <div class="card pref-pad">
          <SegmentedControl
            :model-value="colorScheme ?? 'system'"
            :options="[
              { value: 'light', label: t('theme.light') },
              { value: 'dark', label: t('theme.dark') },
              { value: 'system', label: t('theme.system') },
            ]"
            @update:model-value="onColorScheme"
          />
        </div>
      </div>

      <div v-if="view === 'font'" class="pref-sub">
        <div class="group-title">{{ t('settings.uiFontSize') }}</div>
        <div class="card">
          <div class="srow read-only">
            <SegmentedControl
              class="pref-full-seg"
              :model-value="fontScale"
              :options="[
                { value: 'small', label: t('settings.uiFontSizeSmall') },
                { value: 'medium', label: t('settings.uiFontSizeMedium') },
                { value: 'large', label: t('settings.uiFontSizeLarge') },
                { value: 'xlarge', label: t('settings.uiFontSizeXlarge') },
              ]"
              :aria-label="t('settings.uiFontSize')"
              @update:model-value="emit('setFontScale', $event as FontScale)"
            />
          </div>
          <FontSettingsRow target="ui" @open="fontPage.open" />
          <FontSettingsRow target="transcript" @open="fontPage.open" />
          <FontSettingsRow target="code" @open="fontPage.open" />
          <FontSettingsRow v-if="desktopBridge" target="terminal" @open="fontPage.open" />
        </div>
      </div>

      <div v-if="view === 'runningSend'" class="pref-sub">
        <div class="pref-radio-list">
          <button
            v-for="opt in runningSendModeOptions(t)"
            :key="opt.value"
            type="button"
            class="pref-radio-card"
            :class="{ on: runningSendMode === opt.value }"
            @click="onRunningSendModeChange(opt.value)"
          >
            <span class="pref-radio-dot" :class="{ on: runningSendMode === opt.value }" />
            <span class="pref-row-main">
              <span class="pref-row-title">{{ opt.label }}</span>
            </span>
          </button>
        </div>
      </div>

      <div v-if="view === 'providers'" class="pref-sub">
        <ProvidersPanel @login="emit('login')" />
      </div>
    </template>
  </BottomSheet>
</template>

<style scoped>
.pref-home {
  padding: var(--space-1) 0 var(--space-4);
}
.pref-topbar {
  display: flex;
  align-items: center;
  padding: var(--space-2) var(--space-4) var(--space-2);
}
.pref-close {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--color-bg);
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.pref-card {
  margin: var(--space-3) var(--space-4) 0;
  background: var(--color-surface-raised);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.pref-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 52px;
  padding: var(--space-3);
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
}
.pref-row:active {
  background: var(--color-hover);
}
.pref-acct-row {
  min-height: 68px;
}
.pref-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.row-inline {
  display: block;
  font-size: var(--text-base);
  color: var(--color-text);
}
.pref-row-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pref-row-sub {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pref-chev {
  flex: none;
  color: var(--color-text-faint);
}
.pref-inset-sep {
  height: var(--p-hairline);
  background: var(--color-line);
  margin-left: var(--space-3);
}
.pref-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 50px;
  padding: var(--space-2) var(--space-3);
}
.pref-line-btn {
  min-height: 52px;
}
.pref-line-label {
  font-size: var(--text-base);
  color: var(--color-text);
}
.pref-line-val {
  font-size: var(--text-base);
  color: var(--color-text-muted);
  flex: none;
}
.pref-lang-line {
  justify-content: space-between;
}

.pref-sub {
  padding-bottom: var(--space-4);
}
.pref-usage-sub {
  padding: 0 var(--space-4) var(--space-4);
}
.pref-usage-sub :deep(.sec) {
  margin-bottom: 0;
}
.group-title {
  padding: var(--space-3) var(--space-4) var(--space-2);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.card {
  margin: 0 var(--space-4);
  background: var(--color-surface-raised);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.card > .srow {
  border-radius: 0;
}
.card > * + .srow {
  border-top: var(--p-hairline) solid var(--color-line);
}
.card.pref-pad {
  padding: var(--space-3);
}
.pref-full-seg {
  width: 100%;
}
.srow {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 50px;
  padding: var(--space-3);
  background: none;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  color: var(--color-text);
  font-family: var(--font-ui);
}
.srow:hover:not(.read-only) {
  background: var(--color-hover);
}
.srow.read-only {
  cursor: default;
}
.srow-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.srow-label {
  font-size: var(--text-base);
  color: var(--color-text);
}
.srow-sub {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}
.srow.acct.out .srow-label {
  color: var(--color-danger);
}
.srow.acct.in .srow-label {
  color: var(--color-accent-hover);
  font-weight: var(--weight-medium);
}
.mobile-ws-search {
  width: 100%;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  padding: var(--space-1-5) var(--space-2);
  outline: none;
}
.pref-radio-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4) var(--space-4);
}
.pref-radio-card {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 64px;
  padding: var(--space-3);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-xl);
  background: var(--color-surface);
  cursor: pointer;
  text-align: left;
  font-family: var(--font-ui);
}
.pref-radio-card.on {
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
}
.pref-radio-dot {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: var(--radius-full);
  border: 1.5px solid var(--color-text-faint);
  box-sizing: border-box;
}
.pref-radio-dot.on {
  border: 5px solid var(--color-accent);
}
</style>

<style>
.m-pref-sheet .sheet-panel {
  background: var(--color-surface-sunken);
}
body.m-duo-wide .m-pref-sheet .sheet-body {
  padding-bottom: 0;
}
</style>
