<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChatTurn } from '../../core/client/types';
import { Markdown } from '../../markdown';
import ActivityLine from './ActivityLine.vue';
import ProjectMessage from './ProjectMessage.vue';
import { useHistoryState } from './historyState';
import { useProjectChatContext, useWriterFileLinks } from './projectChatContext';
import {
  isCoordinatorAgent,
  projectMessageReportOf,
  projectMessageText,
  stopDetailsOf,
  threadBriefText,
  type ProjectMessagePeer,
  type ProjectMessageView,
} from './projectMessageView';

const props = defineProps<{
  turn: ChatTurn;
  group?: readonly ChatTurn[];
  brief?: boolean;
  refs?: Readonly<Record<string, string>>;
}>();

const { t } = useI18n();
const context = useProjectChatContext();

const messageId = (turn: ChatTurn): string => turn.projectMessage?.messageId ?? turn.id;
const message = computed(() => props.turn.projectMessage);
const fromAgentId = computed(() => message.value?.fromAgentId ?? '');
const recapLinks = useWriterFileLinks(() => fromAgentId.value);
const report = computed(() => projectMessageReportOf(props.turn));
const text = computed(() => projectMessageText(props.turn));
const isForwarded = computed(() => message.value?.forwarded === true);
const isGroup = computed(() => (props.group?.length ?? 0) > 1);

function titleFrom(turn: ChatTurn): string {
  const id = turn.projectMessage?.fromAgentId ?? '';
  return context.titles.value[id] ?? turn.projectMessage?.fromLabel ?? id;
}

const peer = computed<ProjectMessagePeer>(() => {
  if (isGroup.value) return { kind: 'threads', count: props.group!.length, threadIds: [] };
  return isCoordinatorAgent(fromAgentId.value)
    ? { kind: 'coordinator' }
    : { kind: 'thread', threadId: fromAgentId.value, title: titleFrom(props.turn) };
});

const view = computed<ProjectMessageView>(() => ({
  id: messageId(props.turn),
  direction: 'from',
  peer: peer.value,
  body: report.value?.body ?? (props.brief ? threadBriefText(text.value.body) : text.value.body),
  ...(report.value !== undefined ? { report: report.value.report } : {}),
  ...(isForwarded.value ? { forwarded: true } : {}),
  queued: message.value?.pending === true || context.queuedFor(messageId(props.turn)).length > 0,
  createdAt: props.turn.createdAt,
}));
const noteView = computed<ProjectMessageView | undefined>(() =>
  isForwarded.value && text.value.note !== undefined
    ? {
        id: `${messageId(props.turn)}:note`,
        direction: 'from',
        peer: { kind: 'coordinator' },
        body: text.value.note,
        withYourMessage: true,
        createdAt: props.turn.createdAt,
      }
    : undefined);
const reports = computed(() => (isGroup.value
  ? props.group!.map((turn) => ({
      id: messageId(turn),
      threadId: turn.projectMessage?.fromAgentId ?? '',
      title: titleFrom(turn),
      body: projectMessageReportOf(turn)?.body ?? turn.text,
      pins: projectMessageReportOf(turn)?.report.pins,
    }))
  : undefined));

const outcome = computed(() => report.value?.report);
const stopped = computed(() => outcome.value?.outcome === 'stopped');
const isActivity = computed(() => stopped.value || outcome.value?.outcome === 'failed' || outcome.value?.outcome === 'interrupted');
const activityTitle = computed(() =>
  stopped.value ? 'projects.activity.stopped' : outcome.value?.outcome === 'failed' ? 'projects.activity.failed' : 'projects.activity.interrupted');
const stop = computed(() => stopDetailsOf(view.value.body, outcome.value?.reason));
const stoppedText = computed(() => {
  const { stepIndex, stepCount } = outcome.value ?? {};
  const at = stepIndex !== undefined && stepCount !== undefined;
  return t(`projects.activity.stoppedBody.${stop.value.byUser ? 'user' : 'other'}${at ? 'At' : ''}`, { current: stepIndex ?? 0, total: stepCount ?? 0 });
});

const open = useHistoryState(`message:${props.turn.id}:open`, props.brief === true);
const noteOpen = useHistoryState(`message:${props.turn.id}:note`, true);
const openReports = useHistoryState<string[]>(`message:${props.turn.id}:reports`, []);
const highlighted = computed(() => {
  const id = context.highlightId.value;
  return id !== undefined && [props.turn, ...(props.group ?? [])].some((turn) => messageId(turn) === id) ? id : undefined;
});

watch(highlighted, (id) => {
  if (id === undefined || view.value.report !== undefined && !isGroup.value) return;
  open.value = true;
  if (isGroup.value && !openReports.value.includes(id)) openReports.value = [...openReports.value, id];
}, { immediate: true });

function toggleReport(id: string): void {
  openReports.value = openReports.value.includes(id) ? openReports.value.filter((item) => item !== id) : [...openReports.value, id];
}

function openPeer(threadId: string, id?: string): void {
  context.openPeer(threadId, id === undefined ? undefined : props.refs?.[id] ?? id);
}
</script>

<template>
  <div class="project-message-turn turn-anchor" :data-turn-id="turn.id">
    <ActivityLine
      v-if="isActivity && !isGroup"
      :kind="stopped ? 'stopped' : outcome?.outcome === 'failed' ? 'failed' : 'interrupted'"
      :icon="stopped ? 'tower-stop-thread' : outcome?.outcome === 'failed' ? undefined : 'tower-interrupted'"
      :title="activityTitle"
      :name="titleFrom(turn)"
      :target="context.linked.value ? fromAgentId : undefined"
      :open="open"
      :highlight="highlighted !== undefined"
      :data-message-id="view.id"
      :data-block-key="`message:${view.id}`"
      @toggle="open = !open"
      @open="openPeer($event, view.id)"
    >
      <template v-if="stopped">
        <p>{{ stoppedText }} <i18n-t v-if="outcome?.branch" keypath="projects.activity.stoppedBody.branch" scope="global"><template #branch><code>{{ outcome.branch }}</code></template></i18n-t></p>
        <p v-if="outcome?.reason">{{ outcome.reason }}</p>
        <p v-if="stop.violation">{{ t('projects.activity.stoppedBody.changedFiles', { files: stop.violation }) }}</p>
        <Markdown v-if="stop.recap" :text="stop.recap" :open-file="recapLinks.openFile.value" :resolve-file-path="recapLinks.resolveFilePath.value" :resolve-image="recapLinks.resolveImage.value" />
      </template>
      <p v-else>{{ outcome?.reason || view.body || t('projects.activity.failedBody') }}</p>
    </ActivityLine>
    <template v-else>
      <ProjectMessage
        :message="view"
        :open="open"
        :side="context.side.value"
        :reports="reports"
        :open-report-ids="openReports"
        :thread-titles="context.titles.value"
        :highlight="highlighted !== undefined && !isGroup"
        :highlight-id="highlighted"
        :linked="context.linked.value"
        @toggle="open = !open"
        @toggle-report="toggleReport"
        @open-peer="openPeer"
        @send-now="context.sendNow"
      >
        <template v-if="$slots.attachments" #attachments><slot name="attachments" /></template>
      </ProjectMessage>
      <ProjectMessage
        v-if="noteView"
        class="project-message-note"
        :message="noteView"
        :open="noteOpen"
        :side="context.side.value"
        :linked="context.linked.value"
        @toggle="noteOpen = !noteOpen"
        @open-peer="(threadId) => openPeer(threadId, view.id)"
      />
    </template>
  </div>
</template>

<style scoped>
.project-message-turn p { margin: 0; }
.project-message-turn p + p { margin-top: 6px; }
.project-message-note { margin-top: 12px; }
</style>
