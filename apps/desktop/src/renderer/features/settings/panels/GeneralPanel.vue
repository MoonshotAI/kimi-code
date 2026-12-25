<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppConfig, AppConfigPatch } from '../../../api/types';
import type { ColorScheme, FontScale } from '../../../client/client';
import { useConfirmDialog } from '../../../client/composables';
import DockIconPicker from '../../../components/settings/DockIconPicker.vue';
import LanguageSwitcher from '../../../components/settings/LanguageSwitcher.vue';
import { useLinuxNativeTitleBar } from '../../../composables/useLinuxNativeTitleBar';
import { usePreventSystemSleep } from '../../../composables/usePreventSystemSleep';
import { useVibrancy } from '../../../composables/useVibrancy';
import type { FontTarget } from '../../../core/composables';
import { hasDesktopBridge, isLinuxDesktop, isMacosDesktop } from '../../../core/lib';
import { canSetDockIconChoice, useDockIconChoice, type DockIconChoice } from '../../../lib/dockIconChoice';
import { canOpenInNative, listNativeOpenInApps, openInAppIcon } from '../../../lib/nativeOpenIn';
import { track } from '../../../lib/track';
import { Button, SegmentedControl, Select, Switch, Tooltip } from '../../../ui';
import { isSleepPreventionMode } from '../../../../shared/prevent-sleep';
import { saveDefaultOpenInTarget, useDefaultOpenInTarget } from '../../lib/openInTarget';
import BrowserTabTitleSetting from '../BrowserTabTitleSetting.vue';
import FontSettingsPage from '../FontSettingsPage.vue';
import FontSettingsRow from '../FontSettingsRow.vue';
import { InlineNotice, SettingsRow, SettingsSection, type SettingsRowVariant } from '../ui';

const props = defineProps<{
  colorScheme: ColorScheme;
  fontScale: FontScale;
  notify: boolean;
  notifyPermission?: string;
  notifySound: boolean;
  config?: AppConfig | null;
  configSaving?: boolean;
  fontPageTarget: FontTarget | null;
}>();

const emit = defineEmits<{
  setColorScheme: [colorScheme: ColorScheme];
  setFontScale: [scale: FontScale];
  setNotify: [on: boolean];
  setNotifySound: [on: boolean];
  updateConfig: [patch: AppConfigPatch];
  openFontPage: [target: FontTarget, origin: HTMLElement];
  back: [];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const desktopBridge = hasDesktopBridge();

const { vibrancy, setVibrancy } = useVibrancy();
const { preventSleepState, lidSleepStopped, setPreventSystemSleep, setPreventLidSleep } = usePreventSystemSleep();
const { nativeTitleBar, canSetNativeTitleBar, setNativeTitleBar } = useLinuxNativeTitleBar();

function onColorScheme(scheme: ColorScheme): void {
  emit('setColorScheme', scheme);
}

function onFontScale(scale: FontScale): void {
  emit('setFontScale', scale);
}

function onVibrancyChange(on: boolean): void {
  setVibrancy(on);
  track('settings_changed', { key: 'vibrancy', value: on ? 'on' : 'off', source_panel: 'settings' });
}

const preventSleepBusy = ref(false);
const preventSystemSleepFailed = ref(false);

async function onPreventSystemSleepChange(mode: string): Promise<void> {
  if (!isSleepPreventionMode(mode) || preventSleepBusy.value) return;
  preventSleepBusy.value = true;
  preventSystemSleepFailed.value = false;
  try {
    await setPreventSystemSleep(mode);
  } catch {
    preventSystemSleepFailed.value = true;
    return;
  } finally {
    preventSleepBusy.value = false;
  }
  track('settings_changed', { key: 'prevent-system-sleep', value: mode, source_panel: 'settings' });
}

const preventLidSleepFailed = ref(false);

const lidSettingsVisible = computed(() => preventSleepState.system !== 'allow-sleep');
const lidSleepFailed = computed(() => preventLidSleepFailed.value || lidSleepStopped.value);

const lidRowVariant = computed<SettingsRowVariant>(() => {
  if (!preventSleepState.lidSupported || preventSleepState.lidNeedsRepair) return 'two-line-warning';
  if (lidSleepFailed.value) return 'two-line-error';
  return 'two-line';
});

const lidDisabledReason = computed(() =>
  preventSleepState.lidSupported ? null : t('settings.preventLidSleepUnsupported'),
);

async function onPreventLidSleepChange(on: boolean): Promise<void> {
  if (preventSleepBusy.value) return;
  preventSleepBusy.value = true;
  preventLidSleepFailed.value = false;
  try {
    await setPreventLidSleep(on);
  } catch {
    preventLidSleepFailed.value = true;
    return;
  } finally {
    preventSleepBusy.value = false;
  }
  track('settings_changed', { key: 'prevent-lid-sleep', value: on ? 'on' : 'off', source_panel: 'settings' });
}

async function onPreventLidSleepRepair(): Promise<void> {
  if (preventSleepBusy.value) return;
  preventSleepBusy.value = true;
  preventLidSleepFailed.value = false;
  try {
    await setPreventLidSleep(preventSleepState.lid);
  } catch {
    preventLidSleepFailed.value = true;
  } finally {
    preventSleepBusy.value = false;
  }
}

async function onNativeTitleBarChange(on: boolean): Promise<void> {
  if (on === nativeTitleBar.value || !canSetNativeTitleBar()) return;
  const ok = await confirm({
    title: t('settings.nativeTitleBarRestartTitle'),
    message: t('settings.nativeTitleBarRestartMessage'),
    confirmLabel: t('settings.nativeTitleBarRestartConfirm'),
  });
  if (!ok) return;
  const result = await setNativeTitleBar(on);
  if (result?.status !== 'relaunching') return;
  track('settings_changed', { key: 'native-title-bar', value: on ? 'on' : 'off', source_panel: 'settings' });
}

const notifyDenied = computed(() => props.notifyPermission === 'denied');
const notifyDisabledReason = computed(() => (notifyDenied.value ? t('settings.notifyDenied') : null));

function onNotifyChange(on: boolean): void {
  emit('setNotify', on);
  track('settings_changed', { key: 'notifications', value: on ? 'on' : 'off', source_panel: 'settings' });
}

const openInAppOptions = ref<Array<{ value: string; label: string; icon?: string }> | null>(null);
const defaultOpenInApp = useDefaultOpenInTarget();

function onDefaultOpenInChange(appId: string): void {
  saveDefaultOpenInTarget(appId);
  track('settings_changed', { key: 'open-in-default', value: appId === '' ? 'auto' : appId, source_panel: 'settings' });
}

const openInSelectValue = computed(() => {
  const options = openInAppOptions.value ?? [];
  const current = defaultOpenInApp.value;
  return current !== null && options.some((o) => o.value === current)
    ? current
    : (options[0]?.value ?? '');
});

onMounted(async () => {
  if (!canOpenInNative()) return;
  const apps = await listNativeOpenInApps();
  if (apps.length === 0) return;
  openInAppOptions.value = apps.map((app) => ({
    value: app.id,
    label: app.label,
    icon: openInAppIcon(app.id) || undefined,
  }));
});

const dockIconChoice = useDockIconChoice();
const showDockIconRow = isMacosDesktop && canSetDockIconChoice();

function onDockIconChange(value: DockIconChoice): void {
  dockIconChoice.value = value;
  track('settings_changed', { key: 'dock-icon', value, source_panel: 'settings' });
}

function toggleTelemetry(): void {
  const enabled = props.config?.telemetry !== false;
  track('telemetry_consent_changed', { enabled: !enabled });
  emit('updateConfig', { telemetry: !enabled } as Partial<AppConfig>);
}

function setSessionRatingPrompts(enabled: boolean): void {
  emit('updateConfig', { disableFeedbackSurvey: !enabled } as Partial<AppConfig>);
}
</script>

<template>
  <section class="panel">
    <FontSettingsPage v-if="fontPageTarget" :key="fontPageTarget" :target="fontPageTarget" @back="emit('back')" />
    <div v-show="!fontPageTarget">
      <SettingsSection :title="t('settings.appearance')">
        <SettingsRow
          variant="two-line"
          :label="t('theme.colorSchemeLabel')"
          :description="t('settings.colorSchemeHint')"
        >
          <template #trail>
            <SegmentedControl
              size="sm"
              :model-value="colorScheme"
              :options="[
                { value: 'light', label: t('theme.light'), icon: 'light-mode' },
                { value: 'dark', label: t('theme.dark'), icon: 'dark-mode' },
                { value: 'system', label: t('theme.system'), icon: 'follow-system' },
              ]"
              @update:model-value="onColorScheme($event as ColorScheme)"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          variant="two-line"
          :label="t('sidebar.language')"
          :description="t('settings.languageHint')"
        >
          <template #trail>
            <LanguageSwitcher size="sm" />
          </template>
        </SettingsRow>
        <div v-if="!desktopBridge" class="general-tab-title">
          <BrowserTabTitleSetting source-panel="settings" />
        </div>
        <SettingsRow
          v-if="isMacosDesktop"
          as="label"
          variant="two-line"
          :label="t('settings.vibrancy')"
          :description="t('settings.vibrancyHint')"
        >
          <template #trail>
            <Switch
              :model-value="vibrancy"
              :label="t('settings.vibrancy')"
              @update:model-value="onVibrancyChange"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          v-if="isLinuxDesktop"
          as="label"
          variant="two-line"
          :label="t('settings.nativeTitleBar')"
          :description="t('settings.nativeTitleBarHint')"
        >
          <template #trail>
            <Switch
              :model-value="nativeTitleBar"
              :label="t('settings.nativeTitleBar')"
              @update:model-value="onNativeTitleBarChange"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          v-if="showDockIconRow"
          variant="two-line"
          :label="t('settings.appIcon')"
          :description="t('settings.appIconHint')"
        >
          <template #trail>
            <DockIconPicker :model-value="dockIconChoice" @update:model-value="onDockIconChange" />
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :title="t('settings.fonts')">
        <SettingsRow
          variant="two-line"
          :label="t('settings.uiFontSize')"
          :description="t('settings.uiFontSizeHint')"
        >
          <template #trail>
            <SegmentedControl
              size="sm"
              :model-value="fontScale"
              :options="[
                { value: 'small', label: t('settings.uiFontSizeSmall') },
                { value: 'medium', label: t('settings.uiFontSizeMedium') },
                { value: 'large', label: t('settings.uiFontSizeLarge') },
                { value: 'xlarge', label: t('settings.uiFontSizeXlarge') },
              ]"
              :aria-label="t('settings.uiFontSize')"
              @update:model-value="onFontScale($event as FontScale)"
            />
          </template>
        </SettingsRow>
        <FontSettingsRow target="ui" @open="(target, origin) => emit('openFontPage', target, origin)" />
        <FontSettingsRow target="transcript" @open="(target, origin) => emit('openFontPage', target, origin)" />
        <FontSettingsRow target="code" @open="(target, origin) => emit('openFontPage', target, origin)" />
        <FontSettingsRow v-if="desktopBridge" target="terminal" @open="(target, origin) => emit('openFontPage', target, origin)" />
      </SettingsSection>

      <SettingsSection v-if="desktopBridge" :title="t('settings.sleep')">
        <SettingsRow :variant="preventSystemSleepFailed ? 'two-line-error' : 'two-line'">
          <div class="general-row-title">{{ t('settings.preventSystemSleep') }}</div>
          <InlineNotice v-if="preventSystemSleepFailed" tone="error" role="alert">
            {{ t('settings.preventSystemSleepFailed') }}
          </InlineNotice>
          <div v-else class="general-row-hint">{{ t('settings.preventSystemSleepDesc') }}</div>
          <template #trail>
            <div class="general-select">
              <Select
                variant="outlined"
                size="sm"
                menu-align="end"
                :model-value="preventSleepState.system"
                :aria-label="t('settings.preventSystemSleep')"
                :disabled="preventSleepBusy"
                :options="[
                  { value: 'allow-sleep', label: t('settings.sleepModeAllow'), description: t('settings.sleepModeAllowDesc') },
                  { value: 'prevent-app-suspension', label: t('settings.sleepModeSystem'), description: t('settings.sleepModeSystemDesc') },
                  { value: 'prevent-display-sleep', label: t('settings.sleepModeDisplay'), description: t('settings.sleepModeDisplayDesc') },
                ]"
                @update:model-value="onPreventSystemSleepChange"
              />
            </div>
          </template>
        </SettingsRow>
        <SettingsRow
          v-if="lidSettingsVisible"
          :as="preventSleepState.lidNeedsRepair ? 'div' : 'label'"
          :variant="lidRowVariant"
        >
          <div class="general-row-title">{{ t('settings.preventLidSleep') }}</div>
          <InlineNotice v-if="!preventSleepState.lidSupported" tone="warning">
            {{ t('settings.preventLidSleepUnsupported') }}
          </InlineNotice>
          <template v-else-if="preventSleepState.lidNeedsRepair">
            <InlineNotice tone="warning">{{ t('settings.preventLidSleepNeedsRepair') }}</InlineNotice>
            <InlineNotice v-if="preventLidSleepFailed" tone="error" role="alert">
              {{ t('settings.preventLidSleepFailed') }}
            </InlineNotice>
          </template>
          <InlineNotice v-else-if="lidSleepFailed" tone="error" role="alert">
            {{ t('settings.preventLidSleepFailed') }}
          </InlineNotice>
          <div v-else class="general-row-hint">{{ t('settings.preventLidSleepDesc') }}</div>
          <template #trail>
            <Button
              v-if="preventSleepState.lidNeedsRepair"
              variant="secondary"
              size="xs"
              :disabled="preventSleepBusy"
              @click="onPreventLidSleepRepair"
            >
              {{ t('settings.preventLidSleepRepair') }}
            </Button>
            <Tooltip :text="lidDisabledReason">
              <Switch
                :model-value="preventSleepState.lid"
                :label="t('settings.preventLidSleep')"
                :disabled="!preventSleepState.lidSupported || preventSleepBusy"
                @update:model-value="onPreventLidSleepChange"
              />
            </Tooltip>
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection class="general-notifications" :title="t('settings.notifications')">
        <SettingsRow as="label" :variant="notifyDenied ? 'two-line-warning' : 'two-line'">
          <div class="general-row-title">{{ t('settings.notifyEnabled') }}</div>
          <InlineNotice v-if="notifyDenied" tone="warning">{{ t('settings.notifyDenied') }}</InlineNotice>
          <div v-else class="general-row-hint">{{ t('settings.notifyEnabledHint') }}</div>
          <template #trail>
            <Tooltip :text="notifyDisabledReason">
              <Switch
                :model-value="notify"
                :disabled="notifyDenied"
                :label="t('settings.notifyEnabled')"
                @update:model-value="onNotifyChange"
              />
            </Tooltip>
          </template>
        </SettingsRow>
        <SettingsRow
          as="label"
          variant="two-line"
          :label="t('settings.notifySound')"
          :description="t('settings.notifySoundHint')"
        >
          <template #trail>
            <Switch
              :model-value="notifySound"
              :label="t('settings.notifySound')"
              @update:model-value="emit('setNotifySound', $event)"
            />
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection v-if="openInAppOptions" :title="t('settings.openWith')">
        <SettingsRow
          variant="two-line"
          :label="t('settings.defaultOpenInApp')"
          :description="t('settings.defaultOpenInAppHint')"
        >
          <template #trail>
            <div class="general-select">
              <Select
                variant="outlined"
                size="sm"
                menu-align="end"
                :model-value="openInSelectValue"
                :options="openInAppOptions"
                :menu-min-width="200"
                :aria-label="t('settings.defaultOpenInApp')"
                @update:model-value="onDefaultOpenInChange"
              />
            </div>
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection v-if="config" :title="t('settings.privacy')">
        <SettingsRow
          as="label"
          variant="two-line"
          :label="t('settings.telemetry')"
          :description="t('settings.telemetryHint')"
        >
          <template #trail>
            <Switch
              :model-value="config.telemetry !== false"
              :disabled="configSaving"
              :label="t('settings.telemetry')"
              @update:model-value="toggleTelemetry()"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          v-if="desktopBridge"
          as="label"
          variant="two-line"
          :label="t('settings.sessionRatingPrompts')"
          :description="t('settings.sessionRatingPromptsHint')"
        >
          <template #trail>
            <Switch
              :model-value="config.disableFeedbackSurvey !== true"
              :disabled="configSaving"
              :label="t('settings.sessionRatingPrompts')"
              @update:model-value="setSessionRatingPrompts"
            />
          </template>
        </SettingsRow>
      </SettingsSection>
    </div>
  </section>
</template>

<style scoped>
.general-notifications { user-select: none; }
.general-row-title {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
}
.general-row-hint {
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.general-select { max-width: min(320px, 50vw); flex: none; }

.general-tab-title :deep(.bt-setting) { border-top: none; }
.general-tab-title :deep(.bt-row) { min-height: 62px; padding: var(--space-3) 0; }
.general-tab-title :deep(.bt-preview) { padding: 0 0 var(--space-3); }

@media (max-width: 640px) {
  .general-select {
    width: 100%;
    min-width: 0;
    max-width: none;
  }
}
</style>
