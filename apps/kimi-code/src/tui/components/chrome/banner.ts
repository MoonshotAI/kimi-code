import { visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { DECORATION, multiLine, span } from '#/tui/components/dialogs/dialog-elements';
import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import type { BannerState } from '#/tui/types';

const PREFIX_STAR = '✦';
const PADDING = ' ';
const MIN_INLINE_MAIN_TEXT_WIDTH = 16;
const HANGING_WIDTH = visibleWidth(PREFIX_STAR + PADDING);

interface BannerLayout {
  readonly tagLabel: string;
  readonly tagWidth: number;
  readonly inlineTag: boolean;
  readonly tagOnOwnLine: boolean;
  readonly titleOnly: boolean;
  readonly tagRendered: boolean;
}

function bannerLayout(state: BannerState, width: number): BannerLayout {
  const tagText = state.tag ?? '';
  const tagLabel = tagText.length > 0 ? `${PREFIX_STAR} ${tagText}` : '';
  const tagWidth = tagLabel.length > 0 ? visibleWidth(tagLabel + PADDING) : 0;
  const showTag = tagWidth > 0 && tagWidth < width;
  const tagOnOwnLine = showTag && width - tagWidth < MIN_INLINE_MAIN_TEXT_WIDTH;
  const titleOnly = state.mainText === null;
  return {
    tagLabel,
    tagWidth,
    inlineTag: showTag && !tagOnOwnLine,
    tagOnOwnLine,
    titleOnly,
    tagRendered: titleOnly ? tagLabel.length > 0 : showTag,
  };
}

export class BannerComponent extends Box implements DomComponent {
  private readonly head = new Box();
  private readonly tag = multiLine('', { flexShrink: 0 });
  private readonly tagGap = span(PADDING, {});
  private readonly body = new Box();
  private readonly description = new Box();

  constructor(private readonly state: BannerState) {
    super();
    const tagStyle = { bold: true, color: themeColor('primary') };
    this.tag.append(
      span(`${PREFIX_STAR} `, { ...tagStyle, ...DECORATION }),
      span(state.tag ?? '', tagStyle),
      this.tagGap,
    );
    Object.assign(this.body.style, { flexGrow: 1, flexShrink: 1 });
    this.body.append(multiLine(state.mainText ?? '', { minHeight: 1, bold: true, color: themeColor('textStrong') }));
    this.head.append(this.tag, this.body);
    this.description.append(multiLine(state.subText ?? '', { color: themeColor('textDim') }));
    this.description.hidden = !state.subText;
    this.style.paddingBottom = 1;
    this.append(this.head, this.description);
    this.setLayoutWidth(WIDTH_BEFORE_LAYOUT);
  }

  invalidate(): void {}

  setLayoutWidth(width: number): void {
    const layout = bannerLayout(this.state, width);
    this.tag.hidden = !layout.tagRendered;
    this.tagGap.hidden = !layout.inlineTag || layout.titleOnly;
    this.head.style.flexDirection = layout.inlineTag && !layout.titleOnly ? 'row' : 'column';
    this.body.hidden = layout.titleOnly;
    this.body.style.paddingLeft = layout.tagOnOwnLine ? HANGING_WIDTH : 0;
    this.description.style.paddingLeft = layout.tagRendered ? HANGING_WIDTH : 0;
  }

  render(width: number): string[] {
    const main = (s: string): string => currentTheme.boldFg('textStrong', s);
    const dim = (s: string): string => currentTheme.fg('textDim', s);

    if (width < 1) {
      return [''];
    }

    const { tagLabel, tagWidth, inlineTag, tagOnOwnLine, titleOnly, tagRendered } = bannerLayout(
      this.state,
      width,
    );
    const tagStyled = tagLabel.length > 0 ? currentTheme.boldFg('primary', tagLabel) : '';
    const tagDisplay = tagStyled.length > 0 ? tagStyled + PADDING : '';
    const bodyIndent = inlineTag ? ' '.repeat(tagWidth) : tagOnOwnLine ? ' '.repeat(HANGING_WIDTH) : '';

    const mainSegments = this.state.mainText === null ? [] : this.state.mainText.split('\n');
    const subSegments = this.state.subText ? this.state.subText.split('\n') : [];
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

  [DOM_ELEMENT](): Box {
    return this;
  }
}
