<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { titled } from '../../projects/titleSpacing';
import { Icon } from '../../../ui';
import type { ToolCall } from '../../../core/client/types';
import { panelApiKey } from '../../../client/panel';
import ActivityLine from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { projectToolResult } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';

interface PinLine {
  readonly key: string;
  readonly title: string;
  readonly name: string;
  readonly path: string;
  readonly folder: boolean;
  readonly icon: string;
}

const props = defineProps<{ tool: ToolCall }>();

const panelApi = inject(panelApiKey, undefined);
const { t } = useI18n();

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

function linesOf(value: unknown, title: string, icon: string): PinLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown, index): PinLine[] => {
    const record = (typeof entry === 'string' ? { path: entry } : entry) as Record<string, unknown> | null;
    const path = str(record?.path);
    if (path === undefined) return [];
    return [{ key: `${title}:${String(index)}`, title, name: str(record?.name) ?? baseName(path), path, folder: record?.kind === 'folder', icon }];
  });
}

/** From the answer once the call is done; from the arguments while it runs. */
const lines = computed<PinLine[]>(() => {
  const result = projectToolResult(props.tool);
  const done = result.ok === true;
  const args = parseArgRecord(props.tool.arg) ?? {};
  return [
    ...linesOf(done ? result.pinned : args.pin, 'projects.activity.pinned', 'tower-pin-file'),
    ...linesOf(done ? result.unpinned : args.unpin, 'projects.activity.unpinned', 'tower-unpin-file'),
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
  const pin = names(args.pin);
  const unpin = names(args.unpin);
  const text = pin !== '' && unpin === ''
    ? titled(t, 'projects.activity.pinFailed', { name: pin })
    : unpin !== '' && pin === ''
      ? titled(t, 'projects.activity.unpinFailed', { name: unpin })
      : t('projects.activity.pinsFailed');
  return { text, icon: pin === '' && unpin !== '' ? 'tower-unpin-file' : 'tower-pin-file', reason: readableReason(props.tool.resultText ?? props.tool.output?.join('\n') ?? '') };
});
const failureOpen = useHistoryState(`tool:${props.tool.id}:open`, false);

function open(line: PinLine): void {
  if (!line.folder) panelApi?.openFile?.({ path: line.path });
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
      :target="panelApi && !line.folder ? line.name : undefined"
      @open="open(line)"
    />
  </template>
</template>

<style scoped>
/* Lines of one call keep the 24px rhythm of the lines around them. */
.act + .act { margin-top: 4px; }
.pft-reason { margin: 0; color: var(--color-text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
