<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import { Icon, openMenuCount, StatusDot } from '../../ui';
import { initServerAuth } from '../../core/lib';
import type { FilePreviewRequest } from '../../core/client';
import { useKimiWebClient } from '../../client/client';
import { useSessionRoute } from '../../client/composables/useSessionSelection';
import { approvalsStore } from '../../client/stores';
import { panelApiKey, type PanelApi } from '../../client/panel';
import { BrowserFaviconSourceKey, ComposerMenusFollowViewportKey } from '../../features';
import type {
  BrowserChatLayerCommand,
  BrowserChatLayerEvent,
  BrowserChatLayerFavicons,
  BrowserChatLayerPaneAction,
  BrowserChatLayerSessionAction,
  BrowserChatLayerViewModel,
} from '../../../shared/browser-chat-layer';
import {
  floatingChatRectOrigin,
  FLOATING_CHAT_MINIMIZE_MS,
  FLOATING_CHAT_MINIMIZED_SCALE,
  type FloatingChatResizeHandle,
} from '../../composables/floatingChatLayout';
import { createOrderedArgSender, decodeBrowserChatLayerArgs } from '../../composables/browserChatLayerPane';
import { useBrowserChatLayerPlacement } from '../../composables/browserChatLayerPlacement';
import { provideTranscriptServices } from '../../composables/provideTranscriptServices';
import { confineViewport } from '../../lib/visibleViewport';
import { createBrowserFaviconSource } from '../../lib/browserFavicons';
import ConversationPane from '../chat/ConversationPane.vue';
import FloatingChatChrome from '../chat/FloatingChatChrome.vue';

interface ChatLayerBridge {
  ready: () => void;
  send: (event: BrowserChatLayerEvent) => void;
  onView: (cb: (view: BrowserChatLayerViewModel) => void) => () => void;
  onCommand: (cb: (command: BrowserChatLayerCommand) => void) => () => void;
  favicons?: () => Promise<BrowserChatLayerFavicons>;
}

const bridge = (window as { kimiChatLayer?: ChatLayerBridge }).kimiChatLayer ?? null;
const { t } = useI18n();
initServerAuth();
const client = useKimiWebClient();
const {
  activeSessionId,
  status,
  planMode,
  working,
  queued,
  loadMoreMessagesError,
} = client;
const { pendingQuestionActions, pendingApprovalActions } = storeToRefs(approvalsStore());
const view = ref<BrowserChatLayerViewModel | null>(null);
const placement = useBrowserChatLayerPlacement(view, () => send({ type: 'layout-stale' }));
const setVisibleViewport = confineViewport();
watch(placement, (next) => setVisibleViewport(next?.size ?? null), { immediate: true });
const cardEl = ref<HTMLElement | null>(null);
const paneRef = ref<InstanceType<typeof ConversationPane> | null>(null);
const loaded = ref(false);
let stopView: (() => void) | null = null;
let stopCommands: (() => void) | null = null;
let observer: ResizeObserver | null = null;

function send(event: BrowserChatLayerEvent): void {
  bridge?.send(event);
}

const sendPaneAction = createOrderedArgSender<BrowserChatLayerPaneAction>((encoded, name) => send({ type: 'pane-action', name, args: encoded }));

function forward(name: BrowserChatLayerPaneAction, ...args: unknown[]): void {
  sendPaneAction(args, name);
}

const forwardingPanelApi: PanelApi = {
  openFile: (req: FilePreviewRequest) => forward('panel.openFile', req),
  openAgent: (id) => forward('panel.openAgent', id),
  openTurnDiff: (payload) => forward('panel.openTurnDiff', payload),
  openCompaction: (target) => forward('panel.openCompaction', target),
  isCompactionOpen: () => false,
  openDiff: () => forward('panel.openDiff'),
  openBtw: () => forward('panel.openBtw'),
  openTerm: () => forward('panel.openTerm'),
  isVisible: () => true,
  isExpanded: () => true,
  activeTabType: () => 'browser',
  activeTabPurePreview: () => false,
  pfcHost: () => null,
  togglePanel: () => forward('panel.togglePanel'),
};

provide(panelApiKey, forwardingPanelApi);
const loadFavicons = bridge?.favicons;
if (loadFavicons !== undefined) provide(BrowserFaviconSourceKey, createBrowserFaviconSource(async () => ({ history: await loadFavicons() })));
provide(ComposerMenusFollowViewportKey, true);
provideTranscriptServices(client, (path, kind) => {
  paneRef.value?.insertComposerPathMention(path, kind);
});

let cardAnimation: Animation | null = null;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function playCard(keyframes: Keyframe[], fill: FillMode): void {
  cardAnimation?.cancel();
  cardAnimation = null;
  const el = cardEl.value;
  const current = placement.value;
  if (el === null || current === null || view.value === null || prefersReducedMotion() || typeof el.animate !== 'function') return;
  el.style.transformOrigin = floatingChatRectOrigin(current.frame, current.size.height, view.value.content.align);
  cardAnimation = el.animate(keyframes, { duration: FLOATING_CHAT_MINIMIZE_MS, easing: 'ease-out', fill });
}

const hiddenCard: Keyframe = { opacity: 0, transform: `scale(${FLOATING_CHAT_MINIMIZED_SCALE})` };
const shownCard: Keyframe = { opacity: 1, transform: 'none' };

watch(() => view.value?.mode, async (mode, previous) => {
  if (mode === 'minimizing' && previous === 'card') {
    playCard([shownCard, hiddenCard], 'forwards');
    return;
  }
  if (mode === 'card' && (previous === 'button' || previous === 'minimizing')) {
    await nextTick();
    playCard([hiddenCard, shownCard], 'none');
  }
});

function capture(event: PointerEvent): void {
  const target = event.currentTarget;
  if (target instanceof HTMLElement) target.setPointerCapture(event.pointerId);
}

let screenToHost: { x: number; y: number } | null = null;

function hostPoint(event: PointerEvent): { x: number; y: number } {
  if (screenToHost !== null) return { x: event.screenX + screenToHost.x, y: event.screenY + screenToHost.y };
  const origin = placement.value?.origin ?? { x: 0, y: 0 };
  return { x: origin.x + event.clientX, y: origin.y + event.clientY };
}

function trackPointer(event: PointerEvent): { x: number; y: number } {
  screenToHost = null;
  const point = hostPoint(event);
  screenToHost = { x: point.x - event.screenX, y: point.y - event.screenY };
  return point;
}

function onDragStart(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  capture(event);
  const frame = placement.value?.frame;
  send({
    type: 'drag-start',
    ...trackPointer(event),
    offsetX: event.clientX - (frame?.left ?? 0),
    offsetY: event.clientY - (frame?.top ?? 0),
  });
}

function onButtonKeyClick(event: MouseEvent): void {
  if (event.detail === 0) send({ type: 'restore' });
}

function onResizeStart(event: PointerEvent, handle: FloatingChatResizeHandle): void {
  if (event.button !== 0) return;
  event.preventDefault();
  capture(event);
  send({ type: 'resize-start', ...trackPointer(event), handle: { ...handle } });
}

function onPointerMove(event: PointerEvent): void {
  send({ type: 'pointer-move', ...hostPoint(event) });
}

function onPointerUp(event: PointerEvent): void {
  send({ type: 'pointer-end', ...hostPoint(event), cancelled: event.type !== 'pointerup' });
  screenToHost = null;
}

function onSessionAction(action: BrowserChatLayerSessionAction): void {
  send({ type: 'session-action', action });
}

function onSessionRename(title: string): void {
  send({ type: 'session-rename', title: title.slice(0, 512) });
}

let hit = false;
let pressed = false;
let lastPointer: { x: number; y: number } | null = null;

function interactive(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target !== document.documentElement && target !== document.body && target.id !== 'app' && !target.classList.contains('bcl-stage');
}

function reportHit(next: boolean): void {
  if (next && hit) return;
  hit = next;
  send({ type: 'pointer-hit', hit: next });
}

function onWindowPointer(event: PointerEvent): void {
  if (event.type === 'pointerdown') {
    pressed = true;
    if (interactive(event.target)) send({ type: 'press' });
  }
  else if (event.type === 'pointerup' || event.type === 'pointercancel') pressed = false;
  lastPointer = { x: event.clientX, y: event.clientY };
  reportHit(pressed || interactive(event.target));
}

function onPointerLeave(): void {
  lastPointer = null;
  if (!pressed) reportHit(false);
}

function recheckHit(): void {
  if (pressed || lastPointer === null) return;
  reportHit(interactive(document.elementFromPoint(lastPointer.x, lastPointer.y)));
}

const POINTER_EVENTS = ['pointermove', 'pointerdown', 'pointerup', 'pointercancel'] as const;

let chromeMenuOpen = false;
let dockPanelOpen = false;
let dockObserver: MutationObserver | null = null;

function syncMenuOpen(): void {
  send({ type: 'menu-open', open: chromeMenuOpen || dockPanelOpen || openMenuCount.value > 0 });
}

function onMenuOpen(open: boolean): void {
  chromeMenuOpen = open;
  syncMenuOpen();
}

watch(openMenuCount, syncMenuOpen);

const frameStyle = computed(() => {
  const frame = placement.value?.frame;
  if (frame === undefined) return undefined;
  return {
    left: `${frame.left}px`,
    top: `${frame.top}px`,
    width: `${frame.width}px`,
    height: `${frame.height}px`,
  };
});

const cardClipping = computed(() => {
  const frame = placement.value?.frame;
  const content = view.value?.content;
  return frame !== undefined && content !== undefined && frame.width < content.width - 0.5;
});

const cardStyle = computed(() => {
  const content = view.value?.content;
  if (content === undefined) return frameStyle.value;
  return { ...frameStyle.value, '--bcl-content-width': `${content.width}px` };
});


function runCommand(command: BrowserChatLayerCommand): void {
  const pane = paneRef.value;
  if (pane === null) return;
  const method = pane[command.method] as (...args: unknown[]) => unknown;
  method(...decodeBrowserChatLayerArgs(command.args));
}

function syncSession(): void {
  const current = view.value;
  if (!loaded.value || current === null) return;
  const target = current.sessionId;
  if (target === (activeSessionId.value ?? '')) return;
  if (target === '') useSessionRoute().openDraft();
  else void client.selectSession(target, { urlMode: 'none', skipTrack: true });
}

watch(() => view.value?.sessionId, syncSession);
watch(loaded, syncSession);

watch(
  () => {
    const pane = paneRef.value;
    if (pane === null) return null;
    return { composerEmpty: pane.isComposerEmpty(), insertable: pane.hasInsertableComposer(), popupOpen: pane.composerPopupOpen() };
  },
  (state) => {
    if (state !== null) send({ type: 'pane-state', ...state });
  },
  { flush: 'post', deep: true },
);

watch(cardEl, (el) => {
  observer?.disconnect();
  observer = null;
  if (el === null) return;
  observer = new ResizeObserver(() => {
    if (view.value?.state === 'collapsed') send({ type: 'content-height', height: el.offsetHeight });
  });
  observer.observe(el);
});

watch(
  () => [view.value?.state, view.value?.frame.height, cardEl.value] as const,
  ([state, frameHeight, el]) => {
    if (state !== 'collapsed' || el === null) return;
    const height = el.offsetHeight;
    if (Math.ceil(height) !== frameHeight) send({ type: 'content-height', height });
  },
  { flush: 'post' },
);

watch(placement, recheckHit, { flush: 'post' });

let scrollReport: number | null = null;

function reportScroll(): void {
  if (scrollReport !== null) return;
  scrollReport = requestAnimationFrame(() => {
    scrollReport = null;
    const current = view.value;
    const snapshot = paneRef.value?.scrollSnapshot() ?? null;
    if (current === null || current.parked || snapshot === null) return;
    send({ type: 'scroll', sessionId: current.sessionId, snapshot });
  });
}

watch(
  () => view.value?.parked,
  (parked, wasParked) => {
    if (parked) hit = false;
    if (parked !== false || wasParked !== true) return;
    requestAnimationFrame(() => requestAnimationFrame(() => send({ type: 'presented' })));
  },
  { flush: 'post' },
);

function releaseButtonFocus(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLButtonElement) focused.blur();
}

onMounted(() => {
  for (const type of POINTER_EVENTS) window.addEventListener(type, onWindowPointer, true);
  document.documentElement.addEventListener('mouseleave', onPointerLeave);
  window.addEventListener('blur', releaseButtonFocus);
  document.addEventListener('scroll', reportScroll, true);
  stopView = bridge?.onView((next) => { view.value = next; }) ?? null;
  stopCommands = bridge?.onCommand(runCommand) ?? null;
  const dock = cardEl.value?.querySelector('.chat-dock');
  if (dock) {
    dockObserver = new MutationObserver(() => {
      const next = dock.querySelector('.dock-work-panel') !== null;
      if (next === dockPanelOpen) return;
      dockPanelOpen = next;
      syncMenuOpen();
    });
    dockObserver.observe(dock, { childList: true });
  }
  bridge?.ready();
  void client.load().then(() => { loaded.value = true; });
});

onBeforeUnmount(() => {
  for (const type of POINTER_EVENTS) window.removeEventListener(type, onWindowPointer, true);
  document.documentElement.removeEventListener('mouseleave', onPointerLeave);
  window.removeEventListener('blur', releaseButtonFocus);
  document.removeEventListener('scroll', reportScroll, true);
  if (scrollReport !== null) cancelAnimationFrame(scrollReport);
  stopView?.();
  stopCommands?.();
  observer?.disconnect();
  dockObserver?.disconnect();
});
</script>

<template>
  <div v-if="view" class="bcl-stage" :class="{ parked: view.parked }">
    <Transition name="bcl-button">
    <button
      v-if="view.mode === 'button'"
      type="button"
      class="bcl-button"
      :style="frameStyle"
      :aria-label="t('layout.floatingChatRestore')"
      :title="t('layout.floatingChatRestoreHint')"
      @pointerdown="onDragStart"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @click="onButtonKeyClick"
    >
      <Icon name="message" />
      <span v-if="view.running" class="bcl-live" aria-hidden="true"><StatusDot status="running" /></span>
    </button>
    </Transition>
    <div v-if="view.mode !== 'button'" ref="cardEl" class="bcl-card" :class="[`align-${view.content.align}`, { collapsed: view.state === 'collapsed', clipping: cardClipping }]" :style="cardStyle">
      <ConversationPane
        ref="paneRef"
        class="bcl-pane"
        :floating="view.state"
        :session-id="activeSessionId"
        :supports-reply-feedback="false"
        :status="status"
        :plan-mode="planMode"
        :pending-question-actions="pendingQuestionActions"
        :pending-approval-actions="pendingApprovalActions"
        :queued="queued"
        :working="working"
        :loading-more-error="loadMoreMessagesError"
        main-view="chat"
        right-panel-open
        @select-workspace="forward('selectWorkspace', $event)"
        @add-workspace="forward('addWorkspace')"
        @open-pr="forward('openPr', $event)"
        @open-diff="forward('openDiff', $event)"
        @activate-tab="forward('activateTab', $event)"
        @open-tab="forward('openTab', $event)"
        @show-tabs="forward('showTabs')"
        @submit="forward('submit', $event)"
        @steer="forward('steer', $event)"
        @login="forward('login')"
        @command="forward('command', $event)"
        @interrupt="forward('interrupt')"
        @continue="forward('continue')"
        @steer-queued="forward('steerQueued', $event)"
        @toggle-pin="forward('togglePin', $event)"
        @pick-model="forward('pickModel')"
        @configure-model="forward('configureModel')"
        @open-media="forward('openMedia', $event)"
        @edit-message="forward('editMessage', $event)"
        @quote-action="forward('quoteAction', $event)"
        @screenshot="forward('screenshot')"
      >
        <template #floating>
          <FloatingChatChrome
            :state="view.state"
            :title="view.title || t('layout.floatingChatAria')"
            :session="view.session"
            :running="view.running"
            :handles="view.handles"
            @drag-start="onDragStart"
            @resize-start="onResizeStart"
            @pointer-move="onPointerMove"
            @pointer-up="onPointerUp"
            @minimize="send({ type: 'minimize' })"
            @session-action="onSessionAction"
            @rename="onSessionRename"
            @menu-open="onMenuOpen"
          />
        </template>
      </ConversationPane>
    </div>
  </div>
</template>

<style scoped>
:global(html),
:global(body),
:global(#app) {
  background: transparent !important;
  overflow: clip;
}
.bcl-stage {
  position: fixed;
  inset: 0;
}
.bcl-stage.parked {
  visibility: hidden;
}
.bcl-card {
  position: absolute;
}
.bcl-card.clipping {
  overflow: hidden;
  border-radius: var(--radius-composer);
  corner-shape: var(--corner-shape-composer);
}
.bcl-card.collapsed {
  height: auto !important;
}
.bcl-card :deep(.bcl-pane) {
  position: absolute;
  top: 0;
  bottom: 0;
  width: var(--bcl-content-width, 100%);
  height: 100%;
  box-shadow: none;
}
.bcl-card.align-left :deep(.bcl-pane) {
  left: 0;
}
.bcl-card.align-right :deep(.bcl-pane) {
  right: 0;
}
.bcl-card.align-center :deep(.bcl-pane) {
  left: 50%;
  transform: translateX(-50%);
}
.bcl-card.collapsed :deep(.bcl-pane) {
  position: relative;
  left: auto;
  right: auto;
  height: auto;
  transform: none;
}
.bcl-card.collapsed {
  display: flex;
  align-items: flex-start;
}
.bcl-card.collapsed.align-right {
  justify-content: flex-end;
}
.bcl-card.collapsed.align-center {
  justify-content: center;
}
.bcl-card.collapsed :deep(.bcl-pane) {
  flex: none;
}
.bcl-button {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  box-sizing: border-box;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-bg);
  color: var(--color-text);
  cursor: pointer;
  touch-action: none;
  user-select: none;
}
.bcl-button:active {
  cursor: grabbing;
}
.bcl-button-enter-active,
.bcl-button-leave-active {
  transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.bcl-button-enter-from,
.bcl-button-leave-to {
  opacity: 0;
  transform: scale(0.5);
}
.bcl-live {
  position: absolute;
  top: 2px;
  right: 2px;
  display: flex;
}
</style>
