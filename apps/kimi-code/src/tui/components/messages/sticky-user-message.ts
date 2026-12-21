import {
  truncateToWidth,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { TRUNCATION_ELLIPSIS } from '#/tui/constant/rendering';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { StickyUserMessageJudgment } from '#/tui/utils/sticky-user-message';
import { bindInteractiveRow } from './marker-row-dom';
import { unselectableAnsiNodes } from './truncated-header-line';
import { UserMessageComponent } from './user-message';

interface StickyDom {
  readonly root: Box;
  readonly lineBlock: TextBlock;
  readonly syncLook: () => void;
  renderedSteerPending: boolean | undefined;
}

export class StickyUserMessageComponent implements Component, DomComponent {
  private judgment: StickyUserMessageJudgment | null = null;
  private dom: StickyDom | undefined;

  constructor(private readonly scrollTo: (y: number) => void) {}

  setJudgment(judgment: StickyUserMessageJudgment | null): boolean {
    const currentSteer =
      judgment?.component instanceof UserMessageComponent
        ? judgment.component.isSteerPending()
        : undefined;
    if (
      this.judgment?.component === judgment?.component &&
      this.judgment?.summary === judgment?.summary &&
      this.judgment?.targetY === judgment?.targetY
    ) {
      if (this.dom !== undefined && this.dom.renderedSteerPending !== currentSteer) {
        this.syncDom();
      }
      return false;
    }
    this.judgment = judgment;
    this.syncDom();
    return true;
  }

  invalidate(): void {
    this.syncDom();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    Object.assign(root.style, {
      flexDirection: 'row',
      userSelect: 'contain',
    });

    const lineBlock = new TextBlock();
    Object.assign(lineBlock.style, {
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      flexShrink: 1,
    });
    const padBlock = new TextBlock();
    Object.assign(padBlock.style, {
      flexGrow: 1,
      flexBasis: 0,
      textWrap: 'nowrap',
      userSelect: 'none',
    });
    root.append(lineBlock, padBlock);

    const syncLook = bindInteractiveRow(root, {
      isEnabled: () => this.judgment !== null,
      onActivate: () => {
        if (this.judgment !== null) {
          this.scrollTo(this.judgment.targetY);
        }
      },
      onLook: (background) => {
        lineBlock.style.backgroundColor = background;
        padBlock.style.backgroundColor = background;
      },
    });

    this.dom = { root, lineBlock, syncLook, renderedSteerPending: undefined };
    this.syncDom();
    return root;
  }

  private syncDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const judgment = this.judgment;
    if (judgment === null) {
      dom.root.hidden = true;
      dom.lineBlock.replaceChildren();
      dom.renderedSteerPending = undefined;
      dom.syncLook();
      return;
    }

    dom.root.hidden = false;
    if (judgment.component instanceof UserMessageComponent) {
      const steerPending = judgment.component.isSteerPending();
      dom.renderedSteerPending = steerPending;
      const coloredSummary = judgment.component.colorText(judgment.summary);
      const plainSummary = currentTheme.boldFg('roleUser', judgment.summary);
      if (coloredSummary === plainSummary) {
        const bulletSpan = new Span(USER_MESSAGE_BULLET);
        Object.assign(bulletSpan.style, {
          color: themeColor('roleUser'),
          bold: true,
          dim: steerPending ? true : undefined,
          userSelect: 'none',
        });
        const summarySpan = new Span(judgment.summary);
        Object.assign(summarySpan.style, {
          color: themeColor('roleUser'),
          bold: true,
          dim: steerPending ? true : undefined,
        });
        dom.lineBlock.replaceChildren(bulletSpan, summarySpan);
      } else {
        const bulletAnsi = currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET);
        const fade = (value: string): string => (steerPending ? currentTheme.fade(value) : value);
        dom.lineBlock.replaceChildren(
          ...unselectableAnsiNodes(fade(bulletAnsi)),
          ...spansFromAnsi(fade(coloredSummary)),
        );
      }
    } else {
      dom.renderedSteerPending = undefined;
      const bulletSpan = new Span(USER_MESSAGE_BULLET);
      Object.assign(bulletSpan.style, {
        color: themeColor('roleUser'),
        bold: true,
        userSelect: 'none',
      });
      const summarySpan = new Span(judgment.summary);
      Object.assign(summarySpan.style, {
        color: themeColor('roleUser'),
        bold: true,
      });
      dom.lineBlock.replaceChildren(bulletSpan, summarySpan);
    }
    dom.syncLook();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (this.judgment === null || safeWidth <= 0) return [];

    const text =
      this.judgment.component instanceof UserMessageComponent
        ? currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET) +
          this.judgment.component.colorText(this.judgment.summary)
        : currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET + this.judgment.summary);
    const line = truncateToWidth(text, safeWidth, TRUNCATION_ELLIPSIS);
    if (
      this.judgment.component instanceof UserMessageComponent &&
      this.judgment.component.isSteerPending()
    ) {
      return [currentTheme.fade(line)];
    }
    return [line];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.dom?.root.isConnected === true) return undefined;
    if (event.type === 'click' && event.button === 'left' && this.judgment !== null) {
      this.scrollTo(this.judgment.targetY);
      return { handled: true };
    }
    return undefined;
  }
}
