<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { WorkspaceView } from '../core/client/types';
import { filterWorkspaces } from '../core/lib';
import { hostsStore } from '../client/stores';
import { Icon, Menu, MenuItem, MenuSearch, menuNavigationIndex } from '../ui';
import WorkspaceIcon from './WorkspaceIcon.vue';

const props = defineProps<{
  workspaces: readonly WorkspaceView[];
  selectedId?: string | null;
  label: string;
  /** Label of the trailing "add a folder" entry; no entry without it. */
  addLabel?: string;
}>();
const emit = defineEmits<{ pick: [id: string]; add: []; close: [restoreFocus: boolean] }>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const query = ref('');
const filtered = computed(() => filterWorkspaces(props.workspaces, query.value, hostsStore().searchTerms));

onMounted(async () => {
  await nextTick();
  searchRef.value?.focus();
});

function items(): HTMLElement[] {
  return [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
}

function focusItem(key: string, shiftKey = false): boolean {
  const list = items();
  const current = list.indexOf(document.activeElement as HTMLElement);
  const next = menuNavigationIndex(key, shiftKey, current, list.length);
  if (next === null || next < 0) return false;
  list[next]?.focus();
  return true;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('close', true);
    return;
  }
  if (event.key === 'Tab') return;
  if (focusItem(event.key)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

defineExpose({ el: computed(() => menuRef.value?.el ?? null) });
</script>

<template>
  <Menu ref="menuRef" role="dialog" :aria-label="label" @keydown="onKeydown">
    <MenuSearch
      ref="searchRef"
      v-model="query"
      class="ws-search"
      divider
      :placeholder="t('workspace.projectSearchPlaceholder')"
      @navigate="focusItem"
      @escape="emit('close', true)"
      @click.stop
      @keydown.stop
    />
    <div class="ws-list" role="listbox" :aria-label="label">
      <MenuItem
        v-for="w in filtered"
        :key="w.id"
        class="ws-row"
        role="option"
        :selected="w.id === selectedId"
        :description="hostsStore().workspacePathLabel(w, t)"
        :disabled="hostsStore().blocked(w.hostId)"
        @click.stop="emit('pick', w.id)"
      >
        <template #icon><WorkspaceIcon :host-id="w.hostId" status="all" /></template>
        <span class="ws-name">{{ w.name }}</span>
      </MenuItem>
      <div v-if="filtered.length === 0" class="ws-empty">
        {{ t('workspace.projectSearchNoResults') }}
      </div>
    </div>
    <template v-if="addLabel">
      <MenuItem separator />
      <MenuItem role="button" @click.stop="emit('add')">
        <Icon name="folder-plus" />
        <span>{{ addLabel }}</span>
      </MenuItem>
    </template>
  </Menu>
</template>

<style scoped>
.ws-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ws-empty {
  padding: var(--space-3) var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-sm);
  text-align: center;
  user-select: none;
}
</style>
