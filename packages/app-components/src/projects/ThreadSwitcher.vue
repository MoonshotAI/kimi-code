<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread } from '@moonshot-ai/app-core/api';
import { Icon, Menu } from '@moonshot-ai/app-ui';
import ThreadRow from './ThreadRow.vue';
import { searchThreads } from './threadPresentation';

const LIMIT = 40;

const props = defineProps<{
  threads: readonly AppProjectThread[];
  roles: readonly AppProjectRole[];
  activeThreadId?: string;
}>();
const emit = defineEmits<{ select: [threadId: string]; close: [] }>();

const { t } = useI18n();
const listId = useId();
const now = Date.now();
const query = ref('');
const index = ref(0);
const inputRef = ref<HTMLInputElement>();
const listRef = ref<HTMLElement>();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);

defineExpose({ el: computed(() => menuRef.value?.el ?? null) });

const rows = computed(() => searchThreads(props.threads, props.roles, query.value).slice(0, LIMIT));
const selected = computed(() => rows.value[index.value]);

function reset(): void {
  index.value = query.value.trim() === '' ? Math.max(0, rows.value.findIndex((row) => row.id === props.activeThreadId)) : 0;
}
reset();
watch(query, reset);
watch(rows, (next) => { if (index.value >= next.length) index.value = Math.max(0, next.length - 1); });

async function follow(): Promise<void> {
  await nextTick();
  listRef.value?.querySelector('[aria-selected="true"]')?.closest('.thread-row')?.scrollIntoView?.({ block: 'nearest' });
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key === 'Tab') {
    emit('close');
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    if (selected.value !== undefined) emit('select', selected.value.id);
    return;
  }
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (step === 0 || rows.value.length === 0) return;
  event.preventDefault();
  index.value = (index.value + step + rows.value.length) % rows.value.length;
  void follow();
}

onMounted(() => {
  inputRef.value?.focus({ preventScroll: true });
  void follow();
});
</script>

<template>
  <Menu ref="menuRef" role="dialog" class="thread-switcher" :aria-label="t('projects.list.goTo')" @keydown="onKeydown">
    <label class="thread-switcher-find">
      <Icon name="search" size="sm" />
      <input
        ref="inputRef"
        v-model="query"
        type="text"
        role="combobox"
        aria-expanded="true"
        :aria-controls="listId"
        :aria-activedescendant="selected ? `${listId}-${index}` : undefined"
        :placeholder="t('projects.list.goTo')"
        :aria-label="t('projects.list.goTo')"
        autocomplete="off"
        spellcheck="false"
      />
    </label>
    <div v-if="rows.length > 0" :id="listId" ref="listRef" class="thread-switcher-list" role="listbox" :aria-label="t('projects.pane.threads')">
      <ThreadRow
        v-for="(thread, at) in rows"
        :key="thread.id"
        compact
        option
        :option-id="`${listId}-${at}`"
        :thread="thread"
        :roles="roles"
        :now="now"
        :query="query"
        :active="at === index"
        @open="emit('select', thread.id)"
      />
    </div>
    <div v-else class="thread-switcher-none" role="status">{{ t('projects.list.noMatch', { query: query.trim() }) }}</div>
  </Menu>
</template>

<style scoped>
.thread-switcher { width: min(480px, calc(100vw - 32px)); padding: 6px; background: var(--color-surface-raised); font-weight: var(--weight-regular); }
.thread-switcher-find {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  padding: 0 var(--space-2);
  color: var(--color-text-muted);
}
.thread-switcher-find input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
}
.thread-switcher-find input::placeholder { color: var(--color-text-muted); opacity: 1; }
.thread-switcher-list { max-height: 300px; padding-top: 4px; overflow: hidden auto; overscroll-behavior: contain; scrollbar-width: none; }
.thread-switcher-none { padding: 10px 8px; color: var(--color-text-muted); font-size: var(--text-sm); }
</style>
