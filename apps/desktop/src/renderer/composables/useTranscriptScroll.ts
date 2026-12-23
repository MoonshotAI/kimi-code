import { computed, nextTick, watch, type ComponentPublicInstance, type Ref } from 'vue';
import { isEditableTarget, scrollKeyDirection, type ScrollSnapshot } from '../core/lib';
import { TRANSCRIPT_DOCK_FADE_PX, useTranscriptScroll } from '../client/composables';
import type { ChatTurn } from '../types';

export interface TranscriptScrollBindingOptions {
  sessionId: () => string | undefined;
  mobile: () => boolean | undefined;
  dockOverlaysContent: () => boolean;
  jumpShowDistance: (viewportHeight: number) => number;
  turns: Readonly<Ref<readonly ChatTurn[]>>;
  hasMoreMessages: Readonly<Ref<boolean>>;
  loadingMore: Readonly<Ref<boolean>>;
  conversationTocItems: Readonly<Ref<readonly { id: string }[]>>;
  loadOlderMessages: (sessionId: string) => Promise<unknown>;
  keyScrollBlocked: (event: KeyboardEvent) => boolean;
}

export function toHtmlEl(el: Element | ComponentPublicInstance | null): HTMLElement | null {
  if (el instanceof HTMLElement) return el;
  if (el && '$el' in el && el.$el instanceof HTMLElement) return el.$el;
  return null;
}

export interface ScrollKeeper {
  snapshot: () => ScrollSnapshot | null;
  restore: (snapshot: ScrollSnapshot | null) => void;
}

export function keepScrollWhileHidden(hidden: Readonly<Ref<boolean>>, scroll: ScrollKeeper): ScrollKeeper {
  let kept: ScrollSnapshot | null = null;
  watch(hidden, (now) => {
    if (now) kept = scroll.snapshot();
  });
  watch(hidden, (now) => {
    if (now || kept === null) return;
    scroll.restore(kept);
    kept = null;
  }, { flush: 'post' });
  return {
    snapshot: () => (hidden.value ? kept : scroll.snapshot()),
    restore: (snapshot) => {
      if (hidden.value) kept = snapshot;
      else scroll.restore(snapshot);
    },
  };
}

export function useTranscriptScrollBinding(options: TranscriptScrollBindingOptions) {
  const {
    sessionId,
    mobile,
    dockOverlaysContent,
    jumpShowDistance,
    turns,
    hasMoreMessages,
    loadingMore,
    conversationTocItems,
    loadOlderMessages,
    keyScrollBlocked,
  } = options;

  const scroll = useTranscriptScroll({ sessionId, touch: () => mobile() === true, dockOverlaysContent, controller: { jumpShowDistance } });
  const loadingOlder = new Set<string>();

  const contentWrapStyle = computed(() => ({ paddingBottom: `${scroll.dockHeight.value + TRANSCRIPT_DOCK_FADE_PX}px` }));
  const chatDockStyle = computed(() => ({ '--panes-scrollbar-width': `${scroll.scrollbarWidth.value}px` }));

  const turnQuestionIds = computed(() => {
    const result = new Map<string, string>();
    let questionId: string | null = null;
    for (const turn of turns.value) {
      if (turn.role === 'user') questionId = turn.id;
      if (questionId !== null) result.set(turn.id, questionId);
    }
    return result;
  });

  const activeTurnId = computed<string | null>(() => {
    const items = conversationTocItems.value;
    if (items.length === 0) return null;
    if (scroll.following.value) return items[items.length - 1]!.id;
    const key = scroll.activeRowKey.value;
    return (key === null ? undefined : turnQuestionIds.value.get(key)) ?? items[0]!.id;
  });

  function bindChatPane(el: Element | ComponentPublicInstance | null): void {
    const node = toHtmlEl(el);
    if (node === scroll.scroller.value) return;
    scroll.bindScroller(node);
  }

  function onTranscriptKeyDown(event: KeyboardEvent): void {
    if (
      scrollKeyDirection(event) !== 0 &&
      !event.defaultPrevented && !keyScrollBlocked(event) && !isEditableTarget(event.target) &&
      event.target instanceof Element &&
      (scroll.scroller.value?.contains(event.target) || event.target === document.body) &&
      (event.key !== ' ' || !event.target.closest('button, a[href], select, summary, [role="button"]'))
    ) {
      scroll.onInput(event);
    }
  }

  function revealTranscriptRange(range: Range): void {
    const clampWrap = range.startContainer.parentElement?.closest('.u-text-wrap.is-clamped');
    if (clampWrap) {
      clampWrap.querySelector<HTMLElement>('.u-text-toggle')?.click();
      void nextTick(() => scroll.revealRange(range));
      return;
    }
    scroll.revealRange(range);
  }

  function followAfterUserAction(): void {
    scroll.follow({ smooth: true });
  }

  async function handleLoadOlderMessages(): Promise<void> {
    const sid = sessionId();
    if (!sid || loadingMore.value || loadingOlder.has(sid) || !hasMoreMessages.value) return;
    const preserveScroller = mobile() === true ? scroll.scroller.value : null;
    const heightBefore = preserveScroller?.scrollHeight ?? 0;
    const topBefore = preserveScroller?.scrollTop ?? 0;
    loadingOlder.add(sid);
    try {
      await loadOlderMessages(sid);
      if (preserveScroller && preserveScroller === scroll.scroller.value) {
        await nextTick();
        if (sessionId() !== sid) return;
        const addedHeight = preserveScroller.scrollHeight - heightBefore;
        if (addedHeight > 0) {
          preserveScroller.scrollTop = topBefore + addedHeight;
          scroll.onScroll();
        }
      }
    } finally {
      loadingOlder.delete(sid);
    }
  }

  return {
    panesRef: scroll.scroller,
    dockRef: scroll.dock,
    bindChatPane,
    bindDock: scroll.bindDock,
    following: scroll.following,
    showPill: scroll.showJump,
    panesScrolling: scroll.scrolling,
    dockHeight: scroll.dockHeight,
    contentWrapStyle,
    chatDockStyle,
    activeTurnId,
    onPanesScroll: scroll.onScroll,
    onPanesWheel: scroll.onInput,
    onPanesPointerDown: scroll.onInput,
    onPanesTouchStart: scroll.onInput,
    onPanesTouchMove: scroll.onInput,
    onTranscriptKeyDown,
    scrollToBottom: (smooth = false) => scroll.follow({ smooth }),
    scrollToTurn: scroll.navigateToTurn,
    scrollSnapshot: scroll.snapshot,
    restoreScroll: scroll.restore,
    revealTranscriptRange,
    followAfterUserAction,
    handleLoadOlderMessages,
  };
}
