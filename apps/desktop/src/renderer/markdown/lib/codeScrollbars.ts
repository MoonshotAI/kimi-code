import { overlayScrollbarThumb } from '../../ui';

const SCROLLBAR_IDLE_FALLBACK_MS = 500;
const MARKDOWN_CONTAINERS = '.code-block-container, .diff-wrap, .table-node-wrapper, .node-content > pre[data-markstream-pre]';
const TABLE_FADE_SIZE = 'var(--markdown-table-fade-size)';

export interface CodeScrollbarOptions {
  viewports?: string;
}

interface ScrollbarBatchEntry {
  prepare(): void;
  measure(rootFontSize: () => number): void;
  apply(): void;
}

interface ScrollOnlyMeasurement {
  full: false;
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  scrollWidth: number;
}

interface FullMeasurement {
  full: true;
  rect: DOMRect;
  card: DOMRect;
  radius: number;
  inset: number;
  horizontalStart: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollLeft: number;
  scrollTop: number;
}

type EntryMeasurement = ScrollOnlyMeasurement | FullMeasurement | null;

const pendingEntries = new Set<ScrollbarBatchEntry>();
let batchFrame: number | null = null;

function flushScrollbarBatch(): void {
  batchFrame = null;
  if (pendingEntries.size === 0) return;
  const batch = Array.from(pendingEntries);
  pendingEntries.clear();
  for (const entry of batch) {
    try {
      entry.prepare();
    } catch {}
  }
  let cachedRootFontSize: number | undefined;
  const rootFontSize = () => {
    if (cachedRootFontSize === undefined) {
      cachedRootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    }
    return cachedRootFontSize;
  };
  for (const entry of batch) {
    try {
      entry.measure(rootFontSize);
    } catch {}
  }
  for (const entry of batch) {
    try {
      entry.apply();
    } catch {}
  }
}

function enqueueScrollbarBatch(entry: ScrollbarBatchEntry): void {
  pendingEntries.add(entry);
  if (batchFrame === null) batchFrame = requestAnimationFrame(flushScrollbarBatch);
}

function dequeueScrollbarBatch(entry: ScrollbarBatchEntry): void {
  pendingEntries.delete(entry);
  if (pendingEntries.size === 0 && batchFrame !== null) {
    cancelAnimationFrame(batchFrame);
    batchFrame = null;
  }
}

export function resolveCodeBlockViewport(
  container: HTMLElement,
  shadow: ShadowRoot | null = container.querySelector('diffs-container')?.shadowRoot ?? null,
): HTMLElement | null {
  let enhancedCode = shadow?.querySelector<HTMLElement>('code[data-code]') ?? null;
  if (enhancedCode) {
    const editorHost = container.querySelector<HTMLElement>('.code-editor-container');
    if (
      editorHost !== null &&
      (editorHost.getAttribute('data-markstream-host-hidden') === 'true' ||
        editorHost.style.visibility === 'hidden')
    ) {
      enhancedCode = null;
    }
  }
  return enhancedCode ?? container.querySelector<HTMLElement>('pre.code-pre-fallback') ?? container.querySelector<HTMLElement>('pre');
}

export function createCodeScrollbars(root: HTMLElement, options: CodeScrollbarOptions = {}) {
  const entries = new Map<HTMLElement, ReturnType<typeof attach>>();
  const containerSelector = options.viewports ? `${MARKDOWN_CONTAINERS}, ${options.viewports}` : MARKDOWN_CONTAINERS;

  function attach(container: HTMLElement) {
    const isTable = container.classList.contains('table-node-wrapper');
    const isPlain = container.matches('.node-content > pre[data-markstream-pre]') || (options.viewports !== undefined && container.matches(options.viewports));
    const externalViewport = isTable || isPlain;
    const overlayHost = externalViewport ? container.parentElement! : container;
    if (isPlain) overlayHost.classList.add('md-code-scroll-host');
    if (isTable) overlayHost.classList.add('md-table-scroll-host');
    let viewport: HTMLElement | null = null;
    let shadow: ShadowRoot | null = null;
    let disposed = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let layoutDirty = true;
    let runFull = false;
    let measurement: EntryMeasurement = null;
    let lastTableOverflow: boolean | null = null;
    let lastVisibleStart = '';
    let lastVisibleEnd = '';
    let lastFadeStart = '';
    let lastFadeEnd = '';
    let lastScrollLeft = 0;
    let lastScrollTop = 0;

    function applyTableOverflow(target: HTMLElement, overflow: boolean) {
      if (lastTableOverflow === overflow) return;
      lastTableOverflow = overflow;
      target.classList.toggle('md-table-scroll-overflow', overflow);
    }

    function applyTableFade(target: HTMLElement, scrollLeft: number, clientWidth: number, scrollWidth: number) {
      if (!isTable) return;
      const visibleStart = `${scrollLeft}px`;
      const visibleEnd = `${scrollLeft + clientWidth}px`;
      const fadeStart = scrollLeft > 1 ? TABLE_FADE_SIZE : '0px';
      const fadeEnd = scrollWidth - clientWidth - scrollLeft > 1 ? TABLE_FADE_SIZE : '0px';
      if (visibleStart !== lastVisibleStart) {
        lastVisibleStart = visibleStart;
        target.style.setProperty('--md-table-visible-start', visibleStart);
      }
      if (visibleEnd !== lastVisibleEnd) {
        lastVisibleEnd = visibleEnd;
        target.style.setProperty('--md-table-visible-end', visibleEnd);
      }
      if (fadeStart !== lastFadeStart) {
        lastFadeStart = fadeStart;
        target.style.setProperty('--md-table-fade-start', fadeStart);
      }
      if (fadeEnd !== lastFadeEnd) {
        lastFadeEnd = fadeEnd;
        target.style.setProperty('--md-table-fade-end', fadeEnd);
      }
    }

    const bars = (['horizontal', 'vertical'] as const).map(axis => {
      const track = document.createElement('div');
      track.className = `md-code-scrollbar md-code-scrollbar--${axis}`;
      track.hidden = true;
      track.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('span');
      thumb.className = 'md-code-scrollbar-thumb';
      track.append(thumb);
      overlayHost.append(track);
      let drag: { pointerId: number; pointer: number; scroll: number } | null = null;
      let range = 0;
      let travel = 0;
      let previousOffset = -1;
      let lastHidden = true;
      let lastThumbSize = '';
      let lastLeft = '';
      let lastWidth = '';
      let lastTop = '';
      let lastHeight = '';
      let lastRight = '';
      const position = (event: PointerEvent) => axis === 'horizontal' ? event.clientX : event.clientY;
      const scroll = () => axis === 'horizontal' ? viewport!.scrollLeft : viewport!.scrollTop;
      const setScroll = (value: number) => {
        if (!viewport) return;
        if (axis === 'horizontal') {
          viewport.scrollLeft = value;
          lastScrollLeft = viewport.scrollLeft;
        } else {
          viewport.scrollTop = value;
          lastScrollTop = viewport.scrollTop;
        }
      };
      const setHidden = (hidden: boolean) => {
        if (lastHidden === hidden) return;
        lastHidden = hidden;
        track.hidden = hidden;
      };
      track.addEventListener('pointerdown', event => {
        if (!viewport || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.target !== thumb) {
          const rect = track.getBoundingClientRect();
          const point = position(event) - (axis === 'horizontal' ? rect.left : rect.top);
          const size = axis === 'horizontal' ? thumb.offsetWidth : thumb.offsetHeight;
          setScroll((point - size / 2) / Math.max(1, travel) * range);
        }
        drag = { pointerId: event.pointerId, pointer: position(event), scroll: scroll() };
        track.setPointerCapture(event.pointerId);
        track.classList.add('is-dragging');
      });
      track.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        setScroll(drag.scroll + (position(event) - drag.pointer) / Math.max(1, travel) * range);
      });
      const finish = () => {
        drag = null;
        track.classList.remove('is-dragging');
      };
      track.addEventListener('pointerup', finish);
      track.addEventListener('pointercancel', finish);
      track.addEventListener('lostpointercapture', finish);
      track.addEventListener('wheel', event => {
        if (!viewport) return;
        const scale = event.deltaMode === 1 ? 22 : event.deltaMode === 2 ? viewport.clientHeight : 1;
        const before = scroll();
        const delta = axis === 'horizontal' ? event.deltaX || (event.shiftKey ? event.deltaY : 0) : event.deltaY;
        setScroll(before + delta * scale);
        if (before !== scroll()) event.preventDefault();
      }, { passive: false });
      return {
        axis, track, thumb, setHidden,
        paint(scrollPos: number) {
          if (!viewport || lastHidden) return;
          const offset = range > 0 ? Math.max(0, Math.min(range, scrollPos)) / range * travel : 0;
          if (offset !== previousOffset) {
            thumb.style.transform = `translate${axis === 'horizontal' ? 'X' : 'Y'}(${offset}px)`;
            previousOffset = offset;
          }
        },
        setTrackGeometry(start: number, end: number, rect: DOMRect, card: DOMRect) {
          const span = `${Math.max(0, end - start)}px`;
          if (axis === 'horizontal') {
            const left = `${start}px`;
            const top = `calc(${rect.bottom - card.top}px - var(--markdown-code-scrollbar-size) - var(--markdown-code-scrollbar-edge-gap))`;
            if (left !== lastLeft) { lastLeft = left; track.style.left = left; }
            if (span !== lastWidth) { lastWidth = span; track.style.width = span; }
            if (top !== lastTop) { lastTop = top; track.style.top = top; }
          } else {
            const top = `${start}px`;
            if (top !== lastTop) { lastTop = top; track.style.top = top; }
            if (span !== lastHeight) { lastHeight = span; track.style.height = span; }
            if (externalViewport) {
              const right = `calc(${card.right - rect.right}px + var(--markdown-code-scrollbar-edge-gap))`;
              if (right !== lastRight) { lastRight = right; track.style.right = right; }
            }
          }
        },
        update(trackSize: number, size: number, content: number, scrollPos: number) {
          if (!viewport) return;
          const inset = (size - trackSize) / 2;
          const metric = overlayScrollbarThumb(scrollPos, content, size, inset, 24);
          const hidden = !metric || trackSize <= 0 || size <= 0;
          setHidden(hidden);
          if (!metric || hidden) return;
          range = content - size;
          travel = trackSize - metric.height;
          const thumbSize = `${metric.height}px`;
          if (thumbSize !== lastThumbSize) {
            lastThumbSize = thumbSize;
            thumb.style[axis === 'horizontal' ? 'width' : 'height'] = thumbSize;
          }
          previousOffset = -1;
          this.paint(scrollPos);
        },
      };
    });
    const observed = new Set<Element>();
    let hostWidth = -1;
    const resize = new ResizeObserver(entries => {
      const host = isTable ? entries.find(entry => entry.target === overlayHost) : undefined;
      if (host) {
        const width = host.contentRect.width;
        if (hostWidth >= 0 && width !== hostWidth && viewport) {
          const scrollLeft = viewport.scrollLeft;
          const clientWidth = viewport.clientWidth;
          const scrollWidth = viewport.scrollWidth;
          applyTableOverflow(viewport, scrollWidth > clientWidth + 1);
          applyTableFade(viewport, scrollLeft, clientWidth, scrollWidth);
        }
        hostWidth = width;
      }
      schedule();
    });
    const mutations = new MutationObserver(schedule);
    mutations.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-overflow', 'data-md-nums', 'class', 'data-markstream-enhancement-state', 'data-markstream-host-hidden'] });
    const shadowMutations = new MutationObserver(schedule);
    function scrollbarIdleMs() {
      const raw = getComputedStyle(container).getPropertyValue('--markdown-code-scrollbar-idle-delay').trim();
      const parsed = parseFloat(raw);
      if (!Number.isFinite(parsed)) return SCROLLBAR_IDLE_FALLBACK_MS;
      return raw.endsWith('ms') ? parsed : parsed * 1000;
    }
    function onViewportScroll() {
      if (viewport) {
        lastScrollLeft = viewport.scrollLeft;
        lastScrollTop = viewport.scrollTop;
      }
      if (isTable) {
        overlayHost.classList.add('md-table-scrolling');
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => overlayHost.classList.remove('md-table-scrolling'), scrollbarIdleMs());
      }
      scheduleScroll();
    }

    const batchEntry: ScrollbarBatchEntry = {
      prepare() {
        if (disposed) return;
        runFull = layoutDirty;
        if (!runFull) return;
        layoutDirty = false;
        const nextShadow = container.querySelector('diffs-container')?.shadowRoot ?? null;
        if (nextShadow !== shadow) {
          shadowMutations.disconnect();
          shadow = nextShadow;
          if (shadow) shadowMutations.observe(shadow, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-overflow', 'data-md-nums'] });
        }
        const next = externalViewport ? container : resolveCodeBlockViewport(container, shadow);
        if (next !== viewport) {
          const previous = viewport;
          const prevLeft = previous?.isConnected ? previous.scrollLeft : 0;
          const prevTop = previous?.isConnected ? previous.scrollTop : 0;
          const carryLeft = prevLeft || lastScrollLeft;
          const carryTop = prevTop || lastScrollTop;
          previous?.removeEventListener('scroll', onViewportScroll);
          previous?.classList.remove('md-code-scroll-viewport');
          viewport = next;
          lastTableOverflow = null;
          lastVisibleStart = '';
          lastVisibleEnd = '';
          lastFadeStart = '';
          lastFadeEnd = '';
          viewport?.classList.add('md-code-scroll-viewport');
          viewport?.addEventListener('scroll', onViewportScroll, { passive: true });
          if (viewport) {
            if (viewport.scrollLeft === 0 && carryLeft) viewport.scrollLeft = carryLeft;
            if (viewport.scrollTop === 0 && carryTop) viewport.scrollTop = carryTop;
            lastScrollLeft = viewport.scrollLeft || carryLeft;
            lastScrollTop = viewport.scrollTop || carryTop;
          } else {
            lastScrollLeft = carryLeft;
            lastScrollTop = carryTop;
          }
        }
        if (!viewport) return;
        const targets = new Set<Element>([overlayHost, container, viewport]);
        const content = isTable ? viewport.querySelector('table') : viewport.parentElement;
        if (content) targets.add(content);
        for (const el of observed) if (!targets.has(el)) { resize.unobserve(el); observed.delete(el); }
        for (const el of targets) if (!observed.has(el)) { resize.observe(el); observed.add(el); }
      },
      measure(rootFontSize) {
        measurement = null;
        if (disposed || !viewport) return;
        if (!runFull) {
          const scrollLeft = viewport.scrollLeft;
          const scrollTop = viewport.scrollTop;
          lastScrollLeft = scrollLeft;
          lastScrollTop = scrollTop;
          measurement = {
            full: false,
            scrollLeft,
            scrollTop,
            clientWidth: isTable ? viewport.clientWidth : 0,
            scrollWidth: isTable ? viewport.scrollWidth : 0,
          };
          return;
        }
        const rect = viewport.getBoundingClientRect();
        const card = overlayHost.getBoundingClientRect();
        const clientWidth = viewport.clientWidth;
        const clientHeight = viewport.clientHeight;
        const scrollWidth = viewport.scrollWidth;
        const scrollHeight = viewport.scrollHeight;
        const scrollLeft = viewport.scrollLeft;
        const scrollTop = viewport.scrollTop;
        if (scrollLeft > 0 || scrollTop > 0 || (rect.width > 0 && rect.height > 0)) {
          lastScrollLeft = scrollLeft;
          lastScrollTop = scrollTop;
        }
        const style = getComputedStyle(container);
        const radius = parseFloat(style.borderBottomLeftRadius) || 0;
        let inset = radius;
        if (isTable) {
          const gap = style.getPropertyValue('--markdown-code-scrollbar-edge-gap').trim();
          const gapScale = gap.endsWith('rem') ? rootFontSize() : 1;
          inset = parseFloat(gap) * gapScale;
        }
        let horizontalStart = rect.left - card.left + inset;
        if (container.classList.contains('md-code-nums')) {
          const row = viewport.querySelector('[data-line], .diff-line:not(.diff-hunk)');
          if (row) {
            const gutter = getComputedStyle(row, '::before');
            const width = (parseFloat(gutter.width) || 0) + (parseFloat(gutter.paddingLeft) || 0) + (parseFloat(gutter.paddingRight) || 0);
            horizontalStart = Math.max(radius, rect.left - card.left + width);
          }
        }
        measurement = {
          full: true,
          rect,
          card,
          radius,
          inset,
          horizontalStart,
          clientWidth,
          clientHeight,
          scrollWidth,
          scrollHeight,
          scrollLeft,
          scrollTop,
        };
      },
      apply() {
        const snap = measurement;
        measurement = null;
        if (disposed) return;
        if (!viewport || !snap) {
          if (runFull) {
            for (const bar of bars) bar.setHidden(true);
          }
          return;
        }
        if (!snap.full) {
          for (const bar of bars) bar.paint(bar.axis === 'horizontal' ? snap.scrollLeft : snap.scrollTop);
          applyTableFade(viewport, snap.scrollLeft, snap.clientWidth, snap.scrollWidth);
          return;
        }
        if (isTable) {
          applyTableOverflow(viewport, snap.scrollWidth > snap.clientWidth + 1);
          applyTableFade(viewport, snap.scrollLeft, snap.clientWidth, snap.scrollWidth);
        }
        for (const bar of bars) {
          if (!snap.rect.width || !snap.rect.height) {
            bar.setHidden(true);
            continue;
          }
          const horizontal = bar.axis === 'horizontal';
          const start = horizontal ? snap.horizontalStart : Math.max(snap.radius, snap.rect.top - snap.card.top);
          const end = horizontal ? snap.rect.right - snap.card.left - snap.inset : snap.rect.bottom - snap.card.top - snap.radius;
          bar.setTrackGeometry(start, end, snap.rect, snap.card);
          bar.update(
            end - start,
            horizontal ? snap.clientWidth : snap.clientHeight,
            horizontal ? snap.scrollWidth : snap.scrollHeight,
            horizontal ? snap.scrollLeft : snap.scrollTop,
          );
        }
      },
    };

    function schedule() {
      layoutDirty = true;
      scheduleScroll();
    }
    function scheduleScroll() {
      if (!disposed) enqueueScrollbarBatch(batchEntry);
    }

    schedule();
    return {
      update: schedule,
      destroy() {
        disposed = true;
        dequeueScrollbarBatch(batchEntry);
        clearTimeout(idleTimer);
        resize.disconnect();
        mutations.disconnect();
        shadowMutations.disconnect();
        viewport?.removeEventListener('scroll', onViewportScroll);
        viewport?.classList.remove('md-code-scroll-viewport');
        for (const bar of bars) bar.track.remove();
        if (isPlain) overlayHost.classList.remove('md-code-scroll-host');
        if (isTable) {
          overlayHost.classList.remove('md-table-scroll-host');
          overlayHost.classList.remove('md-table-scrolling');
          container.classList.remove('md-table-scroll-overflow');
          container.style.removeProperty('--md-table-visible-start');
          container.style.removeProperty('--md-table-visible-end');
          container.style.removeProperty('--md-table-fade-start');
          container.style.removeProperty('--md-table-fade-end');
        }
      },
    };
  }

  return {
    sync() {
      const containers = new Set(root.querySelectorAll<HTMLElement>(containerSelector));
      for (const [container, entry] of entries) {
        if (!containers.has(container)) {
          entry.destroy();
          entries.delete(container);
        }
      }
      for (const container of containers) {
        if (!entries.has(container)) entries.set(container, attach(container));
      }
    },
    destroy() {
      for (const entry of entries.values()) entry.destroy();
      entries.clear();
    },
  };
}
