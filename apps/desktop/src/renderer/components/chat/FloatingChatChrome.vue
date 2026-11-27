<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, StatusDot } from '@moonshot-ai/app-ui';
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
  setState: [state: FloatingChatState];
  minimize: [];
  sessionAction: [action: FloatingChatSessionAction];
  rename: [title: string];
  menuOpen: [open: boolean];
}>();

const CLICK_SLOP = 4;
const { t } = useI18n();
let press: { pointerId: number; x: number; y: number } | null = null;

function onBarPointerDown(event: PointerEvent): void {
  press = null;
  if (event.target instanceof Element && event.target.closest('button, input') !== null) return;
  press = event.button === 0 ? { pointerId: event.pointerId, x: event.screenX, y: event.screenY } : null;
  emit('dragStart', event);
}

function onBarPointerMove(event: PointerEvent): void {
  if (press !== null && event.pointerId === press.pointerId && Math.hypot(event.screenX - press.x, event.screenY - press.y) >= CLICK_SLOP) press = null;
  emit('pointerMove', event);
}

function onBarPointerUp(event: PointerEvent): void {
  const clicked = press !== null && event.pointerId === press.pointerId && event.type === 'pointerup'
    && Math.hypot(event.screenX - press.x, event.screenY - press.y) < CLICK_SLOP;
  press = null;
  emit('pointerUp', event);
  if (clicked) emit('setState', props.state === 'collapsed' ? 'open' : 'collapsed');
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
      :title="props.state === 'collapsed' ? t('layout.floatingChatHeaderCollapsed') : t('layout.floatingChatHeaderOpen')"
      @pointerdown="onBarPointerDown"
      @pointermove="onBarPointerMove"
      @pointerup="onBarPointerUp"
      @pointercancel="onBarPointerUp"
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
        @open-change="emit('menuOpen', $event)"
      />
      <span v-else class="fcc-new">
        <Icon class="fcc-grip" name="message" size="sm" />
        <span class="fcc-title">{{ props.title }}</span>
      </span>
      <StatusDot v-if="props.running" class="fcc-running" status="running" />
      <span class="fcc-spacer" />
      <IconButton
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
