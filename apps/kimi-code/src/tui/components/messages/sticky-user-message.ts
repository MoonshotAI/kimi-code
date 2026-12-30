import {
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { TRUNCATION_ELLIPSIS } from '#/tui/constant/rendering';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { StickyUserMessageJudgment } from '#/tui/utils/sticky-user-message';
import { UserMessageComponent } from './user-message';

export class StickyUserMessageComponent extends Box implements DomComponent {
  private judgment: StickyUserMessageJudgment | null = null;
  private line: TextBlock | undefined;

  constructor(private readonly jumpTo: (y: number) => void) {
    super();
  }

  setJudgment(judgment: StickyUserMessageJudgment | null): boolean {
    if (
      this.judgment?.component === judgment?.component &&
      this.judgment?.summary === judgment?.summary &&
      this.judgment?.targetY === judgment?.targetY
    ) {
      return false;
    }
    this.judgment = judgment;
    this.syncElement();
    return true;
  }

  syncSteerPending(): void {
    if (this.line === undefined) return;
    const component = this.judgment?.component;
    this.line.style.dim = component instanceof UserMessageComponent && component.isSteerPending();
  }

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    if (this.line === undefined) {
      this.line = new TextBlock();
      Object.assign(this.line.style, {
        bold: true,
        color: themeColor('roleUser'),
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });
      this.append(this.line);
      this.addEventListener('click', (event) => {
        if (event.button !== 'left' || this.judgment === null) return;
        event.preventDefault();
        this.jumpTo(this.judgment.targetY);
      });
      this.syncElement();
    }
    return this;
  }

  private syncElement(): void {
    const line = this.line;
    if (line === undefined) return;
    const { judgment } = this;
    this.hidden = judgment === null;
    if (judgment === null) {
      line.replaceChildren();
      return;
    }
    const { component, summary } = judgment;
    const user = component instanceof UserMessageComponent ? component : undefined;
    this.syncSteerPending();
    line.replaceChildren(USER_MESSAGE_BULLET, ...(user === undefined ? [summary] : user.summaryNodes(summary)));
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (this.judgment === null || safeWidth <= 0) return [];

    const text = this.judgment.component instanceof UserMessageComponent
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
    if (event.type === 'click' && event.button === 'left' && this.judgment !== null) {
      this.jumpTo(this.judgment.targetY);
      return { handled: true };
    }
    return undefined;
  }
}
