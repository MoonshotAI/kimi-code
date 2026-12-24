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
import { Button, SegmentedControl, Select, Switch } from '../../../ui';
import { isSleepPreventionMode } from '../../../../shared/prevent-sleep';
import { saveDefaultOpenInTarget, useDefaultOpenInTarget } from '../../lib/openInTarget';
import BrowserTabTitleSetting from '../BrowserTabTitleSetting.vue';
import FontSettingsPage from '../FontSettingsPage.vue';
import FontSettingsRow from '../FontSettingsRow.vue';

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

const preventLidSleepHint = computed(() => {
  if (!preventSleepState.lidSupported) return t('settings.preventLidSleepUnsupported');
  if (preventLidSleepFailed.value || lidSleepStopped.value) return t('settings.preventLidSleepFailed');
  return t('settings.preventLidSleepDesc');
});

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
    <div v-show="!fontPageTarget" class="panel-sections">
    <section class="sec">
      <h3 class="sec-title">{{ t('settings.appearance') }}</h3>
      <div class="settings-group">
      <div class="row">
        <span class="rlabel">
          {{ t('theme.colorSchemeLabel') }}
          <span class="hint">{{ t('settings.colorSchemeHint') }}</span>
        </span>
        <SegmentedControl
          :model-value="colorScheme"
          :options="[
            { value: 'light', label: t('theme.light'), icon: 'light-mode' },
            { value: 'dark', label: t('theme.dark'), icon: 'dark-mode' },
            { value: 'system', label: t('theme.system') },
          ]"
          @update:model-value="onColorScheme($event as ColorScheme)"
        />
      </div>
      <div class="row language-row">
        <span class="rlabel">
          {{ t('sidebar.language') }}
          <span class="hint">{{ t('settings.languageHint') }}</span>
        </span>
        <LanguageSwitcher />
      </div>
      <BrowserTabTitleSetting v-if="!desktopBridge" source-panel="settings" />
      <label v-if="isMacosDesktop" class="row">
        <span class="rlabel">
          {{ t('settings.vibrancy') }}
          <span class="hint">{{ t('settings.vibrancyHint') }}</span>
        </span>
        <Switch
          :model-value="vibrancy"
          :label="t('settings.vibrancy')"
          @update:model-value="onVibrancyChange"
        />
      </label>
      <label v-if="isLinuxDesktop" class="row">
        <span class="rlabel">
          {{ t('settings.nativeTitleBar') }}
          <span class="hint">{{ t('settings.nativeTitleBarHint') }}</span>
        </span>
        <Switch
          :model-value="nativeTitleBar"
          :label="t('settings.nativeTitleBar')"
          @update:model-value="onNativeTitleBarChange"
        />
      </label>
      <div v-if="showDockIconRow" class="row">
        <span class="rlabel">
          {{ t('settings.appIcon') }}
          <span class="hint">{{ t('settings.appIconHint') }}</span>
        </span>
        <DockIconPicker :model-value="dockIconChoice" @update:model-value="onDockIconChange" />
      </div>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.fonts') }}</h3>
      <div class="settings-group">
      <div class="row font-size-row">
        <span class="rlabel">
          {{ t('settings.uiFontSize') }}
          <span class="hint">{{ t('settings.uiFontSizeHint') }}</span>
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
          @update:model-value="onFontScale($event as FontScale)"
        />
      </div>
      <FontSettingsRow target="ui" @open="(target, origin) => emit('openFontPage', target, origin)" />
      <FontSettingsRow target="transcript" @open="(target, origin) => emit('openFontPage', target, origin)" />
      <FontSettingsRow target="code" @open="(target, origin) => emit('openFontPage', target, origin)" />
      <FontSettingsRow v-if="desktopBridge" target="terminal" @open="(target, origin) => emit('openFontPage', target, origin)" />
      </div>
    </section>

    <section v-if="desktopBridge" class="sec">
      <h3 class="sec-title">{{ t('settings.sleep') }}</h3>
      <div class="settings-group">
      <div class="row">
        <span class="rlabel">
          {{ t('settings.preventSystemSleep') }}
          <span class="hint">{{ t('settings.preventSystemSleepDesc') }}</span>
          <span v-if="preventSystemSleepFailed" class="hint" role="alert">{{ t('settings.preventSystemSleepFailed') }}</span>
        </span>
        <div class="select-wrap">
          <Select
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
      </div>
      <label v-if="lidSettingsVisible" class="row">
        <span class="rlabel">
          {{ t('settings.preventLidSleep') }}
          <span class="hint">{{ preventLidSleepHint }}</span>
        </span>
        <Switch
          :model-value="preventSleepState.lid"
          :label="t('settings.preventLidSleep')"
          :disabled="!preventSleepState.lidSupported || preventSleepBusy"
          @update:model-value="onPreventLidSleepChange"
        />
      </label>
      <div v-if="lidSettingsVisible && preventSleepState.lidNeedsRepair" class="row">
        <span class="rlabel">
          <span class="hint">{{ t('settings.preventLidSleepNeedsRepair') }}</span>
        </span>
        <Button variant="secondary" :disabled="preventSleepBusy" @click="onPreventLidSleepRepair">
          {{ t('settings.preventLidSleepRepair') }}
        </Button>
      </div>
      </div>
    </section>

    <section class="sec notification-settings">
      <h3 class="sec-title">{{ t('settings.notifications') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.notifyEnabled') }}
          <span class="hint">{{ t('settings.notifyEnabledHint') }}</span>
          <span v-if="notifyPermission === 'denied'" class="hint">{{ t('settings.notifyDenied') }}</span>
        </span>
        <Switch
          :model-value="notify"
          :disabled="notifyPermission === 'denied'"
          :label="t('settings.notifyEnabled')"
          @update:model-value="onNotifyChange"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.notifySound') }}
          <span class="hint">{{ t('settings.notifySoundHint') }}</span>
        </span>
        <Switch
          :model-value="notifySound"
          :label="t('settings.notifySound')"
          @update:model-value="emit('setNotifySound', $event)"
        />
      </label>
      </div>
    </section>

    <section v-if="openInAppOptions" class="sec">
      <h3 class="sec-title">{{ t('settings.openWith') }}</h3>
      <div class="settings-group">
      <div class="row">
        <span class="rlabel">
          {{ t('settings.defaultOpenInApp') }}
          <span class="hint">{{ t('settings.defaultOpenInAppHint') }}</span>
        </span>
        <div class="select-wrap">
          <Select
            :model-value="openInSelectValue"
            :options="openInAppOptions"
            :aria-label="t('settings.defaultOpenInApp')"
            @update:model-value="onDefaultOpenInChange"
          />
        </div>
      </div>
      </div>
    </section>

    <section v-if="config" class="sec">
      <h3 class="sec-title">{{ t('settings.privacy') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.telemetry') }}
          <span class="hint">{{ t('settings.telemetryHint') }}</span>
        </span>
        <Switch
          :model-value="config.telemetry !== false"
          :disabled="configSaving"
          :label="t('settings.telemetry')"
          @update:model-value="toggleTelemetry()"
        />
      </label>
      <label v-if="desktopBridge" class="row">
        <span class="rlabel">
          {{ t('settings.sessionRatingPrompts') }}
          <span class="hint">{{ t('settings.sessionRatingPromptsHint') }}</span>
        </span>
        <Switch
          :model-value="config.disableFeedbackSurvey !== true"
          :disabled="configSaving"
          :label="t('settings.sessionRatingPrompts')"
          @update:model-value="setSessionRatingPrompts"
        />
      </label>
      </div>
    </section>
    </div>
  </section>
</template>

<style scoped src="../settings-common.css"></style>

<style scoped>
.sec { padding: var(--space-4) 0; }
.panel-sections > .sec:first-child { padding-top: 0; }
.notification-settings { user-select: none; }
.hint { font-family: var(--font-ui); font-size: var(--text-xs); line-height: var(--leading-normal); color: var(--color-text-faint); }

@media (max-width: 640px) {
  .row {
    align-items: flex-start;
    flex-direction: column;
  }
  .settings-group { margin-inline: 0; }
  .select-wrap {
    width: 100%;
    max-width: none;
  }
}
</style>
