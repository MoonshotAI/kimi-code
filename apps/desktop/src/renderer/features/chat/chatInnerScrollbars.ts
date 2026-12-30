import { overlayScrollbarThumb } from '../../ui/composables/useOverlayScrollbar';

export const CHAT_INNER_SCROLLER_SELECTOR = '.scroll-fade-region:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .tp-body.scroll:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .op:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .bash-cmd:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .hl-code:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .cp-list:not(.md-code-scroll-host):not(.md-code-scroll-viewport), .bsrc-list:not(.md-code-scroll-host):not(.md-code-scroll-viewport)';

const TRACK_SIZE_PX = 8;
const THUMB_MIN_PX = 24;
const TRACK_INSET_PX = 2;
const SCROLL_REVEAL_MS = 900;

interface InnerEntry {
  el: HTMLElement;
  buttonHost: HTMLElement | null;
  trackAnchor: HTMLElement | null;
  track: HTMLDivElement;
  thumb: HTMLDivElement;
  ac: AbortController;
  hoverTrack: boolean;
  dragging: boolean;
  scrollReveal: boolean;
  revealTimer: ReturnType<typeof setTimeout> | null;
  visible: boolean;
  trackH: number;
  thumbH: number;
}

function isScrollableInner(el: HTMLElement): boolean {
  const oy = getComputedStyle(el).overflowY;
  if (oy !== 'auto' && oy !== 'scroll') return false;
  return el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1;
}

function deltaScale(event: WheelEvent, clientHeight: number): number {
  if (event.deltaMode === 1) return 22;
  if (event.deltaMode === 2) return Math.max(1, clientHeight);
  return 1;
}

export function installChatInnerScrollbars(outer: HTMLElement): () => void {
  const doc = outer.ownerDocument;
  const view = doc.defaultView ?? window;
  const layer = doc.createElement('div');
  layer.className = 'chat-inner-sb-layer';
  layer.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(layer);

  const entries = new Map<HTMLElement, InnerEntry>();
  let hoveredEl: HTMLElement | null = null;
  let activeButtonHosts = new Set<HTMLElement>();
  let rafId = 0;
  let discoveryDirty = true;
  let disposed = false;
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scheduleSync()) : null;

  const scheduleSync = (): void => {
    if (disposed || rafId !== 0) return;
    rafId = view.requestAnimationFrame(() => {
      rafId = 0;
      sync();
    });
  };

  const removeEntry = (entry: InnerEntry): void => {
    if (entry.revealTimer !== null) clearTimeout(entry.revealTimer);
    entry.ac.abort();
    entry.track.remove();
    ro?.unobserve(entry.el);
  };

  const markScrollReveal = (entry: InnerEntry): void => {
    entry.scrollReveal = true;
    if (entry.revealTimer !== null) clearTimeout(entry.revealTimer);
    entry.revealTimer = setTimeout(() => {
      entry.revealTimer = null;
      entry.scrollReveal = false;
      scheduleSync();
    }, SCROLL_REVEAL_MS);
  };

  const createEntry = (el: HTMLElement): InnerEntry => {
    const track = doc.createElement('div');
    track.className = 'chat-inner-sb-track';
    const thumb = doc.createElement('div');
    thumb.className = 'chat-inner-sb-thumb';
    track.appendChild(thumb);
    layer.appendChild(track);
    const ac = new AbortController();
    const entry: InnerEntry = {
      el,
      buttonHost: el.closest<HTMLElement>('.tp'),
      trackAnchor: el.closest<HTMLElement>('.bash-boxes') ?? el.closest<HTMLElement>('.tp'),
      track,
      thumb,
      ac,
      hoverTrack: false,
      dragging: false,
      scrollReveal: false,
      revealTimer: null,
      visible: false,
      trackH: 0,
      thumbH: 0,
    };

    let dragState: { pointerId: number; startY: number; startScroll: number } | null = null;

    track.addEventListener('pointerenter', () => {
      entry.hoverTrack = true;
      scheduleSync();
    }, { signal: ac.signal });

    track.addEventListener('pointerleave', () => {
      entry.hoverTrack = false;
      scheduleSync();
    }, { signal: ac.signal });

    track.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = track.getBoundingClientRect();
      const point = event.clientY - rect.top;
      const maxScroll = entry.el.scrollHeight - entry.el.clientHeight;
      if (event.target !== thumb) {
        const travel = Math.max(1, entry.trackH - TRACK_INSET_PX * 2 - entry.thumbH);
        const ratio = (point - TRACK_INSET_PX - entry.thumbH / 2) / travel;
        entry.el.scrollTop = Math.max(0, Math.min(maxScroll, ratio * maxScroll));
      }
      dragState = { pointerId: event.pointerId, startY: event.clientY, startScroll: entry.el.scrollTop };
      entry.dragging = true;
      track.classList.add('is-dragging');
      track.setPointerCapture(event.pointerId);
      scheduleSync();
    }, { signal: ac.signal });

    track.addEventListener('pointermove', (event) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const travel = Math.max(1, entry.trackH - TRACK_INSET_PX * 2 - entry.thumbH);
      const range = Math.max(0, entry.el.scrollHeight - entry.el.clientHeight);
      entry.el.scrollTop = dragState.startScroll + ((event.clientY - dragState.startY) / travel) * range;
      scheduleSync();
    }, { signal: ac.signal });

    const finishDrag = (event: PointerEvent): void => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      dragState = null;
      entry.dragging = false;
      track.classList.remove('is-dragging');
      scheduleSync();
    };
    track.addEventListener('pointerup', finishDrag, { signal: ac.signal });
    track.addEventListener('pointercancel', finishDrag, { signal: ac.signal });
    track.addEventListener('lostpointercapture', finishDrag, { signal: ac.signal });

    track.addEventListener('wheel', (event) => {
      event.preventDefault();
      event.stopPropagation();
      entry.el.scrollTop += event.deltaY * deltaScale(event, entry.el.clientHeight);
      scheduleSync();
    }, { passive: false, signal: ac.signal });

    ro?.observe(el);
    return entry;
  };

  const sync = (): void => {
    if (disposed) return;
    if (discoveryDirty) {
      discoveryDirty = false;
      const found = new Set<HTMLElement>();
      for (const node of outer.querySelectorAll<HTMLElement>(CHAT_INNER_SCROLLER_SELECTOR)) found.add(node);
      for (const [el, entry] of entries) {
        if (!found.has(el) || !el.isConnected) {
          removeEntry(entry);
          entries.delete(el);
        }
      }
      for (const el of found) {
        if (!entries.has(el)) entries.set(el, createEntry(el));
      }
    }

    const outerRect = outer.getBoundingClientRect();
    const main = outer.closest('.chat-main') ?? outer.parentElement;
    const dock = main?.querySelector<HTMLElement>('.chat-dock');
    const dockTop = dock ? dock.getBoundingClientRect().top : outerRect.bottom;
    const topBound = Math.max(outerRect.top, 0);
    const bottomBound = Math.min(outerRect.bottom, dockTop, view.innerHeight);

    const nextActiveButtonHosts = new Set<HTMLElement>();
    for (const entry of entries.values()) {
      const { el } = entry;
      const hasOverflow = isScrollableInner(el);
      const sh = el.scrollHeight;
      const rect = el.getBoundingClientRect();
      const visTop = Math.max(rect.top, topBound);
      const visBottom = Math.min(rect.bottom, bottomBound);
      const trackH = visBottom - visTop;
      const visible = hasOverflow && trackH > 16 && rect.width > 0
        && (hoveredEl === el || entry.hoverTrack || entry.dragging || entry.scrollReveal);

      if (hasOverflow && trackH > 16) {
        const trackRight = entry.trackAnchor ? entry.trackAnchor.getBoundingClientRect().right : rect.right;
        const trackLeft = trackRight - TRACK_SIZE_PX;
        const m = overlayScrollbarThumb(el.scrollTop, sh, trackH, TRACK_INSET_PX, THUMB_MIN_PX);
        if (m) {
          entry.trackH = trackH;
          entry.thumbH = m.height;
          entry.track.style.left = `${trackLeft}px`;
          entry.track.style.top = `${visTop}px`;
          entry.track.style.height = `${trackH}px`;
          entry.thumb.style.top = `${m.top}px`;
          entry.thumb.style.height = `${m.height}px`;
        }
      }
      if (entry.visible !== visible) {
        entry.visible = visible;
        entry.track.classList.toggle('is-visible', visible);
      }
      if ((hoveredEl === el || entry.hoverTrack || entry.dragging) && entry.buttonHost) {
        nextActiveButtonHosts.add(entry.buttonHost);
      }
    }

    for (const host of activeButtonHosts) {
      if (!nextActiveButtonHosts.has(host)) host.classList.remove('is-inner-sb-hover');
    }
    for (const host of nextActiveButtonHosts) {
      if (!activeButtonHosts.has(host)) host.classList.add('is-inner-sb-hover');
    }
    activeButtonHosts = nextActiveButtonHosts;
  };

  const onPointerOver = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const x = event.clientX;
    const y = event.clientY;
    let next: HTMLElement | null = null;
    const card = target.closest('.tp');
    if (card && outer.contains(card)) {
      const cands: HTMLElement[] = [];
      for (const el of card.querySelectorAll<HTMLElement>(CHAT_INNER_SCROLLER_SELECTOR)) {
        if (el.closest('.tp') === card && isScrollableInner(el)) cands.push(el);
      }
      for (const el of cands) {
        if (el.contains(target)) {
          next = el;
          break;
        }
      }
      if (!next) {
        const cardTop = card.getBoundingClientRect().top;
        for (const el of cands) {
          const r = el.getBoundingClientRect();
          const anchorR = entries.get(el)?.trackAnchor?.getBoundingClientRect() ?? r;
          const right = Math.max(r.right, anchorR.right);
          const top = Math.max(cardTop, r.top - 8);
          if (x >= r.left && x <= right && y >= top && y <= r.bottom) {
            next = el;
            break;
          }
        }
      }
    } else {
      let bestArea = Number.POSITIVE_INFINITY;
      for (const entry of entries.values()) {
        if (!isScrollableInner(entry.el)) continue;
        const r = entry.el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const right = entry.trackAnchor ? Math.max(r.right, entry.trackAnchor.getBoundingClientRect().right) : r.right;
        const top = entry.buttonHost ? Math.max(entry.buttonHost.getBoundingClientRect().top, r.top - 8) : r.top;
        if (x >= r.left && x <= right && y >= top && y <= r.bottom) {
          const area = (right - r.left) * (r.bottom - top);
          if (area < bestArea) {
            bestArea = area;
            next = entry.el;
          }
        }
      }
      if (!next) {
        let node: Element | null = target;
        while (node && node !== outer) {
          if (node instanceof HTMLElement && node.matches(CHAT_INNER_SCROLLER_SELECTOR) && isScrollableInner(node)) {
            next = node;
            break;
          }
          node = node.parentElement;
        }
      }
    }
    if (hoveredEl !== next) {
      hoveredEl = next;
      scheduleSync();
    }
  };

  const onOuterLeave = (): void => {
    if (hoveredEl !== null) {
      hoveredEl = null;
      scheduleSync();
    }
  };

  const onCaptureScroll = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target === outer) {
      scheduleSync();
      return;
    }
    const entry = entries.get(target);
    if (entry) markScrollReveal(entry);
    scheduleSync();
  };

  ro?.observe(outer);

  const mo = typeof MutationObserver !== 'undefined'
    ? new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList') {
          discoveryDirty = true;
          break;
        }
      }
      scheduleSync();
    })
    : null;
  mo?.observe(outer, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });

  view.addEventListener('pointerover', onPointerOver, { passive: true });
  view.addEventListener('pointermove', onPointerOver, { passive: true });
  outer.addEventListener('pointerleave', onOuterLeave, { passive: true });
  outer.addEventListener('scroll', onCaptureScroll, { capture: true, passive: true });
  view.addEventListener('blur', onOuterLeave);
  view.addEventListener('resize', scheduleSync, { passive: true });

  sync();

  return () => {
    if (disposed) return;
    disposed = true;
    if (rafId !== 0) view.cancelAnimationFrame(rafId);
    ro?.disconnect();
    mo?.disconnect();
    view.removeEventListener('pointerover', onPointerOver);
    view.removeEventListener('pointermove', onPointerOver);
    outer.removeEventListener('pointerleave', onOuterLeave);
    outer.removeEventListener('scroll', onCaptureScroll, true);
    view.removeEventListener('blur', onOuterLeave);
    view.removeEventListener('resize', scheduleSync);
    for (const entry of entries.values()) removeEntry(entry);
    entries.clear();
    for (const host of activeButtonHosts) host.classList.remove('is-inner-sb-hover');
    activeButtonHosts.clear();
    layer.remove();
  };
}
