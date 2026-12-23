import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, type BoxStyle, themeColor } from '@moonshot-ai/pi-tui/dom';

import type { ColorToken } from '#/tui/theme';

import { multiLine, textRows, wrappingRow } from './dialog-elements';

const HINT_AND_SEPARATOR = /.+?(?: *· *| {2,}|$)/g;

export class KeyHints {
  readonly element: Box;
  private shown = '';

  constructor(
    private readonly tone: ColorToken,
    style: Partial<BoxStyle>,
    text = '',
  ) {
    this.element = wrappingRow({ flexShrink: 1, minHeight: 1, ...style });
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
