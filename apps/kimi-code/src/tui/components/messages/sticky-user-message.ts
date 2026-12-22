import {
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import type { Element } from '@moonshot-ai/pi-tui/dom';

import { TRUNCATION_ELLIPSIS } from '#/tui/constant/rendering';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { StickyUserMessageJudgment } from '#/tui/utils/sticky-user-message';
import {
  hangingRow,
  markerBlock,
  truncatedLine,
  WidthAwareMessageComponent,
} from './message-elements';
import { UserMessageComponent } from './user-message';

export class StickyUserMessageComponent extends WidthAwareMessageComponent {
  private judgment: StickyUserMessageJudgment | null = null;
  private shownPalette: ColorPalette | undefined;
  private shownPending = false;

  constructor(private readonly scrollTo: (y: number) => void) {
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
    this.element.rebuild();
    return true;
  }

  syncAfterLayout(): void {
    if (this.shownPalette !== currentTheme.palette || this.shownPending !== this.isPending()) {
      this.element.rebuild();
    }
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (this.judgment === null || safeWidth <= 0) return [];

    const text = this.judgment.component instanceof UserMessageComponent
      ? currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET) +
        this.judgment.component.colorText(this.judgment.summary)
      : currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET + this.judgment.summary);
    const line = truncateToWidth(text, safeWidth, TRUNCATION_ELLIPSIS);
    return [this.isPending() ? currentTheme.fade(line) : line];
  }

  private isPending(): boolean {
    const component = this.judgment?.component;
    return component instanceof UserMessageComponent && component.isSteerPending();
  }

  protected buildElements(width: number): Element[] {
    this.shownPalette = currentTheme.palette;
    this.shownPending = this.isPending();
    if (this.judgment === null) return [];
    const { component, summary } = this.judgment;
    const style = (text: string): string => (this.shownPending ? currentTheme.fade(text) : text);
    const text =
      component instanceof UserMessageComponent
        ? component.colorText(summary)
        : currentTheme.boldFg('roleUser', summary);
    const available = Math.max(0, width - visibleWidth(USER_MESSAGE_BULLET));
    return [
      hangingRow(
        markerBlock(style(currentTheme.boldFg('roleUser', USER_MESSAGE_BULLET))),
        truncatedLine(style(truncateToWidth(text, available, TRUNCATION_ELLIPSIS)), available),
      ),
    ];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'click' && event.button === 'left' && this.judgment !== null) {
      this.scrollTo(this.judgment.targetY);
      return { handled: true };
    }
    return undefined;
  }
}
