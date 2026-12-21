import type { Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  type DomComponent,
  type Element,
  type StyleColor,
} from '@moonshot-ai/pi-tui/dom';

import type { HasLayoutWidth } from '#/tui/utils/component-capabilities';
import { setBoxChildren } from '#/tui/utils/message-lines';
import { bindPointerLook, POINTER_BACKGROUNDS } from './truncated-header-line';

export abstract class WidthAwareElementComponent
  implements Component, DomComponent, HasLayoutWidth
{
  protected readonly widthTracker = new LayoutWidthTracker();
  private rootElement: Box | undefined;

  invalidate(): void {
    if (this.rootElement !== undefined) {
      this.syncDom(this.widthTracker.width);
    }
  }

  setLayoutWidth(width: number): void {
    const next = this.widthTracker.update(width, this.rootElement !== undefined);
    if (next !== undefined) this.syncDom(next);
  }

  [DOM_ELEMENT](): Box {
    if (this.rootElement === undefined) {
      this.rootElement = this.createDom();
      this.syncDom(this.widthTracker.width);
    }
    return this.rootElement;
  }

  protected abstract createDom(): Box;
  protected abstract syncDom(width: number): void;
  abstract render(width: number): string[];
}

export class LayoutWidthTracker {
  width = 80;
  rendered = -1;

  update(incoming: number, mounted: boolean, dirty = false): number | undefined {
    const next = Math.max(1, incoming);
    if (next === this.width && !dirty && (!mounted || this.rendered === next)) {
      return undefined;
    }
    this.width = next;
    return mounted ? next : undefined;
  }
}

export interface TitledCardDom {
  readonly root: Box;
  readonly cardShell: Box;
  readonly frame: Box;
  readonly body: Box;
  readonly titleBlock: TextBlock;
}

export function createTitledCardDom(
  borderStyle: 'solid' | 'rounded',
  borderColor: StyleColor,
  sidePadding = 1,
): TitledCardDom {
  const root = new Box();
  const cardShell = new Box();
  const frame = new Box();
  Object.assign(frame.style, {
    borderStyle,
    borderColor,
    paddingLeft: sidePadding,
    paddingRight: sidePadding,
  });
  const body = new Box();
  frame.append(body);

  const titleBlock = new TextBlock();
  Object.assign(titleBlock.style, {
    position: 'absolute',
    top: 0,
    left: 1,
    userSelect: 'none',
    textWrap: 'nowrap',
    color: borderColor,
  });
  cardShell.append(frame, titleBlock);
  root.append(cardShell);

  return { root, cardShell, frame, body, titleBlock };
}

export function syncTitledCardFrame(
  card: TitledCardDom,
  options: {
    readonly bordered: boolean;
    readonly leftMargin: number;
    readonly cardWidth?: number;
    readonly fallbackChildren?: readonly Element[];
  },
): void {
  if (options.bordered) {
    card.root.style.paddingLeft = options.leftMargin;
    card.cardShell.style.width = options.cardWidth;
    setBoxChildren(card.frame, [card.body]);
    setBoxChildren(card.root, [card.cardShell]);
    return;
  }
  card.root.style.paddingLeft = 0;
  setBoxChildren(card.root, options.fallbackChildren ?? [card.body]);
}

export function bindLinkSpanLook(span: Span): Span {
  bindPointerLook(span, (look) => {
    const active = look !== undefined && span.href !== undefined;
    span.style.backgroundColor = active ? POINTER_BACKGROUNDS[look] : undefined;
    span.style.underline = active ? true : undefined;
  });
  return span;
}

function cloneSpanWithText(source: Span, text: string, unselectable = false): Span {
  const copy = new Span(text);
  Object.assign(copy.style, source.style);
  if (source.href !== undefined) copy.href = source.href;
  if (unselectable) copy.style.userSelect = 'none';
  return copy;
}

function nodeText(node: Span | string): string {
  return typeof node === 'string' ? node : node.textContent;
}

function sliceInlineNode(node: Span | string, start: number): Span | string {
  const text = nodeText(node).slice(start);
  return typeof node === 'string' ? text : cloneSpanWithText(node, text);
}

function unselectableInlineNode(node: Span | string, text?: string): Span {
  if (typeof node === 'string') {
    const span = new Span(text ?? node);
    span.style.userSelect = 'none';
    return span;
  }
  return cloneSpanWithText(node, text ?? node.textContent, true);
}

export function splitAnsiLineForDom(ansiLine: string): {
  readonly indent: number;
  readonly nodes: (Span | string)[];
} {
  if (ansiLine.length === 0) return { indent: 0, nodes: [] };
  const raw = spansFromAnsi(ansiLine).filter((node) => nodeText(node).length > 0);
  if (raw.length === 0) return { indent: 0, nodes: [] };

  const first = raw[0]!;
  const firstText = nodeText(first);
  if (firstText.startsWith('▌')) {
    const out: (Span | string)[] = [];
    if (firstText.startsWith('▌ ')) {
      out.push(unselectableInlineNode(first, '▌ '));
      const rest = firstText.slice(2);
      if (rest.length > 0) out.push(sliceInlineNode(first, 2));
      out.push(...raw.slice(1));
      return { indent: 0, nodes: out };
    }
    if (firstText === '▌') {
      out.push(unselectableInlineNode(first, '▌'));
      const second = raw[1];
      if (second !== undefined && nodeText(second).startsWith(' ')) {
        out.push(unselectableInlineNode(second, ' '));
        const rest = nodeText(second).slice(1);
        if (rest.length > 0) out.push(sliceInlineNode(second, 1));
        out.push(...raw.slice(2));
        return { indent: 0, nodes: out };
      }
      out.push(...raw.slice(1));
      return { indent: 0, nodes: out };
    }
  }

  const fullText = raw.map(nodeText).join('');
  if (fullText.trim().length === 0) return { indent: 0, nodes: [] };

  let indent = 0;
  while (indent < fullText.length && fullText.charCodeAt(indent) === 32) {
    indent += 1;
  }
  if (indent === 0) return { indent: 0, nodes: raw };

  let remaining = indent;
  const trimmedNodes: (Span | string)[] = [];
  for (const node of raw) {
    if (remaining <= 0) {
      trimmedNodes.push(node);
      continue;
    }
    const text = nodeText(node);
    if (text.length <= remaining) {
      remaining -= text.length;
      continue;
    }
    trimmedNodes.push(sliceInlineNode(node, remaining));
    remaining = 0;
  }
  return { indent, nodes: trimmedNodes };
}
