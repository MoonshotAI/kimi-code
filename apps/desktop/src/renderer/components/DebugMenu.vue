<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ServerExperimentalFeature } from '../core/api/types';
import { hasDesktopBridge, isMacosDesktop } from '../core/lib';
import { Icon, IconButton, Menu, MenuItem, Spinner, Tooltip } from '../ui';
import {
  useCanaryChannel,
  useConfirmDialog,
  usePlugins,
  useUpdateStatus,
} from '../client/composables';
import { configStore } from '../client/stores';
import {
  formatRuntimeEnvironmentOverrides,
  useRuntimeEnvironment,
} from '../composables/useRuntimeEnvironment';
import { usePrPreview, type PrPreviewRollbackNotice } from '../composables/usePrPreview';
import RuntimeEnvironmentDialog from './settings/RuntimeEnvironmentDialog.vue';

const { t, te } = useI18n();
const { confirm } = useConfirmDialog();
const canary = useCanaryChannel();
const prPreview = usePrPreview();
const runtimeEnv = useRuntimeEnvironment();
const envModalOpen = ref(false);

const buildInfo = (() => {
  const version = typeof __KIMI_CLIENT_VERSION__ === 'string' && __KIMI_CLIENT_VERSION__.trim() !== '' ? __KIMI_CLIENT_VERSION__ : '';
  const sha = typeof __KIMI_COMMIT_SHA__ === 'string' ? __KIMI_COMMIT_SHA__ : '';
  let built = '';
  if (typeof __KIMI_BUILD_TIME__ === 'string' && __KIMI_BUILD_TIME__.trim() !== '') {
    const d = new Date(__KIMI_BUILD_TIME__);
    if (!Number.isNaN(d.getTime())) {
      built = d.toLocaleString();
    }
  }
  return { version, sha, short: sha === '' ? '' : sha.slice(0, 8), built };
})();

const commitUrl = buildInfo.sha === '' ? '' : `https://github.com/MoonshotAI/kimi-code/commit/${buildInfo.sha}`;

function openCommit(): void {
  if (commitUrl === '') return;
  closeMenu();
  window.open(commitUrl, '_blank', 'noopener');
}

const checking = ref(false);

const updateTracker = useUpdateStatus();

async function showResult(title: string, message: string): Promise<void> {
  await confirm({ title, message, confirmLabel: t('common.close'), variant: 'primary' });
}

async function onCheck(): Promise<void> {
  if (checking.value) return;
  closeMenu();
  checking.value = true;
  try {
    const result = await updateTracker.check();
    switch (result.outcome) {
      case 'available':
        break;
      case 'latest':
        await showResult(t('settings.canaryUpdate'), t('settings.updateCheckLatest'));
        break;
      case 'unsupported':
        await showResult(t('settings.canaryUpdate'), t('settings.updateCheckUnsupported'));
        break;
      case 'error':
        await showResult(t('settings.canaryUpdate'), t('settings.updateCheckFailed'));
        break;
    }
  } finally {
    checking.value = false;
  }
}

async function onImportStable(): Promise<void> {
  closeMenu();
  const ok = await confirm({
    title: t('settings.canaryImportStableTitle'),
    message: t('settings.canaryImportStableHint'),
    confirmLabel: t('settings.canaryImportStableBtn'),
    variant: 'primary',
  });
  if (!ok) return;
  const result = await canary.importStableSettings();
  switch (result.status) {
    case 'relaunching':
      break;
    case 'cancelled':
      break;
    case 'stable-running':
      await showResult(t('settings.canaryImportStableTitle'), t('settings.canaryImportStableRunning'));
      break;
    case 'no-stable-data':
      await showResult(t('settings.canaryImportStableTitle'), t('settings.canaryImportStableNoData'));
      break;
    case 'unavailable':
      break;
    case 'error':
      await showResult(t('settings.canaryImportStableTitle'), t('settings.canaryImportStableFailed', { error: result.error ?? '' }));
      break;
  }
}

const menuOpen = ref(false);
const menuStyle = ref<Record<string, string>>({});
const menuRef = ref<InstanceType<typeof Menu> | null>(null);

function onDocClick(e: MouseEvent): void {
  const target = e.target as Element;
  if (target.closest('.dbg-pill') || target.closest('.dbg-menu')) return;
  closeMenu();
}

async function toggleMenu(e: MouseEvent): Promise<void> {
  if (menuOpen.value) {
    closeMenu();
    return;
  }
  const btn = e.currentTarget as HTMLElement;
  void runtimeEnv.refreshState();
  if (prPreview.active.value !== null) {
    void prPreview.checkUpdate();
  }
  menuOpen.value = true;
  document.addEventListener('mousedown', onDocClick);
  window.addEventListener('resize', closeMenu);
  await nextTick();
  const menu = menuRef.value?.el;
  const r = btn.getBoundingClientRect();
  const gap = 4;
  const margin = 8;
  const menuH = menu?.offsetHeight ?? 0;
  let top = r.bottom + gap;
  if (top + menuH > window.innerHeight - margin) {
    top = Math.max(margin, r.top - menuH - gap);
  }
  menuStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(Math.max(margin, r.left))}px`,
  };
}

function closeMenu(): void {
  menuOpen.value = false;
  document.removeEventListener('mousedown', onDocClick);
  window.removeEventListener('resize', closeMenu);
}

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocClick);
  window.removeEventListener('resize', closeMenu);
});

const isPreviewDesktopBuild = hasDesktopBridge() && buildInfo.version.includes('-preview.');

const branchLabel =
  typeof __KIMI_BRANCH__ === 'string' && __KIMI_BRANCH__.trim() !== ''
    ? __KIMI_BRANCH__.trim()
    : isPreviewDesktopBuild
      ? 'preview'
      : 'debug';

function stripUrlProtocol(raw: string): string {
  return raw.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

const configuredTestTarget = computed(() => {
  const source = runtimeEnv.appliedEnabled.value
    ? runtimeEnv.appliedOverrides.value
    : runtimeEnv.overrides.value;
  const raw =
    source.KIMI_CODE_BASE_URL ??
    source.KIMI_CODE_OAUTH_HOST ??
    source.KIMI_CODE_REMOTE_CONTROL_RELAY_URL ??
    source.KIMI_CODE_HOME ??
    '';
  return stripUrlProtocol(raw);
});

const hasSavedTestOverrides = computed(
  () => Object.keys(runtimeEnv.overrides.value).length > 0 && runtimeEnv.loadError.value === null,
);

const canaryFeatures = computed(() =>
  configStore().experimentalFeatures.filter((feature) => feature.stage === 'canary'),
);
const hasCanaryFeatureControls = computed(
  () => canaryFeatures.value.length > 0 && !prPreview.extraWindow.value,
);
const menuVisible = computed(
  () => canary.enabled.value || (isPreviewDesktopBuild && hasCanaryFeatureControls.value),
);
const togglingCanaryFeatureId = ref<string | null>(null);

function canaryFeatureTitle(feature: ServerExperimentalFeature): string {
  const key = `settings.canaryFeatureTitles.${feature.id}`;
  return te(key) ? t(key) : feature.title;
}

function canaryFeatureSubline(feature: ServerExperimentalFeature): string {
  if (feature.source === 'env') {
    return t('settings.canaryFeatureSubLockedByEnv', { env: feature.env });
  }
  return feature.enabled ? t('settings.canaryFeatureSubOn') : t('settings.canaryFeatureSubOff');
}

async function onToggleCanaryFeature(feature: ServerExperimentalFeature): Promise<void> {
  if (feature.source === 'env' || togglingCanaryFeatureId.value !== null) return;
  togglingCanaryFeatureId.value = feature.id;
  try {
    if (await configStore().setExperimentalFlag(feature.id, !feature.enabled)) {
      if (feature.id === 'ui_plugins') {
        void usePlugins().refresh(true).catch(() => {});
      }
    }
  } finally {
    togglingCanaryFeatureId.value = null;
  }
}

const activeUpdate = computed(() => (prPreview.extraWindow.value || prPreview.active.value === null ? null : prPreview.update.value));
const updatingInBackground = computed(() => !prPreview.extraWindow.value && prPreview.busy.value && !prPreview.modalOpen.value);

const prStatusBadge = computed(() => {
  if (updatingInBackground.value) {
    const prog = prPreview.progress.value;
    if (prog?.phase === 'downloading' && prog.totalBytes !== undefined && prog.totalBytes > 0) {
      return `${Math.min(100, Math.round(((prog.downloadedBytes ?? 0) / prog.totalBytes) * 100))}%`;
    }
    return t('settings.prPreviewPillUpdating');
  }
  if (activeUpdate.value?.phase === 'ready') return t('settings.prPreviewPillUpdateReady');
  if (activeUpdate.value?.phase === 'pending') return t('settings.prPreviewPillOutdated');
  return '';
});

const pillLabel = computed(() => {
  const activePr = prPreview.active.value;
  if (activePr !== null) {
    const parts = [`PR #${activePr.pr}`];
    if (prStatusBadge.value !== '') {
      parts.push(prStatusBadge.value);
    }
    if (runtimeEnv.appliedEnabled.value) {
      parts.push(t('settings.runtimeEnvironmentPillLabel'));
    }
    return parts.join(' · ');
  }
  return runtimeEnv.appliedEnabled.value ? t('settings.runtimeEnvironmentPillLabel') : branchLabel;
});

const pillTooltip = computed(() => {
  const activePr = prPreview.active.value;
  const parts: string[] = [activePr !== null ? `PR #${activePr.pr} (${activePr.branch})` : branchLabel];
  if (activePr !== null && activeUpdate.value !== null) {
    parts.push(
      activeUpdate.value.phase === 'ready'
        ? t('settings.prPreviewTooltipUpdateReady', {
            current: activePr.shortSha,
            latest: activeUpdate.value.latestShortSha,
          })
        : t('settings.prPreviewTooltipOutdated', {
            current: activePr.shortSha,
            latest: activeUpdate.value.latestShortSha,
          }),
    );
  }
  if (runtimeEnv.appliedEnabled.value) {
    const target = configuredTestTarget.value;
    const envLabel = t('settings.runtimeEnvironmentPillLabel');
    parts.push(target !== '' ? `${envLabel} (${target})` : envLabel);
  }
  return parts.join(' · ');
});

function openActivePr(): void {
  const active = prPreview.active.value;
  if (active === null) return;
  closeMenu();
  window.open(`https://github.com/MoonshotAI/kimi-code/pull/${active.pr}`, '_blank', 'noopener');
}

function openPrPreviewModal(): void {
  closeMenu();
  prPreview.openModal();
}

async function onUpdateActivePrPreview(): Promise<void> {
  const active = prPreview.active.value;
  if (active === null || prPreview.busy.value) return;
  closeMenu();
  const result = await prPreview.start(String(active.pr));
  if (result.status === 'error') {
    await showResult(t('settings.prPreviewTitle'), result.message);
  }
}

function openEnvModal(): void {
  closeMenu();
  envModalOpen.value = true;
}

async function onSelectProductionEnv(): Promise<void> {
  if (!runtimeEnv.appliedEnabled.value) {
    closeMenu();
    return;
  }
  if (runtimeEnv.busy.value) return;
  closeMenu();
  const result = await runtimeEnv.switchToProduction();
  if (result.status === 'error') {
    await showResult(
      t('settings.runtimeEnvironmentTitle'),
      t('settings.runtimeEnvironmentSaveFailed', { error: result.error }),
    );
  }
}

async function onSelectTestEnv(): Promise<void> {
  if (runtimeEnv.appliedEnabled.value || !hasSavedTestOverrides.value) {
    openEnvModal();
    return;
  }
  if (runtimeEnv.busy.value) return;
  closeMenu();
  const result = await runtimeEnv.save(
    true,
    formatRuntimeEnvironmentOverrides(runtimeEnv.overrides.value),
  );
  if (result.status === 'invalid') {
    envModalOpen.value = true;
    return;
  }
  if (result.status === 'error') {
    await showResult(
      t('settings.runtimeEnvironmentTitle'),
      t('settings.runtimeEnvironmentSaveFailed', { error: result.error }),
    );
  }
}

async function onExitPrPreview(): Promise<void> {
  closeMenu();
  const result = await prPreview.exit();
  if (result.status === 'error' && result.error !== undefined) {
    await showResult(t('settings.prPreviewTitle'), result.error);
  }
}

function formatRollbackMessage(notice: PrPreviewRollbackNotice): string {
  const params = { pr: notice.pr, sha: notice.shortSha };
  let base: string;
  switch (notice.reason) {
    case 'crash-loop':
      base = t('settings.prPreviewRollbackCrashLoop', params);
      break;
    case 'incompatible-host':
      base = t('settings.prPreviewRollbackIncompatible', params);
      break;
    case 'missing-bundle':
      base = t('settings.prPreviewRollbackMissing', params);
      break;
    default:
      base = t('settings.prPreviewRollbackBootError', params);
      break;
  }
  return notice.detail !== undefined && notice.detail !== '' ? `${base}\n\n${notice.detail}` : base;
}

let shownRollbackKey: string | null = null;
watch(
  () => prPreview.lastRollback.value,
  (notice) => {
    if (notice === null || notice.reason === 'disabled-by-flag') return;
    const key = `${notice.pr}:${notice.commitSha}:${notice.rolledBackAt}`;
    if (shownRollbackKey === key) return;
    shownRollbackKey = key;
    void prPreview.dismissRollback();
    void showResult(t('settings.prPreviewRollbackTitle'), formatRollbackMessage(notice));
  },
  { immediate: true },
);

let shownEnvError: string | null = null;
watch(
  () => runtimeEnv.loadError.value,
  async (loadErr) => {
    if (loadErr === null || shownEnvError === loadErr) return;
    shownEnvError = loadErr;
    const openConfig = await confirm({
      title: t('settings.runtimeEnvironmentTitle'),
      message: t('settings.runtimeEnvironmentLoadFailed', { error: loadErr }),
      confirmLabel: t('settings.runtimeEnvironmentTitle'),
      variant: 'primary',
    });
    if (openConfig) {
      envModalOpen.value = true;
    }
  },
  { immediate: true },
);
</script>

<template>
  <span
    v-if="menuVisible"
    class="dbg"
    :class="{
      'dbg--macos': isMacosDesktop,
      'dbg--pr': prPreview.active.value !== null,
      'dbg--pr-outdated': activeUpdate?.phase === 'pending',
      'dbg--pr-ready': activeUpdate?.phase === 'ready',
      'dbg--test': runtimeEnv.appliedEnabled.value,
    }"
  >
    <Tooltip :text="pillTooltip">
      <button class="dbg-pill" type="button" :aria-label="pillLabel" @click="toggleMenu">
        <Spinner v-if="checking || updatingInBackground" size="xs" />
        <Icon
          v-else-if="prPreview.active.value !== null && activeUpdate?.phase === 'ready'"
          class="dbg-pill-icon"
          name="download"
          size="sm"
        />
        <Icon
          v-else-if="prPreview.active.value !== null && activeUpdate?.phase === 'pending'"
          class="dbg-pill-icon"
          name="clock"
          size="sm"
        />
        <Icon v-else-if="prPreview.active.value !== null" class="dbg-pill-icon" name="git-pull-request" size="sm" />
        <Icon v-else class="dbg-pill-icon" name="flask" size="sm" />
        <span v-if="prPreview.active.value !== null" class="dbg-pill-text"><span class="dbg-pill-pr-prefix">PR </span>#{{ prPreview.active.value.pr }}<template v-if="prStatusBadge !== ''"> · {{ prStatusBadge }}</template><template v-if="runtimeEnv.appliedEnabled.value"> · {{ t('settings.runtimeEnvironmentPillLabel') }}</template></span>
        <span v-else class="dbg-pill-text">{{ pillLabel }}</span>
      </button>
    </Tooltip>

    <Teleport to="body">
      <Menu
        v-if="menuOpen"
        ref="menuRef"
        class="ui-menu-floating dbg-menu"
        :style="menuStyle"
      >
        <button
          v-if="prPreview.active.value !== null"
          class="dbg-build"
          type="button"
          @click="openActivePr"
        >
          <span class="dbg-build-line">PR #{{ prPreview.active.value.pr }} · {{ prPreview.active.value.shortSha }}</span>
          <span class="dbg-build-line">{{ prPreview.active.value.branch }}</span>
          <span
            v-if="activeUpdate !== null"
            class="dbg-build-line"
            :class="activeUpdate.phase === 'ready' ? 'dbg-build-status--ready' : 'dbg-build-status--outdated'"
          >
            {{
              activeUpdate.phase === 'ready'
                ? t('settings.prPreviewMenuUpdateReady', { sha: activeUpdate.latestShortSha })
                : t('settings.prPreviewMenuOutdated', { sha: activeUpdate.latestShortSha })
            }}
          </span>
          <span v-if="prPreview.extraWindow.value && buildInfo.version !== ''" class="dbg-build-line dbg-build-time">v{{ buildInfo.version }}</span>
          <span v-else-if="!prPreview.extraWindow.value && prPreview.hostVersion.value !== ''" class="dbg-build-line dbg-build-time">
            {{ t('settings.prPreviewHostLabel', { version: prPreview.hostVersion.value }) }}
          </span>
        </button>
        <button v-else class="dbg-build" type="button" :disabled="commitUrl === ''" @click="openCommit">
          <span v-if="buildInfo.version.includes('-canary.')" class="dbg-build-line">{{ t('settings.canaryTargetVersion', { version: buildInfo.version.split('-canary.')[0] }) }}</span>
          <span class="dbg-build-line">v{{ buildInfo.version }}<template v-if="buildInfo.short !== ''"> · {{ buildInfo.short }}</template></span>
          <span v-if="buildInfo.built !== ''" class="dbg-build-line dbg-build-time">{{ buildInfo.built }}</span>
        </button>

        <template v-if="canary.enabled.value && runtimeEnv.available.value && !prPreview.extraWindow.value">
          <MenuItem separator />
          <MenuItem
            role="menuitemradio"
            :selected="!runtimeEnv.appliedEnabled.value"
            :disabled="runtimeEnv.busy.value"
            @click="onSelectProductionEnv"
          >
            <Icon name="globe" size="sm" />
            <span>{{ t('settings.runtimeEnvironmentProdLabel') }}</span>
          </MenuItem>
          <MenuItem
            role="menuitemradio"
            :selected="runtimeEnv.appliedEnabled.value"
            :disabled="runtimeEnv.busy.value"
            @click="onSelectTestEnv"
          >
            <Icon class="dbg-test-icon" name="flask" size="sm" />
            <span class="dbg-env-item-body">
              <span class="dbg-env-item-label">{{ t('settings.runtimeEnvironmentTitle') }}</span>
              <span v-if="configuredTestTarget !== ''" class="dbg-env-item-sub">{{ configuredTestTarget }}</span>
            </span>
            <Icon v-if="runtimeEnv.appliedEnabled.value" class="dbg-env-check" name="check" size="sm" />
            <template #action>
              <IconButton
                size="xs"
                :label="t('settings.runtimeEnvironmentConfigure')"
                :tooltip="t('settings.runtimeEnvironmentConfigure')"
                :disabled="runtimeEnv.busy.value"
                @click.stop="openEnvModal"
              >
                <Icon name="settings" size="sm" />
              </IconButton>
            </template>
          </MenuItem>
        </template>

        <template v-if="hasCanaryFeatureControls">
          <MenuItem separator />
          <div class="dbg-section-label">{{ t('settings.canaryFeaturesGroup') }}</div>
          <MenuItem
            v-for="feature in canaryFeatures"
            :key="feature.id"
            role="menuitemcheckbox"
            :selected="feature.enabled"
            :disabled="feature.source === 'env' || togglingCanaryFeatureId === feature.id"
            :description="canaryFeatureSubline(feature)"
            :data-testid="`debug-menu-canary-feature-${feature.id}`"
            @click="onToggleCanaryFeature(feature)"
          >
            <template #icon>
              <Icon name="flask" size="sm" />
            </template>
            {{ canaryFeatureTitle(feature) }}
          </MenuItem>
        </template>

        <template v-if="canary.enabled.value">
          <MenuItem separator />
          <MenuItem
            v-if="activeUpdate?.phase === 'ready' && prPreview.active.value !== null"
            role="menuitem"
            :disabled="prPreview.busy.value"
            @click="onUpdateActivePrPreview"
          >
            <Icon class="dbg-update-icon" name="download" size="sm" />
            <span>{{ t('settings.prPreviewUpdateNowBtn', { sha: activeUpdate.latestShortSha }) }}</span>
          </MenuItem>
          <MenuItem v-if="prPreview.available.value" role="menuitem" @click="openPrPreviewModal">
            <Icon name="git-pull-request" size="sm" />
            <span>{{ t('settings.prPreviewTitle') }}</span>
          </MenuItem>
          <MenuItem v-if="prPreview.active.value !== null && !prPreview.extraWindow.value" role="menuitem" @click="onExitPrPreview">
            <Icon name="undo" size="sm" />
            <span>{{ t('settings.prPreviewExitBtn') }}</span>
          </MenuItem>
          <MenuItem v-if="prPreview.extraWindow.value" role="menuitem" @click="onExitPrPreview">
            <Icon name="close" size="sm" />
            <span>{{ t('settings.prPreviewCloseWindowBtn') }}</span>
          </MenuItem>
          <MenuItem v-if="prPreview.active.value === null" role="menuitem" :disabled="checking" @click="onCheck">
            <Icon name="download" size="sm" />
            <span>{{ t('settings.canaryUpdate') }}</span>
          </MenuItem>
          <MenuItem v-if="canary.isRealCanaryBuild.value && !prPreview.extraWindow.value" role="menuitem" @click="onImportStable">
            <Icon name="download" size="sm" />
            <span>{{ t('settings.canaryImportStable') }}</span>
          </MenuItem>
        </template>
      </Menu>
    </Teleport>

    <RuntimeEnvironmentDialog v-model:open="envModalOpen" />
  </span>
</template>

<style scoped>
.dbg {
  display: inline-flex;
  flex: 0 1 auto;
  min-width: 0;
  -webkit-app-region: no-drag;
  animation: dbg-in var(--duration-base) var(--ease-out);
}
@keyframes dbg-in {
  from {
    opacity: 0;
    transform: scale(0.85);
  }
}

.dbg-pill {
  --dbg-pill-bg: var(--color-accent);
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-full);
  background: var(--dbg-pill-bg);
  color: var(--color-text-on-accent);
  font: var(--weight-medium) var(--text-xs) / var(--leading-normal) var(--font-ui);
  white-space: nowrap;
  cursor: pointer;
  transition: filter var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.dbg--test .dbg-pill {
  --dbg-pill-bg: var(--color-orange);
}
.dbg--pr-outdated .dbg-pill {
  background: var(--color-warning-soft);
  color: var(--color-warning);
  box-shadow: inset 0 0 0 var(--p-hairline) var(--color-warning-bd);
}
.dbg--pr-ready .dbg-pill {
  background: var(--color-success-soft);
  color: var(--color-success);
  box-shadow: inset 0 0 0 var(--p-hairline) var(--color-success-bd);
}
.dbg-pill:hover {
  filter: brightness(1.08);
}
.dbg--pr-outdated .dbg-pill:hover,
.dbg--pr-ready .dbg-pill:hover {
  filter: brightness(0.98);
}
.dbg-pill:focus-visible,
.dbg--pr-outdated .dbg-pill:focus-visible,
.dbg--pr-ready .dbg-pill:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.dbg-pill-icon {
  flex: none;
  color: var(--color-text-on-accent);
}
.dbg--pr-outdated .dbg-pill-icon {
  color: var(--color-warning);
}
.dbg--pr-ready .dbg-pill-icon {
  color: var(--color-success);
}
.dbg-pill-text {
  min-width: 0;
  max-width: 24ch;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dbg--pr .dbg-pill-text {
  max-width: 32ch;
}

@container sidebar-header (max-width: 170px) {
  .dbg-pill-pr-prefix {
    display: none;
  }
}

@container sidebar-header (max-width: 220px) {
  .dbg:not(.dbg--macos):not(.dbg--pr):not(.dbg--test) .dbg-pill {
    padding: var(--space-1);
  }
  .dbg:not(.dbg--macos):not(.dbg--pr):not(.dbg--test) .dbg-pill-text {
    display: none;
  }
}

@container sidebar-header (max-width: 120px) {
  .dbg--macos:not(.dbg--pr):not(.dbg--test) .dbg-pill {
    padding: var(--space-1);
  }
  .dbg--macos:not(.dbg--pr):not(.dbg--test) .dbg-pill-text {
    display: none;
  }
}

.dbg-menu {
  min-width: 248px;
  z-index: var(--z-modal-dropdown);
}

.dbg--test ~ .dbg-menu .dbg-test-icon,
:global(.dbg-menu) .ui-menu-item.is-selected .dbg-test-icon {
  color: var(--color-orange);
}

.dbg-env-item-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.dbg-env-item-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dbg-env-item-sub {
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 11px / var(--leading-tight) var(--font-mono);
  color: var(--color-text-muted);
}

.dbg-env-check {
  margin-left: auto;
  color: var(--color-text);
}

.dbg-section-label {
  padding: var(--space-1) var(--menu-item-padding-inline) 2px;
  font: var(--weight-medium) 11px / var(--leading-tight) var(--font-ui);
  color: var(--color-text-faint);
  user-select: none;
}

.dbg-build {
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 100%;
  padding: var(--menu-item-padding-block) var(--menu-item-padding-inline);
  border: none;
  border-radius: var(--radius-menu-item);
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.dbg-build:disabled {
  cursor: default;
}
.dbg-build:not(:disabled):hover {
  background: var(--color-hover);
}
.dbg-build:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.dbg-build-line {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.dbg-build-time {
  color: var(--color-text-faint);
}
.dbg-build-status--outdated {
  color: var(--color-warning);
}
.dbg-build-status--ready {
  color: var(--color-success);
  font-weight: var(--weight-medium);
}
:global(.dbg-menu) .dbg-update-icon {
  color: var(--color-success);
}
</style>
