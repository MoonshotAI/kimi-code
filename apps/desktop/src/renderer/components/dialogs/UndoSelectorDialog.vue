<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, EmptyState, Input } from '@moonshot-ai/app-ui';
import type { UndoChoice } from '@moonshot-ai/app-client/lib';

const props = defineProps<{
  open: boolean;
  choices: readonly UndoChoice[];
}>();

const emit = defineEmits<{
  select: [choice: UndoChoice];
  close: [];
}>();

const { t } = useI18n();

const query = ref('');
const cursor = ref(0);
const list = ref<HTMLElement | null>(null);

const filtered = computed<readonly UndoChoice[]>(() => {
  const needle = query.value.trim().toLowerCase();
  if (needle.length === 0) return props.choices;
  return props.choices.filter((choice) => choice.label.toLowerCase().includes(needle));
});

const selectedIndex = computed(() => Math.min(cursor.value, Math.max(0, filtered.value.length - 1)));

// The TUI selector opens on the newest message, so the first Enter undoes one turn.
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.value = '';
    cursor.value = Math.max(0, props.choices.length - 1);
    void nextTick(() => scrollSelectedIntoView());
  },
  { immediate: true },
);

watch(query, () => {
  cursor.value = 0;
  void nextTick(() => scrollSelectedIntoView());
});

function scrollSelectedIntoView(): void {
  const row = list.value?.querySelector<HTMLElement>('[data-selected="true"]');
  row?.scrollIntoView?.({ block: 'nearest' });
}

function move(delta: number): void {
  const last = Math.max(0, filtered.value.length - 1);
  cursor.value = Math.max(0, Math.min(last, selectedIndex.value + delta));
  void nextTick(() => scrollSelectedIntoView());
}

function submit(choice: UndoChoice | undefined): void {
  if (choice === undefined) return;
  emit('select', choice);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    move(1);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    move(-1);
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    submit(filtered.value[selectedIndex.value]);
  }
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('commands.undo.selectorTitle')"
    :description="t('commands.undo.selectorHint')"
    @close="emit('close')"
  >
    <div class="undo-selector" @keydown="onKeydown">
      <Input
        v-model="query"
        size="sm"
        :placeholder="t('commands.undo.searchPlaceholder')"
        :aria-label="t('commands.undo.searchPlaceholder')"
      />
      <EmptyState
        v-if="filtered.length === 0"
        :title="choices.length === 0 ? t('commands.undo.nothingToUndo') : t('commands.undo.noMatch')"
      />
      <div v-else ref="list" class="undo-selector__list" role="listbox">
        <button
          v-for="(choice, index) in filtered"
          :key="choice.turnId"
          type="button"
          role="option"
          class="undo-selector__row"
          :class="{ 'is-selected': index === selectedIndex, 'is-in-range': index > selectedIndex }"
          :aria-selected="index === selectedIndex"
          :data-selected="index === selectedIndex"
          @click="submit(choice)"
          @mouseenter="cursor = index"
        >
          {{ choice.label }}
        </button>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.undo-selector { display: flex; flex-direction: column; gap: var(--space-2); min-width: 420px; }
.undo-selector__list { display: flex; flex-direction: column; gap: 2px; max-height: 280px; overflow-y: auto; }
.undo-selector__row {
  display: block;
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-sm);
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.undo-selector__row.is-in-range { color: var(--color-text-muted); }
.undo-selector__row.is-selected {
  border-color: var(--color-border);
  background: var(--color-surface-hover, transparent);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
</style>
