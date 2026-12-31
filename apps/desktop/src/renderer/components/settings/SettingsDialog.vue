<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppConfig,
  AppConfigPatch,
  AppModel,
  ManagedQuotaResult,
  ManagedUserInfo,
} from '../../api/types';
import type { SettingsHighlightKey } from '../../client';
import type { ColorScheme, FontScale } from '../../client/client';
import { useConfirmDialog, useSessionSelection } from '../../client/composables';
import { useRemoteControl } from '../../composables/useRemoteControl';
import { useRuntimeEnvironment } from '../../composables/useRuntimeEnvironment';
import type { FontTarget } from '../../core/composables';
import { hasDesktopBridge } from '../../core/lib';
import {
  HostsPanel,
  ProvidersPanel,
  SettingsPageActionsKey,
  SettingsPageSubtitleKey,
  SettingsSubpageDepthKey,
  useDialogFocus,
  useSettingsSubpage,
  WorktreesPanel,
} from '../../features';
import AboutPanel from '../../features/settings/panels/AboutPanel.vue';
import AccountPanel from '../../features/settings/panels/AccountPanel.vue';
import AgentPanel from '../../features/settings/panels/AgentPanel.vue';
import ArchivedPanel from '../../features/settings/panels/ArchivedPanel.vue';
import GeneralPanel from '../../features/settings/panels/GeneralPanel.vue';
import LabPanel from '../../features/settings/panels/LabPanel.vue';
import { canOpenInNative, openTextFileInNative } from '../../lib/nativeOpenIn';
import { canPickWorkspaceDirectory, pickNativeFile } from '../../lib/nativeWorkspacePicker';
import { createRuntimeEnvironmentVersionTrigger } from '../../lib/runtimeEnvironment';
import {
  visibleSettingsNavGroups,
  type SettingsTab,
} from '../../lib/settingsTabs';
import { track } from '../../lib/track';
import { Dialog, Icon, IconButton, SelectCheckPlacementKey } from '../../ui';
import type { ShortcutActionId } from '../../../shared/action-ids';
import type { BrowserSettingsSection } from '../../../shared/browser-data';
import BrowserSettingsTab from '../browser/BrowserSettingsTab.vue';
import { browserFeatureDisabled } from '../../lib/browserPolicy';
import RemoteControlPanel from '../remote-control/RemoteControlPanel.vue';
import RuntimeEnvironmentDialog from './RuntimeEnvironmentDialog.vue';
import ShortcutsPanel from './ShortcutsPanel.vue';

const { t } = useI18n();
const desktopBridge = hasDesktopBridge();

const props = defineProps<{
  colorScheme: ColorScheme;
  fontScale: FontScale;
  managedProviderStatus?: string | null;
  managedUserInfo?: ManagedUserInfo | null;
  onFetchUsage: () => Promise<ManagedQuotaResult>;
  notify: boolean;
  notifyPermission?: string;
  notifySound: boolean;
  config?: AppConfig | null;
  models?: AppModel[];
  configSaving?: boolean;
  /** Tab to open on (default 'general'); deep links like the onboarding
      custom-provider entry land on 'providers'. Read once at mount. */
  initialTab?: SettingsTab;
  highlightKey?: SettingsHighlightKey;
  initialBrowserSection?: BrowserSettingsSection;
  initialShortcutAction?: ShortcutActionId;
  serverVersion?: string;
}>();

const emit = defineEmits<{
  setColorScheme: [colorScheme: ColorScheme];
  setFontScale: [scale: FontScale];
  setNotify: [on: boolean];
  setNotifySound: [on: boolean];
  login: [];
  logout: [];
  updateConfig: [patch: AppConfigPatch];
  openBrowserUrl: [url: string];
  createProject: [hostId: string];
  openExtensions: [];
  close: [];
}>();

const signedIn = computed(() => props.managedProviderStatus === 'authenticated');

const activeTab = ref<SettingsTab>(
  props.initialTab ?? (props.highlightKey === 'running-send-mode' ? 'agent' : 'general'),
);
const agentPanelRef = ref<InstanceType<typeof AgentPanel> | null>(null);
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

function triggerSettingHighlight(key: SettingsHighlightKey | undefined): void {
  clearHighlightTimer();
  if (!key) {
    highlightedSetting.value = null;
    return;
  }
  if (key === 'running-send-mode' && activeTab.value !== 'agent') {
    activeTab.value = 'agent';
  }
  highlightedSetting.value = key;
  void nextTick(() => {
    if (key === 'running-send-mode') {
      agentPanelRef.value?.scrollToRunningSendMode({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  });
  highlightTimer = setTimeout(() => {
    highlightedSetting.value = null;
    highlightTimer = null;
  }, 2200);
}

watch(
  () => props.highlightKey,
  (key) => {
    triggerSettingHighlight(key);
  },
);

const bodyScrolling = ref(false);
let bodyScrollHideTimer: ReturnType<typeof setTimeout> | null = null;

function onBodyScroll(): void {
  bodyScrolling.value = true;
  if (bodyScrollHideTimer) clearTimeout(bodyScrollHideTimer);
  bodyScrollHideTimer = setTimeout(() => {
    bodyScrolling.value = false;
    bodyScrollHideTimer = null;
  }, 900);
}

const remoteControl = useRemoteControl();
const navGroups = computed(() => visibleSettingsNavGroups(desktopBridge, browserFeatureDisabled.value));

const PAGE_TITLE_TABS: ReadonlySet<SettingsTab> = new Set([
  'account',
  'providers',
  'hosts',
  'remoteControl',
  'browser',
  'worktrees',
  'shortcuts',
  'archived',
]);
const PAGE_TITLE_KEY_OVERRIDES: Partial<Record<SettingsTab, string>> = {
  hosts: 'settings.hosts.title',
  worktrees: 'worktreeManage.title',
};
const pageTitle = computed(() => {
  if (!PAGE_TITLE_TABS.has(activeTab.value)) return '';
  const override = PAGE_TITLE_KEY_OVERRIDES[activeTab.value];
  if (override) return t(override);
  const tab = navGroups.value
    .flatMap((group) => group.items)
    .find((item) => item.kind === 'tab' && item.id === activeTab.value);
  return tab ? t(tab.labelKey) : '';
});
const pageActionsRef = ref<HTMLElement | null>(null);
const pageSubtitleRef = ref<HTMLElement | null>(null);
provide(SettingsPageActionsKey, pageActionsRef);
provide(SettingsPageSubtitleKey, pageSubtitleRef);
provide(SelectCheckPlacementKey, 'end');
const subpageDepth = ref(0);
provide(SettingsSubpageDepthKey, subpageDepth);
const subpageOpen = computed(() => subpageDepth.value > 0);
watch(browserFeatureDisabled, (disabled) => {
  if (disabled && activeTab.value === 'browser') activeTab.value = 'general';
});

const dialogRef = ref<HTMLElement | null>(null);
useDialogFocus(dialogRef);

const { isConfirmOpen } = useConfirmDialog();

const runtimeEnv = useRuntimeEnvironment();
const runtimeEnvironmentOpen = ref(false);

async function openRuntimeEnvironment(): Promise<void> {
  await runtimeEnv.refreshState();
  if (!runtimeEnv.available.value) return;
  runtimeEnvironmentOpen.value = true;
}

const onAppVersionClick = createRuntimeEnvironmentVersionTrigger(openRuntimeEnvironment);

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !e.defaultPrevented && !subpageOpen.value && !isConfirmOpen.value && !remoteControl.conflictDialogOpen.value && !runtimeEnvironmentOpen.value) {
    e.stopPropagation();
    void requestClose();
  }
}
onMounted(() => {
  document.addEventListener('keydown', handleKeydown);
  if (props.highlightKey) triggerSettingHighlight(props.highlightKey);
});
onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown);
  if (bodyScrollHideTimer) clearTimeout(bodyScrollHideTimer);
  clearHighlightTimer();
});

async function setTab(tab: SettingsTab): Promise<void> {
  if (tab !== activeTab.value) {
    if (!(await confirmDiscard())) return;
    clearHighlightTimer();
    highlightedSetting.value = null;
  }
  activeTab.value = tab;
}

async function confirmDiscard(): Promise<boolean> {
  const panel = agentPanelRef.value;
  if (panel && !(await panel.confirmDiscard())) return false;
  return true;
}

async function requestClose(): Promise<void> {
  if (!(await confirmDiscard())) return;
  emit('close');
}

async function openExtensionsInMainWindow(): Promise<void> {
  if (!(await confirmDiscard())) return;
  track('extension_manage_viewed', { source: 'settings' });
  emit('openExtensions');
}

const bodyRef = ref<HTMLElement | null>(null);
const settingsSubpage = useSettingsSubpage<FontTarget | 'quotaResetHistory'>(() => bodyRef.value);
const fontPageTarget = computed<FontTarget | null>(() =>
  settingsSubpage.page.value === 'quotaResetHistory' ? null : settingsSubpage.page.value,
);
const quotaResetHistoryOpen = computed(() => settingsSubpage.page.value === 'quotaResetHistory');
watch(activeTab, () => {
  settingsSubpage.reset();
  agentPanelRef.value?.reset();
  if (bodyRef.value) bodyRef.value.scrollTop = 0;
});
const { selectSession } = useSessionSelection();

function openWorktreeSession(sessionId: string): void {
  emit('close');
  void selectSession(sessionId);
}

defineExpose({ confirmDiscard });
</script>

<template>
  <Dialog :open="true" :close-on-esc="false" forward-esc :aria-label="t('settings.title')" size="xl" height="fixed" :panel-class="'settings-dialog'" :panel-style="settingsSubpage.fitHeight.value === null ? undefined : { height: `${settingsSubpage.fitHeight.value}px` }" :padded="false" level="grouped" @close="requestClose">
    <div ref="dialogRef" class="sd">
      <header class="settings-topbar">
        <h2 class="settings-dialog-title settings-heading">{{ t('settings.title') }}</h2>
        <IconButton size="sm" :label="t('settings.close')" :tooltip="t('settings.close')" @click="requestClose">
          <Icon name="close" size="md" />
        </IconButton>
      </header>

      <nav class="settings-tabs" role="tablist" :aria-label="t('settings.title')">
        <div class="settings-tab-list">
          <template v-for="(group, groupIndex) in navGroups" :key="group.id">
            <div v-if="groupIndex > 0" class="settings-tab-sep" role="separator" />
            <template v-for="item in group.items" :key="item.id">
              <button
                v-if="item.kind === 'tab'"
                type="button"
                class="tab"
                role="tab"
                :aria-selected="activeTab === item.id"
                :class="{ on: activeTab === item.id }"
                @click="setTab(item.id)"
              >
                <Icon :name="item.icon" size="md" />
                <span>{{ t(item.labelKey) }}</span>
              </button>
              <div
                v-else
                class="tab tab--external"
                :data-settings-link="item.id"
                @click="openExtensionsInMainWindow"
              >
                <Icon :name="item.icon" size="md" />
                <span>{{ t(item.labelKey) }}</span>
                <IconButton
                  size="sm"
                  class="tab__external-btn"
                  :label="t('settings.openExtensionsInMainWindow')"
                  :tooltip="t('settings.extensionsMovedTooltip')"
                  tooltip-arrow
                  @click.stop="openExtensionsInMainWindow"
                >
                  <Icon :name="item.externalIcon" />
                </IconButton>
              </div>
            </template>
          </template>
        </div>
      </nav>

      <div ref="bodyRef" class="body" :class="{ scrolling: bodyScrolling }" @scroll="onBodyScroll">
        <header v-if="!subpageOpen" class="settings-page-head">
          <div v-if="pageTitle" class="settings-page-headings">
            <h2 class="settings-page-title settings-heading">{{ pageTitle }}</h2>
            <div ref="pageSubtitleRef" class="settings-page-subtitle" />
          </div>
          <div ref="pageActionsRef" class="settings-page-actions" />
        </header>
        <GeneralPanel
          v-show="activeTab === 'general'"
          :color-scheme="colorScheme"
          :font-scale="fontScale"
          :notify="notify"
          :notify-permission="notifyPermission"
          :notify-sound="notifySound"
          :config="config"
          :config-saving="configSaving"
          :font-page-target="fontPageTarget"
          @set-color-scheme="emit('setColorScheme', $event)"
          @set-font-scale="emit('setFontScale', $event)"
          @set-notify="emit('setNotify', $event)"
          @set-notify-sound="emit('setNotifySound', $event)"
          @update-config="emit('updateConfig', $event)"
          @open-font-page="(target, origin) => settingsSubpage.open(target, origin)"
          @back="settingsSubpage.back()"
        />
        <section v-if="activeTab === 'hosts'" class="panel">
          <HostsPanel
            :open-ssh-config="canOpenInNative() ? (path: string) => void openTextFileInNative(path) : undefined"
            :pick-identity-file="canPickWorkspaceDirectory() ? (defaultPath?: string) => pickNativeFile({ title: t('settings.hosts.identityLabel'), defaultPath }) : undefined"
            :create-project="(hostId) => emit('createProject', hostId)"
          />
        </section>

        <section v-if="activeTab === 'remoteControl'" class="panel">
          <RemoteControlPanel
            :controller="remoteControl"
            :signed-in="signedIn"
            @login="emit('login')"
          />
        </section>

        <section v-if="activeTab === 'browser' && !browserFeatureDisabled" class="panel">
          <BrowserSettingsTab
            :initial-section="initialBrowserSection"
            @open-url="emit('openBrowserUrl', $event)"
          />
        </section>

        <AccountPanel
          v-show="activeTab === 'account'"
          :active="activeTab === 'account'"
          :signed-in="signedIn"
          :managed-user-info="managedUserInfo"
          :on-fetch-usage="props.onFetchUsage"
          :history-open="quotaResetHistoryOpen"
          @login="emit('login')"
          @logout="emit('logout')"
          @open-history="settingsSubpage.open('quotaResetHistory', $event)"
          @back="settingsSubpage.back()"
        />

        <AgentPanel
          v-show="activeTab === 'agent'"
          ref="agentPanelRef"
          :config="config"
          :models="models"
          :highlighted-setting="highlightedSetting"
          @update-config="emit('updateConfig', $event)"
        />

        <AboutPanel
          v-show="activeTab === 'advanced'"
          :server-version="serverVersion"
          :on-version-click="onAppVersionClick"
        />

        <LabPanel
          v-show="activeTab === 'lab'"
          :config="config"
          :signed-in="signedIn"
        />

        <!-- Archived sessions -->
        <ArchivedPanel v-show="activeTab === 'archived'" :active="activeTab === 'archived'" />

        <!-- Providers (accordion management). v-if (not v-show): the panel
             refetches providers/models on mount, so reopening the tab always
             shows fresh data. -->
        <section v-if="activeTab === 'providers'" class="panel">
          <ProvidersPanel @login="emit('login')" />
        </section>

        <section v-if="activeTab === 'worktrees'" class="panel">
          <WorktreesPanel @open-session="openWorktreeSession" />
        </section>

        <!-- Hotkeys (desktop-only). v-if (not v-show): the panel
             owns a document-level recording listener, so it must unmount
             when the tab is hidden — a hidden-but-mounted recorder would
             keep swallowing keys typed in the now-visible tab. -->
        <section v-if="activeTab === 'shortcuts'" class="panel">
          <ShortcutsPanel :initial-action="props.initialShortcutAction" />
        </section>
      </div>
    </div>
    <RuntimeEnvironmentDialog v-model:open="runtimeEnvironmentOpen" />
  </Dialog>
</template>

<style scoped src="../../features/settings/settings-heading.css"></style>

<style scoped>
.sd {
  display: grid;
  grid-template-columns: calc(200px * var(--ui-density)) minmax(0, 1fr);
  grid-template-rows: var(--space-12) minmax(0, 1fr);
  grid-template-areas:
    "topbar topbar"
    "tabs region";
  min-height: 0;
  height: 100%;
  user-select: none;
}
.settings-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding-inline: var(--space-4) calc((var(--space-12) - var(--icon-button-sm)) / 2);
  border-bottom: var(--p-hairline) solid var(--color-separator);
  grid-area: topbar;
}

.settings-tabs {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: var(--space-4) var(--space-2) var(--space-2);
  overflow: hidden;
  border-right: var(--p-hairline) solid var(--color-separator);
  grid-area: tabs;
}
.settings-tab-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  overflow-y: auto;
  padding-block: var(--p-focus-ring-w);
  margin-block: calc(-1 * var(--p-focus-ring-w));
}
.settings-tab-sep {
  flex: none;
  height: 0;
  margin: var(--space-1) var(--space-2);
  border-top: var(--p-hairline) solid var(--color-separator);
}
.tab {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-1-5);
  height: var(--space-8);
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: var(--leading-settings-body);
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.tab:hover { background: var(--color-hover); }
.tab.on { background: var(--color-selected); }
.tab:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.tab :deep(.kw-icon) { width: 18px; height: 18px; }
.tab--external { padding-right: 1.5px; }
.tab__external-btn { margin-left: auto; border-radius: var(--radius-md); }

.body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: var(--space-4) var(--space-10) var(--space-10);
  grid-area: region;
}
.body::-webkit-scrollbar { width: 4px; }
.body::-webkit-scrollbar-track { background: transparent; }
.body::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: var(--radius-full);
  transition: background var(--duration-base) var(--ease-out);
}
.body.scrolling::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text) 12%, transparent);
}
.body.scrolling::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--color-text) 25%, transparent);
}
.settings-page-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  flex: none;
  align-items: start;
  column-gap: var(--space-4);
  min-height: var(--space-6);
  margin-bottom: var(--space-2);
}
.settings-page-head:not(:has(.settings-page-title)):has(.settings-page-actions:empty) { display: none; }
.settings-page-headings {
  display: contents;
}
.settings-page-title {
  grid-area: 1 / 1;
}
.settings-page-subtitle:empty {
  display: none;
}
.settings-page-subtitle {
  grid-area: 2 / 1 / auto / -1;
  min-width: 0;
  margin-top: var(--space-05);
}
.settings-page-head:has(.settings-page-subtitle:not(:empty)) {
  margin-bottom: var(--space-5);
}
.settings-page-actions {
  grid-area: 1 / 2;
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  height: var(--space-6);
}
.settings-page-head:has(.settings-page-subtitle:not(:empty)) .settings-page-actions {
  grid-row: 1 / -1;
  align-self: center;
}
.panel { display: block; }

.body :deep(.ui-badge--sm) {
  height: calc(20px * var(--ui-density));
  padding: 0 var(--space-1);
  border: none;
  border-radius: var(--radius-xs);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-settings-caption);
}
.body :deep(.ui-badge--sm.ui-badge--neutral) {
  background: var(--color-hover);
  color: var(--color-text-muted);
}
.body :deep(.ui-button) {
  border-width: var(--p-hairline);
}

@media (max-width: 640px) {
  .sd {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: var(--space-12) auto minmax(0, 1fr);
    grid-template-areas:
      "topbar"
      "tabs"
      "region";
  }
  .settings-tabs {
    padding: 0;
    border-right: none;
    border-bottom: var(--p-hairline) solid var(--color-separator);
  }
  .settings-tab-list {
    flex: none;
    flex-direction: row;
    gap: var(--space-1);
    overflow-x: auto;
    padding: var(--space-2) var(--space-3);
    margin-block: 0;
  }
  .settings-tab-sep { display: none; }
  .body { padding: var(--space-4) var(--space-3) var(--space-6); }
  .tab { white-space: nowrap; }
}
</style>

<style>
.ui-dialog.settings-dialog {
  width: min(980px, 96vw);
  max-width: 96vw;
  border-color: var(--color-separator);
  --space-05: calc(2px * var(--ui-density));
  --space-1: calc(4px * var(--ui-density));
  --space-1-5: calc(6px * var(--ui-density));
  --space-2: calc(8px * var(--ui-density));
  --space-3: calc(12px * var(--ui-density));
  --space-4: calc(16px * var(--ui-density));
  --space-5: calc(20px * var(--ui-density));
  --space-6: calc(24px * var(--ui-density));
  --space-8: calc(32px * var(--ui-density));
  --space-10: calc(40px * var(--ui-density));
  --space-12: calc(48px * var(--ui-density));
}
.ui-dialog.settings-dialog .ui-button--xs {
  height: calc(26px * var(--ui-density));
  line-height: var(--leading-settings-caption);
}
.ui-dialog.settings-dialog .ui-button--md {
  height: calc(32px * var(--ui-density));
  padding: 0 calc(10px * var(--ui-density));
  line-height: var(--leading-settings-body);
}
.ui-dialog.settings-dialog .ui-seg--sm .ui-seg__item {
  height: calc(24px * var(--ui-density));
  padding: calc(2px * var(--ui-density)) calc(10px * var(--ui-density));
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
}
.ui-dialog.settings-dialog .ui-seg--sm .ui-seg__icon {
  width: calc(18px * var(--ui-density));
  height: calc(18px * var(--ui-density));
}
.ui-dialog.settings-dialog .ui-switch {
  --ui-switch-thumb: calc(14px * var(--ui-density));
  --ui-switch-hover-thumb: calc(12px * var(--ui-density));
  --ui-switch-inset: calc(2px * var(--ui-density));
  width: calc(32px * var(--ui-density));
  height: calc(18px * var(--ui-density));
}
.ui-dialog.ui-dialog--fixed-height.settings-dialog {
  height: min(780px, calc(var(--app-height, 100vh) - var(--space-8) * 2));
  transition: height var(--duration-slow) var(--ease-in-out);
}
@media (max-width: 640px) {
  .ui-dialog.ui-dialog--fixed-height.settings-dialog {
    height: calc(var(--app-height, 100dvh) * 0.86);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ui-dialog.ui-dialog--fixed-height.settings-dialog { transition: none; }
}
</style>
