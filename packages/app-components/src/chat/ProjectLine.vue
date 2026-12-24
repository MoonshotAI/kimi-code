<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { resolveToolRenderer } from './tool-calls/toolRegistry';

const props = defineProps<{ tools: readonly ToolCall[] }>();
const tool = computed(() => props.tools[0]!);
const renderer = computed(() => resolveToolRenderer(tool.value));
const extra = computed(() => (props.tools.length > 1 ? { tools: props.tools } : {}));
</script>

<template>
  <div class="project-line"><component :is="renderer" :tool="tool" v-bind="extra" :data-scroll-anchor-id="tool.id" /></div>
</template>
