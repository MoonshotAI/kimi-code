<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import ProjectTool from './tool-calls/ProjectTool.vue';

const props = defineProps<{ tools: readonly ToolCall[] }>();
const tool = computed(() => props.tools[0]!);
const extra = computed(() => (props.tools.length > 1 ? { tools: props.tools } : {}));
</script>

<template>
  <div class="project-line"><ProjectTool :tool="tool" v-bind="extra" :data-scroll-anchor-id="tool.id" /></div>
</template>
