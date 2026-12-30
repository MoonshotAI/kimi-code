<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectThreadStatus } from '../../core/api';
import type { ChatTurn } from '../../core/client/types';
import { Markdown } from '../../markdown';
import ProjectMessage from './ProjectMessage.vue';
import { useProjectChatContext, useWriterFileLinks } from './projectChatContext';
import {
  groupFoldId,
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
  /** Messages whose sub-session waits on the user. */
  waiting?: ReadonlySet<ChatTurn>;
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

function stateOf(turn: ChatTurn): AppProjectThreadStatus | undefined {
  const outcome = projectMessageReportOf(turn)?.report.outcome;
  if (outcome === 'failed' || outcome === 'stopped' || outcome === 'interrupted') return outcome;
  return props.waiting?.has(turn) ? 'waiting_on_you' : undefined;
}

const outcome = computed(() => report.value?.report);
const stopped = computed(() => outcome.value?.outcome === 'stopped');
const broken = computed(() => outcome.value?.outcome === 'failed' || outcome.value?.outcome === 'interrupted');
const stop = computed(() => stopDetailsOf(report.value?.body ?? '', outcome.value?.reason));
const stoppedText = computed(() => {
  const { stepIndex, stepCount } = outcome.value ?? {};
  const at = stepIndex !== undefined && stepCount !== undefined;
  return t(`projects.activity.stoppedBody.${stop.value.byUser ? 'user' : 'other'}${at ? 'At' : ''}`, { current: stepIndex ?? 0, total: stepCount ?? 0 });
});
const body = computed(() => {
  if (broken.value) return outcome.value?.reason || report.value?.body || t('projects.activity.failedBody');
  return report.value?.body ?? (props.brief ? threadBriefText(text.value.body) : text.value.body);
});

const view = computed<ProjectMessageView>(() => ({
  id: messageId(props.turn),
  direction: 'from',
  peer: peer.value,
  body: body.value,
  ...(stopped.value ? { preview: [stoppedText.value, outcome.value?.reason, stop.value.recap].filter(Boolean).join(' ') } : {}),
  ...(report.value !== undefined ? { report: report.value.report } : {}),
  ...(isForwarded.value ? { forwarded: true } : {}),
  queued: message.value?.pending === true || context.queuedFor(messageId(props.turn)).length > 0,
  state: isGroup.value ? props.group!.map(stateOf).find((state) => state !== undefined) : stateOf(props.turn),
  createdAt: (props.group?.at(-1) ?? props.turn).createdAt,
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
  ? props.group!.map((turn): ProjectMessageView => {
      const found = projectMessageReportOf(turn);
      return {
        id: messageId(turn),
        direction: 'from',
        peer: { kind: 'thread', threadId: turn.projectMessage?.fromAgentId ?? '', title: titleFrom(turn) },
        body: found?.body ?? turn.text,
        report: found?.report,
        state: stateOf(turn),
        createdAt: turn.createdAt,
      };
    })
  : undefined));

// A group is open under the id of each of its messages, so it stays open when earlier or later ones join it.
const open = computed(() => {
  if (reports.value === undefined) return context.unfolded(view.value.id) === true;
  return reports.value.some(({ id }) => context.unfolded(groupFoldId(id)) === true);
});
function setOpen(next: boolean): void {
  if (reports.value === undefined) context.setUnfolded(view.value.id, next);
  else for (const { id } of reports.value) context.setUnfolded(groupFoldId(id), next);
}
function setReportOpen(id: string, next: boolean): void {
  setOpen(true);
  context.setUnfolded(id, next);
}

const highlighted = computed(() => {
  const id = context.highlightId.value;
  return id !== undefined && [props.turn, ...(props.group ?? [])].some((turn) => messageId(turn) === id) ? id : undefined;
});
watch(highlighted, (id) => {
  if (id === undefined) return;
  if (isGroup.value) setReportOpen(id, true);
  else setOpen(true);
}, { immediate: true });

function openPeer(threadId: string, id?: string): void {
  context.openPeer(threadId, id === undefined ? undefined : props.refs?.[id] ?? id);
}
</script>

<template>
  <div class="project-message-turn turn-anchor" :data-turn-id="turn.id">
    <ProjectMessage
      :message="view"
      :open="open"
      :side="context.side.value"
      :reports="reports"
      :thread-titles="context.titles.value"
      :highlight="highlighted !== undefined && !isGroup"
      :highlight-id="highlighted"
      :linked="context.linked.value"
      @toggle="setOpen"
      @toggle-report="setReportOpen"
      @open-peer="openPeer"
      @send-now="context.sendNow"
    >
      <template v-if="$slots.attachments" #attachments><slot name="attachments" /></template>
      <template v-if="stopped" #default>
        <p>{{ stoppedText }} <i18n-t v-if="outcome?.branch" keypath="projects.activity.stoppedBody.branch" scope="global"><template #branch><code>{{ outcome.branch }}</code></template></i18n-t></p>
        <p v-if="outcome?.reason">{{ outcome.reason }}</p>
        <p v-if="stop.violation">{{ t('projects.activity.stoppedBody.changedFiles', { files: stop.violation }) }}</p>
        <Markdown v-if="stop.recap" :text="stop.recap" :open-file="recapLinks.openFile.value" :resolve-file-path="recapLinks.resolveFilePath.value" :resolve-image="recapLinks.resolveImage.value" />
      </template>
      <template v-else-if="broken" #default><p>{{ body }}</p></template>
    </ProjectMessage>
    <ProjectMessage
      v-if="noteView"
      class="project-message-note"
      :message="noteView"
      :open="context.unfolded(noteView.id) === true"
      :side="context.side.value"
      :linked="context.linked.value"
      @toggle="context.setUnfolded(noteView.id, $event)"
      @open-peer="(threadId) => openPeer(threadId, view.id)"
    />
  </div>
</template>

<style scoped>
.project-message-turn p { margin: 0; }
.project-message-turn p + p { margin-top: 6px; }
.project-message-turn code { font-family: var(--font-mono); }
.project-message-note { margin-top: 12px; }
</style>
