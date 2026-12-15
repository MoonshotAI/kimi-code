import { nextTick, ref, watch, type Ref } from 'vue';
import type { ScrollSnapshot } from '@moonshot-ai/app-core/lib';

export const HAND_BACK_TIMEOUT_MS = 300;

export interface HandOffScroll {
  snapshot: () => ScrollSnapshot | null;
  restore: (snapshot: ScrollSnapshot) => void;
}

export interface BrowserChatLayerHandOffOptions {
  yielded: Readonly<Ref<boolean>>;
  sessionId: () => string;
  hostScroll: () => HandOffScroll | null;
  restoreLayerScroll: (snapshot: ScrollSnapshot) => void;
  afterPaint?: (run: () => void) => void;
  setTimer?: (run: () => void, ms: number) => void;
}

function afterNextPaint(run: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(run));
}

function startTimer(run: () => void, ms: number): void {
  setTimeout(run, ms);
}

export function useBrowserChatLayerHandOff(options: BrowserChatLayerHandOffOptions) {
  const { yielded, sessionId, hostScroll, restoreLayerScroll, afterPaint = afterNextPaint, setTimer = startTimer } = options;
  const hostCardShown = ref(yielded.value);
  const parked = ref(yielded.value);
  let layerScroll: { sessionId: string; snapshot: ScrollSnapshot } | null = null;
  let generation = 0;
  let handingBack: number | null = null;

  function handOver(): void {
    const turn = ++generation;
    handingBack = null;
    hostCardShown.value = true;
    const kept = layerScroll?.sessionId === sessionId() ? layerScroll.snapshot : null;
    void nextTick(() => {
      if (turn !== generation) return;
      if (kept !== null) hostScroll()?.restore(kept);
      afterPaint(() => {
        if (turn === generation) parked.value = true;
      });
    });
  }

  function handBack(): void {
    const turn = ++generation;
    const kept = hostScroll()?.snapshot() ?? null;
    if (kept !== null) restoreLayerScroll(kept);
    if (!parked.value) {
      hostCardShown.value = false;
      return;
    }
    parked.value = false;
    handingBack = turn;
    setTimer(() => finishHandBack(turn), HAND_BACK_TIMEOUT_MS);
  }

  function finishHandBack(turn: number): void {
    if (handingBack !== turn || turn !== generation) return;
    handingBack = null;
    hostCardShown.value = false;
  }

  watch(yielded, (now) => {
    if (now) handOver();
    else handBack();
  });

  return {
    hostCardShown,
    parked,
    noteLayerScroll(id: string, snapshot: ScrollSnapshot): void {
      layerScroll = { sessionId: id, snapshot };
    },
    notePresented(): void {
      if (handingBack !== null) finishHandBack(handingBack);
    },
  };
}
