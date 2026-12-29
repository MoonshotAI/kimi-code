<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { titled } from '../../projects/titleSpacing';
import { Icon } from '../../../ui';
import { Markdown } from '../../../markdown';
import type { AppProjectThread, AppProjectThreadStatus } from '../../../core/api';
import type { ToolCall } from '../../../core/client/types';
import { modelsStore, projectsStore, sessionsStore } from '../../../client/stores';
import ThreadMark from '../../projects/ThreadMark.vue';
import { clockTime, threadStatusLabel, waitReasonText } from '../../projects/threadPresentation';
import ActivityLine, { type ActivityKind } from '../ActivityLine.vue';
import PeerIcon from '../PeerIcon.vue';
import { useHistoryState } from '../historyState';
import { useProjectChatContext } from '../projectChatContext';
import { THREAD_BRIEF_REF } from '../projectMessageView';
import { projectToolKind, projectToolResult, toolThread } from '../projectTools';
import { threadConfigureSummary } from '../threadConfigureSummary';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';

const props = defineProps<{ tool: ToolCall; tools?: readonly ToolCall[] }>();

const { t, locale } = useI18n();
const context = useProjectChatContext();

const kind = computed(() => projectToolKind(props.tool));
const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const threads = computed(() => (props.tools ?? [props.tool]).map((tool) => {
  const thread = toolThread(tool);
  return {
    key: tool.id,
    id: thread.id,
    title: (thread.id === undefined ? undefined : context.titles.value[thread.id]) ?? thread.title ?? thread.id ?? '',
    gone: thread.id !== undefined && context.threadGone(thread.id),
    running: tool.status === 'running',
  };
}));
const first = computed(() => threads.value[0]!);
const many = computed(() => threads.value.length > 1);
const target = computed(() => (context.linked.value && !many.value && !first.value.gone ? first.value.id : undefined));
const running = computed(() => threads.value.some((thread) => thread.running) || props.tool.status === 'running');
const failed = computed(() => props.tool.status === 'error' && kind.value !== 'threadcompact');

const tooLate = computed(() => {
  const { resolved, already_resolved: alreadyResolved } = projectToolResult(props.tool);
  return kind.value === 'resolvethreadinteraction' && resolved === false && alreadyResolved === true;
});
const line = computed<{ kind: ActivityKind; title: string; icon?: string } | undefined>(() => {
  switch (kind.value) {
    case 'threadcreate':
      if (many.value) return { kind: 'started', icon: 'tower-start-thread', title: running.value ? 'projects.activity.startingMany' : 'projects.activity.startedMany' };
      return { kind: 'started', icon: 'tower-start-thread', title: running.value ? 'projects.activity.starting' : 'projects.activity.started' };
    case 'threadstop':
      return { kind: 'stopped', icon: 'tower-stop-thread', title: running.value ? 'projects.activity.stopping' : 'projects.activity.stopped' };
    case 'threadcompact':
      return compaction.value.failed
        ? { kind: 'failed', title: 'projects.activity.compactFailed' }
        : { kind: 'compacted', icon: 'tower-compact-context', title: compaction.value.running ? 'projects.activity.compacting' : 'projects.activity.compacted' };
    case 'resolvethreadinteraction':
      return { kind: 'answered', title: tooLate.value ? 'projects.activity.answeredTooLate' : answerTitle(str(args.value.decision)) };
    case 'threadmove': {
      const where = moveTarget.value;
      const icon = where === 'worktree' ? 'tower-worktree' : 'folder-closed';
      const name = where === 'worktree' ? 'Worktree' : where === 'main' ? 'Main' : 'Folder';
      return { kind: 'worktree', icon, title: `projects.activity.${running.value ? 'moving' : 'moved'}To${name}` };
    }
    default:
      return undefined;
  }
});
const moveTarget = computed(() => {
  const to = str(args.value.to);
  return to === 'main' || to === 'folder' ? to : 'worktree';
});
const moveFolder = computed(() => str(args.value.path) ?? str(projectToolResult(props.tool).moved_to) ?? '');
const lineIcon = computed(() => {
  if (kind.value !== 'resolvethreadinteraction') return line.value?.icon;
  if (tooLate.value) return 'clock';
  const decision = str(args.value.decision);
  return decision === 'approved' ? 'tower-approve' : decision === 'rejected' ? 'tower-reject' : 'tower-answer-thread';
});
const lineStatus = computed<'running' | 'error' | undefined>(() => {
  if (kind.value === 'threadcompact') return compaction.value.failed ? 'error' : compaction.value.running ? 'running' : undefined;
  return running.value ? 'running' : undefined;
});

const compaction = computed(() => {
  if (props.tool.status === 'error') {
    return { failed: true, running: false, reason: props.tool.resultText ?? props.tool.output?.join('\n') };
  }
  const compactionId = str(projectToolResult(props.tool).compaction_id);
  const found = compactionId === undefined || first.value.id === undefined
    ? undefined
    : context.compactionOf(first.value.id, compactionId);
  return {
    failed: found?.state === 'failed',
    running: props.tool.status === 'running' || found?.state === 'running',
    reason: found?.reason,
  };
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
  if (kind.value === 'threadcompact') return compaction.value.failed ? compaction.value.reason ?? '' : '';
  return answerText.value;
});

const quiet = computed<{ icon: string; text: string; hint?: string }>(() => {
  if (kind.value === 'threadconfigure') {
    const projectId = sessionsStore().sessions.find((session) => session.id === sessionsStore().activeSessionId)?.projectId;
    const roles = (projectId === undefined ? undefined : projectsStore().detailById[projectId]?.roles) ?? [];
    return {
      icon: 'sliders',
      ...threadConfigureSummary({ tool: props.tool, title: first.value.title, models: modelsStore().models, roles, t }),
    };
  }
  if (kind.value === 'listmodels') return { icon: 'model', text: t('projects.activity.listedModels') };
  return { icon: 'tower-check-threads', text: t('projects.activity.listed') };
});

const failure = computed(() => {
  const name = first.value.title || str(args.value.name) || str(args.value.role) || '';
  const reason = (props.tool.resultText ?? props.tool.output?.join('\n') ?? '').trim();
  switch (kind.value) {
    case 'threadcreate':
      return { icon: 'tower-start-thread', text: name ? titled(t, 'projects.activity.startFailed', { name }) : t('projects.activity.startFailedOne'), reason };
    case 'threadstop':
      return { icon: 'tower-stop-thread', text: titled(t, 'projects.activity.stopFailed', { name }), reason };
    case 'threadmove':
      return { icon: moveTarget.value === 'worktree' ? 'tower-worktree' : 'folder-closed', text: titled(t, 'projects.activity.moveFailed', { name }), reason };
    case 'resolvethreadinteraction':
      return { icon: 'tower-answer-thread', text: titled(t, 'projects.activity.answerFailed', { name }), reason };
    case 'rolewrite':
      return { icon: str(args.value.role) === undefined ? 'file-plus' : 'pencil', text: titled(t, 'projects.activity.roleWriteFailed', { name }), reason };
    case 'roledelete':
      return { icon: 'trash', text: titled(t, 'projects.activity.roleDeleteFailed', { name }), reason };
    default:
      return { icon: quiet.value.icon, text: quiet.value.text, reason };
  }
});

type RowState = { status: AppProjectThreadStatus; text: string };
function rowState(thread: AppProjectThread | undefined): RowState | undefined {
  if (thread === undefined) return undefined;
  switch (thread.status) {
    case 'queued':
      return { status: 'queued', text: thread.waitReason?.kind === 'offline' ? t('projects.wait.offlineTitle') : waitReasonText(t, locale.value, thread) };
    case 'idle': {
      const time = clockTime(locale.value, thread.updatedAt);
      return { status: 'idle', text: time ? t('projects.message.finishedAt', { time }) : t('projects.message.finished') };
    }
    default:
      return { status: thread.status, text: threadStatusLabel(t, thread.status) };
  }
}
const rows = computed(() => threads.value.map((thread) => {
  const live = thread.id === undefined ? undefined : context.threadOf(thread.id);
  const role = thread.id === undefined ? undefined : context.roleOf(thread.id)?.name;
  const state = rowState(live);
  return {
    ...thread,
    role,
    state,
    label: [thread.title, role, state?.text].filter(Boolean).join(', '),
    opens: context.linked.value && !thread.gone && thread.id !== undefined,
  };
}));
const one = computed(() => (many.value ? undefined : rows.value[0]));
const LIVE: ReadonlySet<AppProjectThreadStatus> = new Set(['working', 'queued', 'waiting_on_you']);
const live = computed(() => running.value || rows.value.some((row) => row.state !== undefined && LIVE.has(row.state.status)));

// The list is open until every sub-session in it came to rest once. Later turns leave the past chat as it is.
const rested = useHistoryState(`tool:${props.tool.id}:rested`, false);
watch(
  () => many.value && !live.value && rows.value.every((row) => row.state !== undefined || row.gone || row.id === undefined),
  (atRest) => { if (atRest) rested.value = true; },
  { immediate: true },
);
const choice = useHistoryState<boolean | null>(`tool:${props.tool.id}:open`, null);
const open = computed(() => choice.value ?? (many.value && live.value && !rested.value));
function toggle(): void {
  choice.value = !open.value;
}

function openThread(id: string): void {
  if (context.threadGone(id)) return;
  context.openPeer(id, kind.value === 'threadcreate' ? THREAD_BRIEF_REF : undefined);
}
</script>

<template>
  <ToolDisclosure v-if="failed" status="error" :open="open" :expandable="failure.reason !== ''" @toggle="toggle">
    <template #leading><Icon :name="failure.icon" size="sm" /></template>
    <span class="tl-dim" :data-hint="kind === 'threadconfigure' ? quiet.hint : undefined">{{ failure.text }}</span>
    <template #body><p class="ptt-reason">{{ failure.reason }}</p></template>
  </ToolDisclosure>
  <ActivityLine
    v-else-if="line && many"
    :kind="line.kind"
    :title="line.title"
    :name="t('projects.message.threads', { n: threads.length }, threads.length)"
    :icon="lineIcon"
    :status="lineStatus"
    :open="open"
    @toggle="toggle"
  >
    <ul class="ptt-starts">
      <li v-for="row in rows" :key="row.key">
        <component
          :is="row.opens ? 'button' : 'div'"
          class="ptt-start"
          :class="{ 'is-gone': row.gone }"
          :type="row.opens ? 'button' : undefined"
          :aria-label="row.label"
          :data-hint="row.title"
          @click="row.opens && row.id !== undefined && openThread(row.id)"
        >
          <PeerIcon :agent="row.id" tile aria-hidden="true" />
          <span class="ptt-start-name">{{ row.title }}</span>
          <span v-if="row.role" class="ptt-start-role">{{ row.role }}</span>
          <span v-if="row.state" class="ptt-start-state" :class="`is-${row.state.status}`">
            <ThreadMark :status="row.state.status" />
            <span>{{ row.state.text }}</span>
          </span>
          <span v-else-if="row.running" class="ptt-start-state is-queued">
            <ThreadMark status="queued" />
            <span>{{ t('projects.status.queued') }}</span>
          </span>
        </component>
      </li>
    </ul>
  </ActivityLine>
  <ActivityLine
    v-else-if="line && kind === 'threadcreate'"
    :kind="line.kind"
    :title="line.title"
    :name="first.title"
    :note="one?.role"
    :target="target"
    :open="open"
    @toggle="toggle"
    @open="openThread"
  >
    <template #icon><PeerIcon class="ptt-tile" :agent="first.id" tile /></template>
    <template v-if="body" #default><Markdown :text="body" /></template>
    <template #end>
      <span v-if="one?.state" class="ptt-start-state" :class="`is-${one.state.status}`">
        <ThreadMark :status="one.state.status" />
        <span>{{ one.state.text }}</span>
      </span>
      <span v-else-if="running" class="ptt-start-state is-queued">
        <ThreadMark status="queued" />
        <span>{{ t('projects.status.queued') }}</span>
      </span>
    </template>
  </ActivityLine>
  <ActivityLine v-else-if="line && body" :kind="line.kind" :title="line.title" :name="first.title" :target="target" :icon="lineIcon" :status="lineStatus" :open="open" @toggle="toggle" @open="openThread">
    <Markdown :text="body" />
  </ActivityLine>
  <ActivityLine v-else-if="line" :kind="line.kind" :title="line.title" :name="first.title" :branch="kind === 'threadmove' ? moveFolder : undefined" :target="target" :icon="lineIcon" :status="lineStatus" @open="openThread" />
  <ToolDisclosure v-else :status="tool.status" :open="false" :expandable="false">
    <template #leading><Icon :name="quiet.icon" size="sm" /></template>
    <span v-if="kind === 'threadconfigure'" class="tl-dim" :data-hint="quiet.hint">{{ quiet.text }}</span>
    <span v-else class="tl-name">{{ quiet.text }}</span>
  </ToolDisclosure>
</template>

<style scoped>
.ptt-reason { margin: 0; color: var(--color-text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
/* The started threads stand in one thinly outlined group, like the message cards. */
.ptt-starts {
  container-type: inline-size;
  margin: 2px 0 2px;
  padding: 4px;
  list-style: none;
  border: max(var(--p-hairline), 1px) solid var(--color-line-strong);
  border-radius: var(--radius-lg);
}
.act .ptt-start {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 32px;
  padding: 4px 8px 4px 6px;
  margin: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: var(--color-text);
  font: inherit;
  line-height: 20px;
  text-align: left;
}
button.ptt-start:hover { background: var(--color-hover); }
.ptt-start-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ptt-start.is-gone .ptt-start-name { color: var(--color-text-muted); }
.ptt-start-role { flex: 0 10 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-muted); }
.ptt-start-state { flex: none; display: inline-flex; align-items: center; gap: 6px; margin-left: auto; padding-left: var(--space-2); color: var(--color-text-muted); font-size: var(--text-sm); white-space: nowrap; }
.ptt-start-state:is(.is-failed, .is-interrupted) { color: var(--color-text); }
/* One started thread: its role tile fills the line's icon column. */
.act .ptt-tile.is-tile { --peer-tile: 20px; }
@container (max-width: 340px) {
  .ptt-start-role { display: none; }
}
</style>
