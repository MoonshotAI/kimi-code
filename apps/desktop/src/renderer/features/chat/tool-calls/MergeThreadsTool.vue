<script lang="ts">
/** Projects whose target branch a merge line has asked for, so lines rendered together ask once. */
const askedForBranch = new Set<string>();
</script>

<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ToolCall } from '../../../core/client/types';
import { projectWorktreeActions } from '../../../client/composables/projectWorktreeActions';
import { projectWorktreesStore, sessionsStore } from '../../../client/stores';
import ActivityLine from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { mergeLines, type MergeEntry, type MergeLineKind } from '../mergeLines';
import { useProjectChatContext } from '../projectChatContext';

const props = defineProps<{ tool: ToolCall }>();

const { t } = useI18n();
const context = useProjectChatContext();

const TITLES: Record<MergeLineKind, readonly [one: string, many: string]> = {
  merging: ['merging', 'merging'],
  merged: ['merged', 'merged'],
  solving: ['mergeSolving', 'mergeSolvingMany'],
  notYet: ['mergeNotYet', 'mergeNotYetMany'],
  cancelling: ['mergeCancelling', 'mergeCancelling'],
  cancelled: ['mergeCancelled', 'mergeCancelled'],
  notWaiting: ['mergeNotWaiting', 'mergeNotWaitingMany'],
};

const report = computed(() => mergeLines(props.tool));

const projectId = computed(() => sessionsStore().sessions.find((session) => session.id === sessionsStore().activeSessionId)?.projectId ?? '');

/** A line without its own branch falls back to the project's target branch. */
watch(
  () => [projectId.value, report.value.lines.some((line) => line.branch === undefined)] as const,
  ([id, needed]) => {
    if (id === '' || !needed || projectWorktreesStore().mergePreviewById[id] !== undefined || askedForBranch.has(id)) return;
    askedForBranch.add(id);
    void projectWorktreeActions().loadMergePreview(id).catch(() => undefined).finally(() => askedForBranch.delete(id));
  },
  { immediate: true },
);

function branchOf(id: string): string | undefined {
  const project = projectId.value;
  const worktrees = projectWorktreesStore();
  const listed = worktrees.inventoryById[project]?.items.find((item) => (item.threadId ?? item.lastThreadId) === id)?.targetBranch;
  const workspace = context.threadOf(id)?.workspace;
  const base = workspace?.kind === 'worktree' ? workspace.baseRef : undefined;
  return listed || worktrees.mergePreviewById[project]?.targetBranch || (base !== undefined && !/^[0-9a-f]{7,40}$|^HEAD$/.test(base) ? base : undefined);
}

function reasonText({ reason, files }: MergeEntry): string | undefined {
  return reason === undefined ? undefined : t(`projects.activity.mergeReason.${reason}`, { n: files ?? 0 }, files ?? 0);
}

const lines = computed(() => {
  const known = report.value.lines.find((line) => line.branch !== undefined)?.branch
    ?? report.value.lines.flatMap((line) => line.entries).map((entry) => branchOf(entry.id)).find((branch) => branch !== undefined);
  return report.value.lines.filter((line) => line.entries.length > 0).map((line, index) => {
    const entries = line.entries.map((entry) => ({
      id: entry.id,
      title: context.titles.value[entry.id] ?? entry.title ?? t('projects.activity.mergeSomeone'),
      opens: context.linked.value && entry.id !== '' && context.threadOf(entry.id) !== undefined,
      reason: reasonText(entry),
    }));
    const [first] = entries;
    const many = entries.length > 1;
    return {
      key: `${String(index)}:${line.kind}`,
      title: `projects.activity.${TITLES[line.kind][many ? 1 : 0]}`,
      name: many ? t('projects.message.threads', { n: entries.length }, entries.length) : first!.title,
      branch: line.branch ?? branchOf(first!.id) ?? known ?? t('projects.activity.mergeYourBranch'),
      target: !many && first!.opens ? first!.id : undefined,
      note: line.kind === 'merging' && report.value.commitsFirst ? t('projects.activity.mergeWith') : many ? undefined : first!.reason,
      entries: many ? entries : [],
    };
  });
});

const opened = useHistoryState<Record<string, boolean>>(`tool:${props.tool.id}:open`, {});
function toggle(key: string): void {
  opened.value = { ...opened.value, [key]: opened.value[key] !== true };
}

function openThread(id: string): void {
  if (!context.threadGone(id)) context.openPeer(id);
}
</script>

<template>
  <ActivityLine
    v-if="report.committedFiles.length > 0"
    kind="merge"
    title="projects.activity.mergeCommitted"
    :name="t('projects.activity.mergeFiles', { n: report.committedFiles.length }, report.committedFiles.length)"
    :open="opened.files"
    @toggle="toggle('files')"
  >
    <ul class="mtt-list"><li v-for="file in report.committedFiles" :key="file">{{ file }}</li></ul>
  </ActivityLine>
  <template v-for="line in lines" :key="line.key">
    <ActivityLine
      v-if="line.entries.length > 0"
      kind="merge"
      :title="line.title"
      :name="line.name"
      :branch="line.branch"
      :note="line.note"
      :status="tool.status === 'running' ? 'running' : undefined"
      :open="opened[line.key]"
      @toggle="toggle(line.key)"
    >
      <ul class="mtt-list">
        <li v-for="entry in line.entries" :key="entry.id">
          <button v-if="entry.opens" type="button" class="act-name" @click="openThread(entry.id)">{{ entry.title }}</button>
          <span v-else class="act-name">{{ entry.title }}</span>
          <span v-if="entry.reason" class="mtt-reason"> · {{ entry.reason }}</span>
        </li>
      </ul>
    </ActivityLine>
    <ActivityLine
      v-else
      kind="merge"
      :title="line.title"
      :name="line.name"
      :branch="line.branch"
      :target="line.target"
      :note="line.note"
      :status="tool.status === 'running' ? 'running' : undefined"
      @open="openThread"
    />
  </template>
</template>

<style scoped>
.act + .act { margin-top: 4px; }
.mtt-list { margin: 0; padding: 0; list-style: none; line-height: 26px; }
.mtt-list button { padding: 0; border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
.mtt-list button:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.mtt-reason { color: var(--color-text-muted); }
</style>
