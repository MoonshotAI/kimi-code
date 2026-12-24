<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { serverEndpointLabel } from '../../../api/config';
import { useDebugContextOverlay, useUpdateStatus, type UpdateCheckResult } from '../../../client/composables';
import { debugModeLockSource, downloadTraceLog, isDebugModeEnabled, setDebugModeEnabled } from '../../../client/lib/trace';
import { useTerminalScreenReader } from '../../../composables/useTerminalScreenReader';
import { copyTextToClipboard, hasDesktopBridge } from '../../../core/lib';
import { Button, Icon, IconButton, Switch } from '../../../ui';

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
    <section class="sec">
      <h3 class="sec-title">{{ t('settings.versionAndUpdates') }}</h3>
      <div class="settings-group">
      <div class="row">
        <span class="rlabel">
          {{ t('settings.appVersion') }}
          <span class="hint">{{ t('settings.appVersionHint') }}</span>
        </span>
        <button class="rvalue app-version-trigger" type="button" @click="props.onVersionClick">{{ appVersionText }}</button>
      </div>
      <div v-if="!desktopBridge" class="row">
        <span class="rlabel">
          {{ t('settings.serverVersion') }}
          <span class="hint">{{ t('settings.serverVersionHint') }}</span>
        </span>
        <span class="rvalue-wrap">
          <span class="rvalue">{{ serverVersion || '-' }}</span>
          <IconButton
            v-if="serverVersion"
            size="sm"
            :label="copiedServerVersion ? t('settings.copied') : t('settings.copyServerVersion')"
            :tooltip="copiedServerVersion ? t('settings.copied') : t('settings.copyServerVersion')"
            @click="copyServerVersion"
          >
            <Icon v-if="!copiedServerVersion" name="copy" size="md" />
            <Icon v-else class="sd-check" name="check" size="md" />
          </IconButton>
        </span>
      </div>
      <div v-if="!desktopBridge" class="row">
        <span class="rlabel">
          {{ t('settings.serverAddress') }}
          <span class="hint">{{ t('settings.serverAddressHint') }}</span>
        </span>
        <span class="rvalue-wrap">
          <span class="rvalue">{{ daemonEndpoint }}</span>
          <IconButton
            size="sm"
            :label="copiedServerAddress ? t('settings.copied') : t('settings.copyServerAddress')"
            :tooltip="copiedServerAddress ? t('settings.copied') : t('settings.copyServerAddress')"
            @click="copyServerAddress"
          >
            <Icon v-if="!copiedServerAddress" name="copy" size="md" />
            <Icon v-else class="sd-check" name="check" size="md" />
          </IconButton>
        </span>
      </div>
      <div v-if="updateTracker.canCheck" class="row">
        <span class="rlabel">
          {{ t('settings.checkUpdate') }}
          <span v-if="checkResultText" class="hint">{{ checkResultText }}</span>
          <span v-else class="hint">{{ t('settings.checkUpdateHint') }}</span>
        </span>
        <Button variant="secondary" :disabled="checkingUpdate" @click="onCheckUpdate">
          {{ checkingUpdate ? t('settings.updateChecking') : t('settings.checkUpdateBtn') }}
        </Button>
      </div>
      <label v-if="updateTracker.canToggleAutoDownload" class="row">
        <span class="rlabel">
          {{ t('settings.autoDownloadUpdate') }}
          <span class="hint">{{ t('settings.autoDownloadUpdateHint') }}</span>
        </span>
        <Switch
          :model-value="updateTracker.autoDownload.value"
          :label="t('settings.autoDownloadUpdate')"
          @update:model-value="onAutoDownloadChange"
        />
      </label>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.diagnostics') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.debugMode') }}
          <span class="hint">{{ t('settings.debugModeHint') }}</span>
          <span v-if="debugModeLockSource() === 'KIMI_CODE_DEBUG'" class="hint">
            {{ t('settings.lab.lockedByEnv', { env: 'KIMI_CODE_DEBUG' }) }}
          </span>
          <span v-else-if="debugModeLockSource() === '?debug=1'" class="hint">
            {{ t('settings.debugModeLockedByUrl') }}
          </span>
        </span>
        <Switch
          :model-value="isDebugModeEnabled()"
          :disabled="debugModeLockSource() !== null"
          :label="t('settings.debugMode')"
          @update:model-value="setDebugModeEnabled"
        />
      </label>
      <label v-if="isDebugModeEnabled()" class="row debug-context-row">
        <span class="rlabel">
          {{ t('settings.debugContext') }}
          <span class="hint">{{ t('settings.debugContextHint') }}</span>
        </span>
        <Switch
          :model-value="debugContextVisible"
          :label="t('settings.debugContext')"
          @update:model-value="setDebugContextVisible"
        />
      </label>
      <div class="row">
        <span class="rlabel">
          {{ t('settings.exportLog') }}
          <span class="hint">{{ t('settings.exportLogHint') }}</span>
        </span>
        <Button variant="secondary" @click="exportLog">{{ t('settings.exportLogBtn') }}</Button>
      </div>
      </div>
    </section>

    <section v-if="desktopBridge" class="sec">
      <h3 class="sec-title">{{ t('settings.accessibility') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.terminalScreenReader') }}
          <span class="hint">{{ t('settings.terminalScreenReaderHint') }}</span>
        </span>
        <Switch
          :model-value="terminalScreenReader"
          :label="t('settings.terminalScreenReader')"
          @update:model-value="setTerminalScreenReader"
        />
      </label>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.agreements') }}</h3>
      <div class="settings-group">
      <div class="row">
        <span class="rlabel">{{ t('settings.userAgreement') }}</span>
        <IconButton
          size="sm"
          :label="t('settings.userAgreement')"
          :tooltip="t('settings.userAgreement')"
          @click="openAgreement(USER_AGREEMENT_URL)"
        >
          <Icon name="external-link" size="md" />
        </IconButton>
      </div>
      <div class="row">
        <span class="rlabel">{{ t('settings.privacyPolicy') }}</span>
        <IconButton
          size="sm"
          :label="t('settings.privacyPolicy')"
          :tooltip="t('settings.privacyPolicy')"
          @click="openAgreement(PRIVACY_POLICY_URL)"
        >
          <Icon name="external-link" size="md" />
        </IconButton>
      </div>
      </div>
    </section>
  </section>
</template>

<style scoped src="../settings-common.css"></style>

<style scoped>
.settings-group > .row.debug-context-row {
  padding-left: calc(var(--space-4) + var(--space-6));
}
.sec { padding: var(--space-4) 0; }
.panel > .sec:first-child { padding-top: 0; }
.rvalue.mono { font-family: var(--font-mono); font-size: var(--text-xs); }
.app-version-trigger {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: right;
  cursor: default;
}
.app-version-trigger:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.sd-check { color: var(--color-success); }
.hint { font-family: var(--font-ui); font-size: var(--text-xs); line-height: var(--leading-normal); color: var(--color-text-faint); }

@media (max-width: 640px) {
  .row {
    align-items: flex-start;
    flex-direction: column;
  }
  .settings-group { margin-inline: 0; }
}
</style>
