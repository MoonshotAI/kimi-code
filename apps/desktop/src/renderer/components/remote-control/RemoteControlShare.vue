<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { copyTextToClipboard } from '../../core/lib';
import { InlineNotice } from '../../features/settings/ui';
import { Icon, Link } from '../../ui';

import { createRemoteControlQrDataUrl } from '../../lib/remoteControlQr';
import { track } from '../../lib/track';

const props = defineProps<{
  url: string;
  source: 'panel' | 'conflict_dialog';
}>();

const { t } = useI18n();
const qrDataUrl = ref<string | undefined>(undefined);
const copied = ref(false);
const copyFailed = ref(false);
let qrGeneration = 0;
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => props.url,
  async (url) => {
    const generation = ++qrGeneration;
    qrDataUrl.value = undefined;
    const next = await createRemoteControlQrDataUrl(url);
    if (generation === qrGeneration) qrDataUrl.value = next;
  },
  { immediate: true },
);

async function copyLink(): Promise<void> {
  copyFailed.value = false;
  const ok = await copyTextToClipboard(props.url);
  if (!ok) {
    copyFailed.value = true;
    track('remote_control_action', { action: 'copy_link', source: props.source, outcome: 'error' });
    return;
  }
  track('remote_control_action', { action: 'copy_link', source: props.source, outcome: 'ok' });
  copied.value = true;
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
    copiedTimer = undefined;
  }, 2000);
}

function openRemotePage(): void {
  track('remote_control_action', { action: 'open_link', source: props.source });
}

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
});
</script>

<template>
  <div class="rc-share">
    <div v-if="qrDataUrl" class="rc-share__qr">
      <img class="rc-share__qr-image" :src="qrDataUrl" :alt="t('remoteControl.qrAlt')" />
      <span class="rc-share__qr-caption">{{ t('remoteControl.qrCaption') }}</span>
    </div>
    <div class="rc-share__actions">
      <Link variant="muted" underline @click="copyLink">
        <Icon :name="copied ? 'check' : 'copy'" size="sm" />
        <span>{{ copied ? t('remoteControl.copied') : t('remoteControl.copyLink') }}</span>
      </Link>
      <Link variant="muted" underline :href="url" external @click="openRemotePage">
        <Icon name="external-link" size="sm" />
        <span>{{ t('remoteControl.openLink') }}</span>
      </Link>
    </div>
    <InlineNotice v-if="copyFailed" tone="error" class="rc-share__error">
      {{ t('remoteControl.copyFailed') }}
    </InlineNotice>
  </div>
</template>

<style scoped>
.rc-share {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
}
.rc-share__qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: #ffffff;
  color: rgba(0, 0, 0, 0.62);
}
.rc-share__qr-image {
  width: 136px;
  height: 136px;
  image-rendering: pixelated;
}
.rc-share__qr-caption {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
}
.rc-share__actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-5);
  margin-top: var(--space-3);
}
.rc-share__actions :deep(.ui-link) {
  font-size: var(--text-xs);
}
.rc-share__error {
  margin-top: var(--space-2);
}
</style>
