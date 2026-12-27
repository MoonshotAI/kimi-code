<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { ConversationStatus, PermissionMode } from '../../types';
import type { ManagedUserInfo, ManagedWorkspace, ThinkingLevel } from '../../api/types';
import { showWorkspaceSwitchFailureToast } from '../../lib/workspaceSwitchToast';
import type { ColorScheme, FontScale } from '../../client/client';
import { toast } from '../../client/client';
import { effortSwitchStore, warningsStore, authStore } from '../../client/stores';
import { runningSendModeOptions, useAccount, useActivityRunFolding, useBrowserTabTitle, useConfirmDialog, useRunningSendMode, useTurnFolding, type RunningSendMode, type SettingsHighlightKey, useManagedAccount } from '../../client/composables';
import {
  isRcLocation,
  managedWorkspaceDisplayName,
  quotaUsageRows,
  usagePercent,
} from '../../core/lib';
import { BottomSheet, BrowserTabTitleSetting, KimiCodeWordmark, ProvidersPanel } from '../../features';
import LanguageSwitcher from '../settings/LanguageSwitcher.vue';
import PlanUsageCard from '../settings/PlanUsageCard.vue';
import QuotaResetCardsSection from '../settings/QuotaResetCardsSection.vue';
import QuotaResetHistoryPage from '../settings/QuotaResetHistoryPage.vue';
import { useQuotaResetCards } from '../../composables/useQuotaResetCards';
import { Avatar, Button, Icon, Spinner, Switch } from '../../ui';

const { t, locale } = useI18n();
const { isConfirmOpen } = useConfirmDialog();

const { runningSendMode, setRunningSendMode } = useRunningSendMode();
const { turnFolding, setTurnFolding } = useTurnFolding();
const { activityRunFolding, setActivityRunFolding } = useActivityRunFolding();
const { segments: tabTitleSegments } = useBrowserTabTitle();

const tabTitleSummary = computed(() =>
  tabTitleSegments.value
    .filter((s) => s.enabled)
    .map((s) => (s.id === 'workspace' ? t('settings.browserTabTokenProject') : t('settings.browserTabTokenSession')))
    .join(' · ') || '—',
);

function onRunningSendModeChange(mode: RunningSendMode): void {
  setRunningSendMode(mode);
}
const { switchManagedWorkspace, getUsage } = useManagedAccount();
const {
  managedMembership,
  managedWorkspaces,
  managedWorkspacesLoading,
  managedWorkspacesError,
  hasBusinessWorkspace,
  switchingWorkspaceKey,
} = storeToRefs(authStore());
const { probeMembership, reloadManagedWorkspaces } = authStore();
const { pushWarning } = warningsStore();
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
  | 'conversation'
  | 'account'
  | 'usage'
  | 'quotaResetHistory'
  | 'appearance'
  | 'runningSend'
  | 'tabTitle'
  | 'providers';

const view = ref<SubpageView>('main');

watch(
  [() => props.modelValue, () => props.initialTab],
  ([open]) => {
    view.value = open && props.initialTab === 'providers' ? 'providers' : 'main';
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

const sheetTitle = computed(() => {
  if (view.value === 'conversation') return t('mobile.tabSessions');
  if (view.value === 'account') return t('mobile.groupAccount');
  if (view.value === 'usage') return t('settings.planUsage.title');
  if (view.value === 'quotaResetHistory') return t('settings.quotaReset.historyTitle');
  if (view.value === 'appearance') return t('theme.colorSchemeLabel');
  if (view.value === 'runningSend') return t('settings.runningSendMode');
  if (view.value === 'tabTitle') return t('settings.browserTabTitle');
  if (view.value === 'providers') return t('settings.tabs.providers');
  return '';
});

const sheetShowBack = computed(
  () =>
    view.value !== 'main' &&
    view.value !== 'providers',
);

function onSheetBack(): void {
  if (view.value === 'runningSend' || view.value === 'tabTitle') {
    view.value = 'conversation';
    return;
  }
  if (view.value === 'quotaResetHistory') {
    view.value = 'usage';
    return;
  }
  view.value = 'main';
}

const themeLabel = computed(() => {
  if (props.colorScheme === 'light') return t('theme.light');
  if (props.colorScheme === 'dark') return t('theme.dark');
  return t('theme.system');
});

const runningSendLabel = computed(() => {
  return runningSendMode.value === 'queue' ? t('settings.runningSendQueue') : t('settings.runningSendSteer');
});

const appVersionText =
  typeof __KIMI_CLIENT_VERSION__ === 'string' && __KIMI_CLIENT_VERSION__.trim()
    ? __KIMI_CLIENT_VERSION__
    : (props.serverVersion || '-');

const homeUsagePct = ref<string | null>(null);
let usageSeq = 0;

function refreshHomeUsage(): void {
  homeUsagePct.value = null;
  if (!props.modelValue || !signedIn.value) return;
  const seq = ++usageSeq;
  void (async () => {
    try {
      const res = await getUsage();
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
}

watch(
  [() => props.modelValue, signedIn],
  () => {
    refreshHomeUsage();
  },
  { immediate: true },
);

const mobilePlanUsageCardRef = ref<InstanceType<typeof PlanUsageCard> | null>(null);
const mobileQuotaResetPlanUnsupported = computed(
  () =>
    managedMembership.value === 'free' ||
    mobilePlanUsageCardRef.value?.isFreeAccountError === true,
);
const mobileQuotaResetAccountKey = computed(
  () => `${props.managedUserInfo?.userId ?? ''}:${props.managedUserInfo?.workspaceName ?? ''}`,
);
const account = useAccount();
const mobileQuotaResetCards = useQuotaResetCards({
  api: account,
  signedIn,
  active: computed(
    () => props.modelValue && (view.value === 'usage' || view.value === 'quotaResetHistory'),
  ),
  locale,
  accountKey: mobileQuotaResetAccountKey,
  t,
  onQuotaChanged: async () => {
    await mobilePlanUsageCardRef.value?.reload();
    refreshHomeUsage();
  },
});

const sheetCloseOnEsc = computed(
  () =>
    !isConfirmOpen.value &&
    effortSwitchConfirmPending.value === null &&
    mobileQuotaResetCards.confirmCard.value === null &&
    mobileQuotaResetCards.noQuotaCard.value === null,
);

const mobileWorkspaceQuery = ref('');
const showMobileWorkspaceSearch = computed(() => managedWorkspaces.value.length > 3);

watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      mobileWorkspaceQuery.value = '';
      return;
    }
    if (signedIn.value && switchingWorkspaceKey.value === null) {
      void probeMembership();
    }
  },
  { immediate: true },
);

watch(showMobileWorkspaceSearch, (visible) => {
  if (!visible) mobileWorkspaceQuery.value = '';
});

const filteredMobileWorkspaces = computed(() => {
  const all = managedWorkspaces.value;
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
  if (item.disabled || switchingWorkspaceKey.value !== null) return;
  if (item.current) return;
  const target =
    item.kind === 'personal'
      ? ({ kind: 'personal' } as const)
      : ({ kind: 'business', businessId: item.businessId } as const);
  const res = await switchManagedWorkspace(target, item.name);
  if (res.ok) {
    emit('update:modelValue', false);
    toast({
      variant: 'success',
      position: 'bottom-right',
      title: t('account.switchSuccessToast', { name: managedWorkspaceDisplayName(item, t) }),
    });
    if (res.warning) {
      pushWarning({ severity: 'warning', title: res.warning });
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
    :title="sheetTitle"
    :show-back="sheetShowBack"
    :close-on-esc="sheetCloseOnEsc"
    @update:model-value="emit('update:modelValue', $event)"
    @back="onSheetBack"
  >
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
          <div v-if="signedIn" class="pref-row pref-acct-row pref-static">
            <Avatar
              :src="managedUserInfo?.avatar"
              size="lg"
              shape="circle"
              aria-hidden="true"
            />
            <span class="pref-row-main">
              <span class="pref-row-title">{{ managedUserInfo?.nickname || t('sidebar.defaultUserName') }}</span>
              <span v-if="managedUserInfo?.email" class="pref-row-sub">{{ managedUserInfo.email }}</span>
            </span>
          </div>
          <button v-else type="button" class="pref-row pref-acct-row" @click="onLogin()">
            <Avatar size="lg" shape="circle" aria-hidden="true" />
            <span class="pref-row-main">
              <span class="pref-row-title">{{ t('sidebar.signIn') }}</span>
            </span>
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
          <template v-if="hasBusinessWorkspace">
            <div class="pref-inset-sep" />
            <button type="button" class="pref-row pref-line-btn pref-workspace-entry" @click="view = 'account'">
              <span class="pref-row-main row-inline">{{ t('account.workspaceSection') }}</span>
              <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
            </button>
          </template>
        </div>

        <div class="pref-card pref-prefs">
          <button type="button" class="pref-row pref-line-btn" @click="view = 'appearance'">
            <span class="pref-row-main row-inline">{{ t('theme.colorSchemeLabel') }}</span>
            <span class="pref-line-val">{{ themeLabel }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
          <div class="pref-inset-sep" />

          <div class="pref-line pref-lang-line">
            <span class="pref-line-label">{{ t('sidebar.language') }}</span>
            <LanguageSwitcher size="sm" panel="mobile_settings" />
          </div>
        </div>

        <div class="pref-card">
          <button type="button" class="pref-row pref-line-btn pref-conversation-entry" @click="view = 'conversation'">
            <span class="pref-row-main row-inline">{{ t('mobile.tabSessions') }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
        </div>

        <div class="m-pref-version">
          <KimiCodeWordmark class="m-pref-wordmark" />
          <div class="m-pref-ver-num">{{ appVersionText }}</div>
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
              :disabled="switchingWorkspaceKey !== null"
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

        <template v-if="signedIn && hasBusinessWorkspace">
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
                :disabled="ws.disabled || switchingWorkspaceKey !== null"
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
                <Spinner v-if="switchingWorkspaceKey === ws.key" size="sm" />
                <Icon v-else-if="ws.current" name="check" size="sm" />
              </button>
            </template>
            <div v-else-if="managedWorkspacesLoading" class="srow read-only">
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
            <div v-if="managedWorkspacesError && !managedWorkspacesLoading" class="srow read-only">
              <span class="srow-main">
                <span class="srow-sub">{{ t('account.loadWorkspacesFailed') }}</span>
              </span>
              <Button variant="secondary" :disabled="switchingWorkspaceKey !== null" @click="void reloadManagedWorkspaces()">
                {{ t('account.retryWorkspaces') }}
              </Button>
            </div>
          </div>
        </template>

      </div>

      <div v-if="view === 'usage'" class="pref-usage-sub">
        <PlanUsageCard
          ref="mobilePlanUsageCardRef"
          :on-fetch-usage="getUsage"
          :active="modelValue && view === 'usage'"
        />
        <QuotaResetCardsSection
          v-if="signedIn"
          :controller="mobileQuotaResetCards"
          :plan-unsupported="mobileQuotaResetPlanUnsupported"
          @open-history="view = 'quotaResetHistory'"
        />
      </div>

      <div v-if="view === 'quotaResetHistory'" class="pref-usage-sub pref-qr-history-sub">
        <QuotaResetHistoryPage :controller="mobileQuotaResetCards" hide-header />
      </div>

      <div v-if="view === 'appearance'" class="pref-sub pref-scheme-sub">
        <div class="pref-scheme-grid" role="radiogroup" :aria-label="t('theme.colorSchemeLabel')">
          <button
            v-for="opt in [
              { value: 'light', label: t('theme.light') },
              { value: 'dark', label: t('theme.dark') },
              { value: 'system', label: t('theme.system') },
            ]"
            :key="opt.value"
            type="button"
            class="pref-scheme-card"
            :class="{ on: (colorScheme ?? 'system') === opt.value }"
            role="radio"
            :aria-checked="(colorScheme ?? 'system') === opt.value"
            @click="onColorScheme(opt.value)"
          >
            <span class="pref-scheme-thumb" aria-hidden="true">
              <span v-if="opt.value !== 'dark'" class="pst-half pst-light">
                <span class="pst-side" />
                <span class="pst-lines"><span /><span /><span /></span>
              </span>
              <span v-if="opt.value !== 'light'" class="pst-half pst-dark">
                <span class="pst-side" />
                <span class="pst-lines"><span /><span /><span /></span>
              </span>
            </span>
            <span class="pref-scheme-label">{{ opt.label }}</span>
          </button>
        </div>
        <p class="pref-scheme-hint">{{ t('settings.colorSchemeHint') }}</p>
      </div>

      <div v-if="view === 'conversation'" class="pref-sub pref-conversation-sub">
        <div class="pref-card pref-conv-card">
          <div class="pref-row pref-line-btn">
            <span class="pref-row-main">
              <span class="pref-line-label">{{ t('settings.turnFolding') }}</span>
              <span class="pref-row-sub">{{ t('settings.turnFoldingHint') }}</span>
            </span>
            <Switch :model-value="turnFolding" :label="t('settings.turnFolding')" @update:model-value="setTurnFolding" />
          </div>
          <div class="pref-inset-sep" />

          <div class="pref-row pref-line-btn">
            <span class="pref-row-main">
              <span class="pref-line-label">{{ t('settings.activityRunFolding') }}</span>
              <span class="pref-row-sub">{{ t('settings.activityRunFoldingHint') }}</span>
            </span>
            <Switch :model-value="activityRunFolding" :label="t('settings.activityRunFolding')" @update:model-value="setActivityRunFolding" />
          </div>
          <div class="pref-inset-sep" />

          <button type="button" class="pref-row pref-line-btn" @click="view = 'runningSend'">
            <span class="pref-row-main row-inline">{{ t('settings.runningSendMode') }}</span>
            <span class="pref-line-val">{{ runningSendLabel }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
          <div class="pref-inset-sep" />

          <button type="button" class="pref-row pref-line-btn" @click="view = 'tabTitle'">
            <span class="pref-row-main row-inline">{{ t('settings.browserTabTitle') }}</span>
            <span class="pref-line-val">{{ tabTitleSummary }}</span>
            <Icon class="pref-chev" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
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

      <div v-if="view === 'tabTitle'" class="pref-sub">
        <div class="card pref-bt-sub-card">
          <BrowserTabTitleSetting source-panel="mobile_settings" />
        </div>
      </div>

      <div v-if="view === 'providers'" class="pref-sub">
        <ProvidersPanel @login="emit('login')" />
      </div>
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
.m-pref-version {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  margin-top: var(--space-6);
  padding: var(--space-4) 0 var(--space-6);
}
.m-pref-version .m-pref-wordmark {
  width: 108px;
  margin-bottom: 2px;
}
.m-pref-ver-num {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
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
.pref-row.pref-static {
  cursor: default;
}
.pref-row.pref-static:active {
  background: transparent;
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
.pref-scheme-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
  margin: var(--space-2) var(--space-4) 0;
}
.pref-scheme-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-2);
  padding: var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.pref-scheme-card.on {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}
.pref-scheme-thumb {
  display: flex;
  width: 100%;
  aspect-ratio: 4 / 3;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  overflow: hidden;
  box-sizing: border-box;
}
.pst-half {
  flex: 1;
  display: flex;
  min-width: 0;
}
.pst-side {
  width: 28%;
  flex: none;
}
.pst-lines {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 18% 14%;
}
.pst-lines span {
  height: 4px;
  border-radius: var(--radius-full);
}
.pst-lines span:nth-child(1) { width: 62%; }
.pst-lines span:nth-child(2) { width: 88%; }
.pst-lines span:nth-child(3) { width: 45%; }
.pst-light {
  background: rgb(255 255 255);
}
.pst-light .pst-side {
  background: rgb(0 0 0 / 0.05);
}
.pst-light .pst-lines span {
  background: rgb(0 0 0 / 0.14);
}
.pst-dark {
  background: rgb(24 24 24);
}
.pst-dark .pst-side {
  background: rgb(255 255 255 / 0.08);
}
.pst-dark .pst-lines span {
  background: rgb(255 255 255 / 0.26);
}
.pref-scheme-label {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  text-align: center;
  white-space: nowrap;
}
.pref-scheme-hint {
  margin: var(--space-3) var(--space-4) var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  text-align: center;
}
.pref-usage-sub {
  padding: 0 var(--space-4) var(--space-4);
}
.pref-usage-sub :deep(.sec) {
  margin-bottom: 0;
}
.pref-usage-sub :deep(.sec + .sec) {
  margin-top: var(--space-5);
}
.pref-qr-history-sub {
  padding-top: var(--space-2);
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
