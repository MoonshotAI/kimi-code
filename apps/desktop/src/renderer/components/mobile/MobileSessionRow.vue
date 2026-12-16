<script setup lang="ts">
import { onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session } from '../../types';
import { Icon } from '@moonshot-ai/app-ui';

const props = withDefaults(
  defineProps<{
    session: Session;
    active?: boolean;
    showProject?: boolean;
    attentionCount?: number;
  }>(),
  {
    active: false,
    showProject: true,
    attentionCount: 0,
  },
);

const emit = defineEmits<{
  select: [sessionId: string];
  longPress: [session: Session];
}>();

const { t } = useI18n();

const LONG_PRESS_MS = 480;
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let suppressClick = false;
let startX = 0;
let startY = 0;

function clearPressTimer(): void {
  if (pressTimer !== undefined) {
    clearTimeout(pressTimer);
    pressTimer = undefined;
  }
}

function onPointerDown(e: PointerEvent): void {
  suppressClick = false;
  if (e.button !== 0) return;
  clearPressTimer();
  startX = e.clientX;
  startY = e.clientY;
  pressTimer = setTimeout(() => {
    pressTimer = undefined;
    suppressClick = true;
    emit('longPress', props.session);
  }, LONG_PRESS_MS);
}

function onPointerMove(e: PointerEvent): void {
  if (pressTimer === undefined) return;
  if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) clearPressTimer();
}

function onClick(): void {
  clearPressTimer();
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  emit('select', props.session.id);
}

onUnmounted(clearPressTimer);
</script>

<template>
  <div class="s-item" :class="{ cur: active }">
    <button
      type="button"
      class="s-row-btn"
      @click="onClick"
      @pointerdown="onPointerDown"
      @pointerup="clearPressTimer"
      @pointerleave="clearPressTimer"
      @pointercancel="clearPressTimer"
      @pointermove="onPointerMove"
      @contextmenu.prevent
    >
      <span class="s-top">
        <span class="s-title">{{ session.title }}</span>
        <span v-if="session.pendingInteraction === 'approval' || attentionCount > 0" class="tag-warn">{{ t('mobile.approvalLabel') }}</span>
        <span v-else-if="session.busy" class="tag-run"><i class="mini-spin" aria-hidden="true" />{{ t('mobile.runningLabel') }}</span>
        <span v-else class="s-time">{{ session.time }}</span>
      </span>
      <span v-if="showProject || session.lastPrompt?.trim()" class="s-sub">
        <span v-if="showProject" class="srow-sub m-ellipsis">{{ session.workspaceName ?? session.cwdLabel ?? '-' }}</span>
        <span v-if="session.lastPrompt?.trim()" class="s-prev m-ellipsis">{{ session.lastPrompt.trim() }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.s-item {
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.s-item:last-child {
  border-bottom-color: transparent;
}
.s-item.cur {
  background: var(--color-accent-soft);
  border-radius: var(--radius-lg);
  border-bottom-color: transparent;
  margin: 2px -8px;
}
.s-row-btn {
  display: block;
  width: 100%;
  padding: 11px 0;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
  user-select: none;
  -webkit-touch-callout: none;
  box-sizing: border-box;
}
.s-item.cur .s-row-btn {
  padding-left: 10px;
  padding-right: 10px;
}
.s-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.s-title {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 500;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-item.cur .s-title {
  color: var(--color-accent-hover);
}
.s-time {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.s-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  min-width: 0;
}
.srow-sub {
  flex: none;
  max-width: 110px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 16px;
}
.s-item.cur .srow-sub {
  background: var(--color-bg);
}
.s-prev {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}
.tag-warn {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-warning);
  background: var(--color-warning-soft);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  line-height: 15px;
}
.tag-run {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--color-accent);
}
.mini-spin {
  width: 11px;
  height: 11px;
  border-radius: var(--radius-full);
  border: 1.5px solid var(--color-accent-bd);
  border-top-color: var(--color-accent);
  animation: msrSpin 0.85s linear infinite;
}
@keyframes msrSpin {
  to { transform: rotate(360deg); }
}
</style>
