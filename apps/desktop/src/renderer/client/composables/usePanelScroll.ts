import { getCurrentInstance, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, onUnmounted, provide, ref, watch, type Ref } from 'vue';
import { TranscriptScrollKey, type RevealScroll, type TranscriptScrollHost } from '../../core/contracts';
import {
  createDomScrollAdapter,
  createScrollController,
  isUserScroll,
  LayoutModel,
  type ScrollAdapter,
  type ScrollOptions,
  type ScrollSnapshot,
  type ScrollState,
  type TranscriptLayout,
} from '../../core/lib';
import { createTranscriptHostRuntime } from './transcriptScrollHost';

const SNAPSHOT_LIMIT = 50;
const INPUT_EVENTS = ['wheel', 'pointerdown', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'keydown', 'scrollend'] as const;

export interface PanelScrollOptions {
  identity: () => string | null | undefined;
  snapshots?: Map<string, ScrollSnapshot>;
  applyLayout?: (layout: TranscriptLayout) => void;
  touch?: () => boolean;
  controller?: Partial<ScrollOptions>;
}

export interface PanelScroll extends RevealScroll {
  host: TranscriptScrollHost;
  scroller: Ref<HTMLElement | null>;
  dock: Ref<HTMLElement | null>;
  following: Readonly<Ref<boolean>>;
  showJump: Readonly<Ref<boolean>>;
  onScroll: () => void;
  onInput: (event: Event) => void;
  follow: (options?: { smooth?: boolean }) => void;
  hold: (el: HTMLElement, ms?: number) => void;
}

export function usePanelScroll(options: PanelScrollOptions): PanelScroll {
  const scroller = ref<HTMLElement | null>(null);
  const dock = ref<HTMLElement | null>(null);
  const following = ref(true);
  const showJump = ref(false);
  const model = new LayoutModel({ scope: options.identity() ?? 'panel' });
  const runtime = createTranscriptHostRuntime({ model, scroller, touch: options.touch });
  const { controller, host } = runtime;
  const snapshots = options.snapshots ?? new Map<string, ScrollSnapshot>();
  const published = { following: true, showJump: false };
  let adapter: ScrollAdapter | null = null;
  let userScrolls = 0;
  let bound: HTMLElement | null = null;
  let content: Element | null = null;
  let mutations: MutationObserver | null = null;
  let identity = options.identity() ?? null;
  let parked: ScrollSnapshot | null = identity === null ? null : snapshots.get(identity) ?? null;
  let deactivated = false;
  let inLayout = false;
  let publishFrame = 0;

  if (getCurrentInstance() !== null) provide(TranscriptScrollKey, host);

  function publish(): void {
    if (publishFrame) {
      cancelAnimationFrame(publishFrame);
      publishFrame = 0;
    }
    following.value = published.following;
    showJump.value = published.showJump;
  }

  function onChange(state: Readonly<ScrollState>): void {
    published.following = state.following;
    published.showJump = state.showJump;
    if (controller.value && bound?.isConnected) parked = controller.value.snapshot();
    if (!inLayout) publish();
    else if (!publishFrame) {
      publishFrame = requestAnimationFrame(() => {
        publishFrame = 0;
        publish();
      });
    }
    runtime.refreshListOnChange(inLayout);
  }

  function applyLayout(layout: TranscriptLayout): void {
    inLayout = true;
    queueMicrotask(() => {
      inLayout = false;
    });
    options.applyLayout?.(layout);
    runtime.applyListLayout();
  }

  function onInput(event: Event): void {
    if (bound && isUserScroll(event, bound)) userScrolls++;
    controller.value?.onInput(event);
  }

  function observeContent(): void {
    const next = bound?.firstElementChild ?? null;
    if (next === content) return;
    content = next;
    controller.value?.observeAux('tail', next instanceof HTMLElement ? next : null, 'panel-content');
  }

  function unbind(): void {
    controller.value?.dispose();
    controller.value = null;
    adapter = null;
    runtime.setAdapter(null);
    mutations?.disconnect();
    mutations = null;
    content = null;
    if (!bound) return;
    for (const type of INPUT_EVENTS) bound.removeEventListener(type, onInput);
    bound.style.overflowAnchor = '';
    bound = null;
  }

  function connect(): void {
    unbind();
    const el = deactivated ? null : scroller.value;
    if (!el) return;
    bound = el;
    el.style.overflowAnchor = 'none';
    for (const type of INPUT_EVENTS) el.addEventListener(type, onInput, { passive: true });
    adapter = createDomScrollAdapter({ scroller: el, model, list: runtime.listRoot, applyLayout });
    runtime.setAdapter(adapter);
    const next = createScrollController(adapter, { ...options.controller, onChange });
    controller.value = next;
    runtime.replayObserved(next);
    if (dock.value) next.observeAux('dock', dock.value);
    observeContent();
    if (typeof MutationObserver === 'function') {
      mutations = new MutationObserver(observeContent);
      mutations.observe(el, { childList: true });
    }
    next.restore(parked);
  }

  function live(): ScrollSnapshot | null {
    return controller.value && bound?.isConnected ? controller.value.snapshot() : parked;
  }

  function remember(key: string, snapshot: ScrollSnapshot | null): void {
    snapshots.delete(key);
    if (!snapshot) return;
    snapshots.set(key, snapshot);
    while (snapshots.size > SNAPSHOT_LIMIT) snapshots.delete(snapshots.keys().next().value!);
  }

  watch(scroller, connect, { flush: 'sync' });
  watch(dock, (el) => controller.value?.observeAux('dock', el), { flush: 'sync' });
  watch(() => options.identity() ?? null, (next) => {
    if (next === identity) return;
    if (identity !== null) remember(identity, live());
    identity = next;
    parked = next === null ? null : snapshots.get(next) ?? null;
    void nextTick(() => {
      if (identity === next) controller.value?.restore(parked);
    });
  });

  onMounted(() => {
    document.addEventListener('pointerup', onInput, true);
    document.addEventListener('pointercancel', onInput, true);
  });

  onDeactivated(() => {
    deactivated = true;
    unbind();
  });

  onActivated(() => {
    if (!deactivated) return;
    deactivated = false;
    connect();
  });

  onBeforeUnmount(() => {
    if (identity !== null) remember(identity, live());
  });

  onUnmounted(() => {
    document.removeEventListener('pointerup', onInput, true);
    document.removeEventListener('pointercancel', onInput, true);
    if (publishFrame) cancelAnimationFrame(publishFrame);
    unbind();
  });

  function onScroll(): void {
    runtime.runScroll();
  }

  function follow(followOptions?: { smooth?: boolean }): void {
    controller.value?.follow(followOptions);
  }

  function hold(el: HTMLElement, ms?: number): void {
    controller.value?.hold(el, ms);
  }

  function reveal(el: HTMLElement): void {
    const path = adapter?.pathOf(el);
    if (path) void controller.value?.navigate(path, { keepVisible: true });
  }

  return { host, scroller, dock, following, showJump, onScroll, onInput, follow, hold, reveal, userScrolls: () => userScrolls };
}
