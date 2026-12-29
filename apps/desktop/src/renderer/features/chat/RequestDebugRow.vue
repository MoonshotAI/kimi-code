<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatStepMs, formatTokens, requestCacheHitRate, requestInputTotal, requestTps } from '../../core/lib';
import type { ConversationRequestDebug } from '../../core/conversation';
import { Icon } from '../../ui';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  debug: ConversationRequestDebug;
}>();

const { t } = useI18n();
const open = ref(false);

const summary = computed(() => {
  const { usage, timing, finish_reason: finishReason } = props.debug;
  const tps = requestTps(props.debug);
  const parts: string[] = [];
  if (timing?.first_token_ms !== undefined) parts.push(`TTFT ${formatStepMs(timing.first_token_ms)}`);
  if (tps !== undefined) parts.push(`${tps.toFixed(1)} tok/s`);
  if (usage !== undefined) {
    const cacheHitRate = requestCacheHitRate(usage);
    parts.push(`in ${formatTokens(requestInputTotal(usage))}${cacheHitRate === undefined ? '' : ` (cache ${cacheHitRate}%)`}`);
    parts.push(`out ${formatTokens(usage.output)}`);
  }
  if (finishReason !== undefined) parts.push(finishReason);
  return parts.join(' · ');
});

const modelTitle = computed(() => props.debug.model || t('inspector.debug.requestTitle'));
const rowMeta = computed(() => [props.debug.provider, summary.value].filter(Boolean).join(' · '));

const detail = computed(() => {
  const { usage, timing, provider, protocol, model, request_id: requestId, thinking_effort: thinkingEffort } = props.debug;
  const fields = { provider, protocol, model, request_id: requestId, thinking_effort: thinkingEffort };
  return [
    ...Object.entries(fields).flatMap(([name, value]) => (value === undefined ? [] : [`${name} ${value}`])),
    ...Object.entries(timing ?? {}).map(([name, ms]) => `${name} ${ms}`),
    ...Object.entries(usage ?? {}).map(([name, tokens]) => `${name} ${tokens}`),
  ].join('\n');
});
const panelText = computed(() => [summary.value, detail.value].filter(Boolean).join('\n\n'));
</script>

<template>
  <ToolDisclosure
    class="request-debug"
    status="ok"
    :open="open"
    :expandable="true"
    @toggle="open = !open"
  >
    <template #leading><Icon name="bug" size="sm" /></template>
    <span class="tl-name">{{ modelTitle }}</span>
    <span v-if="rowMeta" class="tl-dim">{{ rowMeta }}</span>
    <template #body>
      <ToolPanel :copy-text="panelText" scroll>
        <pre class="tp-pre">{{ panelText }}</pre>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>
