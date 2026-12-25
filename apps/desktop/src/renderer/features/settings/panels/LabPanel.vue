<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppConfig } from '../../../api/types';
import { useConfirmDialog, usePlugins } from '../../../client/composables';
import { configStore } from '../../../client/stores';
import { useContextInspector, useSessionMentions, useSidebarTabs } from '../../../core/composables';
import { hasDesktopBridge } from '../../../core/lib';
import { track } from '../../../lib/track';
import { Switch, Tooltip } from '../../../ui';
import { SettingsRow, SettingsSection } from '../ui';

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

interface LabFeatureRow {
  id: string;
  label: string;
  hint: string;
  enabled: boolean;
  locked: boolean;
  lockedByEnv: boolean;
  env?: string;
  testId?: string;
  onChange: (on: boolean) => Promise<void>;
}

const groups = computed(() => [
  {
    id: 'beta',
    title: t('settings.lab.betaGroup'),
    description: t('settings.lab.betaGroupHint'),
    rows: [
      {
        id: 'context_inspector',
        label: t('settings.lab.contextInspector'),
        hint: t('settings.lab.contextInspectorHint'),
        enabled: contextInspectorToggleEnabled.value,
        locked: contextInspectorLocked.value,
        lockedByEnv: contextInspectorLockedByEnv.value,
        env: contextInspectorFeature.value?.env,
        onChange: onContextInspectorChange,
      },
      {
        id: 'prompt_prediction',
        label: t('settings.lab.promptPrediction'),
        hint: t('settings.lab.promptPredictionHint'),
        enabled: promptPredictionEnabled.value,
        locked: promptPredictionLocked.value,
        lockedByEnv: promptPredictionLockedByEnv.value,
        env: promptPredictionFeature.value?.env,
        onChange: onPromptPredictionChange,
      },
    ] satisfies LabFeatureRow[],
  },
  {
    id: 'experimental',
    title: t('settings.lab.experimentalGroup'),
    description: t('settings.lab.experimentalGroupHint'),
    rows: [
      {
        id: 'notify_user',
        label: t('settings.lab.notifyUser'),
        hint: t('settings.lab.notifyUserHint'),
        enabled: notifyUserEnabled.value,
        locked: notifyUserLocked.value,
        lockedByEnv: notifyUserLockedByEnv.value,
        env: notifyUserFeature.value?.env,
        onChange: onNotifyUserChange,
      },
      {
        id: 'session_mentions',
        label: t('settings.lab.sessionMentions'),
        hint: t('settings.lab.sessionMentionsHint'),
        enabled: sessionMentionsToggleEnabled.value,
        locked: sessionMentionsLocked.value,
        lockedByEnv: sessionMentionsLockedByEnv.value,
        env: sessionMentionsFeature.value?.env,
        onChange: onSessionMentionsChange,
      },
      {
        id: 'sidebar_multi_tab',
        label: t('settings.sidebarTabs'),
        hint: t('settings.sidebarTabsHint'),
        enabled: sidebarTabsToggleEnabled.value,
        locked: sidebarTabsLocked.value,
        lockedByEnv: sidebarTabsLockedByEnv.value,
        env: sidebarTabsFeature.value?.env,
        onChange: onSidebarTabsChange,
      },
      {
        id: 'tower',
        label: t('settings.lab.tower'),
        hint: t('settings.lab.towerHint'),
        enabled: towerToggleEnabled.value,
        locked: towerLocked.value,
        lockedByEnv: towerLockedByEnv.value,
        env: towerFeature.value?.env,
        onChange: onTowerChange,
      },
      {
        id: 'ui_plugins',
        label: t('settings.lab.uiPlugins'),
        hint: t('settings.lab.uiPluginsHint'),
        enabled: uiPluginsToggleEnabled.value,
        locked: uiPluginsLocked.value,
        lockedByEnv: uiPluginsLockedByEnv.value,
        env: uiPluginsFeature.value?.env,
        testId: 'settings-lab-ui-plugins-switch',
        onChange: onUiPluginsChange,
      },
      {
        id: 'auto_review',
        label: t('settings.lab.autoReview'),
        hint: t('settings.lab.autoReviewHint'),
        enabled: autoReviewToggleEnabled.value,
        locked: autoReviewLocked.value,
        lockedByEnv: autoReviewLockedByEnv.value,
        env: autoReviewFeature.value?.env,
        onChange: onAutoReviewChange,
      },
    ] satisfies LabFeatureRow[],
  },
]);
</script>

<template>
  <section class="panel">
    <SettingsSection
      v-for="group in groups"
      :key="group.id"
      :title="group.title"
      :description="group.description"
    >
      <template v-if="group.id === 'beta' && betaMasterState !== null" #action>
        <Tooltip
          :text="betaMasterLockedByEnv ? t('settings.lab.lockedByEnv', { env: betaMasterState.env }) : null"
        >
          <label class="lab-beta-toggle">
            <span class="lab-beta-toggle-label">{{ t('settings.lab.enableAll') }}</span>
            <Switch
              :model-value="betaMasterEnabled"
              :disabled="betaMasterLockedByEnv"
              :label="t('settings.lab.enableAllBeta')"
              @update:model-value="onBetaMasterChange"
            />
          </label>
        </Tooltip>
      </template>
      <SettingsRow
        v-for="row in group.rows"
        :key="row.id"
        as="label"
        variant="two-line"
      >
        <div class="lab-row-title">{{ row.label }}</div>
        <div class="lab-row-hint">{{ row.hint }}</div>
        <div v-if="row.lockedByEnv && row.env" class="lab-row-hint">
          {{ t('settings.lab.lockedByEnv', { env: row.env }) }}
        </div>
        <template #trail>
          <Tooltip :text="row.lockedByEnv && row.env ? t('settings.lab.lockedByEnv', { env: row.env }) : null">
            <Switch
              :model-value="row.enabled"
              :disabled="row.locked"
              :label="row.label"
              :data-testid="row.testId"
              @update:model-value="row.onChange"
            />
          </Tooltip>
        </template>
      </SettingsRow>
    </SettingsSection>
  </section>
</template>

<style scoped>
.lab-row-title {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
}
.lab-row-hint {
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.lab-beta-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  cursor: pointer;
}
.lab-beta-toggle:has(.ui-switch:disabled) {
  cursor: not-allowed;
}
.lab-beta-toggle-label {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
</style>
