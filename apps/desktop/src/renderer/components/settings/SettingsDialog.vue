<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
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
  visibleSettingsTabs,
  type SettingsTab,
} from '../../lib/settingsTabs';
import { track } from '../../lib/track';
import { Dialog, Icon, IconButton } from '../../ui';
import type { ShortcutActionId } from '../../../shared/action-ids';
import type { BrowserSettingsSection } from '../../../shared/browser-data';
import BrowserSettingsTab from '../browser/BrowserSettingsTab.vue';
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
  manageProject: [projectId: string];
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
const visibleTabs = computed(() => visibleSettingsTabs(desktopBridge));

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
  if (e.key === 'Escape' && !e.defaultPrevented && !isConfirmOpen.value && !remoteControl.conflictDialogOpen.value && !runtimeEnvironmentOpen.value) {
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
      <nav class="settings-tabs" role="tablist" :aria-label="t('settings.title')">
        <header class="settings-tabs-header">
          <h2 class="settings-dialog-title">{{ t('settings.title') }}</h2>
        </header>
        <div class="settings-tab-list">
          <template v-for="tb in visibleTabs" :key="tb.id">
            <button
              type="button"
              class="tab"
              role="tab"
              :aria-selected="activeTab === tb.id"
              :class="{ on: activeTab === tb.id }"
              @click="setTab(tb.id)"
            >
              <Icon :name="tb.icon" size="md" />
              <span>{{ t(tb.labelKey) }}</span>
            </button>
            <div
              v-if="tb.id === 'worktrees'"
              class="tab tab--external"
              data-settings-link="extensions"
              @click="openExtensionsInMainWindow"
            >
              <Icon name="plugin" size="md" />
              <span>{{ t('settings.tabs.extensions') }}</span>
              <IconButton
                size="sm"
                class="tab__external-btn"
                :label="t('settings.openExtensionsInMainWindow')"
                :tooltip="t('settings.openExtensionsInMainWindow')"
                tooltip-arrow
                @click.stop="openExtensionsInMainWindow"
              >
                <Icon name="arrow-up-right" size="sm" />
              </IconButton>
            </div>
          </template>
        </div>
      </nav>

      <section class="settings-region">
        <header class="settings-region-header">
          <IconButton size="sm" :label="t('settings.close')" :tooltip="t('settings.close')" @click="requestClose">
            <Icon name="close" size="md" />
          </IconButton>
        </header>
        <div ref="bodyRef" class="body" :class="{ scrolling: bodyScrolling }" @scroll="onBodyScroll">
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

        <section v-if="activeTab === 'browser'" class="panel">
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
          <WorktreesPanel @open-session="openWorktreeSession" @manage-project="emit('manageProject', $event)" />
        </section>

        <!-- Hotkeys (desktop-only). v-if (not v-show): the panel
             owns a document-level recording listener, so it must unmount
             when the tab is hidden — a hidden-but-mounted recorder would
             keep swallowing keys typed in the now-visible tab. -->
        <section v-if="activeTab === 'shortcuts'" class="panel">
          <ShortcutsPanel :initial-action="props.initialShortcutAction" />
        </section>

        </div>
      </section>
    </div>
    <RuntimeEnvironmentDialog v-model:open="runtimeEnvironmentOpen" />
  </Dialog>
</template>

<style scoped src="../../features/settings/settings-common.css"></style>

<style scoped>
.sd {
  display: grid;
  grid-template-columns: 184px 1fr;
  grid-template-areas: "tabs region";
  min-height: 0;
  height: 100%;
  user-select: none;
}
.settings-region { display: flex; min-width: 0; min-height: 0; flex-direction: column; grid-area: region; }
.settings-region-header,
.settings-tabs-header {
  display: flex;
  align-items: center;
  height: calc(var(--space-4) + var(--icon-button-sm) + var(--space-2));
  box-sizing: border-box;
}
.settings-region-header { justify-content: flex-end; padding-right: var(--space-5); }
.settings-tabs-header { padding-inline: var(--space-3); flex: none; }
.settings-dialog-title {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  color: var(--color-text);
}

.settings-tabs {
  display: flex;
  flex-direction: column;
  width: 184px;
  padding: 0 var(--space-2) var(--space-2);
  gap: 2px;
  min-height: 0;
  overflow: hidden;
  border-right: var(--p-hairline) solid var(--color-line);
  grid-area: tabs;
}
.settings-tab-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  overflow-y: auto;
  padding-block: var(--p-focus-ring-w);
  margin-block: calc(-1 * var(--p-focus-ring-w));
}
.tab {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  text-align: left;
  padding: 8px 10px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-ui-strong);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.tab:hover { background: var(--color-hover); color: var(--color-text-strong); }
.tab.on { background: var(--color-hover); color: var(--color-text); }
.tab:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.tab--external { padding-block: 5px; }
.tab__external-btn { margin-left: auto; }

.body { display: flex; flex-direction: column; overflow-y: auto; scrollbar-gutter: stable; padding: var(--space-2) 32px var(--space-5); flex: 1; min-width: 0; }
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
.panel { display: block; }

.body :deep(.ui-seg),
.body :deep(.ui-select__trigger),
.body :deep(.ui-button) {
  border-width: var(--p-hairline);
}

@media (max-width: 640px) {
  .sd {
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr;
    grid-template-areas:
      "tabs"
      "region";
  }
  .settings-tabs {
    width: auto;
    min-width: 0;
    padding: 0;
    border-right: none;
    border-bottom: var(--p-hairline) solid var(--color-line);
  }
  .settings-tabs-header {
    padding: var(--space-3);
  }
  .settings-tab-list {
    flex: none;
    flex-direction: row;
    gap: var(--space-1);
    overflow-x: auto;
    padding: 0 var(--space-3) var(--space-2);
    margin-block: 0;
  }
  .settings-region-header { padding: var(--space-3); }
  .body { padding-inline: var(--space-3); }
  .tab { white-space: nowrap; }
}
:deep(.ui-dialog--fixed-height) { height: min(780px, calc(var(--app-height, 100vh) - var(--space-8) * 2)); }
</style>

<style>
.ui-dialog.settings-dialog {
  width: min(980px, 96vw);
  max-width: min(880px, 96vw);
}
.ui-dialog.ui-dialog--fixed-height.settings-dialog {
  transition: height var(--duration-slow) var(--ease-in-out);
}
@media (prefers-reduced-motion: reduce) {
  .ui-dialog.ui-dialog--fixed-height.settings-dialog { transition: none; }
}
</style>
