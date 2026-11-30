<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Icon } from '@moonshot-ai/app-ui';
import { splitHighlightSegments, type HighlightSegment } from './contextProfilerHelpers';

const props = withDefaults(
  defineProps<{
    value: unknown;
    name?: string;
    depth?: number;
    root?: boolean;
    forceOpen?: boolean;
    searchQuery?: string;
  }>(),
  {
    depth: 0,
    root: false,
    forceOpen: false,
    searchQuery: '',
  },
);

const expanded = ref(false);
const kind = computed(() => {
  if (props.value === null) return 'null';
  if (Array.isArray(props.value)) return 'array';
  return typeof props.value;
});
const entries = computed<[string, unknown][]>(() => {
  if (Array.isArray(props.value)) return props.value.map((item, index) => [String(index), item]);
  if (props.value && typeof props.value === 'object') return Object.entries(props.value as Record<string, unknown>);
  return [];
});
const manualOpen = ref(
  props.root ||
    (props.depth < 1 && entries.value.length <= 8) ||
    (props.depth < 2 && entries.value.length <= 4),
);
const isOpen = computed(() => props.forceOpen || manualOpen.value);
const isBranch = computed(() => (kind.value === 'object' || kind.value === 'array') && entries.value.length > 0);
const isLongString = computed(() => typeof props.value === 'string' && (props.value.length > 280 || props.value.includes('\n')));
const stringText = computed(() => {
  if (typeof props.value !== 'string') return '';
  if (expanded.value || !isLongString.value) return props.value;
  const q = props.searchQuery.trim().toLowerCase();
  if (q) {
    const hitIdx = props.value.toLowerCase().indexOf(q);
    if (hitIdx > 180) {
      const start = Math.max(0, hitIdx - 80);
      const slice = props.value.slice(start, start + 240).replace(/\s+/g, ' ').trim();
      return `…${slice}${start + 240 < props.value.length ? '…' : ''}`;
    }
  }
  return `${props.value.slice(0, 240).replace(/\s+/g, ' ').trim()}…`;
});
const summary = computed(() => {
  if (kind.value === 'array') return `[${entries.value.length}]`;
  if (kind.value === 'object') return `{${entries.value.slice(0, 3).map(([key]) => key).join(', ')}${entries.value.length > 3 ? ', …' : ''}}`;
  if (kind.value === 'string') return JSON.stringify(stringText.value);
  return String(props.value);
});

const nameSegments = computed<HighlightSegment[]>(() =>
  props.name !== undefined ? splitHighlightSegments(props.name, props.searchQuery) : [],
);
const summarySegments = computed<HighlightSegment[]>(() =>
  splitHighlightSegments(summary.value, props.searchQuery),
);
const leafValueSegments = computed<HighlightSegment[]>(() =>
  splitHighlightSegments(isLongString.value && expanded.value ? stringText.value : summary.value, props.searchQuery),
);
</script>

<template>
  <div v-if="root && isBranch" class="json-root">
    <JsonTree
      v-for="[key, child] in entries"
      :key="key"
      :name="key"
      :value="child"
      :depth="depth + 1"
      :force-open="forceOpen"
      :search-query="searchQuery"
    />
  </div>
  <details
    v-else-if="isBranch"
    class="json-branch"
    :open="isOpen"
    @toggle="manualOpen = ($event.target as HTMLDetailsElement).open"
  >
    <summary>
      <Icon class="disclosure" name="chevron-right" size="sm" />
      <span v-if="name !== undefined" class="key">
        <template v-for="(seg, idx) in nameSegments" :key="idx">
          <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
          <template v-else>{{ seg.text }}</template>
        </template>
      </span>
      <span class="meta">
        <template v-for="(seg, idx) in summarySegments" :key="idx">
          <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
          <template v-else>{{ seg.text }}</template>
        </template>
      </span>
    </summary>
    <div v-if="isOpen" class="children">
      <JsonTree
        v-for="[key, child] in entries"
        :key="key"
        :name="key"
        :value="child"
        :depth="depth + 1"
        :force-open="forceOpen"
        :search-query="searchQuery"
      />
    </div>
  </details>
  <div v-else class="json-leaf" :class="{ multiline: isLongString && expanded }">
    <span v-if="name !== undefined" class="key">
      <template v-for="(seg, idx) in nameSegments" :key="idx">
        <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
        <template v-else>{{ seg.text }}</template>
      </template>
    </span>
    <span class="value" :data-kind="kind">
      <template v-for="(seg, idx) in leafValueSegments" :key="idx">
        <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
        <template v-else>{{ seg.text }}</template>
      </template>
    </span>
    <Button v-if="isLongString" size="xs" variant="text" @click="expanded = !expanded">{{ expanded ? '−' : `+${String(value).length.toLocaleString()}` }}</Button>
  </div>
</template>

<style scoped>
.json-root { min-width: 0; font: var(--text-xs) var(--font-mono); }
.json-branch, .json-leaf { font: var(--text-xs) var(--font-mono); line-height: var(--leading-normal); }
summary, .json-leaf { display: flex; align-items: baseline; gap: var(--space-2); min-height: var(--space-6); padding: 0 var(--space-2); border-radius: var(--radius-xs); }
summary { cursor: pointer; list-style: none; user-select: none; }
summary::-webkit-details-marker { display: none; }
summary:hover, .json-leaf:hover { background: var(--color-hover); }
summary:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.disclosure { color: var(--color-text-faint); flex: none; align-self: center; margin-left: -2px; }
details[open] > summary > .disclosure { transform: rotate(90deg); }
.children { margin-left: var(--space-3); padding-left: var(--space-2); border-left: var(--p-hairline) solid var(--color-line); }
.key { color: var(--color-text-muted); flex: none; }
.key::after { content: ':'; color: var(--color-text-faint); }
.meta { color: var(--color-text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.value { color: var(--color-text); min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.multiline { align-items: flex-start; }
.value[data-kind="string"] { color: var(--color-syntax-string); }
.value[data-kind="number"] { color: var(--color-syntax-number); }
.value[data-kind="boolean"], .value[data-kind="null"] { color: var(--color-syntax-keyword); }
.ctx-hl { background: var(--color-search-match); color: inherit; border-radius: 2px; padding: 0 1px; }
</style>
