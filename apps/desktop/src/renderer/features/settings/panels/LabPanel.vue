<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppConfig } from '../../../api/types';
import { useConfirmDialog, usePlugins } from '../../../client/composables';
import { configStore } from '../../../client/stores';
import { useContextInspector, useSessionCronPanel, useSessionMentions, useSidebarTabs } from '../../../core/composables';
import { hasDesktopBridge } from '../../../core/lib';
import { track } from '../../../lib/track';
import { Switch, Tooltip } from '../../../ui';

const props = defineProps<{
  config?: AppConfig | null;
  signedIn: boolean;
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const desktopBridge = hasDesktopBridge();

const { sidebarTabs } = useSidebarTabs();
const { contextInspectorEnabled } = useContextInspector();
const { sessionMentions } = useSessionMentions();
const { sessionCronPanel } = useSessionCronPanel();

const betaMasterState = computed(() => configStore().experimentalBeta);
const betaMasterEnabled = computed(() => betaMasterState.value?.enabled === true);
const betaMasterLockedByEnv = computed(() => betaMasterState.value?.source === 'env');
const labProfilePending = computed(() => !desktopBridge && betaMasterState.value === null);

function findExperimentalFeature(id: string) {
  return configStore().experimentalFeatures.find((feature) => feature.id === id);
}

const contextInspectorFeature = computed(() => findExperimentalFeature('context_inspector'));
const contextInspectorToggleEnabled = computed(
  () => contextInspectorFeature.value?.enabled ?? contextInspectorEnabled.value,
);
const contextInspectorLockedByEnv = computed(
  () => contextInspectorFeature.value?.source === 'env',
);
const contextInspectorLocked = computed(
  () =>
    contextInspectorLockedByEnv.value || betaMasterLockedByEnv.value || labProfilePending.value,
);

const promptPredictionFeature = computed(() => findExperimentalFeature('prompt_prediction'));
const promptPredictionEnabled = computed(
  () =>
    promptPredictionFeature.value?.enabled ??
    (betaMasterEnabled.value || configStore().experimentalFlags['prompt_prediction'] === true),
);
const promptPredictionLockedByEnv = computed(
  () => promptPredictionFeature.value?.source === 'env',
);
const promptPredictionLocked = computed(
  () =>
    promptPredictionLockedByEnv.value || betaMasterLockedByEnv.value || labProfilePending.value,
);

const notifyUserFeature = computed(() => findExperimentalFeature('notify_user'));
const notifyUserEnabled = computed(
  () => notifyUserFeature.value?.enabled ?? configStore().experimentalFlags['notify_user'] === true,
);
const notifyUserLockedByEnv = computed(() => notifyUserFeature.value?.source === 'env');
const notifyUserLocked = computed(() => notifyUserLockedByEnv.value || labProfilePending.value);

const sessionMentionsFeature = computed(() => findExperimentalFeature('session_mentions'));
const sessionMentionsToggleEnabled = computed(
  () => sessionMentionsFeature.value?.enabled ?? sessionMentions.value,
);
const sessionMentionsLockedByEnv = computed(
  () => sessionMentionsFeature.value?.source === 'env',
);
const sessionMentionsLocked = computed(
  () => sessionMentionsLockedByEnv.value || labProfilePending.value,
);

const sidebarTabsFeature = computed(() => findExperimentalFeature('sidebar_multi_tab'));
const sidebarTabsToggleEnabled = computed(
  () => sidebarTabsFeature.value?.enabled ?? sidebarTabs.value,
);
const sidebarTabsLockedByEnv = computed(
  () => sidebarTabsFeature.value?.source === 'env',
);
const sidebarTabsLocked = computed(() => sidebarTabsLockedByEnv.value || labProfilePending.value);

const cronPanelFeature = computed(() => findExperimentalFeature('session_cron_panel'));
const cronPanelToggleEnabled = computed(
  () => cronPanelFeature.value?.enabled ?? sessionCronPanel.value,
);
const cronPanelLockedByEnv = computed(
  () => cronPanelFeature.value?.source === 'env',
);
const cronPanelLocked = computed(() => cronPanelLockedByEnv.value || labProfilePending.value);

const towerFeature = computed(() => findExperimentalFeature('tower'));
const towerToggleEnabled = computed(
  () => towerFeature.value?.enabled ?? configStore().experimentalFlags['tower'] === true,
);
const towerLockedByEnv = computed(() => towerFeature.value?.source === 'env');
const towerLocked = computed(() => towerLockedByEnv.value || labProfilePending.value);

const uiPluginsFeature = computed(() => findExperimentalFeature('ui_plugins'));
const uiPluginsToggleEnabled = computed(
  () => uiPluginsFeature.value?.enabled ?? configStore().experimentalFlags['ui_plugins'] === true,
);
const uiPluginsLockedByEnv = computed(() => uiPluginsFeature.value?.source === 'env');
const uiPluginsLocked = computed(() => uiPluginsLockedByEnv.value || labProfilePending.value);

const autoReviewFeature = computed(() => findExperimentalFeature('auto_review'));
const autoReviewToggleEnabled = computed(
  () => autoReviewFeature.value?.enabled ?? configStore().experimentalFlags['auto_review'] === true,
);
const autoReviewLockedByEnv = computed(() => autoReviewFeature.value?.source === 'env');
const autoReviewLocked = computed(() => autoReviewLockedByEnv.value || labProfilePending.value);

const effectiveConfig = computed(() => configStore().config ?? props.config ?? null);
const hasConfiguredAutoReview = computed(() => {
  const model = effectiveConfig.value?.autoReview?.model;
  return typeof model === 'string' && model.trim().length > 0;
});
const showAutoReviewFallbackNotice = computed(
  () => !props.signedIn && !hasConfiguredAutoReview.value,
);

async function onBetaMasterChange(on: boolean): Promise<void> {
  if (on) {
    const confirmed = await confirm({
      title: t('settings.lab.enableAllBetaConfirmTitle'),
      message: t('settings.lab.enableAllBetaConfirmMessage'),
      confirmLabel: t('settings.lab.enableAllBetaConfirmAction'),
      variant: 'primary',
    });
    if (!confirmed) return;
  }
  if (await configStore().setBetaFeaturesEnabled(on)) {
    track('settings_changed', { key: 'beta-features', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onContextInspectorChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('context_inspector', on)) {
    track('settings_changed', { key: 'context-inspector', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onPromptPredictionChange(on: boolean): Promise<void> {
  if (await configStore().setPromptPredictionEnabled(on)) {
    track('settings_changed', { key: 'prompt-prediction', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onNotifyUserChange(on: boolean): Promise<void> {
  if (await configStore().setNotifyUserEnabled(on)) {
    track('settings_changed', { key: 'notify-user', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onSessionMentionsChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('session_mentions', on)) {
    track('settings_changed', { key: 'session-mentions', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onSidebarTabsChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('sidebar_multi_tab', on)) {
    track('settings_changed', { key: 'sidebar-multi-tab', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onSessionCronPanelChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('session_cron_panel', on)) {
    track('settings_changed', { key: 'session-cron-panel', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onTowerChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('tower', on)) {
    track('settings_changed', { key: 'tower', value: on ? 'on' : 'off', source_panel: 'settings' });
  }
}

async function onUiPluginsChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('ui_plugins', on)) {
    track('settings_changed', { key: 'ui-plugins', value: on ? 'on' : 'off', source_panel: 'settings' });
    void usePlugins().refresh(true);
  }
}

async function onAutoReviewChange(on: boolean): Promise<void> {
  if (await configStore().setExperimentalFlag('auto_review', on)) {
    track('settings_changed', { key: 'auto-review', value: on ? 'on' : 'off', source_panel: 'settings' });
    if (on && showAutoReviewFallbackNotice.value) {
      void confirm({
        title: t('settings.lab.autoReviewFallbackNoticeTitle'),
        message: t('settings.lab.autoReviewFallbackNoticeMessage'),
        confirmLabel: t('settings.lab.autoReviewFallbackNoticeConfirm'),
        variant: 'primary',
        hideCancel: true,
      });
    }
  }
}
</script>

<template>
  <section class="panel">
    <section class="sec">
      <div class="sec-head lab-sec-head">
        <div class="lab-sec-heading">
          <h3 class="sec-title">{{ t('settings.lab.betaGroup') }}</h3>
          <span class="lab-sec-desc">{{ t('settings.lab.betaGroupHint') }}</span>
        </div>
        <Tooltip
          v-if="betaMasterState !== null"
          :text="betaMasterLockedByEnv ? t('settings.lab.lockedByEnv', { env: betaMasterState.env }) : null"
        >
          <div class="lab-beta-toggle">
            <span class="lab-beta-toggle-label">{{ t('settings.lab.enableAll') }}</span>
            <Switch
              :model-value="betaMasterEnabled"
              :disabled="betaMasterLockedByEnv"
              :label="t('settings.lab.enableAllBeta')"
              @update:model-value="onBetaMasterChange"
            />
          </div>
        </Tooltip>
      </div>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.contextInspector') }}
          <span class="hint">{{ t('settings.lab.contextInspectorHint') }}</span>
          <span v-if="contextInspectorLockedByEnv && contextInspectorFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: contextInspectorFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="contextInspectorToggleEnabled"
          :disabled="contextInspectorLocked"
          :label="t('settings.lab.contextInspector')"
          @update:model-value="onContextInspectorChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.promptPrediction') }}
          <span class="hint">{{ t('settings.lab.promptPredictionHint') }}</span>
          <span v-if="promptPredictionLockedByEnv && promptPredictionFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: promptPredictionFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="promptPredictionEnabled"
          :disabled="promptPredictionLocked"
          :label="t('settings.lab.promptPrediction')"
          @update:model-value="onPromptPredictionChange"
        />
      </label>
      </div>
    </section>

    <section class="sec">
      <div class="sec-head lab-sec-head">
        <div class="lab-sec-heading">
          <h3 class="sec-title">{{ t('settings.lab.experimentalGroup') }}</h3>
          <span class="lab-sec-desc">{{ t('settings.lab.experimentalGroupHint') }}</span>
        </div>
      </div>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.notifyUser') }}
          <span class="hint">{{ t('settings.lab.notifyUserHint') }}</span>
          <span v-if="notifyUserLockedByEnv && notifyUserFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: notifyUserFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="notifyUserEnabled"
          :disabled="notifyUserLocked"
          :label="t('settings.lab.notifyUser')"
          @update:model-value="onNotifyUserChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.sessionMentions') }}
          <span class="hint">{{ t('settings.lab.sessionMentionsHint') }}</span>
          <span v-if="sessionMentionsLockedByEnv && sessionMentionsFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: sessionMentionsFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="sessionMentionsToggleEnabled"
          :disabled="sessionMentionsLocked"
          :label="t('settings.lab.sessionMentions')"
          @update:model-value="onSessionMentionsChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.sidebarTabs') }}
          <span class="hint">{{ t('settings.sidebarTabsHint') }}</span>
          <span v-if="sidebarTabsLockedByEnv && sidebarTabsFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: sidebarTabsFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="sidebarTabsToggleEnabled"
          :disabled="sidebarTabsLocked"
          :label="t('settings.sidebarTabs')"
          @update:model-value="onSidebarTabsChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.sessionCronPanel') }}
          <span class="hint">{{ t('settings.lab.sessionCronPanelHint') }}</span>
          <span v-if="cronPanelLockedByEnv && cronPanelFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: cronPanelFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="cronPanelToggleEnabled"
          :disabled="cronPanelLocked"
          :label="t('settings.lab.sessionCronPanel')"
          @update:model-value="onSessionCronPanelChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.tower') }}
          <span class="hint">{{ t('settings.lab.towerHint') }}</span>
          <span v-if="towerLockedByEnv && towerFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: towerFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="towerToggleEnabled"
          :disabled="towerLocked"
          :label="t('settings.lab.tower')"
          @update:model-value="onTowerChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.uiPlugins') }}
          <span class="hint">{{ t('settings.lab.uiPluginsHint') }}</span>
          <span v-if="uiPluginsLockedByEnv && uiPluginsFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: uiPluginsFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="uiPluginsToggleEnabled"
          :disabled="uiPluginsLocked"
          :label="t('settings.lab.uiPlugins')"
          data-testid="settings-lab-ui-plugins-switch"
          @update:model-value="onUiPluginsChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.lab.autoReview') }}
          <span class="hint">{{ t('settings.lab.autoReviewHint') }}</span>
          <span v-if="autoReviewLockedByEnv && autoReviewFeature" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: autoReviewFeature.env }) }}
          </span>
        </span>
        <Switch
          :model-value="autoReviewToggleEnabled"
          :disabled="autoReviewLocked"
          :label="t('settings.lab.autoReview')"
          @update:model-value="onAutoReviewChange"
        />
      </label>
      </div>
    </section>
  </section>
</template>

<style scoped src="../settings-common.css"></style>
<style scoped src="./panel-common.css"></style>

<style scoped>
.sec { padding: var(--space-4) 0; }
.panel > .sec:first-child { padding-top: 0; }
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.sec-head .sec-title { margin-bottom: 0; }
.lab-sec-head {
  align-items: center;
  min-height: 24px;
}
.lab-sec-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--space-2);
  row-gap: var(--space-05);
  min-width: 0;
}
.lab-sec-desc {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-faint);
}
.lab-beta-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  padding-right: var(--space-4);
}
.lab-beta-toggle-label {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
  white-space: nowrap;
}

@media (max-width: 640px) {
  .lab-beta-toggle { padding-right: 0; }
}
</style>
