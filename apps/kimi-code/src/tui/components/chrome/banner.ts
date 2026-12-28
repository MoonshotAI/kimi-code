import { visibleWidth, wrapTextWithAnsi, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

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

export interface BannerViewOptions {
  banner?: BannerState | null;
  layoutWidth?: number;
}

export class BannerView extends Box {
  readonly #head = new Box();
  readonly #tag = new TextBlock();
  readonly #tagText = new Span();
  readonly #tagGap = new Span(PADDING);
  readonly #body = new Box();
  readonly #mainText = new TextBlock();
  readonly #description = new Box();
  readonly #subText = new TextBlock();
  #banner: BannerState | null = null;
  #layoutWidth = WIDTH_BEFORE_LAYOUT;

  constructor(options: BannerViewOptions = {}) {
    super();

    this.style.paddingBottom = 1;
    const star = new Span(`${PREFIX_STAR} `);
    star.style.color = themeColor('primary');
    star.style.bold = true;
    star.style.userSelect = 'none';
    star.style.pointerEvents = 'none';
    this.#tagText.style.color = themeColor('primary');
    this.#tagText.style.bold = true;
    this.#tag.style.flexShrink = 0;
    this.#tag.append(star, this.#tagText, this.#tagGap);

    this.#mainText.style.color = themeColor('textStrong');
    this.#mainText.style.bold = true;
    this.#mainText.style.minHeight = 1;
    this.#body.style.flexGrow = 1;
    this.#body.style.flexShrink = 1;
    this.#body.append(this.#mainText);
    this.#head.append(this.#tag, this.#body);

    this.#subText.style.color = themeColor('textDim');
    this.#description.append(this.#subText);
    this.append(this.#head, this.#description);

    this.banner = options.banner ?? null;
    this.layoutWidth = options.layoutWidth ?? WIDTH_BEFORE_LAYOUT;
  }

  get banner(): BannerState | null {
    return this.#banner;
  }

  set banner(value: BannerState | null) {
    this.#banner = value;
    this.#tagText.textContent = value?.tag ?? '';
    this.#mainText.textContent = value?.mainText ?? '';
    this.#subText.textContent = value?.subText ?? '';
    this.#syncLayout();
  }

  get layoutWidth(): number {
    return this.#layoutWidth;
  }

  set layoutWidth(value: number) {
    this.#layoutWidth = value;
    this.#syncLayout();
  }

  #syncLayout(): void {
    const banner = this.#banner;
    this.hidden = banner === null;
    if (banner === null) return;
    const layout = bannerLayout(banner, this.#layoutWidth);
    this.#tag.hidden = !layout.tagRendered;
    this.#tagGap.hidden = !layout.inlineTag || layout.titleOnly;
    this.#head.style.flexDirection = layout.inlineTag && !layout.titleOnly ? 'row' : 'column';
    this.#body.hidden = layout.titleOnly;
    this.#body.style.paddingLeft = layout.tagOnOwnLine ? HANGING_WIDTH : 0;
    this.#description.hidden = !banner.subText;
    this.#description.style.paddingLeft = layout.tagRendered ? HANGING_WIDTH : 0;
  }
}

export class BannerComponent implements Component, DomComponent {
  private readonly view: BannerView;

  constructor(private readonly state: BannerState) {
    this.view = new BannerView({ banner: state });
  }

  invalidate(): void {}

  setLayoutWidth(width: number): void {
    this.view.layoutWidth = width;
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

  [DOM_ELEMENT](): BannerView {
    return this.view;
  }
}
