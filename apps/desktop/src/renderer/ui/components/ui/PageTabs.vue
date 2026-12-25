<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { resolveRovingIndex } from '../../composables/menuNavigation';

type PageTabItem = {
  value: string;
  label: string;
  disabled?: boolean;
};

const props = defineProps<{
  modelValue: string;
  items: PageTabItem[];
  ariaLabel?: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  change: [value: string];
}>();

const root = ref<HTMLElement>();

function tabIndexOf(item: PageTabItem): number {
  if (item.disabled === true) return -1;
  const selected = props.items.find((entry) => entry.value === props.modelValue && entry.disabled !== true);
  if (selected !== undefined) return item.value === selected.value ? 0 : -1;
  const first = props.items.find((entry) => entry.disabled !== true);
  return item.value === first?.value ? 0 : -1;
}

function select(item: PageTabItem): void {
  if (item.disabled === true || item.value === props.modelValue) return;
  emit('update:modelValue', item.value);
  emit('change', item.value);
}

function onKeydown(event: KeyboardEvent, index: number): void {
  const next = resolveRovingIndex(
    event.key,
    index,
    props.items.length,
    (i) => props.items[i]?.disabled === true,
    'horizontal',
  );
  if (next === null) return;
  event.preventDefault();
  const item = props.items[next];
  if (item === undefined) return;
  select(item);
  void nextTick(() => root.value?.querySelectorAll<HTMLElement>('.ui-page-tabs__tab')[next]?.focus());
}
</script>

<template>
  <div ref="root" class="ui-page-tabs" role="tablist" :aria-label="ariaLabel">
    <button
      v-for="(item, index) in items"
      :key="item.value"
      type="button"
      role="tab"
      class="ui-page-tabs__tab"
      :class="{ 'is-on': item.value === modelValue, 'is-disabled': item.disabled === true }"
      :aria-selected="item.value === modelValue"
      :tabindex="tabIndexOf(item)"
      :disabled="item.disabled === true"
      @click="select(item)"
      @keydown="onKeydown($event, index)"
    >
      {{ item.label }}
    </button>
  </div>
</template>

<style scoped>
.ui-page-tabs {
  display: flex;
  align-items: center;
  gap: var(--space-6);
  min-width: 0;
  padding: var(--p-focus-ring-w);
  margin: calc(-1 * var(--p-focus-ring-w));
  overflow-x: auto;
  scrollbar-width: none;
}
.ui-page-tabs::-webkit-scrollbar { display: none; }
.ui-page-tabs__tab {
  position: relative;
  flex: none;
  padding: var(--space-1) 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}
.ui-page-tabs__tab:hover:not(:disabled),
.ui-page-tabs__tab.is-on { color: var(--color-text); }
.ui-page-tabs__tab.is-on { cursor: default; }
.ui-page-tabs__tab:disabled { opacity: 0.5; cursor: not-allowed; }
.ui-page-tabs__tab.is-on::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 50%;
  width: 20px;
  height: 2px;
  border-radius: var(--radius-full);
  background: currentColor;
  transform: translateX(-50%);
}
.ui-page-tabs__tab:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
</style>
