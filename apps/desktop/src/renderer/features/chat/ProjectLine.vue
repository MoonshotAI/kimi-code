<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '../../core/client/types';
import ProjectTool from './tool-calls/ProjectTool.vue';

const props = defineProps<{ tools: readonly ToolCall[]; question?: 'alone' | 'after-recap' }>();
const tool = computed(() => props.tools[0]!);
const extra = computed(() => {
  if (props.question !== undefined) return { question: props.question };
  return props.tools.length > 1 ? { tools: props.tools } : {};
});
</script>

<template>
  <div class="project-line"><ProjectTool :tool="tool" v-bind="extra" :data-scroll-anchor-id="tool.id" /></div>
</template>
