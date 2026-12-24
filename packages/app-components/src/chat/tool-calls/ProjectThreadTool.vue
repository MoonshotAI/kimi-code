<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import ActivityLine, { type ActivityKind } from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { useProjectChatContext } from '../projectChatContext';
import { THREAD_BRIEF_REF } from '../projectMessageView';
import { projectToolKind, projectToolResult, toolThread } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';

const props = defineProps<{ tool: ToolCall; tools?: readonly ToolCall[] }>();

const SHOWN_AT_ONCE = 5;

const { t } = useI18n();
const context = useProjectChatContext();

const kind = computed(() => projectToolKind(props.tool));
const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const threads = computed(() => (props.tools ?? [props.tool]).map((tool) => {
  const thread = toolThread(tool);
  return {
    key: tool.id,
    id: thread.id,
    title: (thread.id === undefined ? undefined : context.titles.value[thread.id]) ?? thread.title ?? thread.id ?? '',
  };
}));
const first = computed(() => threads.value[0]!);
const many = computed(() => threads.value.length > 1);
const target = computed(() => (context.linked.value && !many.value ? first.value.id : undefined));

const tooLate = computed(() => {
  const { resolved, already_resolved: alreadyResolved } = projectToolResult(props.tool);
  return kind.value === 'resolvethreadinteraction' && resolved === false && alreadyResolved === true;
});
const line = computed<{ kind: ActivityKind; title: string } | undefined>(() => {
  switch (kind.value) {
    case 'threadcreate':
      if (many.value) return { kind: 'started', title: 'projects.activity.startedMany' };
      return { kind: 'started', title: props.tool.status === 'running' ? 'projects.activity.starting' : 'projects.activity.started' };
    case 'threadstop':
      return { kind: 'stopped', title: 'projects.activity.stopped' };
    case 'resolvethreadinteraction':
      return { kind: 'answered', title: tooLate.value ? 'projects.activity.answeredTooLate' : answerTitle(str(args.value.decision)) };
    default:
      return undefined;
  }
});

function answerTitle(decision: string | undefined): string {
  if (decision === 'approved') return 'projects.activity.approvedByCoordinator';
  if (decision === 'rejected') return 'projects.activity.rejectedByCoordinator';
  return 'projects.activity.answeredByCoordinator';
}

const answerText = computed(() => {
  const { answers, answer, feedback } = args.value;
  if (answers !== null && typeof answers === 'object') {
    return Object.entries(answers as Record<string, unknown>)
      .map(([question, value]) => (value === true ? question : String(value)))
      .join('\n');
  }
  return str(answer) ?? str(feedback) ?? '';
});
const body = computed(() => {
  if (kind.value === 'threadcreate') return many.value ? '' : str(args.value.brief) ?? '';
  if (kind.value === 'threadstop') {
    const reason = str(args.value.reason);
    return `${t('projects.activity.stoppedBody.coordinator')}${reason ? `\n\n${reason}` : ''}`;
  }
  return answerText.value;
});

const quiet = computed(() => {
  if (kind.value === 'threadconfigure') return { icon: 'sliders', text: t('projects.activity.configured', { name: first.value.title }) };
  if (kind.value === 'listmodels') return { icon: 'model', text: t('projects.activity.listedModels') };
  return { icon: 'list', text: t('projects.activity.listed') };
});

const open = useHistoryState(`tool:${props.tool.id}:open`, many.value && threads.value.length <= SHOWN_AT_ONCE);

function openThread(id: string): void {
  context.openPeer(id, kind.value === 'threadcreate' ? THREAD_BRIEF_REF : undefined);
}
</script>

<template>
  <ActivityLine
    v-if="line && many"
    :kind="line.kind"
    :title="line.title"
    :name="t('projects.message.threads', { n: threads.length }, threads.length)"
    :items="threads.map((thread) => ({ id: thread.id ?? thread.key, title: thread.title }))"
    :open="open"
    @toggle="open = !open"
    @open="openThread"
  />
  <ActivityLine v-else-if="line && body" :kind="line.kind" :title="line.title" :name="first.title" :target="target" :open="open" @toggle="open = !open" @open="openThread">
    <Markdown :text="body" />
  </ActivityLine>
  <ActivityLine v-else-if="line" :kind="line.kind" :title="line.title" :name="first.title" :target="target" @open="openThread" />
  <ToolDisclosure v-else :status="tool.status" :open="false" :expandable="false">
    <template #leading><Icon :name="quiet.icon" size="sm" /></template>
    <span class="tl-name">{{ quiet.text }}</span>
  </ToolDisclosure>
</template>
