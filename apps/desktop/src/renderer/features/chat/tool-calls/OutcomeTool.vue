<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { titled } from '../../projects/titleSpacing';
import { Icon } from '../../../ui';
import type { ToolCall } from '../../../core/client/types';
import { panelApiKey } from '../../../client/panel';
import ActivityLine from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { projectToolKind, projectToolResult } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';

interface ResultLine {
  readonly key: string;
  readonly title: string;
  readonly name: string;
  /** Where the file is, when it can be opened. */
  readonly path?: string;
  readonly icon: string;
}

const props = defineProps<{ tool: ToolCall }>();

const panelApi = inject(panelApiKey, undefined);
const { t } = useI18n();

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

function linesOf(value: unknown, title: string, icon: string): ResultLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown, index): ResultLine[] => {
    const record = (typeof entry === 'string' ? { path: entry } : entry) as Record<string, unknown> | null;
    const path = str(record?.path) ?? str(record?.name);
    if (path === undefined) return [];
    return [{ key: `${title}:${String(index)}`, title, name: str(record?.name) ?? baseName(path), ...(typeof entry === 'string' || record?.kind === 'folder' ? {} : { path: str(record?.path) }), icon }];
  });
}

/** Chats of an earlier version have calls of PinFiles, which pinned a file where it was. */
const words = projectToolKind(props.tool) === 'pinfiles'
  ? { put: 'pin', done: ['pinned', 'unpinned'], take: 'unpin', lines: ['pinned', 'unpinned'], failed: ['pinFailed', 'unpinFailed', 'pinsFailed'] } as const
  : { put: 'add', done: ['added', 'removed'], take: 'remove', lines: ['addedResult', 'removedResult'], failed: ['addResultFailed', 'removeResultFailed', 'resultsFailed'] } as const;

/** From the answer once the call is done; from the arguments while it runs. */
const lines = computed<ResultLine[]>(() => {
  const result = projectToolResult(props.tool);
  const done = result.ok === true;
  const args = parseArgRecord(props.tool.arg) ?? {};
  return [
    ...linesOf(done ? result[words.done[0]] : args[words.put], `projects.activity.${words.lines[0]}`, 'tower-pin-file'),
    ...linesOf(done ? result[words.done[1]] : args[words.take], `projects.activity.${words.lines[1]}`, 'tower-unpin-file'),
  ];
});

/** The tool's answer for a person: file names instead of full paths, no notes meant for the model. */
function readableReason(raw: string): string {
  return raw
    .replace(/<system>[\s\S]*?<\/system>/g, '')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/,;:'"()<>]+){2,}[\\/]?/g, (path) => baseName(path))
    .trim();
}

/** A refused or failed call names what it tried; its reason shows when opened. */
const failure = computed(() => {
  if (props.tool.status !== 'error') return undefined;
  const args = parseArgRecord(props.tool.arg) ?? {};
  const names = (value: unknown): string => linesOf(value, '', '').map((line) => line.name).join(', ');
  const put = names(args[words.put]);
  const taken = names(args[words.take]);
  const text = put !== '' && taken === ''
    ? titled(t, `projects.activity.${words.failed[0]}`, { name: put })
    : taken !== '' && put === ''
      ? titled(t, `projects.activity.${words.failed[1]}`, { name: taken })
      : t(`projects.activity.${words.failed[2]}`);
  return { text, icon: put === '' && taken !== '' ? 'tower-unpin-file' : 'tower-pin-file', reason: readableReason(props.tool.resultText ?? props.tool.output?.join('\n') ?? '') };
});
const failureOpen = useHistoryState(`tool:${props.tool.id}:open`, false);

function open(line: ResultLine): void {
  if (line.path !== undefined) panelApi?.openFile?.({ path: line.path });
}
</script>

<template>
  <ToolDisclosure v-if="failure" status="error" :open="failureOpen" :expandable="failure.reason !== ''" @toggle="failureOpen = !failureOpen">
    <template #leading><Icon :name="failure.icon" size="sm" /></template>
    <span class="tl-dim">{{ failure.text }}</span>
    <template #body><p class="pft-reason">{{ failure.reason }}</p></template>
  </ToolDisclosure>
  <template v-else>
    <ActivityLine
      v-for="line in lines"
      :key="line.key"
      kind="file"
      :icon="line.icon"
      :title="line.title"
      :name="line.name"
      :target="panelApi && line.path !== undefined ? line.name : undefined"
      @open="open(line)"
    />
  </template>
</template>

<style scoped>
/* Lines of one call keep the 24px rhythm of the lines around them. */
.act + .act { margin-top: 4px; }
.pft-reason { margin: 0; color: var(--color-text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
