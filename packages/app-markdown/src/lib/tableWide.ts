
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

const TABLE_SAFE_LEFT_GAP = 20;
const TABLE_SAFE_RIGHT_GAP = 52;
const TABLE_BAND_RESERVE = 72;
const TABLE_FALLBACK_CAP = 1440;
const TABLE_MIN_LAST_COL = 64;
const HANDLE_ACTIVE_CLASS = 'md-table-handle-active';

interface TableEdgeResizeSession {
  handle: HTMLElement;
  pointerId: number;
  startX: number;
  anchorLeftX: number;
  startOuterW: number;
  borderX: number;
  baseCols: number[];
  minOuterW: number;
}

interface TableUserModel {
  baseCols: number[];
  borderX: number;
  cols: number[];
}

const wrapperHandles = new WeakMap<HTMLElement, HTMLElement>();
const activeEdgeResizes = new Map<HTMLElement, TableEdgeResizeSession>();
const wrapperUserModels = new WeakMap<HTMLElement, TableUserModel>();
const wrapperColgroups = new WeakMap<HTMLElement, { table: HTMLTableElement; custom: HTMLElement; original: HTMLElement | null }>();

function syncTableEdgeHandles(wrapper: HTMLElement): void {
  const handle = wrapperHandles.get(wrapper);
  const host = wrapper.parentElement;
  if (!handle || !host) return;
  const wide = wrapper.classList.contains(TABLE_WIDE_CLASS);
  handle.hidden = !wide;
  if (!wide) {
    handle.classList.toggle(HANDLE_ACTIVE_CLASS, false);
    return;
  }
  const wr = wrapper.getBoundingClientRect();
  const hr = host.getBoundingClientRect();
  handle.style.left = `${wr.right - hr.left - 6}px`;
  handle.style.top = `${wr.top - hr.top + 6}px`;
  handle.style.height = `${Math.max(0, wr.height - 22)}px`;
}

function proseMinOuterWidth(wrapper: HTMLElement): number {
  const msg = wrapper.closest('.msg') as HTMLElement | null;
  const w = (msg ? msg.clientWidth : 0) || 0;
  return Math.max(0, w);
}

function tableResizeLimits(wrapper: HTMLElement): { leftLimit: number; rightLimit: number; capW: number; minOuterW: number } {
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
  const rawCap = getComputedStyle(wrapper) as CSSStyleDeclaration;
  const wideCapVar = typeof rawCap.getPropertyValue === 'function' ? rawCap.getPropertyValue('--p-table-wide-max') : '';
  const wideCapPx = Number.parseFloat(wideCapVar) || TABLE_FALLBACK_CAP;
  const capW = Math.max(1, Math.min(Math.max(1, contentW - TABLE_BAND_RESERVE), wideCapPx));
  return {
    leftLimit: contentLeft + TABLE_SAFE_LEFT_GAP,
    rightLimit: Math.max(contentLeft + TABLE_SAFE_LEFT_GAP + 1, contentLeft + contentW - TABLE_SAFE_RIGHT_GAP),
    capW,
    minOuterW: proseMinOuterWidth(wrapper),
  };
}

function hostContentLeft(wrapper: HTMLElement): number {
  const host = wrapper.parentElement;
  if (!host) return 0;
  const cs = getComputedStyle(host);
  return host.getBoundingClientRect().left + (host.clientLeft || 0) + (Number.parseFloat(cs.paddingLeft) || 0);
}

function applyUserOuter(wrapper: HTMLElement, width: number, clientLeft: number): void {
  wrapper.style.width = `${width}px`;
  wrapper.style.left = `${clientLeft - hostContentLeft(wrapper)}px`;
}

function computeUserCols(baseCols: number[], tableW: number): number[] {
  const n = baseCols.length;
  if (n === 0) return [];
  const baseSum = baseCols.reduce((a, b) => a + b, 0);
  if (tableW >= baseSum || n === 1) {
    return [...baseCols.slice(0, n - 1), Math.max(0, tableW - baseSum + baseCols[n - 1]!)];
  }
  const lastFloor = Math.min(TABLE_MIN_LAST_COL, baseCols[n - 1]!);
  const maxLastShrink = Math.max(0, baseCols[n - 1]! - lastFloor);
  const totalShrink = baseSum - tableW;
  const lastShrink = Math.min(totalShrink, maxLastShrink);
  const lastW = baseCols[n - 1]! - lastShrink;
  const prefixBudget = tableW - lastW;
  const prefixBase = baseCols.slice(0, n - 1);
  const prefixSum = prefixBase.reduce((a, b) => a + b, 0);
  if (prefixSum <= 0 || prefixBudget <= 0 || baseSum <= 0) {
    return baseCols.map(w => (w / (baseSum || 1)) * Math.max(0, tableW));
  }
  return [...prefixBase.map(w => (w / prefixSum) * prefixBudget), lastW];
}

function tableElementOf(wrapper: HTMLElement): HTMLTableElement | null {
  return wrapper.querySelector('table') as HTMLTableElement | null;
}

function firstRowCells(table: HTMLTableElement): HTMLElement[] {
  const rows = table.rows;
  const row = rows && rows.length > 0 ? rows[0] : null;
  if (!row || !row.cells) return [];
  return Array.from(row.cells) as HTMLElement[];
}

function measureCols(cells: HTMLElement[]): number[] {
  return cells.map(cell => cell.getBoundingClientRect().width);
}

function renderUserCols(wrapper: HTMLElement, model: TableUserModel): void {
  const table = tableElementOf(wrapper);
  if (!table || model.cols.length === 0 || model.cols.every(w => w <= 0)) return;
  let entry = wrapperColgroups.get(wrapper);
  if (!entry || entry.table !== table || !entry.custom.parentNode) {
    const original = table.querySelector('colgroup') as HTMLElement | null;
    const custom = document.createElement('colgroup');
    if (original && original.parentElement === table) {
      table.replaceChild(custom, original);
    } else {
      const ref = table.querySelector('thead') ?? table.firstChild;
      table.insertBefore(custom, ref);
    }
    entry = { table, custom, original };
    wrapperColgroups.set(wrapper, entry);
  }
  const custom = entry.custom;
  while (custom.firstChild) custom.removeChild(custom.firstChild);
  for (const w of model.cols) {
    const col = document.createElement('col');
    col.style.width = `${w}px`;
    custom.appendChild(col);
  }
}

function restoreOriginalColgroup(wrapper: HTMLElement): void {
  const entry = wrapperColgroups.get(wrapper);
  if (!entry) return;
  if (entry.custom.parentNode === entry.table) {
    if (entry.original) entry.table.replaceChild(entry.original, entry.custom);
    else entry.table.removeChild(entry.custom);
  }
  wrapperColgroups.delete(wrapper);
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

function maxOuterForLeft(limits: ReturnType<typeof tableResizeLimits>, leftX: number): number {
  return Math.max(1, Math.min(limits.capW, limits.rightLimit - leftX));
}

function moveTableEdgeResize(wrapper: HTMLElement, event: PointerEvent): void {
  const session = activeEdgeResizes.get(wrapper);
  if (!session || event.pointerId !== session.pointerId) return;
  event.preventDefault();
  const dx = event.clientX - session.startX;
  const limits = tableResizeLimits(wrapper);
  const maxAllowed = maxOuterForLeft(limits, session.anchorLeftX);
  const minAllowed = Math.min(session.minOuterW, maxAllowed);
  const outerW = Math.min(Math.max(session.startOuterW + dx, minAllowed), maxAllowed);
  applyUserOuter(wrapper, outerW, session.anchorLeftX);
  const model = wrapperUserModels.get(wrapper);
  if (model) {
    model.cols = computeUserCols(model.baseCols, Math.max(0, outerW - model.borderX));
    renderUserCols(wrapper, model);
  }
  positionTableActions(wrapper);
}

function startTableEdgeResize(wrapper: HTMLElement, event: PointerEvent): void {
  const handle = wrapperHandles.get(wrapper);
  if (event.button !== 0 || !wrapper.classList.contains(TABLE_WIDE_CLASS) || activeEdgeResizes.has(wrapper) || !handle) return;
  event.preventDefault();
  event.stopPropagation();

  const rect = wrapper.getBoundingClientRect();
  const table = tableElementOf(wrapper);
  const cells = table ? firstRowCells(table) : [];
  const baseCols = measureCols(cells);
  const sumCols = baseCols.reduce((a, b) => a + b, 0);
  const startTableW = sumCols > 0 && table ? table.getBoundingClientRect().width : rect.width;
  const borderX = Math.max(0, rect.width - startTableW);
  const session: TableEdgeResizeSession = {
    handle,
    pointerId: event.pointerId,
    startX: event.clientX,
    anchorLeftX: rect.left,
    startOuterW: rect.width,
    borderX,
    baseCols,
    minOuterW: Math.min(proseMinOuterWidth(wrapper), rect.width),
  };
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, true);
  wrapper.classList.toggle(TABLE_RESIZING_CLASS, true);
  handle.classList.toggle(HANDLE_ACTIVE_CLASS, true);
  applyUserOuter(wrapper, session.startOuterW, session.anchorLeftX);
  if (baseCols.length > 0 && sumCols > 0) {
    const model: TableUserModel = { baseCols, borderX, cols: baseCols.slice() };
    wrapperUserModels.set(wrapper, model);
    renderUserCols(wrapper, model);
  }
  activeEdgeResizes.set(wrapper, session);
  positionTableActions(wrapper);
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
  restoreOriginalColgroup(wrapper);
  wrapperUserModels.delete(wrapper);
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, false);
  wrapper.classList.toggle(TABLE_RESIZING_CLASS, false);
  wrapper.style.width = '';
  wrapper.style.left = '';
}

export interface TableUserSize {
  width: string;
  left: string;
  cols?: number[];
}

export function readTableUserSize(wrapper: HTMLElement): TableUserSize | null {
  if (!wrapper.classList.contains(TABLE_USER_RESIZED_CLASS) || !wrapper.style.width || !wrapper.style.left) return null;
  const model = wrapperUserModels.get(wrapper);
  return { width: wrapper.style.width, left: wrapper.style.left, ...(model ? { cols: model.cols.slice() } : {}) };
}

export function restoreTableUserSize(wrapper: HTMLElement, size: TableUserSize | null | undefined): void {
  if (!size || !wrapper.classList.contains(TABLE_WIDE_CLASS)) return;
  wrapper.classList.toggle(TABLE_USER_RESIZED_CLASS, true);
  wrapper.style.width = size.width;
  wrapper.style.left = size.left;
  const rawW = Number.parseFloat(size.width) || 0;
  if (size.cols && size.cols.length > 0) {
    const sumCols = size.cols.reduce((x, y) => x + y, 0);
    const bW = rawW > sumCols ? rawW - sumCols : 0;
    const model: TableUserModel = { baseCols: size.cols.slice(), borderX: bW, cols: size.cols.slice() };
    wrapperUserModels.set(wrapper, model);
    renderUserCols(wrapper, model);
  }
  positionTableActions(wrapper);
}

function clampUserTableWidth(wrapper: HTMLElement): void {
  if (!wrapper.classList.contains(TABLE_WIDE_CLASS) || !wrapper.classList.contains(TABLE_USER_RESIZED_CLASS) || activeEdgeResizes.has(wrapper)) return;
  const rect = wrapper.getBoundingClientRect();
  if (rect.width <= 0) return;
  const limits = tableResizeLimits(wrapper);
  const span = Math.max(1, limits.rightLimit - limits.leftLimit);
  const wMin = Math.min(limits.minOuterW, span);
  const wMax = Math.max(wMin, Math.min(limits.capW, span));
  const width = Math.min(Math.max(rect.width, wMin), wMax);
  const leftX = Math.min(Math.max(rect.left, limits.leftLimit), Math.max(limits.leftLimit, limits.rightLimit - width));
  if (Math.abs(width - rect.width) > 0.5 || Math.abs(leftX - rect.left) > 0.5) {
    applyUserOuter(wrapper, width, leftX);
    const model = wrapperUserModels.get(wrapper);
    if (model) {
      model.cols = computeUserCols(model.baseCols, Math.max(0, width - model.borderX));
      renderUserCols(wrapper, model);
    }
    positionTableActions(wrapper);
  }
}

function createTableEdgeHandle(wrapper: HTMLElement): HTMLElement {
  const handle = document.createElement('div');
  handle.className = `${TABLE_EDGE_HANDLE_CLASS} md-table-edge-right`;
  handle.setAttribute('aria-hidden', 'true');
  handle.hidden = true;
  handle.addEventListener('pointerdown', event => startTableEdgeResize(wrapper, event as PointerEvent));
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
  const handle = wrapperHandles.get(wrapper);
  if (handle) {
    resetTableUserSize(wrapper);
    handle.remove();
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

  const handle = createTableEdgeHandle(wrapper);
  host.appendChild(handle);
  wrapperHandles.set(wrapper, handle);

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
