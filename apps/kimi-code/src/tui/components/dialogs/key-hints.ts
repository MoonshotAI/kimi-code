import { visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  Span,
  TextBlock,
  themeColor,
  type BoxStyle,
  type SpanStyle,
  type TextBlockStyle,
} from '@moonshot-ai/pi-tui/dom';

import type { ColorToken } from '#/tui/theme';

import { showText, textRows } from './dialog-elements';

const HINT_AND_SEPARATOR = /.+?(?: *· *| {2,}|$)/g;

type HintBoxStyle = Omit<Partial<BoxStyle>, 'userSelect'>;

export class KeyHints {
  readonly element = new Box();
  private shown = '';

  constructor(
    private readonly tone: ColorToken,
    style: HintBoxStyle,
    text = '',
  ) {
    this.element.style.flexDirection = 'row';
    this.element.style.flexWrap = 'wrap';
    this.element.style.flexShrink = 1;
    this.element.style.minHeight = 1;
    Object.assign(this.element.style, style);
    this.element.style.userSelect = 'none';
    this.text = text;
  }

  get text(): string {
    return this.shown;
  }

  set text(text: string) {
    if (text === this.shown) return;
    this.shown = text;
    this.element.replaceChildren(
      ...hintsIn(text).map((hint) => {
        const block = new TextBlock(hint);
        block.style.color = themeColor(this.tone);
        return block;
      }),
    );
  }
}

export class HintRow {
  readonly element = new Box();
  private readonly block = new TextBlock('');

  constructor(
    style: Omit<Partial<TextBlockStyle>, 'userSelect'>,
    box: HintBoxStyle = {},
    ...content: (Span | string)[]
  ) {
    Object.assign(this.element.style, box);
    this.element.style.userSelect = 'none';
    Object.assign(this.block.style, style);
    this.block.style.userSelect = undefined;
    this.block.append(...content);
    this.element.append(this.block);
  }

  get text(): string {
    return this.block.textContent;
  }

  set text(text: string) {
    showText(this.block, text);
  }
}

export function inlineHint(text: string, style: Omit<SpanStyle, 'userSelect'> = {}): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  node.style.userSelect = 'none';
  return node;
}

export function hintRows(text: string, width: number): number {
  let rows = 0;
  let free = 0;
  for (const hint of hintsIn(text)) {
    const hintWidth = visibleWidth(hint);
    if (hintWidth > free) {
      rows += textRows(hint, width);
      free = width;
    }
    free -= hintWidth;
  }
  return rows;
}

function hintsIn(text: string): string[] {
  return text.match(HINT_AND_SEPARATOR) ?? [];
}
