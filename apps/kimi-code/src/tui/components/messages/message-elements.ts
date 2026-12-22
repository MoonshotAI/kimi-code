import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type BoxStyle,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT, TRUNCATION_ELLIPSIS, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';

import { unselectableAnsiNodes } from './truncated-header-line';

export type InlineNode = Span | string;

export class MessageElement {
  private box: Box | undefined;
  private width = WIDTH_BEFORE_LAYOUT;

  constructor(
    private readonly build: (width: number) => readonly Element[],
    private readonly style: BoxStyle = {},
  ) {}

  get(): Box {
    if (this.box === undefined) {
      this.box = new Box();
      Object.assign(this.box.style, this.style);
      this.rebuild();
    }
    return this.box;
  }

  rebuild(): void {
    this.box?.replaceChildren(...this.build(this.width));
  }

  setWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.width) return;
    this.width = next;
    this.rebuild();
  }
}

export abstract class ElementMessageComponent implements DomComponent {
  protected readonly element: MessageElement;

  constructor(style?: BoxStyle) {
    this.element = new MessageElement((width) => this.buildElements(width), style);
  }

  abstract render(width: number): string[];

  protected abstract buildElements(width: number): readonly Element[];

  invalidate(): void {
    this.element.rebuild();
  }

  [DOM_ELEMENT](): Box {
    return this.element.get();
  }
}

export abstract class WidthAwareMessageComponent extends ElementMessageComponent {
  setLayoutWidth(width: number): void {
    this.element.setWidth(width);
  }
}

export function indentedText(ansi: string): InlineNode[] {
  return [...unselectableAnsiNodes(MESSAGE_INDENT), ...spansFromAnsi(ansi)];
}

export function indentedLines(ansi: string): InlineNode[] {
  if (ansi.trim() === '') return [];
  const nodes: InlineNode[] = [...unselectableAnsiNodes(MESSAGE_INDENT)];
  for (const node of spansFromAnsi(ansi)) {
    const lines = (typeof node === 'string' ? node : node.textContent).split('\n');
    for (const [index, line] of lines.entries()) {
      if (index > 0) nodes.push('\n', ...unselectableAnsiNodes(MESSAGE_INDENT));
      if (line !== '') nodes.push(withText(node, line));
    }
  }
  return nodes;
}

export function withText(node: InlineNode, text: string): Span {
  const copy = new Span(text);
  if (typeof node !== 'string') {
    Object.assign(copy.style, node.style);
    copy.href = node.href;
  }
  return copy;
}

export function textBlock(...nodes: InlineNode[]): TextBlock {
  const block = new TextBlock();
  block.append(...nodes);
  return block;
}

export function textBlocks(...texts: string[]): TextBlock[] {
  return texts.filter((ansi) => ansi.trim() !== '').map((ansi) => textBlock(...spansFromAnsi(ansi)));
}

export function markerBlock(marker: string): TextBlock {
  const block = textBlock(...spansFromAnsi(marker));
  Object.assign(block.style, {
    width: visibleWidth(marker),
    flexShrink: 0,
    userSelect: 'none',
  });
  return block;
}

export function hangingRow(marker: TextBlock, ...content: Element[]): Box {
  const body = new Box();
  Object.assign(body.style, { flexGrow: 1, flexBasis: 0 });
  body.append(...content);
  const row = new Box();
  row.style.flexDirection = 'row';
  row.append(marker, body);
  return row;
}

export function truncatedNodes(
  ansi: string,
  width: number,
  ellipsis: string = TRUNCATION_ELLIPSIS,
): InlineNode[] {
  return spansFromAnsi(truncateToWidth(ansi, width, ellipsis));
}

export function unwrapped(...nodes: InlineNode[]): TextBlock {
  const line = textBlock(...nodes);
  line.style.textWrap = 'nowrap';
  return line;
}

export function truncatedLine(ansi: string, width: number, ellipsis?: string): TextBlock {
  return unwrapped(...truncatedNodes(ansi, width, ellipsis));
}

export function borderTitle(title: string, color: (text: string) => string): TextBlock {
  const text = title.trim();
  const start = title.indexOf(text);
  const block = unwrapped(
    ...unselectableAnsiNodes(title.slice(0, start)),
    ...spansFromAnsi(color(text)),
    ...unselectableAnsiNodes(title.slice(start + text.length)),
  );
  Object.assign(block.style, { position: 'absolute', top: -1, left: 0 });
  return block;
}

export function framedBox(style: BoxStyle, ...content: Element[]): Box {
  const box = new Box();
  Object.assign(box.style, { borderStyle: 'rounded', borderColor: themeColor('primary') }, style);
  box.append(...content);
  return box;
}
