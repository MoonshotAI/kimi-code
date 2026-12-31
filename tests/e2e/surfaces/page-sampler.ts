/// <reference lib="dom" />

export interface SampledText {
  readonly element: number;
  readonly slot: string;
  readonly notice?: { readonly card: number; readonly part: 'title' | 'message' };
  readonly text: string;
  readonly opacity: number;
}

export interface SampledArea {
  readonly name: string;
  readonly acts: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly texts: readonly SampledText[];
}

export interface SampledRow {
  readonly key: string;
  readonly position: number;
  readonly kind: string;
  readonly turn: string;
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
  readonly own: number;
  readonly content: boolean;
  readonly texts: readonly SampledText[];
}

export interface PageSample {
  readonly document: number;
  readonly at: number;
  readonly settled: boolean;
  readonly placed: boolean;
  readonly restless: boolean;
  readonly path: string;
  readonly composer: string | undefined;
  readonly composerTop: number;
  readonly room: number;
  readonly covered: boolean;
  readonly cover: string;
  readonly conversation: boolean;
  readonly width: number;
  readonly outer: number;
  readonly height: number;
  readonly window: string;
  readonly frames: number;
  readonly acted: number;
  readonly commands: number;
  readonly inputs: number;
  readonly following: boolean;
  readonly scrollTop: number;
  readonly scrollRange: number;
  readonly size: number;
  readonly working: string;
  readonly waiting: string;
  readonly queued: readonly string[];
  readonly wheeled: number;
  readonly searches: number;
  readonly sends: number;
  readonly answering: boolean;
  readonly failed: boolean;
  readonly rows: readonly SampledRow[];
  readonly areas: readonly SampledArea[];
}

type Unread<Item extends { readonly texts: readonly SampledText[] }> = Omit<Item, 'texts'> & { readonly texts?: readonly SampledText[] };

export interface PageReport extends Omit<PageSample, 'rows' | 'areas'> {
  readonly rows: readonly Unread<SampledRow>[];
  readonly areas: readonly Unread<SampledArea>[];
}

export function completeSample(report: PageReport, known: Map<string, readonly SampledText[]>): PageSample {
  const complete = (name: string, texts: readonly SampledText[] | undefined): readonly SampledText[] => {
    const place = `${report.document} ${name}`;
    if (texts !== undefined) known.set(place, texts);
    return known.get(place) ?? [];
  };
  return {
    ...report,
    rows: report.rows.map((row) => ({ ...row, texts: complete(`row ${row.key}`, row.texts) })),
    areas: report.areas.map((area) => ({ ...area, texts: complete(area.name, area.texts) })),
  };
}

export function samplePage({ report, driverScroll }: { readonly report: string; readonly driverScroll: string }): void {
  if (window !== window.top) return;
  const TEXT = 60;
  const COLUMNS = [0.5, 0.2, 0.8, 0.95, 0.05];
  const LINE = 10;
  const RESTLESS_FRAMES = 60;
  const HEARTBEAT_MS = 1000;
  const HIDDEN = 0.05;
  const CLOCK_STEP_MS = 0.1;
  const PASSING = '[data-worktree-create-block], .composer-placeholder-overlay, .sending-placeholder, .se .act, .msg-time, .a-time, svg';
  const SCROLLS = '.jump-pill, .conversation-toc';
  const CHANGES = '.sif-diff-button';
  const ACTIVITY = '.ar-sum';
  const CHANGES_STATE = '.chdr-fc, .chdr ~ .cp-body .cp-empty, .chdr ~ .cp-dock';
  const CHANGES_FILES = '.chdr ~ .cp-body [data-path]';
  const ANSWERING = '.dock-approval button:disabled, .dock-question [aria-busy="true"]';
  const NO_TEXTS: readonly SampledText[] = [];
  const AREAS: readonly (readonly [name: string, selector: string])[] = [
    ['popup', '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .ui-menu-floating'],
    ['toast', '.app-toasts'],
    ['sidebar', 'aside.side'],
    ['header', '.chat-header'],
    ['info', 'aside.session-info'],
    ['input', '.composer'],
    ['dock', '.chat-dock'],
    ['conversation', '.chat-scroll'],
    ['panel', '.global-preview, .terminal-panel'],
  ];
  const deliver = (window as unknown as Record<string, ((sample: PageReport) => Promise<void>) | undefined>)[report];
  if (deliver === undefined) return;
  const documentId = performance.timeOrigin;
  const channel = new MessageChannel();
  let changedAfterLayout = true;
  let layoutTime: CSSNumberish | null = null;
  let picture: PageSample | undefined;
  let stale = true;
  let shape = '';
  let paintedTop = 0;
  let painted = '';
  let last = '';
  let beat = 0;
  let inputs = 0;
  let wheeled = 0;
  let searches = 0;
  let sends = 0;
  let frames = 0;
  let total = 0;
  let commands = 0;
  let unsettledFrames = 0;
  let pointer = '';
  let animated = new Set<Element>();
  const waiting = new WeakMap<Animation, { opacity: number; start: Animation['startTime'] }>();
  const acts = new Map<string, number>();
  const elements = new WeakMap<Element, number>();
  let known = 0;
  const numberOf = (element: Element): number => {
    const number = elements.get(element) ?? (known += 1);
    elements.set(element, number);
    return number;
  };
  const notices = new WeakMap<Element, number>();
  let noticeId = 0;
  const connectionPart = (element: Element, text: string): SampledText['notice'] => {
    const title = text === 'Realtime connection error' && element.matches('.ui-toast__title');
    if (!title && !element.matches('.ui-toast__msg')) return undefined;
    const root = element.closest('.ui-toast[role="status"]');
    if (!root) return undefined;
    if (title && !notices.has(root)) notices.set(root, ++noticeId);
    const card = notices.get(root);
    return card === undefined ? undefined : { card, part: title ? 'title' : 'message' };
  };
  const readings = new Map<Element, readonly SampledText[]>();
  const sent = new Map<string, readonly SampledText[]>();
  const forget = (changes: readonly MutationRecord[]): void => {
    for (const { target, type } of changes) {
      for (const root of readings.keys()) if (root.contains(target) || (type === 'attributes' && target.contains(root))) readings.delete(root);
    }
  };
  const mutations = new MutationObserver((changes) => {
    forget(changes);
    if (document.timeline.currentTime === layoutTime) changedAfterLayout = true;
    stale = true;
  });
  mutations.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });

  const squash = (text: string | null | undefined): string => (text ?? '').replaceAll(/\s+/g, ' ').trim().slice(0, TEXT);
  const written = (bubble: Element): string => squash([...bubble.children].filter((part) => !part.matches('.u-media-rail, .u-atts')).map((part) => part.textContent).join(' ')) || squash(bubble.textContent);
  const visible = (element: Element | null): boolean => element !== null && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0;
  const scroller = (): HTMLElement | null => [...document.querySelectorAll<HTMLElement>('.chat-scroll')].find((element) => element.clientHeight > 0) ?? null;

  const isContent = (element: Element): boolean => {
    if (element.closest('.transcript-space') !== null) return false;
    if (element.closest('img, svg, canvas, video, button, input, textarea, pre, table') !== null) return true;
    for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE && (child.nodeValue ?? '').trim() !== '') return true;
    return false;
  };

  const showsContent = (root: Element, view: DOMRect): boolean => {
    const box = root.getBoundingClientRect();
    const top = Math.max(box.top, view.top);
    const bottom = Math.min(box.bottom, view.bottom);
    let behindPopup = false;
    for (let y = top + 1; y < bottom; y += LINE) {
      for (const column of COLUMNS) {
        const hit = document.elementFromPoint(box.left + box.width * column, y);
        if (hit === null) continue;
        if (root.contains(hit)) {
          if (isContent(hit)) return true;
        } else if (areaOf(hit) === 'popup') behindPopup = true;
      }
    }
    return behindPopup;
  };

  const areaOf = (node: EventTarget | null): string => {
    const element = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
    return AREAS.find(([, selector]) => (element?.closest(selector) ?? null) !== null)?.[0] ?? 'page';
  };

  const act = (area: string): void => {
    acts.set(area, (acts.get(area) ?? 0) + 1);
    total += 1;
  };
  const actsIn = (area: string): number => (acts.get(area) ?? 0) + (acts.get('popup') ?? 0) + (acts.get('page') ?? 0);

  const acted = (event: Event): void => {
    const area = areaOf(event.target);
    act(area);
    if (area === 'input' && (event instanceof KeyboardEvent ? event.key === 'Enter' : event.type === 'pointerdown')) sends += 1;
    if (event.target instanceof Element && event.target.closest('.tsearch') !== null) searches += 1;
    if (event instanceof KeyboardEvent ? event.key.length > 1 || event.ctrlKey || event.metaKey : event.target instanceof Element && event.target.closest(SCROLLS) !== null) commands += 1;
    if (event.target instanceof Node && scroller()?.contains(event.target) === true) {
      inputs += 1;
      if (event instanceof WheelEvent) wheeled += event.deltaY;
    }
  };
  for (const kind of ['pointerdown', 'wheel', 'touchmove', 'keydown']) window.addEventListener(kind, acted, { capture: true, passive: true });
  for (const kind of ['dragenter', 'dragleave', 'drop']) window.addEventListener(kind, () => { total += 1; }, { capture: true, passive: true });
  let hovered = 'page';
  window.addEventListener('pointermove', (event) => {
    const place = `${event.clientX},${event.clientY}`;
    if (place === pointer) return;
    pointer = place;
    const area = areaOf(event.target);
    if (area !== 'page') act(area);
    if (hovered !== area && hovered !== 'page') act(hovered);
    hovered = area;
  }, { capture: true, passive: true });
  window.addEventListener(driverScroll, () => {
    inputs += 1;
    commands += 1;
    act('conversation');
  });

  const endless = (animation: Animation): boolean => animation.effect?.getComputedTiming().iterations === Infinity;
  const targetOf = (animation: Animation): Element | null => (animation.effect instanceof KeyframeEffect ? animation.effect.target : null);
  const onElement = (animation: Animation): boolean => animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement === null;
  const timed = (animation: Animation): boolean => animation.timeline instanceof DocumentTimeline;

  const fading = (): readonly Animation[] => document.getAnimations().filter((animation) => animation.playState === 'running' && timed(animation) && !endless(animation) && onElement(animation));
  const noteWaiting = (): void => {
    for (const animation of fading()) {
      const target = targetOf(animation);
      if (target === null || animation.startTime !== null) continue;
      const opacity = Number(getComputedStyle(target).opacity);
      const seen = waiting.get(animation);
      if (seen !== undefined) {
        seen.opacity = opacity;
        continue;
      }
      const wait = { opacity, start: null as Animation['startTime'] };
      waiting.set(animation, wait);
      void animation.ready.then(() => { wait.start = animation.startTime; }, () => undefined);
    }
  };
  const startsNow = (animation: Animation): boolean => {
    const at = Number(animation.currentTime);
    return at < 0 && at > -CLOCK_STEP_MS && waiting.get(animation)?.start === animation.startTime;
  };

  const readTexts = (root: Element): readonly SampledText[] => {
    const texts: SampledText[] = [];
    const area = areaOf(root);
    const topRight = area === 'toast' && root.getAttribute('data-position') === 'top-right';
    const nested = AREAS.filter(([name]) => name !== area).map(([, selector]) => selector).join(', ');
    const pulsing = new Set(document.getAnimations().filter((animation) => endless(animation) && onElement(animation)).map(targetOf));
    const starting = new Map(fading().filter((animation) => startsNow(animation)).map((animation) => [targetOf(animation), waiting.get(animation)!.opacity]));
    const opacityOf = (element: Element, style: CSSStyleDeclaration): number => starting.get(element) ?? Number(style.opacity);
    const walk = (element: Element, above: number, slot: string): void => {
      const style = getComputedStyle(element);
      if (style.display === 'none') return;
      const opacity = above * (pulsing.has(element) ? 1 : opacityOf(element, style));
      if (opacity < HIDDEN) return;
      if (style.overflow !== 'visible') {
        const box = element.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) return;
      }
      const own = squash([...element.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.nodeValue : '')).join(' '));
      if (own !== '' && style.visibility === 'visible') {
        const text = { element: numberOf(element), slot, text: own, opacity: Math.round(opacity * 100) / 100 };
        const notice = topRight ? connectionPart(element, own) : undefined;
        texts.push(notice ? { ...text, notice } : text);
      }
      for (const child of element.children) {
        if (child.matches(PASSING) || (area !== 'conversation' && child.matches(nested))) continue;
        let next = slot;
        if (child.matches(CHANGES)) next = 'changes';
        else if (child.matches(CHANGES_STATE)) next = 'changes-state';
        else if (child.matches(CHANGES_FILES)) next = 'changes-files';
        else if (child.matches(ACTIVITY)) next = `activity:${numberOf(child)}`;
        else if (area === 'info') {
          if (child.matches('.ctx-summary-btn')) next = 'compact';
          else if (child.matches('.sic-usage, .ctx-capacity-tokens, .ctx-capacity-share')) next = 'context-value';
          else if (child.matches('.ctx-role-row[data-context-role]')) next = `context-role:${child.getAttribute('data-context-role')}`;
        }
        walk(child, opacity, child.getAttribute('data-session-id') ?? next);
      }
    };
    let above = 1;
    for (let parent = root.parentElement; parent !== null; parent = parent.parentElement) above *= opacityOf(parent, getComputedStyle(parent));
    walk(root, above, '');
    return texts;
  };

  const textsOf = (root: Element): readonly SampledText[] => {
    const reading = readings.get(root) ?? readTexts(root);
    readings.set(root, reading);
    return reading;
  };

  const shows = (root: Element): boolean => {
    for (let element: Element | null = root; element !== null; element = element.parentElement) if (Number(getComputedStyle(element).opacity) < HIDDEN) return false;
    return true;
  };

  const sampleAreas = (): SampledArea[] => AREAS.flatMap(([name, selector]) => {
    const roots = [...document.querySelectorAll(selector)].filter((root) => root.getClientRects().length > 0 && (name === 'popup' || areaOf(root) === name) && (root.parentElement?.closest(selector) ?? null) === null);
    const box = roots[0]?.getBoundingClientRect();
    if (box === undefined) return [];
    return [{ name, acts: actsIn(name), left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), texts: name === 'conversation' ? NO_TEXTS : roots.length === 1 ? textsOf(roots[0]!) : roots.flatMap((root) => textsOf(root)) }];
  });

  const placement = (): string => {
    const area = scroller();
    if (area === null) return '';
    const view = area.getBoundingClientRect();
    const rows = [...area.querySelectorAll('.transcript-list > [role="listitem"][aria-posinset]')].map((row) => ({ position: row.getAttribute('aria-posinset'), box: row.getBoundingClientRect() }));
    return rows.filter(({ box }) => box.bottom > view.top && box.top < view.bottom).map(({ position, box }) => `${position} ${Math.round(box.top - view.top)} ${Math.round(box.bottom - view.top)}`).join();
  };

  const describe = (settled: boolean, placed: boolean): PageSample => {
    const area = scroller();
    const composer = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
    const rows: SampledRow[] = [];
    let size = 0;
    let cover = '';
    let covered = area === null && visible(document.querySelector('.app.panel-expanded .global-preview'));
    if (area !== null) {
      const view = area.getBoundingClientRect();
      const middle = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2);
      covered = middle !== null && !area.contains(middle) && !middle.contains(area);
      if (covered && areaOf(middle) === 'page') cover = `${middle!.tagName.toLowerCase()}${[...middle!.classList].map((name) => `.${name}`).join('')}`;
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
          text: bubble === null ? squash(row.textContent) : written(bubble),
          top: Math.round(box.top - view.top),
          bottom: Math.round(box.bottom - view.top),
          own: Math.round((bubble ?? row).getBoundingClientRect().height),
          content: showsContent(bubble ?? row, view) && shows(row),
          texts: textsOf(row),
        });
      }
    }
    return {
      document: documentId,
      at: Math.round(performance.now()),
      settled,
      placed,
      restless: !settled && unsettledFrames >= RESTLESS_FRAMES,
      path: location.pathname,
      composer: composer === null || !visible(composer) ? undefined : squash(composer instanceof HTMLTextAreaElement ? composer.value : composer.textContent),
      composerTop: Math.round(composer?.getBoundingClientRect().top ?? 0),
      room: Math.round(Number.parseFloat(getComputedStyle(area?.querySelector('.content-wrap') ?? document.body).paddingBottom) || 0),
      covered,
      cover,
      conversation: area !== null,
      width: area?.clientWidth ?? 0,
      outer: area?.offsetWidth ?? 0,
      height: area?.clientHeight ?? 0,
      window: `${window.innerWidth} ${window.innerHeight}`,
      frames,
      acted: total,
      commands,
      inputs,
      following: area?.classList.contains('is-following') ?? false,
      scrollTop: Math.round(area?.scrollTop ?? 0),
      scrollRange: area === null ? 0 : area.scrollHeight - area.clientHeight,
      size,
      working: squash(document.querySelector('.sending-placeholder .wi-label')?.textContent),
      waiting: squash([...document.querySelectorAll('.empty-hint-title, .chat-loading, .compact-divider--live, .transcript-list > [role="listitem"]:last-child .wcb-title')].filter((element) => visible(element)).map((element) => element.textContent).join(' | ')),
      queued: [...document.querySelectorAll('.q-stack .q-text')].map((element) => squash(element.textContent)),
      wheeled: Math.round(wheeled),
      searches,
      sends,
      failed: [...(area?.querySelectorAll('[role="alert"]') ?? [])].some((element) => visible(element)),
      answering: [...document.querySelectorAll(ANSWERING)].some((element) => element.getClientRects().length > 0),
      rows,
      areas: sampleAreas(),
    };
  };

  const unsent = (name: string, texts: readonly SampledText[]): { readonly texts?: readonly SampledText[] } => {
    if (sent.get(name) === texts) return {};
    sent.set(name, texts);
    return { texts };
  };

  const measure = (): string => {
    const area = scroller();
    const list = area?.querySelector('.transcript-list')?.getBoundingClientRect();
    return [location.pathname, inputs, total, window.innerWidth, window.innerHeight, [...acts.values()].join('/'), area?.scrollTop, area?.scrollHeight, area?.clientWidth, area?.clientHeight, list?.top, list?.height].join();
  };

  const followAnimations = (): void => {
    const running = new Set<Element>();
    for (const animation of document.getAnimations()) {
      const target = animation.playState === 'running' && timed(animation) && !endless(animation) ? targetOf(animation) : null;
      if (target !== null) running.add(target);
    }
    for (const target of new Set([...running, ...animated])) {
      for (const root of readings.keys()) if (root.contains(target) || target.contains(root)) readings.delete(root);
      stale = true;
    }
    animated = running;
  };

  const capture = (settled: boolean): PageSample | undefined => {
    followAnimations();
    const measured = measure();
    const now = Math.floor(performance.now() / HEARTBEAT_MS);
    if (settled && !stale && measured === shape && now === beat) return;
    beat = now;
    stale = !settled;
    shape = measured;
    return describe(settled, settled || placement() === painted);
  };

  let reported = 0;
  const reportFrame = (): void => {
    if (frames === reported) return;
    reported = frames;
    if (document.visibilityState !== 'visible' || document.body === null) return;
    const late = mutations.takeRecords();
    forget(late);
    const settled = !changedAfterLayout && late.length === 0 && (scroller()?.scrollTop ?? 0) === paintedTop;
    unsettledFrames = settled ? 0 : unsettledFrames + 1;
    const sample = settled ? picture : capture(false);
    if (sample === undefined) return;
    const report: PageReport = {
      ...sample,
      rows: sample.rows.map(({ texts, ...row }) => ({ ...row, ...unsent(`row ${row.key}`, texts) })),
      areas: sample.areas.map(({ texts, ...area }) => ({ ...area, ...unsent(area.name, texts) })),
    };
    for (const root of readings.keys()) if (!root.isConnected) readings.delete(root);
    const text = JSON.stringify({ ...report, at: beat, frames: beat });
    if (text === last) return;
    last = text;
    void deliver(report).catch(() => undefined);
  };

  window.addEventListener('beforeinput', (event) => {
    if (event.isTrusted) reportFrame();
  }, { capture: true, passive: true });

  let messagePending = false;
  const queueReport = (): void => {
    if (messagePending) return;
    messagePending = true;
    channel.port2.postMessage(null);
  };
  channel.port1.addEventListener('message', () => {
    messagePending = false;
    reportFrame();
  });
  channel.port1.start();

  let pendingLayout: ResizeObserver | undefined;
  const captureLayout: ResizeObserverCallback = (_, observer) => {
    observer.disconnect();
    pendingLayout = undefined;
    frames += 1;
    const changes = mutations.takeRecords();
    forget(changes);
    if (changes.length > 0) stale = true;
    noteWaiting();
    layoutTime = document.timeline.currentTime;
    changedAfterLayout = false;
    paintedTop = scroller()?.scrollTop ?? 0;
    painted = placement();
    picture = document.visibilityState === 'visible' && document.body !== null ? capture(true) : undefined;
    queueReport();
  };

  const frame = (): void => {
    reportFrame();
    pendingLayout?.disconnect();
    if (document.documentElement !== null) {
      pendingLayout = new ResizeObserver(captureLayout);
      pendingLayout.observe(document.documentElement);
      queueReport();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
