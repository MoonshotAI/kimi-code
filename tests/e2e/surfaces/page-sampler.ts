/// <reference lib="dom" />

export interface SampledRow {
  readonly key: string;
  readonly position: number;
  readonly kind: string;
  readonly turn: string;
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
  readonly content: boolean;
}

export interface PageSample {
  readonly document: number;
  readonly at: number;
  readonly settled: boolean;
  readonly restless: boolean;
  readonly path: string;
  readonly composer: string | undefined;
  readonly composerTop: number;
  readonly covered: boolean;
  readonly conversation: boolean;
  readonly width: number;
  readonly height: number;
  readonly inputs: number;
  readonly scrollTop: number;
  readonly scrollRange: number;
  readonly size: number;
  readonly working: string;
  readonly waiting: string;
  readonly queued: readonly string[];
  readonly rows: readonly SampledRow[];
}

export function samplePage(report: string): void {
  if (window !== window.top) return;
  const TEXT = 60;
  const COLUMNS = [0.5, 0.2, 0.8, 0.95, 0.05];
  const LINE = 10;
  const RESTLESS_FRAMES = 60;
  const deliver = (window as unknown as Record<string, ((sample: PageSample) => Promise<void>) | undefined>)[report];
  if (deliver === undefined) return;
  const channel = new MessageChannel();
  let touched = true;
  let stale = true;
  let shape = '';
  let paintedTop = 0;
  let last = '';
  let inputs = 0;
  let unsettledFrames = 0;
  const mutations = new MutationObserver(() => {
    touched = true;
    stale = true;
  });
  mutations.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });

  const squash = (text: string | null | undefined): string => (text ?? '').replaceAll(/\s+/g, ' ').trim().slice(0, TEXT);
  const visible = (element: Element | null): boolean => element !== null && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0;
  const scroller = (): HTMLElement | null => [...document.querySelectorAll<HTMLElement>('.chat-scroll')].find((element) => element.clientHeight > 0) ?? null;

  const isContent = (element: Element): boolean => {
    if (element.closest('.transcript-space') !== null) return false;
    if (element.closest('img, svg, canvas, video, button, input, textarea, pre, table') !== null) return true;
    for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE && (child.nodeValue ?? '').trim() !== '') return true;
    return false;
  };

  const showsContent = (row: Element, view: DOMRect): boolean => {
    const box = row.getBoundingClientRect();
    const top = Math.max(box.top, view.top);
    const bottom = Math.min(box.bottom, view.bottom);
    for (let y = top + 1; y < bottom; y += LINE) {
      for (const column of COLUMNS) {
        const hit = document.elementFromPoint(box.left + box.width * column, y);
        if (hit !== null && row.contains(hit) && isContent(hit)) return true;
      }
    }
    return false;
  };

  const acted = (event: Event): void => {
    if (event.target instanceof Node && scroller()?.contains(event.target) === true) inputs += 1;
  };
  for (const kind of ['pointerdown', 'wheel', 'touchmove', 'keydown']) window.addEventListener(kind, acted, { capture: true, passive: true });

  const describe = (settled: boolean): PageSample => {
    const area = scroller();
    const composer = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
    const rows: SampledRow[] = [];
    let size = 0;
    let covered = false;
    if (area !== null) {
      const view = area.getBoundingClientRect();
      const middle = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2);
      covered = middle !== null && !area.contains(middle) && !middle.contains(area);
      for (const row of area.querySelectorAll('.transcript-list > [role="listitem"][aria-posinset]')) {
        size = Math.max(size, Number(row.getAttribute('aria-setsize')));
        const box = row.getBoundingClientRect();
        if (box.bottom <= view.top || box.top >= view.bottom) continue;
        const kind = row.querySelector('[data-row-kind]')?.getAttribute('data-row-kind') ?? '';
        const bubble = kind === 'user' ? row.querySelector('.u-bub') : null;
        rows.push({
          key: row.getAttribute('data-row-key') ?? '',
          position: Number(row.getAttribute('aria-posinset')),
          kind,
          turn: row.querySelector('[data-turn-id]')?.getAttribute('data-turn-id') ?? '',
          text: squash((bubble ?? row).textContent),
          top: Math.round(box.top - view.top),
          bottom: Math.round(box.bottom - view.top),
          content: showsContent(row, view),
        });
      }
    }
    return {
      document: Math.round(performance.timeOrigin),
      at: Math.round(performance.now()),
      settled,
      restless: unsettledFrames >= RESTLESS_FRAMES,
      path: location.pathname,
      composer: composer === null || !visible(composer) ? undefined : squash(composer instanceof HTMLTextAreaElement ? composer.value : composer.textContent),
      composerTop: Math.round(composer?.getBoundingClientRect().top ?? 0),
      covered,
      conversation: area !== null,
      width: area?.clientWidth ?? 0,
      height: area?.clientHeight ?? 0,
      inputs,
      scrollTop: Math.round(area?.scrollTop ?? 0),
      scrollRange: area === null ? 0 : area.scrollHeight - area.clientHeight,
      size,
      working: squash(document.querySelector('.sending-placeholder .wi-label')?.textContent),
      waiting: squash([...document.querySelectorAll('.empty-hint-title, .chat-loading, .compact-divider--live')].filter((element) => visible(element)).map((element) => element.textContent).join(' | ')),
      queued: [...document.querySelectorAll('.q-stack .q-text')].map((element) => squash(element.textContent)),
      rows,
    };
  };

  const measure = (): string => {
    const area = scroller();
    const list = area?.querySelector('.transcript-list')?.getBoundingClientRect();
    return [location.pathname, inputs, area?.scrollTop, area?.scrollHeight, area?.clientWidth, area?.clientHeight, list?.top, list?.height].join();
  };

  channel.port1.addEventListener('message', () => {
    if (document.visibilityState !== 'visible' || document.body === null) return;
    const settled = !touched && mutations.takeRecords().length === 0 && (scroller()?.scrollTop ?? 0) === paintedTop;
    unsettledFrames = settled ? 0 : unsettledFrames + 1;
    const measured = measure();
    if (settled && !stale && measured === shape) return;
    stale = !settled;
    shape = measured;
    const sample = describe(settled);
    const { at: _, ...state } = sample;
    const text = JSON.stringify(state);
    if (text === last) return;
    last = text;
    void deliver(sample).catch(() => undefined);
  });
  channel.port1.start();

  const frame = (): void => {
    const layout = new ResizeObserver(() => {
      layout.disconnect();
      if (mutations.takeRecords().length > 0) stale = true;
      touched = false;
      paintedTop = scroller()?.scrollTop ?? 0;
    });
    if (document.documentElement !== null) layout.observe(document.documentElement);
    channel.port2.postMessage(null);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
