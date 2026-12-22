import { onBeforeUnmount, type Ref } from 'vue';
import { isImeKeyEvent } from '@moonshot-ai/app-ui';
import type { DiffViewLine } from '@moonshot-ai/app-core/client/types';
import { pickKey, pickOf, type CommentPick, type PickMode } from './commentRange';

const EDGE_PX = 32;
const MAX_SCROLL_PER_MS = 0.9;

interface Picking {
  mode: PickMode;
  lines: readonly DiffViewLine[];
  gutters: readonly HTMLElement[];
  anchor: number;
  head: number;
  button: HTMLElement;
  byKeyboard: boolean;
}

function buttonAt(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('.cdl-plus') : null;
}

function modeOf(button: HTMLElement): PickMode {
  if (!button.closest('.cdl-srow')) return 'unified';
  return button.classList.contains('cdl-plus-left') ? 'old' : 'new';
}

function cellsOf(gutter: HTMLElement, mode: PickMode): Element[] {
  if (mode === 'unified') return [gutter.parentElement!];
  return gutter.nextElementSibling ? [gutter, gutter.nextElementSibling] : [gutter];
}

export function useCommentRange(
  root: Ref<HTMLElement | undefined>,
  options: {
    runs: (mode: PickMode) => DiffViewLine[][];
    onPreview: (pick: CommentPick | null, byKeyboard: boolean) => void;
    onPick: (pick: CommentPick) => void;
  },
) {
  let picking: Picking | null = null;
  let marked = new Set<Element>();
  let pointerY = 0;
  let frame = 0;
  let frameTime = 0;
  let swallowClick = false;

  function pickNow({ lines, anchor, head, mode }: Picking): CommentPick {
    return pickOf(lines.slice(Math.min(anchor, head), Math.max(anchor, head) + 1), mode);
  }

  function paint(): void {
    const next = new Set<Element>();
    if (picking) {
      const { anchor, head, gutters, mode } = picking;
      for (let i = Math.min(anchor, head); i <= Math.max(anchor, head); i++) {
        for (const cell of cellsOf(gutters[i]!, mode)) next.add(cell);
      }
    }
    for (const cell of marked) if (!next.has(cell)) cell.removeAttribute('data-marking');
    for (const cell of next) if (!marked.has(cell)) cell.setAttribute('data-marking', '');
    marked = next;
    root.value?.querySelector('.cdl-gut[data-pick-head]')?.removeAttribute('data-pick-head');
    if (picking) picking.gutters[picking.head]!.setAttribute('data-pick-head', '');
  }

  function begin(button: HTMLElement, byKeyboard: boolean): void {
    stop();
    const mode = modeOf(button);
    const lines = options.runs(mode).find((run) => run.some((line) => pickKey(line, mode) === button.dataset.pick));
    if (!lines) return;
    const byKey = new Map<string, HTMLElement>();
    for (const item of root.value?.querySelectorAll<HTMLElement>('.cdl-plus') ?? []) {
      if (modeOf(item) === mode) byKey.set(item.dataset.pick!, item.parentElement!);
    }
    const gutters = lines.flatMap((line) => byKey.get(pickKey(line, mode)) ?? []);
    if (gutters.length !== lines.length) return;
    const anchor = lines.findIndex((line) => pickKey(line, mode) === button.dataset.pick);
    picking = { mode, lines, gutters, anchor, head: anchor, button, byKeyboard };
    options.onPreview(pickNow(picking), byKeyboard);
  }

  function stop(): void {
    window.removeEventListener('pointermove', onPointermove);
    window.removeEventListener('pointerup', onPointerup);
    window.removeEventListener('pointercancel', stop);
    window.removeEventListener('blur', stop);
    window.removeEventListener('keydown', onDragKeydown, true);
    cancelAnimationFrame(frame);
    frame = 0;
    root.value?.closest('.cp-list')?.removeAttribute('data-picking');
    if (!picking) return;
    const { byKeyboard } = picking;
    picking = null;
    paint();
    options.onPreview(null, byKeyboard);
  }

  function commit(): void {
    if (!picking) return;
    options.onPick(pickNow(picking));
    stop();
  }

  function moveHead(to: number): void {
    if (!picking) return;
    const head = Math.max(0, Math.min(picking.gutters.length - 1, to));
    if (head === picking.head) return;
    picking.head = head;
    paint();
    if (picking.byKeyboard) options.onPreview(pickNow(picking), true);
  }

  function headUnderPointer(): void {
    if (!picking) return;
    const { gutters } = picking;
    let low = 0;
    let high = gutters.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (gutters[middle]!.getBoundingClientRect().top <= pointerY) low = middle;
      else high = middle - 1;
    }
    moveHead(low);
  }

  function scrollAtEdge(now: number): void {
    const elapsed = Math.min(50, now - frameTime);
    frameTime = now;
    frame = requestAnimationFrame(scrollAtEdge);
    const list = root.value?.closest('.cp-list');
    if (!picking || !list) return;
    const view = list.getBoundingClientRect();
    const top = view.top + (root.value?.querySelector<HTMLElement>('.cfc-head')?.offsetHeight ?? 0);
    const above = top + EDGE_PX - pointerY;
    const below = pointerY - (view.bottom - EDGE_PX);
    const step = (depth: number): number => Math.ceil(Math.min(1, depth / EDGE_PX) * MAX_SCROLL_PER_MS * elapsed);
    if (above > 0 && picking.gutters[0]!.getBoundingClientRect().top < top) list.scrollTop -= step(above);
    else if (below > 0 && picking.gutters.at(-1)!.getBoundingClientRect().bottom > view.bottom) list.scrollTop += step(below);
    else return;
    headUnderPointer();
  }

  function onPointerdown(event: PointerEvent): void {
    swallowClick = false;
    const button = buttonAt(event.target);
    if (!button || event.button !== 0 || !event.isPrimary) return;
    begin(button, false);
    if (!picking) return;
    pointerY = event.clientY;
    window.addEventListener('pointermove', onPointermove);
    window.addEventListener('pointerup', onPointerup);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('keydown', onDragKeydown, true);
  }

  function onPointermove(event: PointerEvent): void {
    pointerY = event.clientY;
    headUnderPointer();
    if (frame !== 0 || !picking || picking.head === picking.anchor) return;
    root.value?.closest('.cp-list')?.setAttribute('data-picking', '');
    frameTime = performance.now();
    frame = requestAnimationFrame(scrollAtEdge);
  }

  function onPointerup(event: PointerEvent): void {
    if (picking && picking.head === picking.anchor && buttonAt(event.target) === picking.button) stop();
    else commit();
  }

  function onDragKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || isImeKeyEvent(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    swallowClick = true;
    stop();
  }

  function onMousedown(event: MouseEvent): void {
    if (event.button === 0 && buttonAt(event.target)) event.preventDefault();
  }

  function onClickCapture(event: MouseEvent): void {
    if (!buttonAt(event.target)) return;
    const ranged = picking?.byKeyboard === true && picking.head !== picking.anchor;
    if (!swallowClick && !ranged) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
    if (ranged) commit();
  }

  function onKeydown(event: KeyboardEvent): void {
    const button = buttonAt(event.target);
    if (!button) return;
    if (event.key === 'Escape' && picking?.byKeyboard) {
      stop();
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (picking?.button !== button) begin(button, true);
      if (!picking) return;
      moveHead(picking.head + (event.key === 'ArrowDown' ? 1 : -1));
      picking.gutters[picking.head]!.scrollIntoView({ block: 'nearest' });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onFocusout(): void {
    if (picking?.byKeyboard) stop();
  }

  onBeforeUnmount(stop);

  return { onPointerdown, onMousedown, onClickCapture, onKeydown, onFocusout };
}
