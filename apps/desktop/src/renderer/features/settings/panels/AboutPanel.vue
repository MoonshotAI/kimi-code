<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { serverEndpointLabel } from '../../../api/config';
import { useDebugContextOverlay, useUpdateStatus, type UpdateCheckResult } from '../../../client/composables';
import { debugModeLockSource, downloadTraceLog, isDebugModeEnabled, setDebugModeEnabled } from '../../../client/lib/trace';
import { useTerminalScreenReader } from '../../../composables/useTerminalScreenReader';
import { copyTextToClipboard, hasDesktopBridge } from '../../../core/lib';
import { Button, Icon, IconButton, Switch } from '../../../ui';
import { SettingsRow, SettingsSection } from '../ui';

const props = defineProps<{
  serverVersion?: string;
  onVersionClick: () => Promise<void> | void;
}>();

const { t } = useI18n();
const desktopBridge = hasDesktopBridge();
const { terminalScreenReader, setTerminalScreenReader } = useTerminalScreenReader();

const USER_AGREEMENT_URL = 'https://www.kimi.com/user/agreement/modelUse?version=v2';
const PRIVACY_POLICY_URL = 'https://www.kimi.com/user/agreement/userPrivacy?version=v2';

function openAgreement(url: string): void {
  window.open(url, '_blank', 'noopener');
}

function exportLog(): void {
  downloadTraceLog();
}

const appVersionText =
  typeof __KIMI_CLIENT_VERSION__ === 'string' && __KIMI_CLIENT_VERSION__.trim()
    ? __KIMI_CLIENT_VERSION__
    : '-';

const daemonEndpoint = serverEndpointLabel();
const copiedServerVersion = ref(false);
const copiedServerAddress = ref(false);

function copyServerVersion(): void {
  if (!props.serverVersion) return;
  void copyTextToClipboard(props.serverVersion).then((ok) => {
    if (!ok) return;
    copiedServerVersion.value = true;
    setTimeout(() => { copiedServerVersion.value = false; }, 1500);
  });
}

function copyServerAddress(): void {
  void copyTextToClipboard(daemonEndpoint).then((ok) => {
    if (!ok) return;
    copiedServerAddress.value = true;
    setTimeout(() => { copiedServerAddress.value = false; }, 1500);
  });
}

const updateTracker = useUpdateStatus();
const { debugContextVisible, setDebugContextVisible } = useDebugContextOverlay();
const checkingUpdate = ref(false);
const checkResult = ref<UpdateCheckResult | null>(null);

function onAutoDownloadChange(on: boolean): void {
  updateTracker.setAutoDownload(on, 'settings');
}

async function onCheckUpdate(): Promise<void> {
  if (checkingUpdate.value) return;
  checkingUpdate.value = true;
  checkResult.value = null;
  try {
    checkResult.value = await updateTracker.checkAndOpen();
  } finally {
    checkingUpdate.value = false;
  }
}

const checkResultText = computed(() => {
  const result = checkResult.value;
  if (result === null) return '';
  switch (result.outcome) {
    case 'available':
      if (updateTracker.status.value.state === 'downloaded') {
        return t('settings.updateCheckDownloaded', { version: result.version ?? '' });
      }
      if (updateTracker.status.value.state === 'downloading' || updateTracker.autoDownload.value) {
        return t('settings.updateCheckAvailableAuto', { version: result.version ?? '' });
      }
      return t('settings.updateCheckAvailable', { version: result.version ?? '' });
    case 'latest':
      return t('settings.updateCheckLatest');
    case 'unsupported':
      return t('settings.updateCheckUnsupported');
    case 'error':
      return t('settings.updateCheckFailed');
  }
});
</script>

<template>
  <section class="panel">
    <SettingsSection :title="t('settings.versionAndUpdates')">
      <SettingsRow
        lines="two"
        :label="t('settings.appVersion')"
        :description="t('settings.appVersionHint')"
      >
        <template #trail>
          <button class="about-value app-version-trigger" type="button" @click="props.onVersionClick">{{ appVersionText }}</button>
        </template>
      </SettingsRow>
      <SettingsRow
        v-if="!desktopBridge"
        lines="two"
        :label="t('settings.serverVersion')"
        :description="t('settings.serverVersionHint')"
      >
        <template #trail>
          <span class="about-value">{{ serverVersion || '-' }}</span>
          <IconButton
            v-if="serverVersion"
            size="sm"
            :label="copiedServerVersion ? t('settings.copied') : t('settings.copyServerVersion')"
            :tooltip="copiedServerVersion ? t('settings.copied') : t('settings.copyServerVersion')"
            @click="copyServerVersion"
          >
            <Icon v-if="!copiedServerVersion" name="copy" size="md" />
            <Icon v-else class="about-check" name="check" size="md" />
          </IconButton>
        </template>
      </SettingsRow>
      <SettingsRow
        v-if="!desktopBridge"
        lines="two"
        :label="t('settings.serverAddress')"
        :description="t('settings.serverAddressHint')"
      >
        <template #trail>
          <span class="about-value">{{ daemonEndpoint }}</span>
          <IconButton
            size="sm"
            :label="copiedServerAddress ? t('settings.copied') : t('settings.copyServerAddress')"
            :tooltip="copiedServerAddress ? t('settings.copied') : t('settings.copyServerAddress')"
            @click="copyServerAddress"
          >
            <Icon v-if="!copiedServerAddress" name="copy" size="md" />
            <Icon v-else class="about-check" name="check" size="md" />
          </IconButton>
        </template>
      </SettingsRow>
      <SettingsRow
        v-if="updateTracker.canCheck"
        lines="two"
        :tone="checkResult?.outcome === 'error' ? 'danger' : 'neutral'"
        :label="t('settings.checkUpdate')"
        :description="checkResultText || t('settings.checkUpdateHint')"
      >
        <template #trail>
          <Button variant="secondary" size="md" :disabled="checkingUpdate" @click="onCheckUpdate">
            {{ checkingUpdate ? t('settings.updateChecking') : t('settings.checkUpdateBtn') }}
          </Button>
        </template>
      </SettingsRow>
      <SettingsRow
        v-if="updateTracker.canToggleAutoDownload"
        lines="two"
        :label="t('settings.autoDownloadUpdate')"
        :description="t('settings.autoDownloadUpdateHint')"
      >
        <template #trail>
          <Switch
            :model-value="updateTracker.autoDownload.value"
            :label="t('settings.autoDownloadUpdate')"
            @update:model-value="onAutoDownloadChange"
          />
        </template>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.diagnostics')">
      <div class="debug-group" :class="{ 'debug-group--nested': isDebugModeEnabled() }">
        <SettingsRow lines="two" class="debug-mode-row">
          <div class="about-row-title">{{ t('settings.debugMode') }}</div>
          <div class="about-row-hint">{{ t('settings.debugModeHint') }}</div>
          <div v-if="debugModeLockSource() === 'KIMI_CODE_DEBUG'" class="about-row-hint">
            {{ t('settings.lab.lockedByEnv', { env: 'KIMI_CODE_DEBUG' }) }}
          </div>
          <div v-else-if="debugModeLockSource() === '?debug=1'" class="about-row-hint">
            {{ t('settings.debugModeLockedByUrl') }}
          </div>
          <template #trail>
            <Switch
              :model-value="isDebugModeEnabled()"
              :disabled="debugModeLockSource() !== null"
              :label="t('settings.debugMode')"
              @update:model-value="setDebugModeEnabled"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          v-if="isDebugModeEnabled()"
          lines="two"
          class="debug-context-row"
          :label="t('settings.debugContext')"
          :description="t('settings.debugContextHint')"
        >
          <template #trail>
            <Switch
              :model-value="debugContextVisible"
              :label="t('settings.debugContext')"
              @update:model-value="setDebugContextVisible"
            />
          </template>
        </SettingsRow>
      </div>
      <SettingsRow
        lines="two"
        :label="t('settings.exportLog')"
        :description="t('settings.exportLogHint')"
      >
        <template #trail>
          <Button variant="secondary" size="md" @click="exportLog">{{ t('settings.exportLogBtn') }}</Button>
        </template>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection v-if="desktopBridge" :title="t('settings.accessibility')">
      <SettingsRow
        lines="two"
        :label="t('settings.terminalScreenReader')"
        :description="t('settings.terminalScreenReaderHint')"
      >
        <template #trail>
          <Switch
            :model-value="terminalScreenReader"
            :label="t('settings.terminalScreenReader')"
            @update:model-value="setTerminalScreenReader"
          />
        </template>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.agreements')">
      <SettingsRow :label="t('settings.userAgreement')">
        <template #trail>
          <IconButton
            size="sm"
            :label="t('settings.userAgreement')"
            :tooltip="t('settings.userAgreement')"
            @click="openAgreement(USER_AGREEMENT_URL)"
          >
            <Icon class="about-ext-icon" name="external-arrow" />
          </IconButton>
        </template>
      </SettingsRow>
      <SettingsRow :label="t('settings.privacyPolicy')">
        <template #trail>
          <IconButton
            size="sm"
            :label="t('settings.privacyPolicy')"
            :tooltip="t('settings.privacyPolicy')"
            @click="openAgreement(PRIVACY_POLICY_URL)"
          >
            <Icon class="about-ext-icon" name="external-arrow" />
          </IconButton>
        </template>
      </SettingsRow>
    </SettingsSection>
  </section>
</template>

<style scoped>
.about-row-title {
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.about-row-hint {
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.debug-group--nested > .debug-mode-row {
  padding-bottom: var(--space-1);
}
.debug-group .debug-context-row {
  position: relative;
  padding-top: var(--space-1);
}
.debug-context-row :deep(.settings-row__main) {
  padding-left: var(--space-6);
}
.debug-context-row::before {
  content: '';
  position: absolute;
  left: var(--space-1);
  top: calc(-1 * var(--space-1));
  width: var(--space-4);
  height: calc(var(--space-2) + var(--leading-settings-body) / 2);
  border-left: var(--p-hairline) solid var(--color-separator);
  border-bottom: var(--p-hairline) solid var(--color-separator);
  border-bottom-left-radius: var(--space-1-5);
  pointer-events: none;
}
.about-value {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
}
.app-version-trigger {
  padding: 0;
  border: none;
  background: transparent;
  font-family: inherit;
  text-align: right;
  cursor: default;
}
.app-version-trigger:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.about-check { color: var(--color-success); }
.about-ext-icon { width: 18px; height: 18px; }
</style>
