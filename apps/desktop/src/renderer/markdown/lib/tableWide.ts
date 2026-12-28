
import { iconSvg } from '../../ui/icons/icons';
import { copyTextToClipboard } from './clipboard';
import { CODE_TIP_ATTR } from './codeTooltip';

export const TABLE_WIDE_CLASS = 'md-table-wide';
export const TABLE_TOGGLE_CLASS = 'md-table-toggle';
export const TABLE_COPY_CLASS = 'md-table-copy';
export const TABLE_ACTIONS_CLASS = 'md-table-actions';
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

const wrapperClipAncestors = new WeakMap<HTMLElement, { host: HTMLElement; ancestors: HTMLElement[] }>();

function isClippingOverflowX(ancestor: HTMLElement, overflowCache?: Map<HTMLElement, boolean>): boolean {
  const cached = overflowCache?.get(ancestor);
  if (cached !== undefined) return cached;
  const overflowX = getComputedStyle(ancestor).overflowX;
  const clipping = overflowX === 'auto' || overflowX === 'hidden' || overflowX === 'scroll' || overflowX === 'clip';
  overflowCache?.set(ancestor, clipping);
  return clipping;
}

function tableActionsClippingAncestors(host: HTMLElement, overflowCache?: Map<HTMLElement, boolean>): HTMLElement[] {
  const ancestors: HTMLElement[] = [];
  for (let ancestor = host.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (isClippingOverflowX(ancestor, overflowCache)) {
      ancestors.push(ancestor);
    }
  }
  return ancestors;
}

function cachedClippingAncestors(
  wrapper: HTMLElement,
  host: HTMLElement,
  overflowCache?: Map<HTMLElement, boolean>,
): HTMLElement[] {
  const cached = wrapperClipAncestors.get(wrapper);
  if (cached && cached.host === host) return cached.ancestors;
  const ancestors = tableActionsClippingAncestors(host, overflowCache);
  wrapperClipAncestors.set(wrapper, { host, ancestors });
  return ancestors;
}

function tableActionsClipRight(
  ancestors: readonly HTMLElement[],
  clipRightCache?: Map<HTMLElement, number>,
): number {
  let right = Number.POSITIVE_INFINITY;
  for (const ancestor of ancestors) {
    let edge = clipRightCache?.get(ancestor);
    if (edge === undefined) {
      const rect = ancestor.getBoundingClientRect();
      edge = rect.left + ancestor.clientWidth;
      clipRightCache?.set(ancestor, edge);
    }
    right = Math.min(right, edge);
  }
  return right;
}

interface ActionsPlacement {
  actions: HTMLElement;
  left: string;
  top: string;
}

function measureTableActions(
  wrapper: HTMLElement,
  overflowCache?: Map<HTMLElement, boolean>,
  clipRightCache?: Map<HTMLElement, number>,
): ActionsPlacement | null {
  const host = wrapper.parentElement;
  const actions = findActions(wrapper);
  if (!host || !actions) return null;
  const wrapperRect = wrapper.getBoundingClientRect();
  const hostRect = host.getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(actions).columnGap) || 0;
  let left = wrapperRect.right - hostRect.left + gap;
  const actionsWidth = actions.getBoundingClientRect().width;
  const ancestors = cachedClippingAncestors(wrapper, host, overflowCache);
  const clipRight = tableActionsClipRight(ancestors, clipRightCache);
  if (actionsWidth > 0 && left + hostRect.left + actionsWidth + gap > clipRight) {
    left = Math.min(
      wrapperRect.right - hostRect.left - actionsWidth - gap,
      clipRight - hostRect.left - actionsWidth - gap,
    );
  }
  return {
    actions,
    left: `${left}px`,
    top: `${wrapperRect.top - hostRect.top}px`,
  };
}

function applyTableActionsPlacement(placement: ActionsPlacement): void {
  if (placement.actions.style.left !== placement.left) placement.actions.style.left = placement.left;
  if (placement.actions.style.top !== placement.top) placement.actions.style.top = placement.top;
  if (placement.actions.style.visibility === 'hidden') placement.actions.style.visibility = '';
}

export function positionTableActions(wrapper: HTMLElement): void {
  const placement = measureTableActions(wrapper);
  if (placement) applyTableActionsPlacement(placement);
}

export function positionTableActionsBatch(
  wrappers: Iterable<HTMLElement>,
  options?: { refreshAncestors?: boolean },
): void {
  const refresh = options?.refreshAncestors ?? false;
  const overflowCache = new Map<HTMLElement, boolean>();
  const clipRightCache = new Map<HTMLElement, number>();
  const placements: ActionsPlacement[] = [];
  for (const wrapper of wrappers) {
    if (refresh && findActions(wrapper)) refreshTableWideClippingAncestors(wrapper, overflowCache);
    const placement = measureTableActions(wrapper, overflowCache, clipRightCache);
    if (placement) placements.push(placement);
  }
  for (const placement of placements) applyTableActionsPlacement(placement);
}

interface ActionsObserverState {
  observer: ResizeObserver;
  ancestors: Set<HTMLElement>;
}

const actionsObservers = new WeakMap<HTMLElement, ActionsObserverState>();
const actionsFrames = new WeakMap<HTMLElement, number>();
const copyFeedbackTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
const actionedWrappers = new Map<HTMLElement, HTMLElement>();
const wrapperLabels = new WeakMap<HTMLElement, TableWideToggleLabels>();
const pendingMountWrappers = new Map<HTMLElement, HTMLElement>();
const pendingPositionWrappers = new Set<HTMLElement>();
const pendingRefreshWrappers = new Set<HTMLElement>();
let tableActionsBatchFrame: number | null = null;

function refreshTableWideClippingAncestors(
  wrapper: HTMLElement,
  overflowCache?: Map<HTMLElement, boolean>,
): void {
  const host = wrapper.parentElement;
  wrapperClipAncestors.delete(wrapper);
  if (!host) return;
  const state = actionsObservers.get(wrapper);
  if (!state) {
    if (wrapper.isConnected && findActions(wrapper)) {
      observeTableWideActions(wrapper, host, overflowCache);
    }
    return;
  }
  const nextAncestors = cachedClippingAncestors(wrapper, host, overflowCache);
  const nextSet = new Set(nextAncestors);
  for (const prev of state.ancestors) {
    if (!nextSet.has(prev)) {
      state.observer.unobserve(prev);
      state.ancestors.delete(prev);
    }
  }
  for (const next of nextAncestors) {
    if (!state.ancestors.has(next)) {
      state.observer.observe(next);
      state.ancestors.add(next);
    }
  }
}

function flushTableActionsBatch(): void {
  tableActionsBatchFrame = null;
  if (pendingMountWrappers.size === 0 && pendingPositionWrappers.size === 0) return;
  const toMount = Array.from(pendingMountWrappers.entries());
  pendingMountWrappers.clear();
  const toPosition = Array.from(pendingPositionWrappers);
  pendingPositionWrappers.clear();
  const toRefresh = new Set(pendingRefreshWrappers);
  pendingRefreshWrappers.clear();
  const overflowCache = new Map<HTMLElement, boolean>();
  const clipRightCache = new Map<HTMLElement, number>();
  const placements: ActionsPlacement[] = [];
  const seen = new Set<HTMLElement>();
  for (const [wrapper, host] of toMount) {
    try {
      if (wrapper.parentElement !== host || !findActions(wrapper)) {
        if (findActions(wrapper)) destroyTableWideToggle(wrapper);
        continue;
      }
      if (!wrapper.isConnected) continue;
      observeTableWideActions(wrapper, host, overflowCache);
      seen.add(wrapper);
      const placement = measureTableActions(wrapper, overflowCache, clipRightCache);
      if (placement) placements.push(placement);
    } catch {}
  }
  for (const wrapper of toPosition) {
    try {
      if (seen.has(wrapper) || !wrapper.isConnected) continue;
      if (toRefresh.has(wrapper)) {
        refreshTableWideClippingAncestors(wrapper, overflowCache);
      } else if (!actionsObservers.has(wrapper) && wrapper.parentElement && findActions(wrapper)) {
        observeTableWideActions(wrapper, wrapper.parentElement, overflowCache);
      }
      const placement = measureTableActions(wrapper, overflowCache, clipRightCache);
      if (placement) placements.push(placement);
    } catch {}
  }
  for (const placement of placements) {
    try {
      applyTableActionsPlacement(placement);
    } catch {}
  }
}

function scheduleTableActionsBatch(): void {
  if (tableActionsBatchFrame !== null) return;
  tableActionsBatchFrame = requestAnimationFrame(flushTableActionsBatch);
}

function dequeueTableActionsBatch(wrapper: HTMLElement): void {
  pendingMountWrappers.delete(wrapper);
  pendingPositionWrappers.delete(wrapper);
  pendingRefreshWrappers.delete(wrapper);
  if (
    pendingMountWrappers.size === 0 &&
    pendingPositionWrappers.size === 0 &&
    tableActionsBatchFrame !== null &&
    typeof cancelAnimationFrame === 'function'
  ) {
    cancelAnimationFrame(tableActionsBatchFrame);
    tableActionsBatchFrame = null;
  }
}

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
  dequeueTableActionsBatch(wrapper);
  actionsObservers.get(wrapper)?.observer.disconnect();
  actionsObservers.delete(wrapper);
  const frame = actionsFrames.get(wrapper);
  if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
  actionsFrames.delete(wrapper);
  wrapperLabels.delete(wrapper);
  const actions = wrapperActions.get(wrapper);
  const copy = actions?.querySelector<HTMLButtonElement>(`button.${TABLE_COPY_CLASS}`);
  if (copy) {
    const timer = copyFeedbackTimers.get(copy);
    if (timer !== undefined) clearTimeout(timer);
    copyFeedbackTimers.delete(copy);
  }
  actions?.remove();
  wrapperActions.delete(wrapper);
  wrapperClipAncestors.delete(wrapper);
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

function mountTableWideActions(
  wrapper: HTMLElement,
  labels: TableWideToggleLabels,
  resolveSource?: TableSourceResolver,
): { created: boolean; needsObserve: boolean; toggle: HTMLButtonElement | null; host: HTMLElement | null } {
  wrapperLabels.set(wrapper, labels);
  const existing = findActions(wrapper);
  if (existing) {
    if (existing.parentElement === wrapper.parentElement) {
      syncTableActionLabels(wrapper, labels);
      return {
        created: false,
        needsObserve: !actionsObservers.has(wrapper) && !pendingMountWrappers.has(wrapper),
        toggle: existing.querySelector<HTMLButtonElement>(`button.${TABLE_TOGGLE_CLASS}`),
        host: existing.parentElement,
      };
    }
    destroyTableWideToggle(wrapper);
  }
  if (!isTableWideHost(wrapper)) return { created: false, needsObserve: false, toggle: null, host: null };
  const host = wrapper.parentElement;
  if (!host) return { created: false, needsObserve: false, toggle: null, host: null };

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
  return { created: true, needsObserve: true, toggle, host };
}

function observeTableWideActions(
  wrapper: HTMLElement,
  host: HTMLElement,
  overflowCache?: Map<HTMLElement, boolean>,
): void {
  if (actionsObservers.has(wrapper)) return;
  const observer = new ResizeObserver(() => {
    scheduleTableActionsPosition([wrapper], { refreshAncestors: true });
  });
  observer.observe(wrapper);
  observer.observe(host);
  const ancestors = cachedClippingAncestors(wrapper, host, overflowCache);
  const tracked = new Set<HTMLElement>();
  for (const ancestor of ancestors) {
    observer.observe(ancestor);
    tracked.add(ancestor);
  }
  actionsObservers.set(wrapper, { observer, ancestors: tracked });
}

export function ensureTableWideToggle(
  wrapper: HTMLElement,
  labels: TableWideToggleLabels,
  resolveSource?: TableSourceResolver,
): HTMLButtonElement | null {
  const mounted = mountTableWideActions(wrapper, labels, resolveSource);
  if ((!mounted.created && !mounted.needsObserve) || !mounted.host) return mounted.toggle;
  observeTableWideActions(wrapper, mounted.host);
  positionTableActions(wrapper);
  return mounted.toggle;
}

export function ensureTableWideToggles(
  wrappers: Iterable<HTMLElement>,
  labels: TableWideToggleLabels,
  resolveSourceFor?: (wrapper: HTMLElement) => TableSourceResolver | undefined,
): void {
  const pending: Array<{ wrapper: HTMLElement; host: HTMLElement; created: boolean }> = [];
  for (const wrapper of wrappers) {
    const mounted = mountTableWideActions(wrapper, labels, resolveSourceFor?.(wrapper));
    if ((mounted.created || mounted.needsObserve) && mounted.host) {
      pending.push({ wrapper, host: mounted.host, created: mounted.created });
    }
  }
  if (pending.length === 0) return;
  if (typeof requestAnimationFrame === 'function') {
    for (const item of pending) {
      if (item.created) {
        const actions = findActions(item.wrapper);
        if (actions) actions.style.visibility = 'hidden';
      }
      pendingMountWrappers.set(item.wrapper, item.host);
    }
    scheduleTableActionsBatch();
    return;
  }
  const overflowCache = new Map<HTMLElement, boolean>();
  const clipRightCache = new Map<HTMLElement, number>();
  const placements: ActionsPlacement[] = [];
  for (const item of pending) {
    observeTableWideActions(item.wrapper, item.host, overflowCache);
    const placement = measureTableActions(item.wrapper, overflowCache, clipRightCache);
    if (placement) placements.push(placement);
  }
  for (const placement of placements) applyTableActionsPlacement(placement);
}

export function scheduleTableActionsPosition(
  wrappers: Iterable<HTMLElement>,
  options?: { refreshAncestors?: boolean },
): void {
  if (typeof requestAnimationFrame !== 'function') {
    positionTableActionsBatch(wrappers, options);
    return;
  }
  const refresh = options?.refreshAncestors ?? false;
  let added = false;
  for (const wrapper of wrappers) {
    if (findActions(wrapper)) {
      pendingPositionWrappers.add(wrapper);
      if (refresh) pendingRefreshWrappers.add(wrapper);
      added = true;
    }
  }
  if (added) scheduleTableActionsBatch();
}

export function toggleTableWide(wrapper: HTMLElement, labels: TableWideToggleLabels): void {
  const wide = wrapper.classList.toggle(TABLE_WIDE_CLASS);
  const pendingHost = pendingMountWrappers.get(wrapper);
  if (pendingHost) {
    pendingMountWrappers.delete(wrapper);
    wrapperClipAncestors.delete(wrapper);
    observeTableWideActions(wrapper, pendingHost);
  } else {
    refreshTableWideClippingAncestors(wrapper);
  }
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
