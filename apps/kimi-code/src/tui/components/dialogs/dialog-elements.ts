import {
  Box,
  Span,
  TextBlock,
  themeColor,
  type Element,
  type SpanStyle,
  type TextBlockStyle,
} from '@moonshot-ai/pi-tui/dom';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import type { ColorToken } from '#/tui/theme';
import type { MouseRowRegion } from '#/tui/utils/mouse-hit-test';

export const UNFOCUSED_OPACITY = 0.55;

export function span(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

export function singleLine(text: string, style: Partial<TextBlockStyle> = {}): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' }, style);
  return block;
}

export function blankRow(): Box {
  const box = new Box();
  box.style.height = 1;
  return box;
}

export function wrapped(text: string, tone: ColorToken): TextBlock | undefined {
  const words = text.trim().split(/\s+/).join(' ');
  if (words.length === 0) return undefined;
  const block = new TextBlock(words);
  block.style.color = themeColor(tone);
  return block;
}

export function wrappedText(indent: number, text: string, tone: ColorToken): Box[] {
  const block = wrapped(text, tone);
  return block === undefined ? [] : [indented(indent, block)];
}

export function indented(indent: number, block: TextBlock): Box {
  const box = new Box();
  box.style.paddingLeft = indent;
  box.append(block);
  return box;
}

export function ruledFrame(): Box {
  const frame = new Box();
  Object.assign(frame.style, {
    borderTopStyle: 'solid',
    borderBottomStyle: 'solid',
    borderColor: themeColor('primary'),
    flexShrink: 0,
  });
  return frame;
}

export function ruledHead(): Box {
  const head = new Box();
  Object.assign(head.style, { borderTopStyle: 'solid', borderColor: themeColor('primary') });
  return head;
}

export function ruledFoot(): Box {
  const foot = new Box();
  Object.assign(foot.style, { borderBottomStyle: 'solid', borderColor: themeColor('primary') });
  return foot;
}

export function pointerSpan(): Span {
  return span('', { userSelect: 'none' });
}

export function showPointer(pointer: Span, selected: boolean): void {
  const mark = `  ${selected ? SELECT_POINTER : ' '} `;
  if (pointer.textContent !== mark) pointer.textContent = mark;
  pointer.style.color = themeColor(selected ? 'primary' : 'textDim');
}

export function showText(node: Span | TextBlock, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export function fadeUnlessFocused(box: Box, focused: boolean): void {
  box.style.opacity = focused ? undefined : UNFOCUSED_OPACITY;
}

export function rowRegions(rows: readonly Element[], origin: Element, firstIndex: number): MouseRowRegion[] {
  const top = origin.getBoundingClientRect().y;
  return rows.map((row, offset) => {
    const rect = row.getBoundingClientRect();
    return { start: rect.y - top, end: rect.y + rect.height - top, index: firstIndex + offset };
  });
}
