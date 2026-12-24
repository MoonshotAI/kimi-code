<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { TurnHookRun } from '../../core/client/types';
import { totalTurnHookRuns, turnHookRows } from '../../core/client/turnHooks';
import { Icon, IconButton, Menu, placeAnchoredMenu } from '../../ui';
import { subscribeViewportChange } from '../../ui/composables/viewportDismiss';

const props = defineProps<{ hooks: readonly TurnHookRun[] }>();

const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 160;

const { t } = useI18n();
const cardId = useId();
const button = ref<InstanceType<typeof IconButton>>();
const card = ref<InstanceType<typeof Menu>>();
const open = ref(false);
const position = ref<{ top: string; left: string }>();
const rows = computed(() => turnHookRows(props.hooks));
const total = computed(() => totalTurnHookRuns(props.hooks));
const cardStyle = computed(() => position.value ?? { top: '0px', left: '0px', visibility: 'hidden' as const });

let openTimer: ReturnType<typeof setTimeout> | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
let releaseViewport: (() => void) | undefined;

function clearTimers(): void {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  openTimer = undefined;
  closeTimer = undefined;
}

function place(): void {
  const trigger = button.value?.el;
  const menu = card.value?.el;
  if (!trigger || !menu) return;
  position.value = placeAnchoredMenu(trigger, menu, 'start').style;
}

function show(): void {
  clearTimers();
  if (open.value || props.hooks.length === 0) return;
  open.value = true;
}

function close(): void {
  clearTimers();
  open.value = false;
}

function scheduleOpen(): void {
  clearTimeout(closeTimer);
  closeTimer = undefined;
  if (open.value || openTimer !== undefined) return;
  openTimer = setTimeout(show, OPEN_DELAY_MS);
}

function scheduleClose(): void {
  clearTimers();
  if (!open.value) return;
  closeTimer = setTimeout(close, CLOSE_DELAY_MS);
}

function cancelClose(): void {
  clearTimeout(closeTimer);
  closeTimer = undefined;
}

function escape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  close();
}

function scrolled(event: Event): void {
  const menu = card.value?.el;
  if (menu && event.target instanceof Node && menu.contains(event.target)) return;
  close();
}

function outside(event: Event): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (card.value?.el?.contains(target) || button.value?.el?.contains(target)) return;
  close();
}

function listen(): void {
  window.addEventListener('keydown', escape, true);
  document.addEventListener('scroll', scrolled, true);
  document.addEventListener('pointerdown', outside, true);
  releaseViewport = subscribeViewportChange(close);
}

function unlisten(): void {
  window.removeEventListener('keydown', escape, true);
  document.removeEventListener('scroll', scrolled, true);
  document.removeEventListener('pointerdown', outside, true);
  releaseViewport?.();
  releaseViewport = undefined;
}

watch(open, (value) => {
  if (!value) {
    unlisten();
    position.value = undefined;
    return;
  }
  listen();
  void nextTick(place);
});

watch(() => props.hooks, () => {
  if (props.hooks.length === 0) close();
  else if (open.value) void nextTick(place);
});

onBeforeUnmount(() => {
  clearTimers();
  unlisten();
});
</script>

<template>
  <span v-if="hooks.length > 0" class="turn-hooks" data-turn-hooks>
    <IconButton
      ref="button"
      size="xs"
      :label="t('conversation.turnHooksAria', { n: total })"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-controls="open ? cardId : undefined"
      @pointerenter="scheduleOpen"
      @pointerleave="scheduleClose"
      @focus="show"
      @blur="scheduleClose"
      @click="show"
    >
      <Icon name="hook" size="sm" />
    </IconButton>
    <Teleport to="body">
      <Menu
        v-if="open"
        :id="cardId"
        ref="card"
        class="turn-hooks-card"
        data-turn-hooks-card
        role="dialog"
        :register="false"
        :aria-label="t('conversation.turnHooksTitle')"
        :style="cardStyle"
        @pointerenter="cancelClose"
        @pointerleave="scheduleClose"
      >
        <div class="thc-head">
          <span class="hover-card-title">{{ t('conversation.turnHooksTitle') }}</span>
          <span class="thc-total">{{ t('conversation.turnHooksTotal', { n: total }, total) }}</span>
        </div>
        <div class="thc-list" role="list">
          <div v-for="hook in rows" :key="hook.event" class="thc-row" role="listitem" data-turn-hook>
            <span class="thc-event">{{ hook.event }}</span>
            <span class="thc-count">×{{ hook.count }}</span>
          </div>
        </div>
      </Menu>
    </Teleport>
  </span>
</template>

<style scoped src="../lib/hover-card.css"></style>
<style scoped>
.turn-hooks {
  display: inline-flex;
  align-items: center;
}
.turn-hooks .ui-icon-button {
  border: 0;
}
.turn-hooks .ui-icon-button:hover:not(:disabled),
.turn-hooks .ui-icon-button[aria-expanded='true'] {
  background: var(--color-hover);
  color: var(--color-accent);
}
.turn-hooks-card {
  position: fixed;
  z-index: var(--z-dropdown);
  width: max-content;
  min-width: 200px;
  max-width: min(360px, calc(100vw - 16px));
  max-height: min(360px, calc(100vh - 16px));
  overflow-y: auto;
  overscroll-behavior: contain;
  color: var(--color-text);
  font-family: var(--font-ui);
  user-select: none;
}
.thc-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3) var(--space-1);
}
.thc-total {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.thc-list {
  padding-bottom: var(--space-1);
}
.thc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: 26px;
  padding: var(--space-1) var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
}
.thc-event {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thc-count {
  flex: none;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
</style>
