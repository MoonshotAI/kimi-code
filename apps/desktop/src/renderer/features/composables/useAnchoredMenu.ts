import { nextTick, onScopeDispose, ref, type Ref } from 'vue';
import { menuNavigationIndex } from '../../ui';

interface AnchoredMenuEl {
  el?: HTMLElement | null;
}

const GAP = 4;
const VIEWPORT_MARGIN = 8;

interface PlaceOptions {
  flipAboveGap?: number;
  alignRightTo?: number;
}

export function useAnchoredMenu(
  menuRef: Ref<AnchoredMenuEl | null | undefined>,
  additionalMenuRef?: Ref<AnchoredMenuEl | null | undefined>,
  options: { followSize?: boolean; keepOpenOnResize?: boolean } = {},
) {
  const open = ref(false);
  const menuStyle = ref<Record<string, string>>({});
  let trigger: HTMLElement | null = null;
  let sizeObserver: ResizeObserver | null = null;
  let returnFocus: HTMLElement | undefined;
  let anchoredRight = false;

  function removeListeners(): void {
    document.removeEventListener('mousedown', onDocMouseDown);
    document.removeEventListener('keydown', onOutsideKeyDown, true);
    document.removeEventListener('keydown', onDocKeyDown);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('blur', close);
  }

  function addListeners(): void {
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onOutsideKeyDown, true);
    document.addEventListener('keydown', onDocKeyDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', close);
  }

  function stopFollowingSize(): void {
    sizeObserver?.disconnect();
    sizeObserver = null;
  }

  function close(): void {
    if (!open.value) return;
    open.value = false;
    trigger = null;
    stopFollowingSize();
    removeListeners();
  }

  function onResize(): void {
    if (!options.keepOpenOnResize || trigger === null || !trigger.isConnected) {
      close();
      return;
    }
    const r = trigger.getBoundingClientRect();
    void place(r.left, r.bottom + GAP, {
      flipAboveGap: r.height + GAP * 2,
      alignRightTo: anchoredRight ? r.right : undefined,
    });
  }

  function onDocMouseDown(e: MouseEvent): void {
    const target = e.target as Node;
    if (menuRef.value?.el?.contains(target) === true) return;
    if (additionalMenuRef?.value?.el?.contains(target) === true) return;
    if (trigger !== null && trigger.contains(target)) return;
    close();
  }

  function onDocKeyDown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    close();
  }

  function onOutsideKeyDown(e: KeyboardEvent): void {
    const target = e.target as Node;
    if (menuRef.value?.el?.contains(target) === true) return;
    if (additionalMenuRef?.value?.el?.contains(target) === true) return;
    onDocKeyDown(e);
  }

  async function place(x: number, y: number, opts?: PlaceOptions): Promise<void> {
    if (!open.value) {
      open.value = true;
      addListeners();
    }
    await nextTick();
    position(x, y, opts);
    if (options.followSize !== true || typeof ResizeObserver === 'undefined') return;
    stopFollowingSize();
    const menu = menuRef.value?.el;
    if (!open.value || !menu) return;
    sizeObserver = new ResizeObserver(() => position(x, y, opts));
    sizeObserver.observe(menu);
  }

  function position(x: number, y: number, opts?: PlaceOptions): void {
    const menu = menuRef.value?.el;
    const menuH = menu?.offsetHeight ?? 0;
    const menuW = menu?.offsetWidth ?? 0;
    let top = y;
    let flipped = false;
    if (top + menuH > window.innerHeight - VIEWPORT_MARGIN) {
      const above = y - menuH - (opts?.flipAboveGap ?? 0);
      top = Math.max(VIEWPORT_MARGIN, options.followSize === true && above < VIEWPORT_MARGIN ? window.innerHeight - VIEWPORT_MARGIN - menuH : above);
      flipped = true;
    }
    let left = opts?.alignRightTo !== undefined ? opts.alignRightTo - menuW : x;
    if (left + menuW > window.innerWidth - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, window.innerWidth - menuW - VIEWPORT_MARGIN);
    }
    if (left < VIEWPORT_MARGIN) {
      left = VIEWPORT_MARGIN;
    }
    const originX = opts?.alignRightTo !== undefined ? 'right' : 'left';
    menuStyle.value = {
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      transformOrigin: flipped ? `bottom ${originX}` : `top ${originX}`,
      '--menu-pop-shift': flipped ? '2px' : '-2px',
    };
  }

  async function show(e: MouseEvent): Promise<void> {
    trigger = e.currentTarget as HTMLElement;
    anchoredRight = false;
    const r = trigger.getBoundingClientRect();
    await place(r.left, r.bottom + GAP, { flipAboveGap: r.height + GAP * 2 });
  }

  async function showAnchored(e: MouseEvent, align: 'left' | 'right'): Promise<void> {
    trigger = e.currentTarget as HTMLElement;
    anchoredRight = align === 'right';
    const r = trigger.getBoundingClientRect();
    await place(r.left, r.bottom + GAP, {
      flipAboveGap: r.height + GAP * 2,
      alignRightTo: align === 'right' ? r.right : undefined,
    });
  }

  async function toggle(e: MouseEvent): Promise<void> {
    if (open.value) {
      close();
      return;
    }
    await show(e);
  }

  async function toggleAnchored(e: MouseEvent, align: 'left' | 'right'): Promise<void> {
    if (open.value) {
      close();
      return;
    }
    await showAnchored(e, align);
  }

  async function openAt(x: number, y: number): Promise<void> {
    trigger = null;
    await place(x, y);
  }

  function enabledItems(): HTMLElement[] {
    return [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
  }

  function focusFirstItem(): void {
    enabledItems()[0]?.focus();
  }

  async function toggleMenu(event: MouseEvent): Promise<void> {
    returnFocus = event.currentTarget as HTMLElement;
    await toggleAnchored(event, 'right');
    if (open.value) focusFirstItem();
  }

  function restoreFocus(): void {
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  function closeAndRestoreFocus(): void {
    close();
    restoreFocus();
  }

  function onMenuKeydown(event: KeyboardEvent, onEscape: () => void = closeAndRestoreFocus): void {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    const items = enabledItems();
    const next = menuNavigationIndex(
      event.key,
      event.shiftKey,
      items.indexOf(document.activeElement as HTMLElement),
      items.length,
    );
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  }

  onScopeDispose(() => {
    removeListeners();
    stopFollowingSize();
  });

  return { open, menuStyle, show, showAnchored, toggle, toggleAnchored, toggleMenu, onMenuKeydown, focusFirstItem, restoreFocus, openAt, close, place };
}
