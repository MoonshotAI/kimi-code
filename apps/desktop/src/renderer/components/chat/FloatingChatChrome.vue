<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, openMenuCount, StatusDot } from '@moonshot-ai/app-ui';
import { SessionTitleMenu } from '@moonshot-ai/app-components';
import type { FloatingChatResizeHandle, FloatingChatState } from '../../composables/floatingChatLayout';
import type { FloatingChatSessionAction, FloatingChatSessionView } from '../../composables/floatingChatSession';

const props = defineProps<{
  state: FloatingChatState;
  title: string;
  session: FloatingChatSessionView | null;
  running: boolean;
  handles: FloatingChatResizeHandle[];
}>();

const emit = defineEmits<{
  dragStart: [event: PointerEvent];
  resizeStart: [event: PointerEvent, handle: FloatingChatResizeHandle];
  pointerMove: [event: PointerEvent];
  pointerUp: [event: PointerEvent];
  minimize: [];
  sessionAction: [action: FloatingChatSessionAction];
  rename: [title: string];
  menuOpen: [open: boolean];
}>();

const { t } = useI18n();
let menuOpen = false;
let pressClosesMenu = false;

function onMenuOpen(open: boolean): void {
  menuOpen = open;
  emit('menuOpen', open);
}

function notePress(): void {
  pressClosesMenu = menuOpen || openMenuCount.value > 0;
}

onMounted(() => window.addEventListener('pointerdown', notePress, true));
onBeforeUnmount(() => window.removeEventListener('pointerdown', notePress, true));

function onBarPointerDown(event: PointerEvent): void {
  if (pressClosesMenu) return;
  if (event.target instanceof Element && event.target.closest('button, input') !== null) return;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && event.currentTarget instanceof Element && event.currentTarget.contains(focused)) focused.blur();
  emit('dragStart', event);
}

function handleClass(handle: FloatingChatResizeHandle): string[] {
  const edges = [handle.x, handle.y].filter((edge) => edge !== undefined);
  return [edges.length === 2 ? 'fcc-corner' : 'fcc-edge', ...edges.map((edge) => `at-${edge}`)];
}
</script>

<template>
  <div class="fcc">
    <div
      class="fcc-bar"
      @pointerdown="onBarPointerDown"
      @pointermove="emit('pointerMove', $event)"
      @pointerup="emit('pointerUp', $event)"
      @pointercancel="emit('pointerUp', $event)"
    >
      <SessionTitleMenu
        v-if="props.session"
        class="fcc-chip"
        :session-id="props.session.id"
        :title="props.session.title || props.title"
        :pinned="props.session.pinned"
        :unread="props.session.unread"
        :state-tag="props.session.stateTag"
        @action="emit('sessionAction', $event)"
        @rename="emit('rename', $event)"
        @open-change="onMenuOpen"
      />
      <span v-else class="fcc-new">
        <Icon class="fcc-grip" name="message" size="sm" />
        <span class="fcc-title">{{ props.title }}</span>
      </span>
      <StatusDot v-if="props.running" class="fcc-running" status="running" />
      <span class="fcc-spacer" :title="props.state === 'collapsed' ? t('layout.floatingChatHeaderCollapsed') : t('layout.floatingChatHeaderOpen')" />
      <IconButton
        class="fcc-minimize"
        size="sm"
        :label="t('layout.floatingChatMinimize')"
        :tooltip="t('layout.floatingChatMinimize')"
        @click="emit('minimize')"
      >
        <Icon name="minus" size="sm" />
      </IconButton>
    </div>
    <div
      v-for="handle in props.state === 'open' ? props.handles : []"
      :key="`${handle.x ?? ''}-${handle.y ?? ''}`"
      class="fcc-resize"
      :class="handleClass(handle)"
      :aria-label="t('layout.floatingChatResize')"
      @pointerdown="emit('resizeStart', $event, handle)"
      @pointermove="emit('pointerMove', $event)"
      @pointerup="emit('pointerUp', $event)"
      @pointercancel="emit('pointerUp', $event)"
    />
  </div>
</template>

<style scoped>
.fcc {
  display: contents;
}
.fcc-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 40px;
  padding: 0 var(--space-2) 0 var(--space-1-5);
  cursor: grab;
  user-select: none;
  touch-action: none;
  -webkit-app-region: no-drag;
}
.fcc-bar:active {
  cursor: grabbing;
}
.fcc-new {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  padding: 0 var(--space-2);
}
.fcc-grip {
  flex: none;
  color: var(--color-text-secondary, currentColor);
}
.fcc-title {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: var(--text-sm, 13px);
  font-weight: 500;
}
.fcc-running {
  flex: none;
}
.fcc-minimize {
  border-radius: var(--radius-full);
}
.fcc-spacer {
  flex: 1;
}
.fcc-resize {
  position: absolute;
  z-index: var(--z-dropdown);
  touch-action: none;
}
.fcc-edge.at-left,
.fcc-edge.at-right {
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
}
.fcc-edge.at-top,
.fcc-edge.at-bottom {
  left: 0;
  right: 0;
  height: 6px;
  cursor: ns-resize;
}
.fcc-corner {
  width: 14px;
  height: 14px;
}
.fcc-resize.at-left { left: -3px; }
.fcc-resize.at-right { right: -3px; }
.fcc-resize.at-top { top: -3px; }
.fcc-resize.at-bottom { bottom: -3px; }
.fcc-corner.at-left.at-top,
.fcc-corner.at-right.at-bottom {
  cursor: nwse-resize;
}
.fcc-corner.at-right.at-top,
.fcc-corner.at-left.at-bottom {
  cursor: nesw-resize;
}
</style>
