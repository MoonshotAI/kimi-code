<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { CopyCheckIcon, IconButton } from '@moonshot-ai/app-ui';

const props = defineProps<{ text: string }>();
const { t } = useI18n();
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
  if (!props.text || !(await copyTextToClipboard(props.text))) return;
  copied.value = true;
  clearTimeout(resetTimer);
  resetTimer = setTimeout(() => (copied.value = false), 1500);
}

onBeforeUnmount(() => clearTimeout(resetTimer));
</script>

<template>
  <IconButton
    size="sm"
    :label="copied ? t('common.copied') : t('common.copy')"
    :tooltip="copied ? t('common.copied') : t('common.copy')"
    @click.stop="copy"
  >
    <CopyCheckIcon :copied="copied" size="sm" />
  </IconButton>
</template>
