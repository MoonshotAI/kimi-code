<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { copyTextToClipboard } from '../../core/lib';
import { Button, CopyCheckIcon, Favicon, Icon, IconButton, ProgressBar, SearchField, SegmentedControl, Select, Switch } from '../../ui';
import { BROWSER_AGENT_DOWNLOAD_LIMITS, BROWSER_AGENT_DOWNLOAD_LIMIT_DEFAULT } from '../../../shared/browser-data';
import { formatDownloadBytes as formatBytes } from '../../../shared/browser-download-status';
import type {
  BrowserDataSnapshot,
  BrowserDownloadControl,
  BrowserDownloadItem,
  BrowserSettingsSection,
} from '../../../shared/browser-data';
import { BROWSER_SEARCH_ENGINES, isBrowserSearchEngine } from '../../../shared/browser-search';
import { isBrowserAutoplay } from '../../../shared/browser-autoplay';
import { isBrowserSound } from '../../../shared/browser-sound';
import BrowserSitesPanel from './BrowserSitesPanel.vue';
import BrowserUserAgentSettings from './BrowserUserAgentSettings.vue';
import { BlockState, SettingsRow, SettingsSection } from '../../features/settings/ui';
import { splitSearchMatches } from '../../lib/highlightMatch';
import { getNativeBrowserBridge } from '../../lib/nativeBrowser';
import { track } from '../../lib/track';
import {
  canCancelDownload,
  canCopyDownloadLink,
  canOpenDownload,
  canPauseDownload,
  canRemoveDownload,
  canResumeDownload,
  canRetryDownload,
  downloadProgress,
  downloadStatus as formatDownloadStatus,
  formatDownloadTime,
  isDeletedDownload,
  isPausedDownload,
  setBrowserDownloadsWatch,
} from '../../lib/browserDownloads';

const props = withDefaults(defineProps<{ initialSection?: BrowserSettingsSection }>(), {
  initialSection: 'settings',
});
const emit = defineEmits<{ openUrl: [url: string] }>();
const { t, locale } = useI18n();
const bridge = getNativeBrowserBridge();
const snapshot = ref<BrowserDataSnapshot | null>(null);
const downloads = ref<BrowserDownloadItem[]>([]);
let downloadsRevision = 0;
const loading = ref(false);
const historyQuery = ref('');
const downloadQuery = ref('');
const failedFavicons = ref(new Set<string>());

function onFaviconError(favicon?: string): void {
  if (favicon !== undefined) failedFavicons.value.add(favicon);
}
const activeSection = ref<BrowserSettingsSection>(props.initialSection);
const downloadsWatchOwner = Symbol('browser-settings-downloads');

const sectionOptions = computed(() => [
  { value: 'settings', label: t('browser.settings.title') },
  { value: 'downloads', label: t('browser.downloads.title') },
  { value: 'history', label: t('browser.history.title') },
  { value: 'sites', label: t('browser.sites.title') },
]);

const searchOptions = Object.entries(BROWSER_SEARCH_ENGINES).map(([value, provider]) => ({ value, label: provider.name }));
const autoplayOptions = computed(() => [
  { value: 'block', label: t('browser.settings.autoplayBlock') },
  { value: 'allow', label: t('browser.settings.autoplayAllow') },
]);

async function setAutoplay(value: string): Promise<void> {
  if (bridge !== null && isBrowserAutoplay(value)) snapshot.value = await bridge.browserUpdatePreferences({ autoplay: value });
}

const soundOptions = computed(() => [
  { value: 'muted', label: t('browser.settings.soundMuted') },
  { value: 'on', label: t('browser.settings.soundOn') },
]);

async function setSound(value: string): Promise<void> {
  if (bridge !== null && isBrowserSound(value)) snapshot.value = await bridge.browserUpdatePreferences({ sound: value });
}

async function setSearchEngine(value: string): Promise<void> {
  if (bridge === null || !isBrowserSearchEngine(value)) return;
  snapshot.value = await bridge.browserUpdatePreferences({ searchEngine: value });
  track('settings_changed', { key: 'browser-search-engine', value, source_panel: 'settings' });
}

const ZOOM_TRACK_VALUES = new Map<number, '75' | '90' | '100' | '110' | '125' | '150'>([
  [0.75, '75'],
  [0.9, '90'],
  [1, '100'],
  [1.1, '110'],
  [1.25, '125'],
  [1.5, '150'],
]);

const zoomOptions = [...ZOOM_TRACK_VALUES.keys()].map((value) => ({
  value: String(value),
  label: `${Math.round(value * 100)}%`,
}));

async function refresh(): Promise<void> {
  if (bridge === null) return;
  loading.value = true;
  failedFavicons.value.clear();
  try {
    await Promise.all([
      bridge.browserGetData().then((next) => { snapshot.value = next; }),
      activeSection.value === 'downloads' ? refreshDownloads() : undefined,
    ]);
  } finally {
    loading.value = false;
  }
}

async function refreshDownloads(): Promise<void> {
  if (bridge === null) return;
  const revision = downloadsRevision;
  const next = await bridge.browserGetDownloads();
  if (revision === downloadsRevision) downloads.value = next;
}

function setSection(value: string): void {
  if (value === 'settings' || value === 'downloads' || value === 'history' || value === 'sites') {
    activeSection.value = value;
  }
}

async function setAgentControl(value: boolean): Promise<void> {
  if (bridge === null) return;
  snapshot.value = await bridge.browserUpdatePreferences({ agentControl: value });
  track('settings_changed', { key: 'browser-agent-control', value: value ? 'on' : 'off', source_panel: 'settings' });
}

async function setSubagentControl(value: boolean): Promise<void> {
  if (bridge === null) return;
  snapshot.value = await bridge.browserUpdatePreferences({ subagentControl: value });
  track('settings_changed', { key: 'browser-subagent-control', value: value ? 'on' : 'off', source_panel: 'settings' });
}

async function setAgentLocalFiles(value: boolean): Promise<void> {
  if (bridge !== null) snapshot.value = await bridge.browserUpdatePreferences({ agentLocalFiles: value });
}

async function setAskWhereToSave(value: boolean): Promise<void> {
  if (bridge === null) return;
  snapshot.value = await bridge.browserUpdatePreferences({ askWhereToSave: value });
  track('settings_changed', { key: 'browser-ask-where-to-save', value: value ? 'on' : 'off', source_panel: 'settings' });
}

const AGENT_LIMIT_TRACK_VALUES = new Map<number, '100mb' | '500mb' | '1gb' | '5gb'>([
  [100 * 1_024 ** 2, '100mb'],
  [500 * 1_024 ** 2, '500mb'],
  [1_024 ** 3, '1gb'],
  [5 * 1_024 ** 3, '5gb'],
]);
const agentLimitOptions = computed(() => [
  ...BROWSER_AGENT_DOWNLOAD_LIMITS.map(value => ({ value: String(value), label: formatBytes(value) })),
  { value: 'unlimited', label: t('browser.settings.agentDownloadUnlimited') },
]);
const agentLimitValue = computed(() => {
  const limit = snapshot.value?.preferences.agentDownloadLimitBytes;
  return limit === null ? 'unlimited' : String(limit ?? BROWSER_AGENT_DOWNLOAD_LIMIT_DEFAULT);
});
const agentDownloads = computed(() => snapshot.value?.agentDownloads);
const checkingAccess = ref(false);

async function setAgentDownloadLimit(value: string): Promise<void> {
  if (bridge === null) return;
  const limit = value === 'unlimited' ? null : Number(value);
  if (limit !== null && !Number.isSafeInteger(limit)) return;
  snapshot.value = await bridge.browserUpdatePreferences({ agentDownloadLimitBytes: limit });
  const tracked = limit === null ? 'unlimited' : AGENT_LIMIT_TRACK_VALUES.get(limit);
  if (tracked !== undefined) track('settings_changed', { key: 'browser-agent-download-limit', value: tracked, source_panel: 'settings' });
}

async function chooseAgentDownloadDirectory(): Promise<void> {
  if (!bridge?.browserChooseAgentDownloadDirectory) return;
  const wasCustom = snapshot.value?.agentDownloads?.custom === true;
  const previousPath = snapshot.value?.agentDownloads?.path;
  snapshot.value = await bridge.browserChooseAgentDownloadDirectory();
  const next = snapshot.value.agentDownloads;
  if (next?.custom === true && (!wasCustom || next.path !== previousPath)) {
    track('settings_changed', { key: 'browser-agent-download-location', value: 'custom', source_panel: 'settings' });
  }
}

async function resetAgentDownloadDirectory(): Promise<void> {
  if (bridge === null) return;
  snapshot.value = await bridge.browserUpdatePreferences({ agentDownloadDirectory: null });
  track('settings_changed', { key: 'browser-agent-download-location', value: 'default', source_panel: 'settings' });
}

async function checkDownloadsAccess(): Promise<void> {
  if (!bridge?.browserCheckDownloadsAccess || checkingAccess.value) return;
  checkingAccess.value = true;
  try {
    snapshot.value = await bridge.browserCheckDownloadsAccess();
  } finally {
    checkingAccess.value = false;
  }
}

async function setDefaultZoom(value: string): Promise<void> {
  if (bridge === null) return;
  const defaultZoomFactor = Number(value);
  if (Number.isFinite(defaultZoomFactor)) {
    snapshot.value = await bridge.browserUpdatePreferences({ defaultZoomFactor });
    const tracked = ZOOM_TRACK_VALUES.get(defaultZoomFactor);
    if (tracked !== undefined) track('settings_changed', { key: 'browser-default-zoom', value: tracked, source_panel: 'settings' });
  }
}

async function clearHistory(): Promise<void> {
  if (bridge !== null) snapshot.value = await bridge.browserClearHistory();
}

async function clearDownloads(): Promise<void> {
  if (bridge === null) return;
  snapshot.value = await bridge.browserClearDownloads();
  await refreshDownloads();
}

async function openDownload(entry: BrowserDownloadItem, action: 'open' | 'show'): Promise<void> {
  if (bridge === null) return;
  const opened = await bridge.browserOpenDownload(entry.id, action).catch(() => false);
  if (!opened) await refreshDownloads();
}

async function controlDownload(entry: BrowserDownloadItem, action: BrowserDownloadControl['action'] | 'retry'): Promise<void> {
  if (bridge === null) return;
  const done = await bridge.browserOpenDownload(entry.id, action).catch(() => false);
  if (!done) await refreshDownloads();
}

const copiedDownload = ref<string | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function copyDownloadLink(entry: BrowserDownloadItem): Promise<void> {
  if (!(await copyTextToClipboard(entry.url))) return;
  copiedDownload.value = entry.id;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedDownload.value = null; }, 1500);
}

async function removeDownload(entry: BrowserDownloadItem): Promise<void> {
  if (bridge === null) return;
  const removed = await bridge.browserRemoveDownload(entry.id).catch(() => false);
  if (!removed) {
    await refreshDownloads();
    return;
  }
  downloadsRevision += 1;
  downloads.value = downloads.value.filter((candidate) => candidate.id !== entry.id);
}

function groupByDate<T>(entries: readonly T[], timestamp: (entry: T) => number) {
  const groups = new Map<number, T[]>();
  for (const entry of [...entries].sort((a, b) => timestamp(b) - timestamp(a))) {
    const date = new Date(timestamp(entry));
    date.setHours(0, 0, 0, 0);
    const day = date.getTime();
    const group = groups.get(day) ?? [];
    group.push(entry);
    groups.set(day, group);
  }
  return [...groups].map(([date, entries]) => ({ date, entries }));
}

const downloadGroups = computed(() => groupByDate(downloads.value.filter((entry) => `${entry.filename} ${entry.url}`.toLowerCase().includes(downloadQuery.value.trim().toLowerCase())), (entry) => entry.startedAt));
const historyGroups = computed(() => groupByDate((snapshot.value?.history ?? []).filter((entry) => `${entry.title} ${entry.url}`.toLowerCase().includes(historyQuery.value.trim().toLowerCase())), (entry) => entry.visitedAt));

function formatGroupDate(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (value === today.getTime()) return t('browser.records.today');
  today.setDate(today.getDate() - 1);
  if (value === today.getTime()) return t('browser.records.yesterday');
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'long' }).format(value);
}

function formatDate(value: number): string {
  return formatDownloadTime(value, locale.value);
}

function downloadStatus(entry: BrowserDownloadItem): string {
  return formatDownloadStatus(t, entry, locale.value);
}

function onWindowFocus(): void {
  if (activeSection.value === 'downloads') void refreshDownloads();
}

watch(activeSection, (section, previous) => {
  setBrowserDownloadsWatch(downloadsWatchOwner, section === 'downloads');
  if (section === 'downloads' && previous !== undefined) void refreshDownloads();
}, { immediate: true });

let offDownloads: (() => void) | undefined;
let offPolicy: (() => void) | undefined;

onMounted(() => {
  offDownloads = bridge?.onBrowserDownloads((next) => {
    downloadsRevision += 1;
    downloads.value = next;
  });
  offPolicy = bridge?.onBrowserPolicyChanged?.(() => {
    void bridge.browserGetData().then((next) => { snapshot.value = next; });
  });
  window.addEventListener('focus', onWindowFocus);
  void refresh();
});

onUnmounted(() => {
  clearTimeout(copiedTimer);
  setBrowserDownloadsWatch(downloadsWatchOwner, false);
  offDownloads?.();
  offPolicy?.();
  window.removeEventListener('focus', onWindowFocus);
});
</script>

<template>
  <div class="browser-settings-panel">
    <div v-if="activeSection !== 'sites'" class="bsp-toolbar">
      <SegmentedControl
        class="bsp-nav"
        size="sm"
        :model-value="activeSection"
        :options="sectionOptions"
        :aria-label="t('browser.settings.sectionAria')"
        @update:model-value="setSection"
      />
      <SearchField
        v-if="activeSection === 'downloads'"
        v-model="downloadQuery"
        :aria-label="t('browser.records.searchDownloads')"
        :placeholder="t('browser.records.searchDownloads')"
      />
      <SearchField
        v-else-if="activeSection === 'history'"
        v-model="historyQuery"
        :aria-label="t('browser.records.searchHistory')"
        :placeholder="t('browser.records.searchHistory')"
      />
      <IconButton
        v-if="activeSection === 'downloads' || activeSection === 'history'"
        size="sm"
        :label="t(activeSection === 'downloads' ? 'browser.downloads.refresh' : 'browser.history.refresh')"
        :tooltip="t(activeSection === 'downloads' ? 'browser.downloads.refresh' : 'browser.history.refresh')"
        :disabled="loading"
        @click="refresh"
      >
        <Icon name="refresh" class="bsp-icon-18" />
      </IconButton>
      <Button
        v-if="activeSection === 'downloads' && downloads.some(canRemoveDownload)"
        variant="secondary"
        class="bsp-ghost-btn"
        @click="clearDownloads"
      >
        {{ t('browser.downloads.clear') }}
      </Button>
      <Button
        v-else-if="activeSection === 'history' && snapshot && snapshot.history.length > 0"
        variant="secondary"
        class="bsp-ghost-btn"
        @click="clearHistory"
      >
        {{ t('browser.history.clear') }}
      </Button>
    </div>

    <section v-if="activeSection === 'settings'" class="bsp-section">
      <SettingsSection v-if="snapshot">
        <SettingsRow
          lines="two"
          :disabled="snapshot.policy?.pinnedAgentControl === true"
        >
          <div class="bsp-row-title">{{ t('browser.settings.agentControl') }}</div>
          <div class="bsp-row-hint">{{ t('browser.settings.agentControlHint') }}</div>
          <div v-if="snapshot.policy?.managed" class="bsp-row-hint policy-hint">{{ snapshot.policy.reason || t('browser.settings.policyManagedHint') }}</div>
          <template #trail>
            <Switch
              :model-value="snapshot.preferences.agentControl"
              :label="t('browser.settings.agentControl')"
              :disabled="snapshot.policy?.pinnedAgentControl === true"
              @update:model-value="setAgentControl"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :disabled="!snapshot.preferences.agentControl || snapshot.policy?.pinnedSubagentControl === true"
        >
          <div class="bsp-row-title">{{ t('browser.settings.subagentControl') }}</div>
          <div class="bsp-row-hint">{{ t('browser.settings.subagentControlHint') }}</div>
          <div v-if="snapshot.policy?.pinnedSubagentControl && snapshot.policy?.managed" class="bsp-row-hint policy-hint">{{ t('browser.settings.policyManagedHint') }}</div>
          <template #trail>
            <Switch
              :model-value="snapshot.preferences.subagentControl"
              :label="t('browser.settings.subagentControl')"
              :disabled="!snapshot.preferences.agentControl || snapshot.policy?.pinnedSubagentControl === true"
              @update:model-value="setSubagentControl"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :disabled="!snapshot.preferences.agentControl"
          :label="t('browser.settings.agentLocalFiles')"
          :description="t('browser.settings.agentLocalFilesHint')"
        >
          <template #trail>
            <Switch
              :model-value="snapshot.preferences.agentLocalFiles"
              :label="t('browser.settings.agentLocalFiles')"
              :disabled="!snapshot.preferences.agentControl"
              @update:model-value="setAgentLocalFiles"
            />
          </template>
        </SettingsRow>
        <SettingsRow lines="two" :label="t('browser.settings.searchEngine')" :description="t('browser.settings.searchEngineHint')">
          <template #trail>
            <span class="bsp-select-control"><Select size="sm" menu-align="end" :model-value="snapshot.preferences.searchEngine" :options="searchOptions" :aria-label="t('browser.settings.searchEngine')" @update:model-value="setSearchEngine" /></span>
          </template>
        </SettingsRow>
        <SettingsRow lines="two" :label="t('browser.settings.autoplay')" :description="t('browser.settings.autoplayHint')">
          <template #trail>
            <span class="bsp-select-control"><Select size="sm" menu-align="end" :model-value="snapshot.preferences.autoplay" :options="autoplayOptions" :aria-label="t('browser.settings.autoplay')" @update:model-value="setAutoplay" /></span>
          </template>
        </SettingsRow>
        <SettingsRow lines="two" :label="t('browser.settings.sound')" :description="t('browser.settings.soundHint')">
          <template #trail>
            <span class="bsp-select-control"><Select size="sm" menu-align="end" :model-value="snapshot.preferences.sound" :options="soundOptions" :aria-label="t('browser.settings.sound')" @update:model-value="setSound" /></span>
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :label="t('browser.settings.downloadsPrompt')"
          :description="t('browser.settings.downloadsPromptHint')"
        >
          <template #trail>
            <Switch
              :model-value="snapshot.preferences.askWhereToSave"
              :label="t('browser.settings.downloadsPrompt')"
              @update:model-value="setAskWhereToSave"
            />
          </template>
        </SettingsRow>
        <SettingsRow v-if="agentDownloads" lines="two" class="bsp-agent-downloads">
          <div class="bsp-row-title">{{ t('browser.settings.agentDownloadLocation') }}</div>
          <div class="bsp-row-hint">{{ t('browser.settings.agentDownloadLocationHint') }}</div>
          <div class="bsp-agent-path">{{ agentDownloads.path }}</div>
          <div v-if="agentDownloads.fallback" class="bsp-row-hint bsp-agent-note">{{ t('browser.settings.agentDownloadFallback') }}</div>
          <div v-else-if="!agentDownloads.custom && agentDownloads.access === 'unknown'" class="bsp-row-hint bsp-agent-note">{{ t('browser.settings.agentDownloadAccessHint') }}</div>
          <template #trail>
            <Button v-if="!agentDownloads.custom && agentDownloads.access !== 'granted'" variant="secondary" :loading="checkingAccess" @click="checkDownloadsAccess">

              {{ agentDownloads.fallback ? t('browser.settings.agentDownloadAccessRetry') : t('browser.settings.agentDownloadAccess') }}
            </Button>
            <Button variant="secondary" @click="chooseAgentDownloadDirectory">{{ t('browser.settings.agentDownloadChoose') }}</Button>
            <Button v-if="agentDownloads.custom" variant="secondary" @click="resetAgentDownloadDirectory">{{ t('browser.settings.agentDownloadReset') }}</Button>
          </template>
        </SettingsRow>
        <SettingsRow lines="two" :label="t('browser.settings.agentDownloadLimit')" :description="t('browser.settings.agentDownloadLimitHint')">
          <template #trail>
            <span class="bsp-select-control">
              <Select size="sm" menu-align="end" :model-value="agentLimitValue" :options="agentLimitOptions" :aria-label="t('browser.settings.agentDownloadLimit')" @update:model-value="setAgentDownloadLimit" />
            </span>
          </template>
        </SettingsRow>
        <SettingsRow lines="two" :label="t('browser.settings.defaultZoom')" :description="t('browser.settings.defaultZoomHint')">
          <template #trail>
            <span class="bsp-select-control">
              <Select
                size="sm"
                menu-align="end"
                :model-value="String(snapshot.preferences.defaultZoomFactor)"
                :options="zoomOptions"
                :aria-label="t('browser.settings.defaultZoom')"
                @update:model-value="setDefaultZoom"
              />
            </span>
          </template>
        </SettingsRow>
      </SettingsSection>
      <BrowserUserAgentSettings v-if="snapshot" :snapshot="snapshot" @update="snapshot = $event" />
    </section>

    <section v-else-if="activeSection === 'downloads'" class="bsp-section">
      <template v-if="snapshot">
        <BlockState
          v-if="downloadGroups.length === 0"
          status="empty"
          :title="t(downloads.length === 0 ? 'browser.downloads.empty' : 'browser.records.noResults')"
        />
        <template v-else>
          <div v-for="group in downloadGroups" :key="group.date" class="bsp-download-group bsp-date-section">
            <div class="bsp-date-title">{{ formatGroupDate(group.date) }}</div>
            <SettingsSection>
            <SettingsRow v-for="entry in group.entries" :key="entry.id" lines="two" class="bsp-item bsp-download-item">
              <template #lead>
                <Icon name="download" />
              </template>
              <button
                v-if="canOpenDownload(entry)"
                type="button"
                class="bsp-item-title bsp-download-name"
                @click="openDownload(entry, 'open')"
              ><span v-for="(segment, index) in splitSearchMatches(entry.filename, downloadQuery)" :key="index" :class="{ 'bsp-match': segment.match }">{{ segment.text }}</span></button>
              <strong v-else class="bsp-item-title" :class="{ 'bsp-download-deleted': isDeletedDownload(entry) }"><span v-for="(segment, index) in splitSearchMatches(entry.filename, downloadQuery)" :key="index" :class="{ 'bsp-match': segment.match }">{{ segment.text }}</span></strong>
              <small class="bsp-download-status">{{ downloadStatus(entry) }}</small>
              <ProgressBar
                v-if="entry.state === 'progressing'"
                class="bsp-progress"
                :class="{ 'bsp-progress-paused': isPausedDownload(entry) }"
                :value="downloadProgress(entry)"
                :label="`${t(isPausedDownload(entry) ? 'browser.downloads.paused' : 'browser.downloads.progressing')} ${entry.filename}`"
              />
              <template #trail>
                <span class="bsp-item-actions">
                  <IconButton
                    v-if="canPauseDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.pause')"
                    :tooltip="t('browser.downloads.pause')"
                    @click="controlDownload(entry, 'pause')"
                  >
                    <Icon name="pause" />
                  </IconButton>
                  <IconButton
                    v-if="canResumeDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.resume')"
                    :tooltip="t('browser.downloads.resume')"
                    @click="controlDownload(entry, 'resume')"
                  >
                    <Icon name="play" />
                  </IconButton>
                  <IconButton
                    v-if="canRetryDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.retry')"
                    :tooltip="t('browser.downloads.retry')"
                    @click="controlDownload(entry, 'retry')"
                  >
                    <Icon name="refresh" />
                  </IconButton>
                  <IconButton
                    v-if="canCancelDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.cancel')"
                    :tooltip="t('browser.downloads.cancel')"
                    @click="controlDownload(entry, 'cancel')"
                  >
                    <Icon name="close" />
                  </IconButton>
                  <IconButton
                    v-if="canCopyDownloadLink(entry)"
                    size="sm"
                    :label="t(copiedDownload === entry.id ? 'browser.downloads.linkCopied' : 'browser.downloads.copyLink')"
                    :tooltip="t(copiedDownload === entry.id ? 'browser.downloads.linkCopied' : 'browser.downloads.copyLink')"
                    @click="copyDownloadLink(entry)"
                  >
                    <CopyCheckIcon :copied="copiedDownload === entry.id" icon="link" size="md" />
                  </IconButton>
                  <IconButton
                    v-if="canOpenDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.showInFolder')"
                    :tooltip="t('browser.downloads.showInFolder')"
                    @click="openDownload(entry, 'show')"
                  >
                    <Icon name="folder" />
                  </IconButton>
                  <IconButton
                    v-if="canRemoveDownload(entry)"
                    size="sm"
                    :label="t('browser.downloads.remove')"
                    :tooltip="t('browser.downloads.remove')"
                    @click="removeDownload(entry)"
                  >
                    <Icon name="close" />
                  </IconButton>
                </span>
              </template>
            </SettingsRow>
            </SettingsSection>
          </div>
        </template>
      </template>
    </section>

    <BrowserSitesPanel v-else-if="activeSection === 'sites'">
      <template #nav>
        <SegmentedControl
          class="bsp-nav"
          size="sm"
          :model-value="activeSection"
          :options="sectionOptions"
          :aria-label="t('browser.settings.sectionAria')"
          @update:model-value="setSection"
        />
      </template>
    </BrowserSitesPanel>

    <section v-else class="bsp-section">
      <template v-if="snapshot">
        <BlockState
          v-if="historyGroups.length === 0"
          status="empty"
          :title="t(snapshot.history.length === 0 ? 'browser.history.empty' : 'browser.records.noResults')"
        />
        <template v-else>
          <div v-for="group in historyGroups" :key="group.date" class="bsp-date-group bsp-date-section">
            <div class="bsp-date-title">{{ formatGroupDate(group.date) }}</div>
            <SettingsSection>
            <SettingsRow
              v-for="entry in group.entries"
              :key="entry.id"
              lines="two"
              interactive
              class="bsp-item bsp-history-item"
              @click="emit('openUrl', entry.url)"
            >
              <template #lead>
                <Favicon v-if="entry.favicon && !failedFavicons.has(entry.favicon)" :src="entry.favicon" @error="onFaviconError(entry.favicon)" />
                <Icon v-else name="browser" />
              </template>
              <div class="bsp-item-title"><span v-for="(segment, index) in splitSearchMatches(entry.title, historyQuery)" :key="index" :class="{ 'bsp-match': segment.match }">{{ segment.text }}</span></div>
              <div class="bsp-item-sub"><span v-for="(segment, index) in splitSearchMatches(entry.url, historyQuery)" :key="index" :class="{ 'bsp-match': segment.match }">{{ segment.text }}</span>｜{{ formatDate(entry.visitedAt) }}</div>
            </SettingsRow>
            </SettingsSection>
          </div>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped src="./browser-toolbar.css"></style>

<style scoped>
.browser-settings-panel {
  display: block;
  color: var(--color-text);
}
.bsp-nav {
  flex: none;
  align-self: flex-start;
}
.bsp-icon-18,
.bsp-item-actions :deep(.kw-icon) {
  width: 18px;
  height: 18px;
}
.bsp-ghost-btn {
  background-color: transparent;
  color: var(--color-text-muted);
}
.bsp-ghost-btn:hover:not(:disabled) {
  background-color: var(--color-hover);
  color: var(--color-text);
}
.bsp-date-section + .bsp-date-section {
  margin-top: var(--space-4);
}
.bsp-date-title {
  margin-bottom: var(--space-1-5);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.bsp-section {
  padding: 0 0 var(--space-4);
}
.bsp-row-title {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
}
.policy-hint {
  color: var(--color-warning);
}
.bsp-row-hint {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
}
.bsp-item :deep(.settings-row__main) {
  gap: var(--space-3);
}
.bsp-item :deep(.settings-row__lead) {
  color: var(--color-text-muted);
}
.bsp-item :deep(.settings-row__lead) img,
.bsp-item :deep(.settings-row__lead) svg {
  width: 18px;
  height: 18px;
  flex: none;
  object-fit: contain;
}
.bsp-item-title {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: var(--leading-settings-body);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bsp-item-sub,
.bsp-download-status {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bsp-match {
  color: var(--color-accent);
}
.bsp-download-status {
  margin-top: var(--space-1);
  color: var(--color-text-faint);
}
.bsp-progress {
  margin-top: var(--space-1);
}
.bsp-progress-paused :deep(.ui-progress-bar__indicator) {
  animation-play-state: paused;
}
.bsp-item-actions {
  display: flex;
  flex: none;
  align-items: center;
}
.bsp-select-control {
  display: inline-flex;
  flex: none;
  max-width: 50%;
  min-width: 0;
}
.bsp-select-control :deep(.ui-select) {
  width: auto;
}
.bsp-agent-downloads :deep(.settings-row__trail) {
  flex-wrap: wrap;
  justify-content: flex-end;
}
.bsp-agent-path {
  margin-top: var(--space-1);
  color: var(--color-text);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  overflow-wrap: anywhere;
  word-break: break-all;
}
.bsp-agent-note {
  margin-top: var(--space-05);
}
.bsp-download-name {
  align-self: flex-start;
  max-width: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.bsp-download-name:hover {
  text-decoration: underline;
}
.bsp-download-name:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.bsp-download-deleted {
  text-decoration: line-through;
}
</style>
