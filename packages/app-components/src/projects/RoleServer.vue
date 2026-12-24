<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectToolServer } from '@moonshot-ai/app-core/api';
import { Checkbox, Icon, Input, SegmentedControl } from '@moonshot-ai/app-ui';
import { modeOf, SEARCH_FROM, TOOLS_SHOWN, withTool, type ServerAccess, type ServerMode } from './roleAccess';

const props = defineProps<{ server: AppProjectToolServer; value: ServerAccess; open: boolean }>();
const emit = defineEmits<{ change: [value: ServerAccess]; 'update:open': [open: boolean] }>();

const { t } = useI18n();
const bodyId = useId();
const query = ref('');
const every = ref(false);
const first = ref<ReadonlySet<string>>(new Set());
const picked = ref<string[]>();

const tools = computed(() => (props.server.status === 'connected' ? props.server.tools : []));
const names = computed(() => tools.value.map((tool) => tool.name));
const connected = computed(() => props.server.status === 'connected');
const opens = computed(() => tools.value.length > 0);
const mode = computed(() => modeOf(props.value));
const isOn = (name: string): boolean => (Array.isArray(props.value) ? props.value.includes(name) : props.value === 'all');

const hint = computed(() => {
  if (!connected.value) return t('projectDetails.roleTools.notConnected');
  const all = tools.value.length;
  if (mode.value !== 'some') return t('projectDetails.roleTools.count', { n: all }, all);
  return t('projectDetails.roleTools.countOf', { n: names.value.filter(isOn).length, all });
});

const options = computed(() => [
  { value: 'all', label: t('projectDetails.roleTools.all') },
  { value: 'some', label: t('projectDetails.roleTools.some'), disabled: !opens.value && picked.value === undefined },
  { value: 'none', label: t('projectDetails.roleTools.none') },
]);

const found = computed(() => {
  const needle = query.value.trim().toLowerCase();
  const sorted = [...tools.value.filter((tool) => first.value.has(tool.name)), ...tools.value.filter((tool) => !first.value.has(tool.name))];
  return sorted.filter((tool) => tool.name.toLowerCase().includes(needle));
});
const shown = computed(() => (every.value || query.value.trim() !== '' ? found.value : found.value.slice(0, TOOLS_SHOWN)));

watch(
  () => props.open,
  () => {
    query.value = '';
    every.value = false;
    first.value = new Set(Array.isArray(props.value) ? props.value : []);
  },
  { immediate: true },
);

watch(
  () => props.value,
  (value) => {
    if (Array.isArray(value)) picked.value = value;
  },
  { immediate: true },
);

function choose(next: string): void {
  const wanted = next as ServerMode;
  if (wanted !== mode.value) emit('change', wanted === 'some' ? (picked.value ?? names.value) : wanted);
  if (wanted === 'some' && opens.value && !props.open) emit('update:open', true);
}
</script>

<template>
  <div class="server" :data-server="server.name">
    <div class="row">
      <component
        :is="opens ? 'button' : 'span'"
        class="who"
        v-bind="opens ? { type: 'button', 'aria-expanded': open, 'aria-controls': open ? bodyId : undefined } : {}"
        @click="opens && emit('update:open', !open)"
      >
        <span class="name">{{ server.name }}<Icon v-if="opens" class="chevron" :class="{ 'is-open': open }" name="chevron-right" size="sm" /></span>
        <span class="hint">{{ hint }}</span>
      </component>
      <SegmentedControl
        size="sm"
        :model-value="mode"
        :options="options"
        :aria-label="t('projectDetails.roleTools.toolsOf', { name: server.name })"
        @update:model-value="choose"
      />
    </div>
    <div v-if="open && opens" :id="bodyId" class="body">
      <Input
        v-if="tools.length >= SEARCH_FROM"
        v-model="query"
        class="find"
        size="sm"
        :placeholder="t('projectDetails.roleTools.search', { n: tools.length })"
        :aria-label="t('projectDetails.roleTools.search', { n: tools.length })"
      />
      <div class="tools" role="group" :aria-label="t('projectDetails.roleTools.toolsOf', { name: server.name })">
        <Checkbox
          v-for="tool in shown"
          :key="tool.name"
          :model-value="isOn(tool.name)"
          :title="tool.description ? `${tool.name}\n${tool.description}` : tool.name"
          :data-tool="tool.name"
          @update:model-value="emit('change', withTool(value, tool.name, names))"
        >
          {{ tool.name }}
        </Checkbox>
      </div>
      <p v-if="found.length === 0" class="nothing" role="status">{{ t('projectDetails.roleTools.noMatch') }}</p>
      <button v-if="shown.length < found.length" type="button" class="every" @click="every = true">
        {{ t('projectDetails.roleTools.showAll', { n: tools.length }) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 48px; padding: 5px var(--space-4); }
.who { flex: 1; display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; line-height: 20px; text-align: left; }
button.who { cursor: pointer; }
button.who:focus-visible,
.every:focus-visible { outline: none; border-radius: var(--radius-xs); box-shadow: var(--p-focus-ring); }
.name { display: flex; align-items: center; gap: var(--space-1); font-weight: var(--weight-option-label); overflow-wrap: anywhere; }
.chevron { flex: none; width: 12px; height: 12px; color: var(--color-text-faint); transition: transform var(--duration-fast) var(--ease-out); }
.chevron.is-open { transform: rotate(90deg); }
button.who:hover .chevron { color: var(--color-text); }
.hint { font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.row > .ui-seg { flex: none; border: 0; background: var(--color-fill-2); }
.row :deep(.ui-seg__item) { min-width: 44px; }
.body { padding: 0 var(--space-4) var(--space-3); }
.find { width: 100%; margin-bottom: 6px; }
.tools { display: grid; grid-template-columns: 1fr 1fr; column-gap: var(--space-4); }
.tools > .ui-check { min-width: 0; height: 28px; }
.tools :deep(.ui-check__label) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono); font-variant-ligatures: none; font-size: var(--text-xs); color: var(--color-text-muted); }
.tools > .is-on :deep(.ui-check__label) { color: var(--color-text); }
.nothing { margin: 0; padding: 6px 0; color: var(--color-text-muted); }
.every { height: 26px; margin-top: var(--space-1); padding: 0; border: 0; background: none; color: var(--color-text-muted); font: inherit; cursor: pointer; }
.every:hover { color: var(--color-text); }
@media (max-width: 640px) {
  .row { flex-wrap: wrap; padding-block: var(--space-2); }
  .tools { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .chevron { transition: none; }
}
</style>
