import { Container, Spacer, Text, TruncatedText, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import type { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { blankRow, singleLine } from '#/tui/components/dialogs/dialog-elements';
import { bindPointerLook, POINTER_BACKGROUNDS } from '#/tui/components/messages/truncated-header-line';
import { ACTIVITY_DETAIL_INDENT, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { PointerLook } from '#/tui/theme/theme';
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

interface LastTurnSummaryDom {
  readonly root: Box;
  readonly block: TextBlock;
}

interface ActivityPaneDom {
  readonly root: Box;
  spinner: { readonly of: MoonLoader; readonly element: Element } | undefined;
  detail: DetailRow | undefined;
}

interface DetailRow {
  readonly box: Box;
  readonly text: Span;
  shown: string | undefined;
  look: PointerLook | undefined;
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

export class ActivityPaneComponent extends Container implements DomComponent {
  private spinnerRef?: MoonLoader;
  private active = false;
  private detail?: string;
  private copyDetail?: () => void;
  private dom: ActivityPaneDom | undefined;
  private lastDomWidth = 0;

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
    this.syncDom();
  }

  override render(width: number): readonly string[] {
    if (this.spinnerRef && 'setAvailableWidth' in this.spinnerRef) {
      this.spinnerRef.setAvailableWidth(width);
    }
    return super.render(width);
  }

  consumeLayoutChange(): boolean {
    let changed = false;
    if (
      this.spinnerRef !== undefined &&
      'consumeLayoutChange' in this.spinnerRef &&
      typeof this.spinnerRef.consumeLayoutChange === 'function' &&
      this.spinnerRef.consumeLayoutChange()
    ) {
      changed = true;
    }
    if (this.dom?.root.isConnected !== true) return changed;
    const width = this.dom.root.getBoundingClientRect().width;
    if (width > 0 && width !== this.lastDomWidth) {
      if (this.syncDetailPadding(width)) changed = true;
    }
    return changed;
  }

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    root.style.userSelect = 'none';
    root.append(blankRow());
    this.dom = { root, spinner: undefined, detail: undefined };
    this.lastDomWidth = WIDTH_BEFORE_LAYOUT;
    this.syncDom();
    return root;
  }

  private syncDom(): void {
    const { dom } = this;
    if (dom === undefined) return;
    dom.root.hidden = !this.active;
    if (this.active && this.spinnerRef !== undefined && this.spinnerRef !== dom.spinner?.of) {
      dom.spinner?.element.remove();
      const element = spinnerElement(this.spinnerRef);
      dom.root.insertBefore(element, dom.detail?.box ?? null);
      dom.spinner = { of: this.spinnerRef, element };
    }
    const detail = this.active && this.detail !== undefined && this.detail.trim().length > 0 ? this.detail : undefined;
    if (detail === undefined) {
      dom.detail?.box.remove();
      dom.detail = undefined;
      return;
    }
    const row = (dom.detail ??= this.createDetailRow(dom.root));
    if (detail !== row.shown) {
      row.shown = detail;
      if (detail.includes('\u001B')) row.text.replaceChildren(...spansFromAnsi(detail));
      else row.text.textContent = detail;
    }
    row.text.style.cursor = this.copyDetail === undefined ? undefined : 'pointer';
    this.paintDetail(row);
  }

  private createDetailRow(root: Box): DetailRow {
    const text = new Span();
    text.addEventListener('click', () => this.copyDetail?.());
    const block = new TextBlock('');
    block.style.color = themeColor('textDim');
    block.append(text);
    const box = new Box();
    box.append(block);
    root.append(box);
    padDetail(box, this.lastDomWidth);
    const row: DetailRow = { box, text, shown: undefined, look: undefined };
    bindPointerLook(text, (look) => {
      row.look = look;
      this.paintDetail(row);
    });
    return row;
  }

  private paintDetail(row: DetailRow): void {
    const look = this.copyDetail === undefined ? undefined : row.look;
    row.text.style.backgroundColor = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
  }

  private syncDetailPadding(width: number): boolean {
    this.lastDomWidth = width;
    const box = this.dom?.detail?.box;
    return box !== undefined && padDetail(box, width);
  }
}

function padDetail(box: Box, width: number): boolean {
  const padX = Math.min(ACTIVITY_DETAIL_INDENT, Math.max(0, Math.floor((width - 1) / 2)));
  let changed = false;
  if (box.style.paddingLeft !== padX) {
    box.style.paddingLeft = padX;
    changed = true;
  }
  if (box.style.paddingRight !== padX) {
    box.style.paddingRight = padX;
    changed = true;
  }
  return changed;
}

export class LastTurnSummary implements Component, DomComponent {
  private dom: LastTurnSummaryDom | undefined;

  constructor(private readonly timeline: Pick<TimelineReader, 'turn'>) {}

  render(width: number): string[] {
    const summary = workedSummary(this.timeline.turn());
    if (summary === '') return [];
    return new TruncatedText(currentTheme.fg('textDim', summary), 1, 0).render(width);
  }

  invalidate(): void {
    this.syncDom();
  }

  consumeLayoutChange(): boolean {
    if (this.dom?.root.isConnected !== true) return false;
    return this.syncDom();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      const root = new Box();
      Object.assign(root.style, { userSelect: 'none', paddingLeft: 1, paddingRight: 1 });
      const block = singleLine('', { color: themeColor('textDim') });
      root.append(block);
      this.dom = { root, block };
    }
    this.syncDom();
    return this.dom.root;
  }

  private syncDom(): boolean {
    const { dom } = this;
    if (dom === undefined) return false;
    const summary = workedSummary(this.timeline.turn());
    const empty = summary === '';
    let changed = false;
    if (dom.root.hidden !== empty) {
      dom.root.hidden = empty;
      changed = true;
    }
    if (dom.block.textContent !== summary) {
      dom.block.textContent = summary;
      changed = true;
    }
    return changed;
  }
}
