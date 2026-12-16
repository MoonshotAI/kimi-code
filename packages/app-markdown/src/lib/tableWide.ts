
import { iconSvg } from '@moonshot-ai/app-ui/icons';
import { copyTextToClipboard } from './clipboard';
import { CODE_TIP_ATTR } from './codeTooltip';

export const TABLE_WIDE_CLASS = 'md-table-wide';
export const TABLE_TOGGLE_CLASS = 'md-table-toggle';
export const TABLE_COPY_CLASS = 'md-table-copy';
export const TABLE_ACTIONS_CLASS = 'md-table-actions';
export const TABLE_USER_RESIZED_CLASS = 'is-user-resized';
export const TABLE_RESIZING_CLASS = 'md-table-resizing';
export const TABLE_EDGE_HANDLE_CLASS = 'md-table-edge-handle';
export const TABLE_LAYOUT_EVENT = 'kimi-table-layout';
export const TABLE_TOGGLE_EVENT = 'kimi-table-toggle';

export interface TableWideToggleLabels {
  widen: string;
  restore: string;
  copy: string;
}

export type TableSourceResolver = (wrapper: HTMLElement) => string | null;

const WIDEN_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
const RESTORE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
const COPY_ICON = iconSvg('copy', 'sm');
const CHECK_ICON = iconSvg('check', 'sm');

const COPY_FEEDBACK_MS = 1400;

const wrapperActions = new WeakMap<HTMLElement, HTMLElement>();

function findActions(wrapper: HTMLElement): HTMLElement | null {
  return wrapperActions.get(wrapper) ?? null;
}

function findToggle(wrapper: HTMLElement): HTMLButtonElement | null {
  return findActions(wrapper)?.querySelector<HTMLButtonElement>(`button.${TABLE_TOGGLE_CLASS}`) ?? null;
}

function syncTableActionLabels(wrapper: HTMLElement, labels: TableWideToggleLabels): void {
  const wide = wrapper.classList.contains(TABLE_WIDE_CLASS);
  const toggleLabel = wide ? labels.restore : labels.widen;
  const toggle = findToggle(wrapper);
  if (toggle && toggle.getAttribute('aria-label') !== toggleLabel) {
    toggle.setAttribute('aria-label', toggleLabel);
    toggle.setAttribute(CODE_TIP_ATTR, toggleLabel);
  }
  const copy = findActions(wrapper)?.querySelector<HTMLButtonElement>(`button.${TABLE_COPY_CLASS}`) ?? null;
  if (copy && copy.getAttribute('aria-label') !== labels.copy) {
    copy.setAttribute('aria-label', labels.copy);
    copy.setAttribute(CODE_TIP_ATTR, labels.copy);
  }
}

export function isTableWideHost(wrapper: HTMLElement): boolean {
  return wrapper.closest('.a-msg .msg') !== null;
}

function tableActionsClippingAncestors(host: HTMLElement): HTMLElement[] {
  const ancestors: HTMLElement[] = [];
  for (let ancestor = host.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const overflowX = getComputedStyle(ancestor).overflowX;
    if (overflowX === 'auto' || overflowX === 'hidden' || overflowX === 'scroll' || overflowX === 'clip') {
      ancestors.push(ancestor);
    }
  }
  return ancestors;
}

function tableActionsClipRight(host: HTMLElement): number {
  let right = Number.POSITIVE_INFINITY;
  for (const ancestor of tableActionsClippingAncestors(host)) {
    const rect = ancestor.getBoundingClientRect();
    right = Math.min(right, rect.left + ancestor.clientWidth);
  }
  return right;
}

export function positionTableActions(wrapper: HTMLElement): void {
  const host = wrapper.parentElement;
  const actions = findActions(wrapper);
  if (!host || !actions) return;
  const wrapperRect = wrapper.getBoundingClientRect();
  const hostRect = host.getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(actions).columnGap) || 0;
  let left = wrapperRect.right - hostRect.left + gap;
  const actionsWidth = actions.getBoundingClientRect().width;
  const clipRight = tableActionsClipRight(host);
  if (actionsWidth > 0 && left + hostRect.left + actionsWidth + gap > clipRight) {
    left = Math.min(
      wrapperRect.right - hostRect.left - actionsWidth - gap,
      clipRight - hostRect.left - actionsWidth - gap,
    );
  }
  actions.style.left = `${left}px`;
  actions.style.top = `${wrapperRect.top - hostRect.top}px`;
  syncTableEdgeHandles(wrapper);
}

const TABLE_MIN_USER_WIDTH = 360;
const TABLE_SAFE_LEFT_GAP = 20;
const TABLE_SAFE_RIGHT_GAP = 52;
const HANDLE_ACTIVE_CLASS = 'md-table-handle-active';

interface TableEdgeResizeSession {
  side: 'left' | 'right';
  handle: HTMLElement;
  pointerId: number;
  startX: number;
  anchorX: number;
  startWidth: number;
}

const wrapperHandles = new WeakMap<HTMLElement, { left: HTMLElement; right: HTMLElement }>();
const activeEdgeResizes = new Map<HTMLElement, TableEdgeResizeSession>();

function syncTableEdgeHandles(wrapper: HTMLElement): void {
  const handles = wrapperHandles.get(wrapper);
  const host = wrapper.parentElement;
  if (!handles || !host) return;
  const wide = wrapper.classList.contains(TABLE_WIDE_CLASS);
  handles.left.hidden = !wide;
  handles.right.hidden = !wide;
  if (!wide) {
    handles.left.classList.toggle(HANDLE_ACTIVE_CLASS, false);
    handles.right.classList.toggle(HANDLE_ACTIVE_CLASS, false);
    return;
  }
  const wr = wrapper.getBoundingClientRect();
  const hr = host.getBoundingClientRect();
  const top = wr.top - hr.top + 6;
  const height = Math.max(0, wr.height - 22);
  handles.left.style.left = `${wr.left - hr.left - 6}px`;
  handles.right.style.left = `${wr.right - hr.left - 6}px`;
  handles.left.style.top = `${top}px`;
  handles.right.style.top = `${top}px`;
  handles.left.style.height = `${height}px`;
  handles.right.style.height = `${height}px`;
}

function tableResizeLimits(wrapper: HTMLElement): { safeLeft: number; safeRight: number; maxW: number } {
  let pane = wrapper.parentElement ?? wrapper;
  for (let el = wrapper.parentElement; el; el = el.parentElement) {
    const containerType = getComputedStyle(el).containerType ?? '';
    if (containerType.includes('inline-size')) {
      pane = el;
      break;
    }
  }
  const paneRect = pane.getBoundingClientRect();
  const cs = getComputedStyle(pane);
  const padL = Number.parseFloat(cs.paddingLeft) || 0;
  const padR = Number.parseFloat(cs.paddingRight) || 0;
  const contentLeft = paneRect.left + (pane.clientLeft || 0) + padL;
  const contentW = Math.max(1, pane.clientWidth - padL - padR);
  const maxW = Math.max(1, contentW - TABLE_SAFE_LEFT_GAP - TABLE_SAFE_RIGHT_GAP);
  const safeLeft = contentLeft + TABLE_SAFE_LEFT_GAP;
  return { safeLeft, safeRight: safeLeft + maxW, maxW };
}

function applyUserTableSize(wrapper: HTMLElement, width: number, clientLeft: number): void {
  const host = wrapper.parentElement;
  if (!host) return;
  const cs = getComputedStyle(host);
  const hostContentLeft = host.getBoundingClientRect().left + (host.clientLeft || 0) + (Number.parseFloat(cs.paddingLeft) || 0);
  wrapper.style.width = `${Math.round(width * 10) / 10}px`;
  wrapper.style.left = `${Math.round((clientLeft - hostContentLeft) * 10) / 10}px`;
}

function finishEdgeResizeSession(wrapper: HTMLElement, session: TableEdgeResizeSession): void {
  wrapper.classList.toggle(TABLE_RESIZING_CLASS, false);
  session.handle.classList.toggle(HANDLE_ACTIVE_CLASS, false);
  activeEdgeResizes.delete(wrapper);
  if (typeof session.handle.releasePointerCapture === 'function') {
    try { session.handle.releasePointerCapture(session.pointerId); } catch {}
  }
  if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('blur', onEdgeResizeWindowBlur);
  }
}

function onEdgeResizeWindowBlur(): void {
  for (const [wrapper, session] of Array.from(activeEdgeResizes.entries())) {
    finishEdgeResizeSession(wrapper, session);
  }
}

function moveTableEdgeResize(wrapper: HTMLElement, event: PointerEvent): void {
  const session = activeEdgeResizes.get(wrapper);
  if (!session || event.pointerId !== session.pointerId) return;
  event.preventDefault();
  const dx = event.clientX - session.startX;
  const { safeLeft, safeRight, maxW } = tableResizeLimits(wrapper);
  if (session.side === 'right') {
    const limit = Math.max(1, Math.min(maxW, safeRight - session.anchorX));
    const minW = Math.min(TABLE_MIN_USER_WIDTH, limit);
    const width = Math.min(Math.max(session.startWidth + dx, minW), limit);
    applyUserTableSize(wrapper, width, session.anchorX);
  } else {
    const limit = Math.max(1, Math.min(maxW, session.anchorX - safeLeft));
    const minW = Math.min(TABLE_MIN_USER_WIDTH, limit);
    const width = Math.min(Math.max(session.startWidth - dx, minW), limit);
    applyUserTableSize(wrapper, width, session.anchorX - width);
  }
  positionTableActions(wrapper);
}

function startTableEdgeResize(wrapper: HTMLElement, side: 'left' | 'right', event: PointerEvent): void {
  if (event.button !== 0 || !wrapper.classList.contains(TABLE_WIDE_CLASS) || activeEdgeResizes.has(wrapper)) return;
  const handles = wrapperHandles.get(wrapper);
  const handle = side === 'left' ? handles?.left : handles?.right;
  if (!handle) return;
  event.preventDefault();
  event.stopPropagation();

  const rect = wrapper.getBoundingClientRect();
  const session: TableEdgeResizeSession = {
    side,
    handle,
    pointerId: event.pointerId,
    startX: event.clientX,
    anchorX: side === 'left' ? rect.right : rect.left,
    startWidth: rect.width,
  };
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, true);
  wrapper.classList.toggle(TABLE_RESIZING_CLASS, true);
  handle.classList.toggle(HANDLE_ACTIVE_CLASS, true);
  applyUserTableSize(wrapper, rect.width, rect.left);
  activeEdgeResizes.set(wrapper, session);
  if (typeof handle.setPointerCapture === 'function') {
    try { handle.setPointerCapture(event.pointerId); } catch {}
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', onEdgeResizeWindowBlur);
  }
}

function endTableEdgeResizeSession(wrapper: HTMLElement, event?: PointerEvent): void {
  const session = activeEdgeResizes.get(wrapper);
  if (!session) return;
  if (event && event.type !== 'blur' && event.pointerId !== session.pointerId) return;
  finishEdgeResizeSession(wrapper, session);
}

function resetTableUserSize(wrapper: HTMLElement): void {
  const session = activeEdgeResizes.get(wrapper);
  if (session) finishEdgeResizeSession(wrapper, session);
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, false);
  wrapper.classList.toggle(TABLE_RESIZING_CLASS, false);
  wrapper.style.width = '';
  wrapper.style.left = '';
}

export interface TableUserSize {
  width: string;
  left: string;
}

export function readTableUserSize(wrapper: HTMLElement): TableUserSize | null {
  if (!wrapper.classList.contains(TABLE_USER_RESIZED_CLASS) || !wrapper.style.width || !wrapper.style.left) return null;
  return { width: wrapper.style.width, left: wrapper.style.left };
}

export function restoreTableUserSize(wrapper: HTMLElement, size: TableUserSize | null | undefined): void {
  if (!size || !wrapper.classList.contains(TABLE_WIDE_CLASS)) return;
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, true);
  wrapper.style.width = size.width;
  wrapper.style.left = size.left;
  positionTableActions(wrapper);
}

function clampUserTableWidth(wrapper: HTMLElement): void {
  if (!wrapper.classList.contains(TABLE_WIDE_CLASS) || !wrapper.classList.contains(TABLE_USER_RESIZED_CLASS) || activeEdgeResizes.has(wrapper)) return;
  const rect = wrapper.getBoundingClientRect();
  if (rect.width <= 0) return;
  const { safeLeft, safeRight, maxW } = tableResizeLimits(wrapper);
  const width = Math.min(rect.width, maxW);
  const left = Math.min(Math.max(rect.left, safeLeft), safeRight - width);
  if (Math.abs(width - rect.width) > 0.5 || Math.abs(left - rect.left) > 0.5) {
    applyUserTableSize(wrapper, width, left);
    positionTableActions(wrapper);
  }
}

function createTableEdgeHandle(side: 'left' | 'right', wrapper: HTMLElement): HTMLElement {
  const handle = document.createElement('div');
  handle.className = `${TABLE_EDGE_HANDLE_CLASS} ${side === 'left' ? 'md-table-edge-left' : 'md-table-edge-right'}`;
  handle.setAttribute('aria-hidden', 'true');
  handle.hidden = true;
  handle.addEventListener('pointerdown', event => startTableEdgeResize(wrapper, side, event as PointerEvent));
  handle.addEventListener('pointermove', event => moveTableEdgeResize(wrapper, event as PointerEvent));
  handle.addEventListener('pointerup', event => endTableEdgeResizeSession(wrapper, event as PointerEvent));
  handle.addEventListener('pointercancel', event => endTableEdgeResizeSession(wrapper, event as PointerEvent));
  handle.addEventListener('lostpointercapture', event => endTableEdgeResizeSession(wrapper, event as PointerEvent));
  return handle;
}

const actionsObservers = new WeakMap<HTMLElement, ResizeObserver>();
const actionsFrames = new WeakMap<HTMLElement, number>();
const copyFeedbackTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
const actionedWrappers = new Map<HTMLElement, HTMLElement>();
const wrapperLabels = new WeakMap<HTMLElement, TableWideToggleLabels>();

const TABLE_TRANSITION_FALLBACK_MS = 160;

export function tableWidthTransitionMs(): number {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return TABLE_TRANSITION_FALLBACK_MS;
  const style = getComputedStyle(document.documentElement) as Partial<CSSStyleDeclaration>;
  const raw = typeof style?.getPropertyValue === 'function' ? style.getPropertyValue('--duration-base').trim() : '';
  const parsed = parseFloat(raw);
  if (!Number.isFinite(parsed)) return TABLE_TRANSITION_FALLBACK_MS;
  return raw.endsWith('ms') ? parsed : parsed * 1000;
}

function trackTableActionsWhileResizing(wrapper: HTMLElement): void {
  if (typeof requestAnimationFrame !== 'function') return;
  const pending = actionsFrames.get(wrapper);
  if (pending !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pending);
  const deadline = Date.now() + tableWidthTransitionMs();
  const step = (): void => {
    positionTableActions(wrapper);
    if (Date.now() >= deadline) {
      actionsFrames.delete(wrapper);
      return;
    }
    actionsFrames.set(wrapper, requestAnimationFrame(step));
  };
  actionsFrames.set(wrapper, requestAnimationFrame(step));
}

function destroyTableWideToggle(wrapper: HTMLElement): void {
  actionsObservers.get(wrapper)?.disconnect();
  actionsObservers.delete(wrapper);
  const frame = actionsFrames.get(wrapper);
  if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
  actionsFrames.delete(wrapper);
  wrapperLabels.delete(wrapper);
  const handles = wrapperHandles.get(wrapper);
  if (handles) {
    resetTableUserSize(wrapper);
    handles.left.remove();
    handles.right.remove();
    wrapperHandles.delete(wrapper);
  }
  const actions = wrapperActions.get(wrapper);
  const copy = actions?.querySelector<HTMLButtonElement>(`button.${TABLE_COPY_CLASS}`);
  if (copy) {
    const timer = copyFeedbackTimers.get(copy);
    if (timer !== undefined) clearTimeout(timer);
    copyFeedbackTimers.delete(copy);
  }
  actions?.remove();
  wrapperActions.delete(wrapper);
  actionedWrappers.delete(wrapper);
}

export function pruneTableWideToggles(root: HTMLElement): void {
  for (const [wrapper, home] of actionedWrappers) {
    if (home === root && !root.contains(wrapper)) destroyTableWideToggle(wrapper);
  }
}

export function destroyTableWideToggles(root: HTMLElement): void {
  for (const [wrapper, home] of actionedWrappers) {
    if (home === root) destroyTableWideToggle(wrapper);
  }
}

export function ensureTableWideToggle(
  wrapper: HTMLElement,
  labels: TableWideToggleLabels,
  resolveSource?: TableSourceResolver,
): HTMLButtonElement | null {
  wrapperLabels.set(wrapper, labels);
  const existing = findActions(wrapper);
  if (existing) {
    if (existing.parentElement === wrapper.parentElement) {
      syncTableActionLabels(wrapper, labels);
      return existing.querySelector<HTMLButtonElement>(`button.${TABLE_TOGGLE_CLASS}`);
    }
    destroyTableWideToggle(wrapper);
  }
  if (!isTableWideHost(wrapper)) return null;
  const host = wrapper.parentElement;
  if (!host) return null;

  const actions = document.createElement('div');
  actions.className = TABLE_ACTIONS_CLASS;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = TABLE_TOGGLE_CLASS;
  toggle.innerHTML = WIDEN_ICON;
  toggle.setAttribute('aria-label', labels.widen);
  toggle.setAttribute(CODE_TIP_ATTR, labels.widen);
  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    wrapper.dispatchEvent(new CustomEvent(TABLE_TOGGLE_EVENT, { bubbles: true }));
    toggleTableWide(wrapper, wrapperLabels.get(wrapper) ?? labels);
  });
  actions.appendChild(toggle);

  if (resolveSource) {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = TABLE_COPY_CLASS;
    copy.innerHTML = COPY_ICON;
    copy.setAttribute('aria-label', labels.copy);
    copy.setAttribute(CODE_TIP_ATTR, labels.copy);
    copy.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const source = resolveSource(wrapper);
      if (!source) return;
      void copyTextToClipboard(source).then((ok) => {
        if (!ok) return;
        const previous = copyFeedbackTimers.get(copy);
        if (previous !== undefined) clearTimeout(previous);
        copy.innerHTML = CHECK_ICON;
        copyFeedbackTimers.set(copy, setTimeout(() => {
          copy.innerHTML = COPY_ICON;
          copyFeedbackTimers.delete(copy);
        }, COPY_FEEDBACK_MS));
      });
    });
    actions.appendChild(copy);
  }

  host.insertBefore(actions, wrapper.nextSibling);
  wrapperActions.set(wrapper, actions);
  actionedWrappers.set(wrapper, wrapper.closest('.md') ?? host);

  const leftHandle = createTableEdgeHandle('left', wrapper);
  const rightHandle = createTableEdgeHandle('right', wrapper);
  host.appendChild(leftHandle);
  host.appendChild(rightHandle);
  wrapperHandles.set(wrapper, { left: leftHandle, right: rightHandle });

  const observer = new ResizeObserver(() => {
    positionTableActions(wrapper);
    clampUserTableWidth(wrapper);
  });
  observer.observe(wrapper);
  observer.observe(host);
  for (const ancestor of tableActionsClippingAncestors(host)) observer.observe(ancestor);
  actionsObservers.set(wrapper, observer);

  positionTableActions(wrapper);
  return toggle;
}

export function toggleTableWide(wrapper: HTMLElement, labels: TableWideToggleLabels): void {
  const wide = wrapper.classList.toggle(TABLE_WIDE_CLASS);
  if (!wide) resetTableUserSize(wrapper);
  const button = findToggle(wrapper);
  if (button) {
    button.innerHTML = wide ? RESTORE_ICON : WIDEN_ICON;
    const label = wide ? labels.restore : labels.widen;
    button.setAttribute('aria-label', label);
    button.setAttribute(CODE_TIP_ATTR, label);
  }
  positionTableActions(wrapper);
  trackTableActionsWhileResizing(wrapper);
  wrapper.dispatchEvent(new CustomEvent(TABLE_LAYOUT_EVENT, { bubbles: true }));
}
