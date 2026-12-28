<script setup lang="ts">
import { computed } from 'vue';
import { formatStepMs, formatTokens, requestCacheHitRate, requestInputTotal, requestTps } from '../../core/lib';
import type { ConversationRequestDebug } from '../../core/conversation';

const props = defineProps<{
  debug: ConversationRequestDebug;
}>();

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

const identity = computed(() => {
  const { provider, protocol, model, request_id: requestId, thinking_effort: thinkingEffort } = props.debug;
  const source = [provider, model].filter((part): part is string => part !== undefined).join('/');
  const effort = thinkingEffort === undefined ? undefined : `thinking ${thinkingEffort}`;
  return [source, protocol, requestId, effort].filter((part): part is string => part !== undefined && part !== '').join(' · ');
});

const detail = computed(() => {
  const { usage, timing, provider, protocol, model, request_id: requestId, thinking_effort: thinkingEffort } = props.debug;
  const fields = { provider, protocol, model, request_id: requestId, thinking_effort: thinkingEffort };
  return [
    ...Object.entries(fields).flatMap(([name, value]) => (value === undefined ? [] : [`${name} ${value}`])),
    ...Object.entries(timing ?? {}).map(([name, ms]) => `${name} ${ms}`),
    ...Object.entries(usage ?? {}).map(([name, tokens]) => `${name} ${tokens}`),
  ].join('\n');
});
</script>

<template>
  <div class="request-debug" role="note" :title="detail">
    <div class="request-debug-line">{{ summary }}</div>
    <div v-if="identity !== ''" class="request-debug-line">{{ identity }}</div>
  </div>
</template>

<style scoped>
.request-debug {
  margin-top: 2px;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  user-select: text;
}

.request-debug-line {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
