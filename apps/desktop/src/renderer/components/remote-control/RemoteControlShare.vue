<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { copyTextToClipboard } from '../../core/lib';
import { InlineNotice } from '../../features/settings/ui';
import { Button } from '../../ui';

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
    const next = await createRemoteControlQrDataUrl(url, { margin: 0 });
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
  window.open(props.url, '_blank', 'noopener');
}

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
});
</script>

<template>
  <div class="rc-share">
    <div v-if="qrDataUrl" class="rc-share__qr">
      <div class="rc-share__qr-body">
        <img class="rc-share__qr-image" :src="qrDataUrl" :alt="t('remoteControl.qrAlt')" />
        <span class="rc-share__qr-caption">{{ t('remoteControl.qrCaption') }}</span>
      </div>
    </div>
    <div class="rc-share__actions">
      <Button
        variant="secondary"
        size="xs"
        :icon="copied ? 'check' : 'copy'"
        @click="copyLink"
      >
        {{ copied ? t('remoteControl.copied') : t('remoteControl.copyLink') }}
      </Button>
      <Button variant="secondary" size="xs" icon="external-link" @click="openRemotePage">
        {{ t('remoteControl.openLink') }}
      </Button>
    </div>
    <InlineNotice v-if="copyFailed" tone="danger" class="rc-share__error">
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
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-separator);
  border-radius: var(--radius-lg);
  background: #ffffff;
  color: rgba(0, 0, 0, 0.45);
}
.rc-share__qr-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1;
}
.rc-share__qr-image {
  display: block;
  width: 126px;
  height: 126px;
  image-rendering: pixelated;
}
.rc-share__qr-caption {
  margin-top: calc(14px * var(--ui-density));
  font-size: var(--text-xs);
}
.rc-share__actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
.rc-share__error {
  margin-top: var(--space-2);
}
</style>
