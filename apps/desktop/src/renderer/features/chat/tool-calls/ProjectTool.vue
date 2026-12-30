<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '../../../core/client/types';
import { normalizeToolName } from '../../../core/lib';
import ForwardMessageTool from './ForwardMessageTool.vue';
import MergeThreadsTool from './MergeThreadsTool.vue';
import OutcomeTool from './OutcomeTool.vue';
import ProjectFileTool from './ProjectFileTool.vue';
import ProjectThreadTool from './ProjectThreadTool.vue';
import RoleWriteTool from './RoleWriteTool.vue';
import SendMessageTool from './SendMessageTool.vue';
import TurnProgressTool from './TurnProgressTool.vue';
import WrapUpTool from './WrapUpTool.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ tool: ToolCall }>();

const FAILS_AS_LINE: ReadonlySet<string> = new Set(['threadcreate', 'threadstop', 'threadmove', 'resolvethreadinteraction', 'rolewrite', 'roledelete']);

const renderer = computed(() => {
  const name = normalizeToolName(props.tool.name);
  if (props.tool.status === 'error' && FAILS_AS_LINE.has(name)) return ProjectThreadTool;
  switch (name) {
    case 'forwardmessage': return ForwardMessageTool;
    case 'sendmessage': return SendMessageTool;
    case 'turnprogress': return TurnProgressTool;
    case 'wrapup': return WrapUpTool;
    case 'addtooutcome':
    case 'pinfiles': return OutcomeTool;
    case 'mergethreads': return MergeThreadsTool;
    case 'write': return ProjectFileTool;
    case 'rolewrite':
    case 'roledelete': return RoleWriteTool;
    default: return ProjectThreadTool;
  }
});
</script>

<template>
  <component :is="renderer" :tool="tool" v-bind="$attrs" />
</template>
