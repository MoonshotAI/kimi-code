<script setup lang="ts">
import { computed, h, nextTick, onUnmounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { formatTokens } from '../../core/lib';
import { useContextInspector } from '../../core/composables';
import {
  useActiveSession,
  useCompactionStatus,
  useContextUsage,
  useConversationStatus,
  useIsMobile,
  useMainTranscript,
  usePromptPipeline,
  useSessionActivity,
} from '../../client/composables';
import { configStore } from '../../client/stores';
import { ContextRing, Icon, Menu, Tooltip } from '../../ui';
import BottomSheet from '../dialogs/BottomSheet.vue';
import { resolveContextUsageParts } from './ContextComposition.vue';
import ContextSummaryBody, { resolveCompactPhase } from './ContextSummaryBody.vue';
import { clampToolbarPopupToViewport } from './toolbarPopup';
import type { ComposerThreadState } from './composerThread';

const props = defineProps<{
  thread?: ComposerThreadState;
  toolbar: HTMLElement | null;
  hidden?: boolean;
  otherMenuOpen: boolean;
}>();
const emit = defineEmits<{ opened: []; closed: []; compact: [] }>();

const { t } = useI18n();
const isMobile = useIsMobile();
const { activeSessionId: sessionId } = useActiveSession();
const { activity } = useSessionActivity();
const { turns } = useMainTranscript();
const { status } = useConversationStatus();
const { config } = storeToRefs(configStore());
const { compaction, pendingCompaction } = useCompactionStatus();
const { cancelScheduledCompaction } = usePromptPipeline();
const { contextInspectorEnabled } = useContextInspector();

const running = computed(() => activity.value !== 'idle');
const compacting = computed(() =>
  props.thread !== undefined ? props.thread.compacting === true : compaction.value?.status === 'running',
);
const compactPhase = computed(() => {
  const thread = props.thread;
  if (thread === undefined) return resolveCompactPhase(compaction.value, pendingCompaction.value);
  return thread.compacting === true ? 'compacting' : thread.compactQueued === true ? 'queued' : 'idle';
});

const ctxCardOpen = ref(false);
const ctxCardPinned = ref(false);
let ctxHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
const ctxBtnRef = ref<HTMLElement | null>(null);
const ctxCardRef = ref<InstanceType<typeof Menu> | null>(null);
const ctxCardLeft = ref('');
const ctxCardMaxWidth = ref('');
const ctxCardMaxHeight = ref('');
const ctxCardDropDown = ref(false);
const ctxCardStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (ctxCardLeft.value) {
    style.left = ctxCardLeft.value;
    style.right = 'auto';
  }
  if (ctxCardMaxWidth.value) style.maxWidth = ctxCardMaxWidth.value;
  if (ctxCardMaxHeight.value) style.maxHeight = ctxCardMaxHeight.value;
  return style;
});

const {
  snapshot: ctxSnapshot,
  loading: ctxLoading,
  error: ctxError,
  canCompact: canCompactContext,
} = useContextUsage({
  open: ctxCardOpen,
  sessionId,
  agentId: () => props.thread?.agentId,
  used: () => (props.thread !== undefined ? props.thread.ctxUsed : status.value?.ctxUsed),
  running,
  compacting,
  turns,
  onSessionChange: closeCtxCard,
  onRefreshed: () => void nextTick(clampCtxCardToViewport),
});

const ctxUsed = computed(() =>
  props.thread !== undefined ? (props.thread.ctxUsed ?? ctxSnapshot.value?.tokens.used) : status.value?.ctxUsed,
);
const ctxMax = computed(() =>
  props.thread !== undefined ? (props.thread.ctxMax ?? ctxSnapshot.value?.tokens.max) : status.value?.ctxMax,
);
const showsBreakdown = computed(() => props.thread !== undefined || contextInspectorEnabled.value);

function clearCtxHoverCloseTimer(): void {
  if (ctxHoverCloseTimer !== null) {
    clearTimeout(ctxHoverCloseTimer);
    ctxHoverCloseTimer = null;
  }
}

function openCtxCard(pinned: boolean): void {
  clearCtxHoverCloseTimer();
  ctxCardPinned.value = pinned;
  if (!ctxCardOpen.value) {
    ctxCardOpen.value = true;
    emit('opened');
  }
}

function toggleCtxCard(): void {
  if (ctxCardOpen.value && ctxCardPinned.value) {
    closeCtxCard();
    return;
  }
  openCtxCard(true);
}

function ContextSummaryContent() {
  return h(ContextSummaryBody, {
    snapshot: ctxSnapshot.value,
    ctxUsed: ctxUsed.value,
    ctxMax: ctxMax.value,
    loopControl: config.value?.loopControl,
    loading: ctxLoading.value,
    error: ctxError.value,
    canCompact: canCompactContext.value,
    compactPhase: compactPhase.value,
    showDivider: true,
    showActions: props.thread === undefined,
    onCompact: handleCompactFromCard,
    onCancelCompact: handleCancelScheduledCompact,
  });
}

function closeCtxCard(): void {
  clearCtxHoverCloseTimer();
  ctxCardPinned.value = false;
  ctxCardOpen.value = false;
  emit('closed');
}

function onCtxTriggerPointerEnter(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  clearCtxHoverCloseTimer();
  if (props.otherMenuOpen) return;
  if (!ctxCardOpen.value) openCtxCard(false);
}

function onCtxCardPointerEnter(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  clearCtxHoverCloseTimer();
}

function onCtxSurfacePointerLeave(event: PointerEvent): void {
  if (event.pointerType !== 'mouse' || !ctxCardOpen.value || ctxCardPinned.value) return;
  clearCtxHoverCloseTimer();
  ctxHoverCloseTimer = setTimeout(() => {
    ctxHoverCloseTimer = null;
    if (!ctxCardPinned.value) closeCtxCard();
  }, 150);
}

function handleCompactFromCard(): void {
  closeCtxCard();
  emit('compact');
}

function handleCancelScheduledCompact(): void {
  closeCtxCard();
  void cancelScheduledCompaction();
}

function onCtxCardKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !ctxCardOpen.value) return;
  event.preventDefault();
  closeCtxCard();
  ctxBtnRef.value?.focus();
}

const pct = computed(() => {
  const max = ctxMax.value ?? 0;
  if (max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.ceil(((ctxUsed.value ?? 0) / max) * 100)));
});

const ctxCardUsage = computed(() =>
  resolveContextUsageParts(
    ctxSnapshot.value,
    ctxUsed.value,
    ctxMax.value,
    config.value?.loopControl,
    {
      used: (n) => t('inspector.usedAmount', { n }),
      usedShare: (pct) => t('inspector.usedShare', { pct }),
      total: (n) => t('inspector.totalAmount', { n }),
    },
  ),
);

const ctxTooltip = computed(() => {
  const usedRaw = ctxUsed.value ?? 0;
  const maxRaw = ctxMax.value ?? 0;
  const used = formatTokens(usedRaw);
  const max = formatTokens(maxRaw);
  const base = showsBreakdown.value && maxRaw > 0
    ? t('inspector.ringTooltipWithMax', { used, remaining: formatTokens(Math.max(0, maxRaw - usedRaw)), max, pct: pct.value })
    : t('status.ctxTooltip', { used, max, pct: pct.value });
  if (compactPhase.value === 'queued') return `${t('inspector.compactQueued')} · ${base}`;
  if (compactPhase.value === 'compacting') return `${t('inspector.compactingContext')} · ${base}`;
  return base;
});

function clampCtxCardToViewport(): void {
  if (isMobile.value) return;
  clampToolbarPopupToViewport({
    toolbar: props.toolbar,
    menu: ctxCardRef.value?.el ?? null,
    anchor: ctxBtnRef.value,
    align: 'center',
    setOffset: (value) => { ctxCardLeft.value = value; },
    setMaxWidth: (value) => { ctxCardMaxWidth.value = value; },
    setMaxHeight: (value) => { ctxCardMaxHeight.value = value; },
    setDropDown: (value) => { ctxCardDropDown.value = value; },
  });
}

watch(ctxCardOpen, async (open) => {
  if (!open) return;
  ctxCardDropDown.value = false;
  ctxCardLeft.value = '';
  ctxCardMaxWidth.value = '';
  ctxCardMaxHeight.value = '';
  await nextTick();
  clampCtxCardToViewport();
});

onUnmounted(clearCtxHoverCloseTimer);

defineExpose({ open: ctxCardOpen, close: closeCtxCard });
</script>

<template>
  <template v-if="!hidden">
    <button
      v-if="showsBreakdown"
      ref="ctxBtnRef"
      type="button"
      class="ctx-group ctx-trigger"
      :class="{ open: ctxCardOpen, 'is-queued': compactPhase === 'queued' }"
      aria-haspopup="dialog"
      :aria-expanded="ctxCardOpen"
      :aria-label="ctxTooltip"
      @pointerenter="onCtxTriggerPointerEnter"
      @pointerleave="onCtxSurfacePointerLeave"
      @click.stop="toggleCtxCard"
      @keydown="onCtxCardKeydown"
    >
      <ContextRing :pct="pct" :indeterminate="compacting" />
      <Icon v-if="compactPhase === 'queued'" class="ctx-queued-icon" name="clock" size="sm" />
    </button>
    <Tooltip v-else :text="ctxTooltip">
      <span
        class="ctx-group"
        role="img"
        tabindex="0"
        :aria-label="ctxTooltip"
      >
        <ContextRing :pct="pct" :indeterminate="compacting" />
      </span>
    </Tooltip>
  </template>

  <Transition name="ui-menu-pop">
    <Menu
      v-if="!isMobile && ctxCardOpen"
      ref="ctxCardRef"
      role="dialog"
      class="ctx-card"
      :class="{ 'flip-down': ctxCardDropDown }"
      :style="ctxCardStyle"
      :aria-label="t('inspector.title')"
      @pointerenter="onCtxCardPointerEnter"
      @pointerleave="onCtxSurfacePointerLeave"
      @click.stop
      @keydown="onCtxCardKeydown"
    >
      <div class="ctx-card-head">
        <span class="ctx-card-title">{{ t('inspector.title') }}</span>
        <span v-if="ctxCardUsage" class="ctx-card-usage">
          <span>{{ ctxCardUsage.used }}</span>
          <span v-if="ctxCardUsage.detail">{{ ctxCardUsage.detail }}</span>
        </span>
      </div>

      <ContextSummaryContent />
    </Menu>
  </Transition>

  <Teleport to="body">
    <BottomSheet
      :model-value="isMobile && ctxCardOpen"
      :title="t('inspector.title')"
      @update:model-value="(open) => { if (!open) closeCtxCard(); }"
    >
      <div class="m-ctx-sheet-body">
        <ContextSummaryContent />
      </div>
    </BottomSheet>
  </Teleport>
</template>

<style scoped>
.ctx-group {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 0;
  border-radius: var(--radius-xs);
}
.ctx-group:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.ctx-trigger {
  display: inline-flex;
  justify-content: center;
  gap: var(--space-1);
  padding: var(--space-1);
  border: 0;
  background: transparent;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: background var(--duration-base) var(--ease-out);
}
.ctx-trigger:hover {
  background: var(--color-hover);
}
.ctx-trigger.open {
  background: var(--color-accent-soft);
}
.ctx-trigger.is-queued {
  padding-right: var(--space-1-5);
  padding-left: var(--space-1-5);
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
}
.ctx-queued-icon {
  color: var(--color-text-muted);
}
.ctx-trigger:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.ctx-card {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  right: calc(var(--composer-control-inset) + var(--composer-send-size) + var(--space-1));
  z-index: var(--z-dropdown);
  width: 268px;
  max-width: calc(100vw - var(--space-8));
  padding: var(--space-3);
  gap: var(--space-2);
  transform-origin: bottom center;
  font-family: var(--font-ui);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ctx-card.flip-down {
  top: calc(100% + var(--space-1));
  bottom: auto;
  transform-origin: top center;
}

.ctx-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.ctx-card-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.ctx-card-usage {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ctx-card {
  --menu-pop-shift: 2px;
}
.ctx-card.flip-down {
  --menu-pop-shift: -2px;
}

.m-ctx-sheet-body {
  padding: var(--space-1) var(--space-4) calc(var(--space-4) + var(--safe-bottom, 0px));
  font-family: var(--font-ui);
  color: var(--color-text);
}
</style>
