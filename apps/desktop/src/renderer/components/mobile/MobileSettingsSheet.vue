<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ConversationStatus, PermissionMode } from '../../types';
import type { AppModel, ManagedUserInfo, ManagedWorkspace, ThinkingLevel } from '../../api/types';
import { showWorkspaceSwitchFailureToast } from '../../lib/workspaceSwitchToast';
import type { ColorScheme, FontScale } from '@moonshot-ai/app-client/client';
import { toast, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { effortSwitchStore } from '@moonshot-ai/app-client/stores';
import { useActivityRunFolding, useConfirmDialog, useExternalSessionSync, useInlineSlashTrigger, usePasteImageAutoMention, useRunningSendMode, useTurnFolding, type RunningSendMode, type SettingsHighlightKey } from '@moonshot-ai/app-client/composables';
import { track } from '../../lib/track';
import {
  commitLevel,
  effectiveThinkingLevel,
  effortLabel,
  hasDesktopBridge,
  isRcLocation,
  modelThinkingAvailability,
  segmentsFor,
} from '@moonshot-ai/app-core/lib';
import { BottomSheet, BrowserTabTitleSetting, FontSettingsPage, FontSettingsRow, ProvidersPanel, useSettingsSubpage } from '@moonshot-ai/app-components';
import type { FontTarget } from '@moonshot-ai/app-core';
import LanguageSwitcher from '../settings/LanguageSwitcher.vue';
import PlanUsageCard from '../settings/PlanUsageCard.vue';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import { Avatar, Badge, Button, Icon, SegmentedControl, Spinner, Switch } from '@moonshot-ai/app-ui';

const { t } = useI18n();

const { isConfirmOpen } = useConfirmDialog();

const { turnFolding, setTurnFolding } = useTurnFolding();
const { activityRunFolding, setActivityRunFolding } = useActivityRunFolding();
const { pasteImageAutoMention, setPasteImageAutoMention } = usePasteImageAutoMention();
const { externalSessionSyncEnabled, setExternalSessionSyncEnabled } = useExternalSessionSync();
const { inlineSlashTrigger, setInlineSlashTrigger } = useInlineSlashTrigger();const { runningSendMode, setRunningSendMode } = useRunningSendMode();

function onRunningSendModeChange(mode: RunningSendMode): void {
  setRunningSendMode(mode);
  track('settings_changed', { key: 'running-send-mode', value: mode, source_panel: 'mobile_settings' });
}

const client = useKimiWebClient();

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    initialTab?: 'providers';
    highlightKey?: SettingsHighlightKey;
    status: ConversationStatus;
    thinking?: ThinkingLevel;
    planMode?: boolean;
    planEnabled?: boolean;
    swarmEnabled?: boolean;
    goalMode?: boolean;
    goalEnabled?: boolean;
    goalActive?: boolean;
    swarmMode?: boolean;
    /** Tower-mode state for the session (experimental). */
    towerMode?: boolean;
    /** Daemon-reported experimental `tower` flag (GET /meta): the row renders
        only while the flag is on. */
    towerEnabled?: boolean;
    colorScheme?: ColorScheme;
    fontScale?: FontScale;
    managedProviderStatus?: string | null;
    managedUserInfo?: ManagedUserInfo | null;
    serverVersion?: string;
    models?: AppModel[];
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
  },
);

const view = ref<'main' | 'providers'>('main');
const fontPage = useSettingsSubpage<FontTarget>();
const fontPageTarget = fontPage.page;
const runningSendRowRef = ref<HTMLElement | null>(null);
const highlightedSetting = ref<SettingsHighlightKey | null>(null);
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

function clearHighlightTimer(): void {
  if (highlightTimer !== null) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

watch(
  [() => props.modelValue, () => props.initialTab],
  ([open]) => {
    view.value = open && props.initialTab === 'providers' ? 'providers' : 'main';
    fontPage.reset();
  },
  { immediate: true },
);

watch(
  [() => props.modelValue, () => props.highlightKey],
  ([open, key]) => {
    clearHighlightTimer();
    if (!open || !key || props.initialTab === 'providers') {
      highlightedSetting.value = null;
      return;
    }
    highlightedSetting.value = key;
    void nextTick(() => {
      const el = key === 'running-send-mode' ? runningSendRowRef.value : null;
      el?.scrollIntoView?.({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    });
    highlightTimer = setTimeout(() => {
      highlightedSetting.value = null;
      highlightTimer = null;
    }, 2200);
  },
  { immediate: true },
);

watch([view, fontPageTarget], () => {
  if (view.value !== 'main' || fontPageTarget.value !== null) {
    clearHighlightTimer();
    highlightedSetting.value = null;
  }
});

onUnmounted(() => {
  clearHighlightTimer();
});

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
}>();

function onColorScheme(v: string): void {
  emit('setColorScheme', v as ColorScheme);
}

const PERM_MODES: PermissionMode[] = ['manual', 'yolo', 'auto'];

const currentModel = computed<AppModel | undefined>(() =>
  props.models?.find((m) => m.id === props.status?.modelId),
);
const thinkingAvailability = computed(() => modelThinkingAvailability(currentModel.value));
const thinkingSegments = computed(() => segmentsFor(currentModel.value));
const thinkingLevel = computed(() => effectiveThinkingLevel(currentModel.value, props.thinking));
const activeThinkingSegment = computed<string>(() => {
  const segs = thinkingSegments.value;
  return segs.includes(thinkingLevel.value) ? thinkingLevel.value : '';
});
const thinkingOptions = computed(() =>
  thinkingSegments.value.map((seg) => ({ value: seg, label: effortLabel(seg) })),
);
const planOn = computed<boolean>(() => props.planMode === true);
const goalOn = computed<boolean>(() => props.goalMode === true);

function onToggleGoal(): void {
  if (props.goalActive) {
    emit('focusGoal');
    return;
  }
  if (!goalOn.value && planOn.value) emit('togglePlan');
  emit('toggleGoal');
}
function onTogglePlan(): void {
  if (!planOn.value && goalOn.value) emit('toggleGoal');
  emit('togglePlan');
}
const swarmOn = computed<boolean>(() => props.swarmMode === true);
const towerOn = computed<boolean>(() => props.towerMode === true);

const avatarLoadFailed = ref(false);
watch(
  () => props.managedUserInfo?.avatar,
  () => {
    avatarLoadFailed.value = false;
  },
);
const showAvatar = computed(() => Boolean(props.managedUserInfo?.avatar) && !avatarLoadFailed.value);

const accountLevel = computed(() => props.managedUserInfo?.userLevelName?.trim() ?? '');

const signedIn = computed(() => props.managedProviderStatus === 'authenticated');
const rcMode = isRcLocation(window.location);
const desktopBridge = hasDesktopBridge();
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
  if (!visible) {
    mobileWorkspaceQuery.value = '';
  }
});

const filteredMobileWorkspaces = computed<readonly ManagedWorkspace[]>(() => {
  const all = client.managedWorkspaces.value;
  if (!showMobileWorkspaceSearch.value) return all;
  const query = mobileWorkspaceQuery.value.trim().toLowerCase();
  if (!query) return all;
  return all.filter((item) => item.name.toLowerCase().includes(query));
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
      title: t('account.switchSuccessToast', { name: item.name }),
    });
    if (res.warning) {
      client.notify({ severity: 'warning', title: res.warning });
    }
    return;
  }
  showWorkspaceSwitchFailureToast(res, t);
}

const permColor = computed<string>(() => {
  const p = props.status.permission;
  if (p === 'auto') return 'var(--color-danger)';
  if (p === 'yolo') return 'var(--color-warning)';
  return 'var(--color-text-muted)';
});
const permSub = computed<string>(() => {
  const p = props.status.permission;
  if (p === undefined) return '';
  const desc = p === 'yolo' ? t('mobile.permYoloSub') : p === 'auto' ? t('mobile.permAutoSub') : t('mobile.permManualSub');
  return `${p} · ${desc}`;
});

const ctxPct = computed<number>(() =>
  props.status.ctxMax > 0
    ? Math.min(100, Math.max(0, Math.ceil((props.status.ctxUsed / props.status.ctxMax) * 100)))
    : 0,
);
const ctxValue = computed<string>(() =>
  props.status.ctxMax > 0 ? `${formatTokens(props.status.ctxUsed)}/${formatTokens(props.status.ctxMax)}` : t('status.statusNone'),
);

function setThinkingSegment(value: string): void {
  emit('setThinking', commitLevel(currentModel.value, value));
}

function cyclePermission(): void {
  const idx = props.status.permission === undefined ? -1 : PERM_MODES.indexOf(props.status.permission);
  const next = PERM_MODES[(idx + 1) % PERM_MODES.length]!;
  emit('setPermission', next);
}

function onPickModel(): void {
  emit('pickModel');
  emit('update:modelValue', false);
}

function onLogin(): void {
  emit('login');
  emit('update:modelValue', false);
}

function onLogout(): void {
  emit('logout');
  emit('update:modelValue', false);
}

function toggleAutoSessionTitle(): void {
  const enabled = client.config.value?.autoSessionTitle !== false;
  void client.updateConfig({ autoSessionTitle: !enabled });
}
</script>

<template>
  <BottomSheet
    :model-value="modelValue"
    :title="view === 'providers' ? t('settings.tabs.providers') : t('mobile.settingsTitle')"
    :close-on-esc="!isConfirmOpen && fontPageTarget === null"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template v-if="view === 'providers'">
      <button type="button" class="srow back-row" @click="view = 'main'">
        <Icon name="chevron-left" size="sm" aria-hidden="true" />
        <span class="srow-main">
          <span class="srow-label">{{ t('mobile.settingsTitle') }}</span>
        </span>
      </button>
      <div class="providers-page">
        <ProvidersPanel @login="emit('login')" />
      </div>
    </template>
    <div v-else-if="fontPageTarget" class="font-page">
      <FontSettingsPage :key="fontPageTarget" :target="fontPageTarget" source-panel="mobile_settings" @back="fontPage.back()" />
    </div>
    <template v-else>
    <div class="group-title">{{ t('mobile.groupSession') }}</div>
    <div class="card">
      <button type="button" class="srow" @click="onPickModel">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusModel') }}</span>
          <span class="srow-sub">{{ status.model }}</span>
        </span>
        <span class="chev">›</span>
      </button>

      <div class="srow read-only" :class="{ pref: thinkingSegments.length > 2 }">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusThinking') }}</span>
          <span
            v-if="thinkingAvailability === 'unsupported'"
            class="srow-sub"
          >{{ t('status.modeNotSupported') }}</span>
        </span>
        <SegmentedControl
          v-if="thinkingSegments.length > 1"
          :model-value="activeThinkingSegment"
          :options="thinkingOptions"
          size="sm"
          @update:model-value="setThinkingSegment"
        />
        <span
          v-else
          class="srow-val"
          :class="{ dim: thinkingLevel === 'off' }"
        >{{ thinkingLevel === 'off' ? t('status.planOff') : effortLabel(thinkingLevel) }}</span>
      </div>

      <button v-if="planOn || planEnabled" type="button" class="srow" role="switch" :aria-checked="planOn" @click="onTogglePlan">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusPlanMode') }}</span>
          <span class="srow-sub">{{ t('mobile.planModeSub') }}</span>
        </span>
        <span class="toggle" :class="{ on: planOn }" aria-hidden="true" />
      </button>

      <button v-if="!goalActive && goalEnabled" type="button" class="srow" role="switch" :aria-checked="goalOn" @click="onToggleGoal">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.goalLabel') }}</span>
          <span class="srow-sub">{{ t('mobile.goalModeSub') }}</span>
        </span>
        <span class="toggle" :class="{ on: goalOn }" aria-hidden="true" />
      </button>
      <button v-else-if="goalActive" type="button" class="srow" @click="onToggleGoal">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.goalLabel') }}</span>
          <span class="srow-sub">{{ t('mobile.goalModeSub') }}</span>
        </span>
        <Icon class="srow-chevron" name="chevron-right" size="sm" aria-hidden="true" />
      </button>

      <button v-if="swarmOn || swarmEnabled" type="button" class="srow" role="switch" :aria-checked="swarmOn" @click="emit('toggleSwarm')">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusSwarmMode') }}</span>
          <span class="srow-sub">{{ t('mobile.swarmModeSub') }}</span>
        </span>
        <span class="toggle" :class="{ on: swarmOn }" aria-hidden="true" />
      </button>

      <button v-if="towerOn || towerEnabled" type="button" class="srow" role="switch" :aria-checked="towerOn" @click="emit('toggleTower')">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusTowerMode') }}</span>
          <span class="srow-sub">{{ t('mobile.towerModeSub') }}</span>
        </span>
        <span class="toggle" :class="{ on: towerOn }" aria-hidden="true" />
      </button>

      <button type="button" class="srow" @click="cyclePermission">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusPermission') }}</span>
          <span class="srow-sub" :style="{ color: permColor }">{{ permSub }}</span>
        </span>
        <span class="chev">›</span>
      </button>

      <div class="srow read-only">
        <span class="srow-main">
          <span class="srow-label">{{ t('status.statusContext') }}</span>
          <span class="srow-sub">{{ ctxValue }}</span>
        </span>
        <span class="ctx-meter" :aria-label="ctxValue">
          <i :style="{ width: ctxPct + '%' }" />
        </span>
      </div>
    </div>

    <div class="cache-note">{{ t('status.cacheNote') }}</div>

    <div class="group-title">{{ t('mobile.groupApp') }}</div>
    <div class="card">
      <div class="srow read-only pref">
        <span class="srow-main">
          <span class="srow-label">{{ t('theme.colorSchemeLabel') }}</span>
        </span>
        <SegmentedControl
          :model-value="colorScheme ?? 'system'"
          :options="[
            { value: 'light', label: t('theme.light'), icon: 'light-mode' },
            { value: 'dark', label: t('theme.dark'), icon: 'dark-mode' },
            { value: 'system', label: t('theme.system') },
          ]"
          @update:model-value="onColorScheme"
        />
      </div>

      <div class="srow read-only pref">
        <span class="srow-main">
          <span class="srow-label">{{ t('sidebar.language') }}</span>
        </span>
        <LanguageSwitcher panel="mobile_settings" />
      </div>

      <BrowserTabTitleSetting v-if="!desktopBridge" source-panel="mobile_settings" />

      <div class="srow read-only pref">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.uiFontSize') }}</span>
        </span>
        <SegmentedControl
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

      <div
        ref="runningSendRowRef"
        class="srow read-only pref"
        :class="{ 'srow-highlighted': highlightedSetting === 'running-send-mode' }"
        :data-setting-highlighted="highlightedSetting === 'running-send-mode' ? 'true' : undefined"
      >
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.runningSendMode') }}</span>
          <span class="srow-sub">{{ t('settings.runningSendModeHint') }}</span>
        </span>
        <SegmentedControl
          :model-value="runningSendMode"
          :options="[
            { value: 'steer', label: t('settings.runningSendSteer') },
            { value: 'queue', label: t('settings.runningSendQueue') },
          ]"
          :aria-label="t('settings.runningSendMode')"
          @update:model-value="onRunningSendModeChange($event as RunningSendMode)"
        />
      </div>
      <button type="button" class="srow" role="switch" :aria-checked="pasteImageAutoMention" @click="setPasteImageAutoMention(!pasteImageAutoMention)">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.pasteImageAutoMention') }}</span>
          <span class="srow-sub">{{ t('settings.pasteImageAutoMentionHint') }}</span>
        </span>
        <span class="toggle" :class="{ on: pasteImageAutoMention }" aria-hidden="true" />
      </button>
      <button type="button" class="srow" role="switch" :aria-checked="externalSessionSyncEnabled" @click="setExternalSessionSyncEnabled(!externalSessionSyncEnabled)">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.syncTuiSession') }}</span>
          <span class="srow-sub">{{ t('settings.syncTuiSessionHint') }}</span>
        </span>
        <span class="toggle" :class="{ on: externalSessionSyncEnabled }" aria-hidden="true" />
      </button>
      <button type="button" class="srow" role="switch" :aria-checked="inlineSlashTrigger" @click="setInlineSlashTrigger(!inlineSlashTrigger)">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.inlineSlashTrigger') }}</span>
          <span class="srow-sub">{{ t('settings.inlineSlashTriggerHint') }}</span>
        </span>
        <Switch :model-value="inlineSlashTrigger" size="lg" decorative />
      </button>
      <button type="button" class="srow" role="switch" :aria-checked="turnFolding" @click="setTurnFolding(!turnFolding)">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.turnFolding') }}</span>
          <span class="srow-sub">{{ t('settings.turnFoldingHint') }}</span>
        </span>
        <span class="toggle" :class="{ on: turnFolding }" aria-hidden="true" />
      </button>
      <button type="button" class="srow" role="switch" :aria-checked="activityRunFolding" @click="setActivityRunFolding(!activityRunFolding)">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.activityRunFolding') }}</span>
          <span class="srow-sub">{{ t('settings.activityRunFoldingHint') }}</span>
        </span>
        <span class="toggle" :class="{ on: activityRunFolding }" aria-hidden="true" />
      </button>
      <button type="button" class="srow" role="switch" :aria-checked="client.config.value?.autoSessionTitle !== false" @click="toggleAutoSessionTitle()">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.autoSessionTitle') }}</span>
          <span class="srow-sub">{{ t('settings.autoSessionTitleHint') }}</span>
        </span>
        <span class="toggle" :class="{ on: client.config.value?.autoSessionTitle !== false }" aria-hidden="true" />
      </button>

      <div v-if="serverVersion" class="srow read-only">
        <span class="srow-main">
          <span class="srow-label">{{ t('settings.serverVersion') }}</span>
        </span>
        <span class="srow-val dim">{{ serverVersion }}</span>
      </div>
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
                {{ mobileWorkspaceInitial(ws.name) }}
              </template>
            </Avatar>
            <span class="srow-main">
              <span class="srow-label">{{ ws.name }}</span>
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
          <Button variant="ghost" size="sm" :disabled="client.switchingWorkspaceKey.value !== null" @click="void client.reloadManagedWorkspaces()">
            {{ t('account.retryWorkspaces') }}
          </Button>
        </div>
      </div>
    </template>

    <div class="group-title">{{ t('mobile.groupAccount') }}</div>
    <div class="card">
      <template v-if="signedIn">
        <div class="srow read-only acct-profile">
          <span class="acct-avatar" aria-hidden="true">
            <img v-if="showAvatar" :src="managedUserInfo?.avatar" alt="" @error="avatarLoadFailed = true" />
            <Icon v-else name="user" size="md" />
          </span>
          <span class="srow-main">
            <span class="acct-name-row">
              <span class="srow-label">{{ managedUserInfo?.nickname || t('sidebar.defaultUserName') }}</span>
              <Badge v-if="accountLevel" class="acct-level" variant="neutral" size="sm">{{ accountLevel }}</Badge>
            </span>
            <span class="srow-sub">{{ t('settings.signedIn') }}</span>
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

    <!-- Plan usage — the Settings dialog's PlanUsageCard, fetching per open.
         desktop fork: its PlanUsageCard requires `active` (view telemetry);
         the sheet mounts the card only while open, so mounted == visible. -->
    <div v-if="signedIn && modelValue" class="usage">
      <PlanUsageCard :on-fetch-usage="client.getUsage" :active="modelValue" />
    </div>
    </template>
  </BottomSheet>
</template>

<style scoped>
.group-title {
  padding: var(--space-4) max(var(--space-4), var(--safe-right)) var(--space-2) max(var(--space-4), var(--safe-left));
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.group-title:first-child {
  padding-top: 0;
}

.card {
  margin: 0 max(var(--space-4), var(--safe-right)) 0 max(var(--space-4), var(--safe-left));
  background: var(--color-surface);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.card > .srow {
  border-radius: 0;
  transition:
    background-color var(--duration-slow) var(--ease-out),
    box-shadow var(--duration-slow) var(--ease-out);
}
.card > .srow:first-child {
  border-top-left-radius: var(--radius-xl);
  border-top-right-radius: var(--radius-xl);
}
.card > .srow:last-child {
  border-bottom-left-radius: var(--radius-xl);
  border-bottom-right-radius: var(--radius-xl);
}
.card > * + .srow {
  border-top: var(--p-hairline) solid var(--color-line);
}
.card > .srow.srow-highlighted {
  position: relative;
  z-index: 1;
  background-color: var(--color-accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--color-accent-bd);
  animation: mobile-settings-row-highlight var(--duration-flash) var(--ease-out);
}
@keyframes mobile-settings-row-highlight {
  0% {
    background-color: color-mix(in srgb, var(--color-accent) 18%, var(--color-surface));
    box-shadow: inset 0 0 0 1.5px var(--color-accent);
  }
  100% {
    background-color: var(--color-accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--color-accent-bd);
  }
}
@media (prefers-reduced-motion: reduce) {
  .card > .srow {
    transition: none;
  }
  .card > .srow.srow-highlighted {
    animation: none;
  }
}

.srow:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.srow {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 52px;
  padding: var(--space-3) var(--space-4);
  background: none;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  color: var(--color-text);
}
.srow:hover:not(.read-only) { background: var(--color-hover); }
.srow:active:not(.read-only) { background: var(--color-surface-sunken); }
.srow.read-only { cursor: default; }

.srow-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.srow-label { font-size: var(--text-base); color: var(--color-text); }
.srow-sub {
  font-size: var(--text-base);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}

.back-row {
  min-height: var(--touch-target-min);
  color: var(--color-text-muted);
}
.back-row:hover {
  color: var(--color-text);
}
.font-page {
  margin: 0 max(var(--space-4), var(--safe-right)) var(--space-4) max(var(--space-4), var(--safe-left));
}
.providers-page {
  margin: 0 max(var(--space-4), var(--safe-right)) 0 max(var(--space-4), var(--safe-left));
}
.providers-page :deep(.pp-title) {
  display: none;
}
.srow-val {
  flex: none;
  font-family: var(--font-mono);
  font-size: var(--ui-font-size);
  font-weight: 500;
  color: var(--color-accent-hover);
}
.srow-val.dim {
  font-weight: 400;
  color: var(--color-text-muted);
}

.cache-note {
  padding: var(--space-1) max(var(--space-4), var(--safe-right)) 0 max(var(--space-4), var(--safe-left));
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  line-height: 1.4;
}

.chev {
  flex: none;
  color: var(--color-text-faint);
  font-size: 17px;
  line-height: 1;
}

.toggle {
  flex: none;
  width: 44px;
  height: 26px;
  border-radius: var(--radius-full);
  background: var(--color-line);
  position: relative;
  transition: background 0.18s;
}
.toggle.on { background: var(--color-accent); }
.toggle::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-full);
  box-sizing: border-box;
  background: var(--color-bg);
  border: var(--p-hairline) solid var(--color-line);
  box-shadow: var(--shadow-xs);
  transition: left 0.18s;
}
.toggle.on::after { left: 21px; }

.srow.pref {
  flex-wrap: wrap;
  cursor: default;
}
.srow.pref .srow-main {
  flex: 1 0 100%;
}

.srow.acct.in .srow-label { color: var(--color-accent-hover); font-weight: 500; }
.srow.acct.out .srow-label { color: var(--color-danger); }
.acct-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 50%;
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
}
.acct-avatar img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
}
.acct-name-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.acct-name-row .srow-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.acct-level {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.usage {
  margin: var(--space-4) max(var(--space-4), var(--safe-right)) 0 max(var(--space-4), var(--safe-left));
}
.usage :deep(.sec) {
  margin-bottom: 0;
}

.ctx-meter {
  flex: none;
  width: 96px;
  height: 5px;
  border-radius: var(--radius-full);
  background: var(--color-line);
  overflow: hidden;
}
.ctx-meter i {
  display: block;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--color-accent);
}

.mobile-ws-row {
  gap: var(--space-3);
}
.mobile-ws-row:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.mobile-ws-search-row {
  padding-top: var(--space-2);
  padding-bottom: var(--space-2);
}
.mobile-ws-search {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  padding: var(--space-1-5) var(--space-2-5);
  outline: none;
}

.srow,
.srow-sub,
.srow-val,
.cache-note { font-family: var(--sans); }
</style>
