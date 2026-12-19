<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { OpenMediaRequest } from '@moonshot-ai/app-core/client/types';
import BrowserReceiptThumb from './BrowserReceiptThumb.vue';

defineProps<{ sessionId?: string; receiptId: string | null | undefined }>();
const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest] }>();
const { t } = useI18n();
</script>

<template>
  <BrowserReceiptThumb
    v-if="receiptId && sessionId"
    variant="row"
    :session-id="sessionId"
    :receipt-id="receiptId"
    :label="t('tools.browser.detail.receiptOpen')"
    @open-media="emit('openMedia', $event)"
  />
</template>
