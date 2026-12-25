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
} from '@moonshot-ai/pi-tui/dom';

import type { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { blankRow, singleLine } from '#/tui/components/dialogs/dialog-elements';
import { bindPointerLook, POINTER_BACKGROUNDS } from '#/tui/components/messages/truncated-header-line';
import { ACTIVITY_DETAIL_INDENT, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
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

interface LastTurnSummaryDom {
  readonly root: Box;
  readonly block: TextBlock;
}

export function formatActivitySpinnerTip(tip: string | undefined): string {
  return tip === undefined || tip.length === 0 ? '' : ` · Tip: ${tip}`;
}

export class ActivityPaneComponent extends Container implements DomComponent {
  private spinnerRef?: MoonLoader;
  private readonly active: boolean;
  private readonly detail?: string;
  private readonly copyDetail?: () => void;
  private domRoot: Box | undefined;
  private detailBox: Box | undefined;
  private lastDomWidth = 0;

  constructor(options: ActivityPaneOptions) {
    super();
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

    if (this.active && options.spinner !== undefined) {
      this.addChild(new Spacer(1));
      options.spinner.setTip(formatActivitySpinnerTip(options.tip));
      this.addChild(options.spinner);
      if (options.detail !== undefined && options.detail.length > 0) {
        this.addChild(new Text(currentTheme.fg('textDim', options.detail), ACTIVITY_DETAIL_INDENT, 0));
      }
    }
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
    if (this.domRoot?.isConnected !== true) return changed;
    const width = this.domRoot.getBoundingClientRect().width;
    if (width > 0 && width !== this.lastDomWidth) {
      if (this.syncDetailPadding(width)) changed = true;
    }
    return changed;
  }

  [DOM_ELEMENT](): Box {
    if (this.domRoot !== undefined) return this.domRoot;
    const root = new Box();
    root.style.userSelect = 'none';
    if (!this.active || this.spinnerRef === undefined) {
      root.hidden = true;
      this.domRoot = root;
      return root;
    }
    const spinner: Component & { setAvailableWidth?: (width: number) => void } = this.spinnerRef;
    const spinnerElement =
      DOM_ELEMENT in spinner
        ? (spinner as DomComponent)[DOM_ELEMENT]()
        : new AnsiComponentElement({
            render: (width) => {
              spinner.setAvailableWidth?.(width);
              return spinner.render(width);
            },
            invalidate: () => spinner.invalidate(),
          });
    root.append(blankRow(), spinnerElement);
    if (this.detail !== undefined && this.detail.trim().length > 0) {
      const detailBox = new Box();
      const detailBlock = new TextBlock('');
      detailBlock.style.color = themeColor('textDim');
      const detailText = new Span();
      if (this.detail.includes('\u001B')) {
        detailText.append(...spansFromAnsi(this.detail));
      } else {
        detailText.textContent = this.detail;
      }
      detailBlock.append(detailText);
      detailBox.append(detailBlock);
      if (this.copyDetail !== undefined) {
        detailText.style.cursor = 'pointer';
        detailText.addEventListener('click', this.copyDetail);
        bindPointerLook(detailText, (look) => {
          detailText.style.backgroundColor = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
        });
      }
      this.detailBox = detailBox;
      this.syncDetailPadding(WIDTH_BEFORE_LAYOUT);
      root.append(detailBox);
    }
    this.domRoot = root;
    return root;
  }

  private syncDetailPadding(width: number): boolean {
    this.lastDomWidth = width;
    const box = this.detailBox;
    if (box === undefined) return false;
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
