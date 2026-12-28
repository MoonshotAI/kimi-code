import { Container, Spacer, Text, TruncatedText, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  eventMap,
  ResizeObserver,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type Element,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import type { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { CONTROL_ACTIVE_BG, CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
import { ACTIVITY_DETAIL_INDENT, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { workedSummary } from '#/tui/utils/activity-label';
import type { TimelineReader } from '#/tui/utils/turn-timeline';

export type ActivityPaneMode = 'hidden' | 'waiting' | 'thinking' | 'composing' | 'tool' | 'compacting';

export interface ActivityPaneOptions {
  readonly mode: ActivityPaneMode;
  readonly spinner?: MoonLoader;
  readonly tip?: string;
  readonly detail?: string;
  readonly copyDetail?: () => void;
}

export function formatActivitySpinnerTip(tip: string | undefined): string {
  return tip === undefined || tip.length === 0
    ? ''
    : t({ en: ` · Tip: ${tip}`, zh: ` · 提示：${tip}` });
}

function spinnerElement(spinner: MoonLoader): Element {
  const component: Component & { setAvailableWidth?: (width: number) => void } = spinner;
  return DOM_ELEMENT in component
    ? (component as DomComponent)[DOM_ELEMENT]()
    : new AnsiComponentElement({
        render: (width) => {
          component.setAvailableWidth?.(width);
          return component.render(width);
        },
        invalidate: () => component.invalidate(),
      });
}

export interface ActivityPaneViewOptions {
  spinner?: Element | null;
  detail?: string;
  copyable?: boolean;
}

export interface ActivityPaneViewEventMap extends ElementEventMap {
  copydetail: TuiCustomEvent<null>;
}

export class ActivityPaneView extends Box {
  declare readonly [eventMap]: ActivityPaneViewEventMap;

  readonly #detailRow = new Box();
  readonly #detailText = new Span();
  #spinner: Element | null = null;
  #detail = '';
  #copyable = false;
  #resizeObserver: ResizeObserver | null = null;

  constructor(options: ActivityPaneViewOptions = {}) {
    super();

    this.style.userSelect = 'none';
    const gap = new Box();
    gap.style.height = 1;
    const block = new TextBlock();
    block.style.color = themeColor('textDim');
    block.append(this.#detailText);
    this.#detailRow.append(block);
    this.append(gap, this.#detailRow);
    this.#detailText.addEventListener('click', () => {
      if (this.#copyable) this.dispatchEvent(new TuiCustomEvent('copydetail', { detail: null }));
    });

    this.#padDetail(WIDTH_BEFORE_LAYOUT);
    this.spinner = options.spinner ?? null;
    this.detail = options.detail ?? '';
    this.copyable = options.copyable ?? false;
  }

  get spinner(): Element | null {
    return this.#spinner;
  }

  set spinner(value: Element | null) {
    this.hidden = value === null;
    if (value === this.#spinner && value?.parentElement === this) return;
    if (this.#spinner?.parentElement === this) this.#spinner.remove();
    this.#spinner = value;
    if (value !== null) this.insertBefore(value, this.#detailRow);
  }

  get detail(): string {
    return this.#detail;
  }

  set detail(value: string) {
    this.#detailRow.hidden = value.trim() === '';
    if (value === this.#detail) return;
    this.#detail = value;
    if (value.includes('\u001B')) this.#detailText.replaceChildren(...spansFromAnsi(value));
    else this.#detailText.textContent = value;
  }

  get copyable(): boolean {
    return this.#copyable;
  }

  set copyable(value: boolean) {
    this.#copyable = value;
    const { style } = this.#detailText;
    style.cursor = value ? 'pointer' : undefined;
    style['&:hover'] = value ? { backgroundColor: CONTROL_HOVER_BG } : undefined;
    style['&:active'] = value ? { backgroundColor: CONTROL_ACTIVE_BG } : undefined;
  }

  override connectedCallback(): void {
    this.#resizeObserver = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width > 0) this.#padDetail(width);
    });
    this.#resizeObserver.observe(this);
  }

  override disconnectedCallback(): void {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
  }

  #padDetail(width: number): void {
    const padding = Math.min(ACTIVITY_DETAIL_INDENT, Math.max(0, Math.floor((width - 1) / 2)));
    this.#detailRow.style.paddingLeft = padding;
    this.#detailRow.style.paddingRight = padding;
  }
}

export class ActivityPaneComponent extends Container implements DomComponent {
  private spinnerRef?: MoonLoader;
  private spinnerView: { readonly of: MoonLoader; readonly element: Element } | undefined;
  private active = false;
  private detail?: string;
  private copyDetail?: () => void;
  private view: ActivityPaneView | undefined;

  constructor(options: ActivityPaneOptions) {
    super();
    this.update(options);
  }

  update(options: ActivityPaneOptions): void {
    this.spinnerRef = options.spinner;
    this.detail = options.detail;
    this.copyDetail = options.copyDetail;
    this.active =
      (options.mode === 'waiting' ||
        options.mode === 'tool' ||
        options.mode === 'composing' ||
        options.mode === 'thinking' ||
        options.mode === 'compacting') &&
      options.spinner !== undefined;

    this.clear();
    if (this.active && options.spinner !== undefined) {
      this.addChild(new Spacer(1));
      options.spinner.setTip(formatActivitySpinnerTip(options.tip));
      this.addChild(options.spinner);
      if (options.detail !== undefined && options.detail.length > 0) {
        this.addChild(new Text(currentTheme.fg('textDim', options.detail), ACTIVITY_DETAIL_INDENT, 0));
      }
    }
    this.syncView();
  }

  override render(width: number): readonly string[] {
    if (this.spinnerRef && 'setAvailableWidth' in this.spinnerRef) {
      this.spinnerRef.setAvailableWidth(width);
    }
    return super.render(width);
  }

  consumeLayoutChange(): boolean {
    return (
      this.spinnerRef !== undefined &&
      'consumeLayoutChange' in this.spinnerRef &&
      typeof this.spinnerRef.consumeLayoutChange === 'function' &&
      this.spinnerRef.consumeLayoutChange()
    );
  }

  [DOM_ELEMENT](): ActivityPaneView {
    if (this.view === undefined) {
      this.view = new ActivityPaneView();
      this.view.addEventListener('copydetail', () => this.copyDetail?.());
      this.syncView();
    }
    return this.view;
  }

  private syncView(): void {
    const { view, spinnerRef } = this;
    if (view === undefined) return;
    if (!this.active || spinnerRef === undefined) {
      view.spinner = null;
      return;
    }
    if (this.spinnerView?.of !== spinnerRef) {
      this.spinnerView = { of: spinnerRef, element: spinnerElement(spinnerRef) };
    }
    view.spinner = this.spinnerView.element;
    view.detail = this.detail ?? '';
    view.copyable = this.copyDetail !== undefined;
  }
}

export interface LastTurnSummaryViewOptions {
  summary?: string;
}

export class LastTurnSummaryView extends Box {
  readonly #text = new TextBlock();

  constructor(options: LastTurnSummaryViewOptions = {}) {
    super();

    this.style.userSelect = 'none';
    this.style.paddingLeft = 1;
    this.style.paddingRight = 1;
    this.#text.style.color = themeColor('textDim');
    this.#text.style.textWrap = 'nowrap';
    this.#text.style.textOverflow = 'ellipsis';
    this.append(this.#text);

    this.summary = options.summary ?? '';
  }

  get summary(): string {
    return this.#text.textContent;
  }

  set summary(value: string) {
    this.hidden = value === '';
    if (this.#text.textContent !== value) this.#text.textContent = value;
  }
}

export class LastTurnSummary implements Component, DomComponent {
  private view: LastTurnSummaryView | undefined;

  constructor(private readonly timeline: Pick<TimelineReader, 'turn'>) {}

  render(width: number): string[] {
    const summary = workedSummary(this.timeline.turn());
    if (summary === '') return [];
    return new TruncatedText(currentTheme.fg('textDim', summary), 1, 0).render(width);
  }

  invalidate(): void {
    this.syncView();
  }

  consumeLayoutChange(): boolean {
    return this.view?.isConnected === true && this.syncView();
  }

  [DOM_ELEMENT](): LastTurnSummaryView {
    this.view ??= new LastTurnSummaryView();
    this.syncView();
    return this.view;
  }

  private syncView(): boolean {
    const summary = workedSummary(this.timeline.turn());
    if (this.view === undefined || this.view.summary === summary) return false;
    this.view.summary = summary;
    return true;
  }
}
