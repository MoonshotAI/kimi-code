<script setup lang="ts">
import { computed, inject } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import ActivityLine from '../ActivityLine.vue';
import { projectToolResult } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';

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

function open(line: PinLine): void {
  if (!line.folder) panelApi?.openFile?.({ path: line.path });
}
</script>

<template>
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
