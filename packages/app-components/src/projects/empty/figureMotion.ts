import { onBeforeUnmount, onMounted, readonly, ref, type Ref } from 'vue';

const FIRST_TURN_MS = 700;
const NEXT_TURN_MS = 500;

interface Figure {
  hadTurn: boolean;
  start: () => void;
}

const waiting: Figure[] = [];
let current: Figure | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function giveTurn(delay: number): void {
  if (current !== undefined || timer !== undefined || waiting.length === 0) return;
  timer = setTimeout(() => {
    timer = undefined;
    current = waiting.shift();
    current?.start();
  }, delay);
}

function endTurn(figure: Figure): void {
  const at = waiting.indexOf(figure);
  if (at >= 0) waiting.splice(at, 1);
  if (current !== figure) return;
  current = undefined;
  giveTurn(NEXT_TURN_MS);
}

function endRound(): void {
  for (const figure of waiting) figure.hadTurn = true;
  waiting.length = 0;
  clearTimeout(timer);
  timer = undefined;
}

export function useFigureMotion(
  root: Readonly<Ref<HTMLElement | null>>,
  takesTurns: () => boolean,
): { moving: Readonly<Ref<boolean>>; onLoopEnd: () => void } {
  const moving = ref(false);
  let visible = false;
  let pointed = false;
  let area: HTMLElement | null = null;
  let observer: IntersectionObserver | undefined;
  let still: MediaQueryList | undefined;
  const figure: Figure = {
    hadTurn: false,
    start: () => {
      figure.hadTurn = true;
      moving.value = true;
    },
  };

  function update(): void {
    if (!visible || still?.matches === true) {
      moving.value = false;
      endTurn(figure);
    } else if (!takesTurns()) moving.value = true;
    else if (!figure.hadTurn && current !== figure && !waiting.includes(figure)) {
      waiting.push(figure);
      giveTurn(FIRST_TURN_MS);
    }
  }

  function onLoopEnd(): void {
    if (!takesTurns()) return;
    if (!pointed) moving.value = false;
    endTurn(figure);
  }

  function onEnter(): void {
    pointed = true;
    if (!visible || still?.matches === true || !takesTurns()) return;
    endRound();
    figure.hadTurn = true;
    moving.value = true;
  }

  function onLeave(): void {
    pointed = false;
  }

  onMounted(() => {
    const el = root.value;
    if (el === null || typeof IntersectionObserver === 'undefined') return;
    still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    still?.addEventListener('change', update);
    area = el.closest<HTMLElement>('[data-figure-area]') ?? el;
    area.addEventListener('pointerenter', onEnter);
    area.addEventListener('pointerleave', onLeave);
    observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting === true;
      update();
    });
    observer.observe(el);
  });

  onBeforeUnmount(() => {
    observer?.disconnect();
    still?.removeEventListener('change', update);
    area?.removeEventListener('pointerenter', onEnter);
    area?.removeEventListener('pointerleave', onLeave);
    endTurn(figure);
  });

  return { moving: readonly(moving), onLoopEnd };
}
