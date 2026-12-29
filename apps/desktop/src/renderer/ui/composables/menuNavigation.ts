import { isImeKeyEvent } from './imeComposition';

export function menuNavigationIndex(key: string, shiftKey: boolean, index: number, count: number): number | null {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(key)) return null;
  if (count === 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const direction = key === 'ArrowUp' || (key === 'Tab' && shiftKey) ? -1 : 1;
  if (index < 0) return direction === -1 ? count - 1 : 0;
  return (index + direction + count) % count;
}

export interface FocusableMenuItem {
  focus(): void;
}

export interface MenuFocusableContainer {
  readonly ownerDocument?: { readonly activeElement?: unknown };
  querySelectorAll(selector: string): Iterable<FocusableMenuItem>;
}

export function focusMenuContainerItem(
  container: MenuFocusableContainer | null | undefined,
  key: string,
  shiftKey = false,
): boolean {
  if (!container) return false;
  const items = Array.from(container.querySelectorAll('.ui-menu-item:not(:disabled)'));
  const active = container.ownerDocument?.activeElement;
  const current = items.findIndex((item) => item === active);
  const next = menuNavigationIndex(key, shiftKey, current, items.length);
  if (next === null || next < 0) return false;
  items[next]?.focus();
  return true;
}

export interface MenuKeydownHandlers {
  close: (options: { restoreFocus: boolean }) => void;
  moveActive: (delta: 1 | -1) => void;
  moveEdge: (edge: 'Home' | 'End') => void;
  activate: () => void;
  activateOnSpace?: boolean;
  blockPageKeys?: boolean;
}

export function handleMenuKeydown(event: KeyboardEvent, handlers: MenuKeydownHandlers): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    handlers.close({ restoreFocus: true });
    return;
  }
  if (event.key === 'Tab') {
    handlers.close({ restoreFocus: false });
    return;
  }
  if (event.defaultPrevented) return;
  const inInput = event.target instanceof HTMLInputElement;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    handlers.moveActive(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    handlers.moveActive(-1);
  } else if (event.key === 'Enter' || (handlers.activateOnSpace === true && event.key === ' ' && !inInput)) {
    event.preventDefault();
    handlers.activate();
  } else if (handlers.blockPageKeys === true && (event.key === 'PageUp' || event.key === 'PageDown')) {
    event.preventDefault();
  } else if ((event.key === 'Home' || event.key === 'End') && !inInput) {
    event.preventDefault();
    handlers.moveEdge(event.key);
  }
}

export function resolveRovingIndex(
  key: string,
  index: number,
  count: number,
  isDisabled: (index: number) => boolean,
  axis: 'horizontal' | 'both' = 'both',
): number | null {
  if (count === 0) return null;
  let from = index;
  let delta: number;
  if ((axis === 'both' && key === 'ArrowDown') || key === 'ArrowRight') delta = 1;
  else if ((axis === 'both' && key === 'ArrowUp') || key === 'ArrowLeft') delta = -1;
  else if (key === 'Home') {
    from = -1;
    delta = 1;
  } else if (key === 'End') {
    from = 0;
    delta = -1;
  } else return null;
  for (let step = 1; step <= count; step += 1) {
    const next = (from + delta * step + count * step) % count;
    if (!isDisabled(next)) return next;
  }
  return null;
}
