<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { Markdown } from '@moonshot-ai/app-markdown';
import { parseArgRecord, str } from './toolArgs';

const props = defineProps<{ tool: ToolCall }>();

const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const text = computed(() => [str(args.value.recap), str(args.value.ask)].filter(Boolean).join('\n\n'));
</script>

<template>
  <div class="wrap-up"><Markdown :text="text" /></div>
</template>

<style scoped>
.wrap-up { color: var(--color-text); font-size: var(--text-base); line-height: var(--leading-prose); }
.wrap-up :deep(p) { margin: 0; }
.wrap-up :deep(p + p) { margin-top: 8px; }
</style>
