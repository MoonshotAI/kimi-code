<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session, WorkspaceGroup } from '../../types';
import { Icon } from '@moonshot-ai/app-ui';
import MobileSessionRow from './MobileSessionRow.vue';

const props = withDefaults(
  defineProps<{
    group: WorkspaceGroup;
    items: Session[];
    displayLimit: number;
    activeId?: string;
    collapsed?: boolean;
    attentionBySession?: Record<string, number>;
    unreadBySession?: Record<string, boolean>;
  }>(),
  {
    activeId: '',
    collapsed: false,
    attentionBySession: () => ({}),
    unreadBySession: () => ({}),
  },
);

const emit = defineEmits<{
  toggle: [];
  createInWorkspace: [workspaceId: string];
  menuProject: [workspaceId: string];
  select: [sessionId: string];
  sessionMenu: [session: Session];
  expand: [];
  collapse: [];
}>();

const { t } = useI18n();

const visibleItems = computed<Session[]>(() => {
  const head = props.items.slice(0, props.displayLimit);
  if (props.activeId && !head.some((s) => s.id === props.activeId)) {
    const active = props.items.find((s) => s.id === props.activeId);
    if (active) return [...head, active];
  }
  return head;
});

const canExpand = computed(
  () => props.items.length > props.displayLimit || props.group.hasMore || props.group.loadingMore,
);
const canCollapse = computed(() => props.displayLimit > props.group.initialCount);
</script>

<template>
  <div class="grp">
    <div
      class="grp-hd"
      role="button"
      tabindex="0"
      @click="emit('toggle')"
      @keydown.enter="emit('toggle')"
    >
      <Icon class="grp-folder" name="folder-closed" size="md" />
      <span class="grp-name">{{ group.workspace.name }}</span>
      <span class="grp-sp" />
      <button
        type="button"
        class="grp-add"
        :aria-label="t('workspace.newInGroup')"
        @click.stop="emit('createInWorkspace', group.workspace.id)"
      >
        <Icon name="plus" size="sm" />
      </button>
      <button
        type="button"
        class="grp-more"
        :aria-label="t('sidebar.options')"
        @click.stop="emit('menuProject', group.workspace.id)"
      >
        <Icon name="dots-horizontal" size="sm" />
      </button>
      <Icon
        class="grp-chev"
        name="chevron-down"
        size="sm"
        :style="{ transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }"
      />
    </div>

    <div v-show="!collapsed" class="grp-body">
      <div v-if="items.length === 0" class="mempty small">{{ t('sidebar.noSessions') }}</div>
      <MobileSessionRow
        v-for="s in visibleItems"
        :key="s.id"
        :session="s"
        :active="s.id === activeId"
        :show-project="false"
        :attention-count="attentionBySession[s.id] ?? 0"
        :unread="unreadBySession[s.id] ?? false"
        @select="(id) => emit('select', id)"
        @menu="(s) => emit('sessionMenu', s)"
      />
      <div v-if="canExpand || canCollapse" class="mshow-more-row">
        <button
          v-if="canExpand"
          type="button"
          class="mshow-more"
          :disabled="group.loadingMore"
          @click.stop="emit('expand')"
        >
          {{ group.loadingMore ? t('sidebar.loadingMore') : t('sidebar.showMore') }}
        </button>
        <button
          v-if="canCollapse"
          type="button"
          class="mshow-more"
          @click.stop="emit('collapse')"
        >
          {{ t('sidebar.showLess') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>
