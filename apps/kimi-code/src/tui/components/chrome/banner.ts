import { visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { WidthAwareElementComponent } from '#/tui/components/messages/titled-card-dom';
import { currentTheme } from '#/tui/theme';
import type { BannerState } from '#/tui/types';

const PREFIX_STAR = '✦';
const PADDING = ' ';
const MIN_INLINE_MAIN_TEXT_WIDTH = 16;

interface BannerDom {
  readonly root: Box;
  readonly topBox: Box;
  readonly tagBlock: TextBlock;
  readonly tagTrailSpan: Span;
  readonly mainBox: Box;
  readonly subBox: Box;
}

export class BannerComponent extends WidthAwareElementComponent {
  private dom: BannerDom | undefined;

  constructor(private readonly state: BannerState) {
    super();
  }

  protected createDom(): Box {
    const root = new Box();
    const topBox = new Box();

    const tagBlock = new TextBlock();
    const starSpan = new Span(`${PREFIX_STAR} `);
    Object.assign(starSpan.style, {
      color: themeColor('primary'),
      bold: true,
      userSelect: 'none',
    });
    const tagLabelSpan = new Span(this.state.tag ?? '');
    Object.assign(tagLabelSpan.style, {
      color: themeColor('primary'),
      bold: true,
    });
    const tagTrailSpan = new Span(PADDING);
    Object.assign(tagTrailSpan.style, {
      color: themeColor('primary'),
      bold: true,
      userSelect: 'none',
    });
    tagBlock.append(starSpan, tagLabelSpan, tagTrailSpan);

    const mainBox = new Box();
    const mainBlock = new TextBlock(this.state.mainText ?? '');
    Object.assign(mainBlock.style, {
      color: themeColor('textStrong'),
      bold: true,
    });
    mainBox.append(mainBlock);

    topBox.append(tagBlock, mainBox);

    const subBox = new Box();
    const subBlock = new TextBlock(this.state.subText ?? '');
    subBlock.style.color = themeColor('textDim');
    subBox.append(subBlock);

    root.append(topBox, subBox);
    this.dom = {
      root,
      topBox,
      tagBlock,
      tagTrailSpan,
      mainBox,
      subBox,
    };
    return root;
  }

  protected syncDom(width: number): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const safeWidth = Math.max(1, width);
    this.widthTracker.rendered = safeWidth;

    const tagText = this.state.tag ?? '';
    const hasTag = tagText.length > 0;
    const tagWidth = hasTag ? visibleWidth(`${PREFIX_STAR} ${tagText}${PADDING}`) : 0;
    const showTag = tagWidth > 0 && tagWidth < safeWidth;
    const hangingWidth = visibleWidth(PREFIX_STAR + PADDING);
    const tagOnOwnLine = showTag && safeWidth - tagWidth < MIN_INLINE_MAIN_TEXT_WIDTH;
    const inlineTag = showTag && !tagOnOwnLine;
    const titleOnly = this.state.mainText === null;
    const tagRendered = titleOnly ? hasTag : showTag;
    const bodyContentWidth =
      safeWidth - (inlineTag ? tagWidth : tagOnOwnLine ? hangingWidth : 0);

    if (!titleOnly && bodyContentWidth <= 0) {
      dom.topBox.hidden = true;
      dom.subBox.hidden = true;
      dom.root.style.minHeight = 1;
      dom.root.style.paddingBottom = 0;
      return;
    }

    dom.root.style.minHeight = undefined;
    dom.root.style.paddingBottom = 1;

    if (titleOnly) {
      dom.topBox.hidden = !hasTag;
      dom.topBox.style.flexDirection = 'column';
      dom.tagBlock.hidden = !hasTag;
      Object.assign(dom.tagBlock.style, {
        textWrap: 'wrap',
        flexShrink: 1,
      });
      dom.tagTrailSpan.hidden = true;
      dom.mainBox.hidden = true;
    } else if (inlineTag) {
      dom.topBox.hidden = false;
      dom.topBox.style.flexDirection = 'row';
      dom.tagBlock.hidden = false;
      Object.assign(dom.tagBlock.style, {
        textWrap: 'nowrap',
        flexShrink: 0,
      });
      dom.tagTrailSpan.hidden = false;
      dom.mainBox.hidden = false;
      Object.assign(dom.mainBox.style, {
        flexGrow: 1,
        flexBasis: 0,
        paddingLeft: 0,
        minHeight: (this.state.mainText ?? '').length === 0 ? 1 : undefined,
      });
    } else {
      dom.topBox.hidden = false;
      dom.topBox.style.flexDirection = 'column';
      dom.tagBlock.hidden = !tagOnOwnLine;
      Object.assign(dom.tagBlock.style, {
        textWrap: 'nowrap',
        flexShrink: 0,
      });
      dom.tagTrailSpan.hidden = true;
      dom.mainBox.hidden = false;
      Object.assign(dom.mainBox.style, {
        flexGrow: undefined,
        flexBasis: undefined,
        paddingLeft: tagOnOwnLine ? hangingWidth : 0,
        minHeight: (this.state.mainText ?? '').length === 0 ? 1 : undefined,
      });
    }

    const hasSub = Boolean(this.state.subText && this.state.subText.length > 0);
    dom.subBox.hidden = !hasSub;
    const descContentWidth = safeWidth - (tagRendered ? hangingWidth : 0);
    dom.subBox.style.paddingLeft = tagRendered && descContentWidth > 0 ? hangingWidth : 0;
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
    const hangingWidth = visibleWidth(PREFIX_STAR + PADDING);
    const tagOnOwnLine = showTag && width - tagWidth < MIN_INLINE_MAIN_TEXT_WIDTH;
    const inlineTag = showTag && !tagOnOwnLine;
    const bodyIndent = inlineTag ? ' '.repeat(tagWidth) : tagOnOwnLine ? ' '.repeat(hangingWidth) : '';

    const mainSegments = this.state.mainText === null ? [] : this.state.mainText.split('\n');
    const subSegments = this.state.subText ? this.state.subText.split('\n') : [];
    const titleOnly = mainSegments.length === 0;
    const tagRendered = titleOnly ? tagStyled.length > 0 : showTag;
    const bodyContentWidth =
      width - (inlineTag ? tagWidth : tagOnOwnLine ? hangingWidth : 0);
    const descContentWidth = width - (tagRendered ? hangingWidth : 0);
    const descIndent = tagRendered && descContentWidth > 0 ? ' '.repeat(hangingWidth) : '';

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
