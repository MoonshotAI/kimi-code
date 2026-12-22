import { visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { type Element, spansFromAnsi, type TextBlock } from '@moonshot-ai/pi-tui/dom';

import { blankRow, indented } from '#/tui/components/dialogs/dialog-elements';
import {
  hangingRow,
  textBlock,
  WidthAwareMessageComponent,
} from '#/tui/components/messages/message-elements';
import { unselectableAnsiNodes } from '#/tui/components/messages/truncated-header-line';
import { currentTheme } from '#/tui/theme';
import type { BannerState } from '#/tui/types';

const PREFIX_STAR = '✦';
const PADDING = ' ';
const HANGING_WIDTH = visibleWidth(PREFIX_STAR + PADDING);
const MIN_INLINE_MAIN_TEXT_WIDTH = 16;

export class BannerComponent extends WidthAwareMessageComponent {
  constructor(private readonly state: BannerState) {
    super({ paddingBottom: 1 });
  }

  protected buildElements(width: number): Element[] {
    const { mainText, subText } = this.state;
    const tag = this.tagBlock();
    const tagWidth = tag === undefined ? 0 : visibleWidth(tag.textContent + PADDING);
    const tagShown = tag !== undefined && (mainText === null || tagWidth < width);
    const elements: Element[] = tagShown ? [tag] : [];
    if (mainText !== null) {
      const main =
        mainText === ''
          ? blankRow()
          : textBlock(...spansFromAnsi(currentTheme.boldFg('textStrong', mainText)));
      if (!tagShown) {
        elements.push(main);
      } else if (width - tagWidth < MIN_INLINE_MAIN_TEXT_WIDTH) {
        elements.push(indented(HANGING_WIDTH, main));
      } else {
        tag.append(PADDING);
        Object.assign(tag.style, { width: tagWidth, flexShrink: 0 });
        elements.splice(0, 1, hangingRow(tag, main));
      }
    }
    if (subText) {
      const sub = textBlock(...spansFromAnsi(currentTheme.fg('textDim', subText)));
      elements.push(tagShown && width > HANGING_WIDTH ? indented(HANGING_WIDTH, sub) : sub);
    }
    return elements;
  }

  private tagBlock(): TextBlock | undefined {
    const { tag } = this.state;
    if (!tag) return undefined;
    return textBlock(
      ...unselectableAnsiNodes(currentTheme.boldFg('primary', PREFIX_STAR + PADDING)),
      ...spansFromAnsi(currentTheme.boldFg('primary', tag)),
    );
  }

  render(width: number): string[] {
    const main = (s: string): string => currentTheme.boldFg('textStrong', s);
    const dim = (s: string): string => currentTheme.fg('textDim', s);

    if (width < 1) {
      return [''];
    }

    const tagText = this.state.tag ?? '';
    const tagLabel = tagText.length > 0 ? `${PREFIX_STAR} ${tagText}` : '';
    const tagStyled = tagLabel.length > 0 ? currentTheme.boldFg('primary', tagLabel) : '';
    const tagDisplay = tagStyled.length > 0 ? tagStyled + PADDING : '';
    const tagWidth = visibleWidth(tagDisplay);
    const showTag = tagWidth > 0 && tagWidth < width;
    const tagOnOwnLine = showTag && width - tagWidth < MIN_INLINE_MAIN_TEXT_WIDTH;
    const inlineTag = showTag && !tagOnOwnLine;
    const bodyIndent = inlineTag ? ' '.repeat(tagWidth) : tagOnOwnLine ? ' '.repeat(HANGING_WIDTH) : '';

    const mainSegments = this.state.mainText === null ? [] : this.state.mainText.split('\n');
    const subSegments = this.state.subText ? this.state.subText.split('\n') : [];
    const titleOnly = mainSegments.length === 0;
    const tagRendered = titleOnly ? tagStyled.length > 0 : showTag;
    const bodyContentWidth =
      width - (inlineTag ? tagWidth : tagOnOwnLine ? HANGING_WIDTH : 0);
    const descContentWidth = width - (tagRendered ? HANGING_WIDTH : 0);
    const descIndent = tagRendered && descContentWidth > 0 ? ' '.repeat(HANGING_WIDTH) : '';

    if (bodyContentWidth <= 0) {
      return [''];
    }

    const result: string[] = [];
    if (titleOnly) {
      if (tagStyled.length > 0) {
        result.push(...wrapTextWithAnsi(tagStyled, width));
      }
    } else {
      if (tagOnOwnLine) {
        result.push(tagStyled);
      }
      for (let i = 0; i < mainSegments.length; i++) {
        const wrapped = wrapTextWithAnsi(mainSegments[i]!, bodyContentWidth);
        for (let j = 0; j < wrapped.length; j++) {
          const boldLine = main(wrapped[j]!);
          if (i === 0 && j === 0 && inlineTag) {
            result.push(tagDisplay + boldLine);
          } else {
            result.push(bodyIndent + boldLine);
          }
        }
      }
    }

    for (const sub of subSegments) {
      const available = descContentWidth <= 0 ? bodyContentWidth : descContentWidth;
      const wrapped = wrapTextWithAnsi(sub, available);
      for (const line of wrapped) {
        result.push(descIndent + dim(line));
      }
    }

    result.push('');

    return result;
  }
}
