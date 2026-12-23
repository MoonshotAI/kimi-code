<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import type { OpenMediaRequest, ToolCall, ToolStatus } from '@moonshot-ai/app-core/client/types';
import ToolDisclosure from '../ToolDisclosure.vue';
import { useBrowserToolContext } from '../browserToolContext';
import { browserToolGlyph, browserToolPresentation, browserToolReceipt } from '../browserToolPresentation';
import BrowserReceiptThumb from './BrowserReceiptThumb.vue';

const props = defineProps<{ tool: ToolCall; open: boolean; status?: ToolStatus }>();
const emit = defineEmits<{ toggle: []; openMedia: [payload: OpenMediaRequest] }>();
const { t } = useI18n();
const context = useBrowserToolContext(() => props.tool);
const presentation = computed(() => browserToolPresentation(props.tool, context.value, t));
const glyph = computed(() => browserToolGlyph(props.tool));
const receiptId = computed(() => browserToolReceipt(props.tool));
const status = computed(() => props.status ?? presentation.value.status);
</script>

<template>
  <ToolDisclosure :status="status" :open="open" expandable @toggle="emit('toggle')">
    <template #leading><Icon :name="glyph.icon" size="sm" /></template>
    <span :class="glyph.quiet ? 'tl-chip' : 'tl-name'">{{ presentation.label }}</span>
    <span v-if="presentation.detail" :class="glyph.quiet ? 'tl-faint' : 'tl-dim'">{{ presentation.detail }}</span>
    <template #trailing>
      <BrowserReceiptThumb
        v-if="receiptId && context.sessionId"
        variant="row"
        :session-id="context.sessionId"
        :receipt-id="receiptId"
        :label="t('tools.browser.detail.receiptOpen')"
        @open-media="emit('openMedia', $event)"
      />
      <slot name="trailing" />
    </template>
    <template #body><slot name="body" :status="status" /></template>
  </ToolDisclosure>
</template>
