<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, StatusDot } from '@moonshot-ai/app-ui';
import type { FloatingChatResizeAxis, FloatingChatState } from '../../composables/floatingChatLayout';

const props = defineProps<{
  state: FloatingChatState;
  title: string;
  running: boolean;
  resizable: boolean;
  handlesSide: { right: boolean; bottom: boolean };
}>();

const emit = defineEmits<{
  dragStart: [event: PointerEvent, card: HTMLElement];
  resizeStart: [event: PointerEvent, axis: FloatingChatResizeAxis];
  pointerMove: [event: PointerEvent];
  pointerUp: [event: PointerEvent];
  setState: [state: FloatingChatState];
}>();

const { t } = useI18n();
const rootEl = ref<HTMLElement | null>(null);

function onBarPointerDown(event: PointerEvent): void {
  if (event.target instanceof Element && event.target.closest('button') !== null) return;
  const card = rootEl.value?.parentElement;
  if (card) emit('dragStart', event, card);
}
</script>

<template>
  <div ref="rootEl" class="fcc">
    <div
      class="fcc-bar"
      :title="t('layout.floatingChatMove')"
      @pointerdown="onBarPointerDown"
      @pointermove="emit('pointerMove', $event)"
      @pointerup="emit('pointerUp', $event)"
      @pointercancel="emit('pointerUp', $event)"
    >
      <Icon class="fcc-grip" name="message" size="sm" />
      <span class="fcc-title">{{ props.title }}</span>
      <StatusDot v-if="props.running" class="fcc-running" status="running" />
      <span class="fcc-spacer" />
      <IconButton
        size="sm"
        :label="props.state === 'collapsed' ? t('layout.floatingChatExpand') : t('layout.floatingChatCollapse')"
        :tooltip="props.state === 'collapsed' ? t('layout.floatingChatExpand') : t('layout.floatingChatCollapse')"
        @click="emit('setState', props.state === 'collapsed' ? 'open' : 'collapsed')"
      >
        <Icon :name="props.state === 'collapsed' ? 'chevron-up' : 'chevron-down'" size="sm" />
      </IconButton>
      <IconButton
        size="sm"
        :label="t('layout.floatingChatMinimize')"
        :tooltip="t('layout.floatingChatMinimize')"
        @click="emit('setState', 'minimized')"
      >
        <Icon name="minus" size="sm" />
      </IconButton>
    </div>
    <template v-if="props.resizable">
      <div
        v-for="axis in (['x', 'y', 'xy'] as const)"
        :key="axis"
        class="fcc-resize"
        :class="[`fcc-resize-${axis}`, { 'from-right': !props.handlesSide.right, 'from-bottom': !props.handlesSide.bottom }]"
        :aria-label="t('layout.floatingChatResize')"
        @pointerdown="emit('resizeStart', $event, axis)"
        @pointermove="emit('pointerMove', $event)"
        @pointerup="emit('pointerUp', $event)"
        @pointercancel="emit('pointerUp', $event)"
      />
    </template>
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
  height: 36px;
  padding: 0 var(--space-2) 0 var(--space-3);
  border-bottom: var(--p-hairline) solid var(--line);
  cursor: grab;
  user-select: none;
  touch-action: none;
  -webkit-app-region: no-drag;
}
.fcc-bar:active {
  cursor: grabbing;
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
.fcc-resize-x {
  top: 0;
  bottom: 0;
  left: -3px;
  width: 6px;
  cursor: ew-resize;
}
.fcc-resize-x.from-right {
  left: auto;
  right: -3px;
}
.fcc-resize-y {
  left: 0;
  right: 0;
  top: -3px;
  height: 6px;
  cursor: ns-resize;
}
.fcc-resize-y.from-bottom {
  top: auto;
  bottom: -3px;
}
.fcc-resize-xy {
  top: -4px;
  left: -4px;
  width: 12px;
  height: 12px;
  cursor: nwse-resize;
}
.fcc-resize-xy.from-right {
  left: auto;
  right: -4px;
  cursor: nesw-resize;
}
.fcc-resize-xy.from-bottom {
  top: auto;
  bottom: -4px;
  cursor: nesw-resize;
}
.fcc-resize-xy.from-right.from-bottom {
  cursor: nwse-resize;
}
</style>
