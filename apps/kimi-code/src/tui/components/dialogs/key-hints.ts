import { visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  type BoxStyle,
  type Span,
  type SpanStyle,
  type TextBlock,
  type TextBlockStyle,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import type { ColorToken } from '#/tui/theme';

import { multiLine, showText, span, textRows, wrappingRow } from './dialog-elements';

const HINT_AND_SEPARATOR = /.+?(?: *· *| {2,}|$)/g;

type HintBoxStyle = Omit<Partial<BoxStyle>, 'userSelect'>;

export class KeyHints {
  readonly element: Box;
  private shown = '';

  constructor(
    private readonly tone: ColorToken,
    style: HintBoxStyle,
    text = '',
  ) {
    this.element = wrappingRow({ flexShrink: 1, minHeight: 1, ...style, userSelect: 'none' });
    this.text = text;
  }

  get text(): string {
    return this.shown;
  }

  set text(text: string) {
    if (text === this.shown) return;
    this.shown = text;
    this.element.replaceChildren(
      ...hintsIn(text).map((hint) => multiLine(hint, { color: themeColor(this.tone) })),
    );
  }
}

export class HintRow {
  readonly element = new Box();
  private readonly block: TextBlock;

  constructor(
    style: Omit<Partial<TextBlockStyle>, 'userSelect'>,
    box: HintBoxStyle = {},
    ...content: (Span | string)[]
  ) {
    Object.assign(this.element.style, box, { userSelect: 'none' });
    this.block = multiLine('', { ...style, userSelect: undefined });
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
  return span(text, { ...style, userSelect: 'none' });
}

export function lineWithHints(line: TextBlock, box: HintBoxStyle = {}): Box {
  const row = new Box();
  Object.assign(row.style, box, { userSelect: 'none' });
  line.style.userSelect = 'text';
  row.append(line);
  return row;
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
