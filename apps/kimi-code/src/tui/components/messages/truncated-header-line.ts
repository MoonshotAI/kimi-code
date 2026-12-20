import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  withAlpha,
  type AlphaColor,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import {
  ANSI_ESCAPE_PATTERN,
  TAIL_WINDOW_UNITS_PER_CELL,
  TRUNCATION_ELLIPSIS,
} from '#/tui/constant/rendering';
import { POINTER_TEXT_ALPHA, type PointerLook } from '#/tui/theme/theme';

export const POINTER_BACKGROUNDS: Readonly<Record<PointerLook, AlphaColor>> = {
  hovered: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered),
  pressed: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed),
};

export function bindPointerLook(
  element: Element,
  onChange: (look: PointerLook | undefined) => void,
): void {
  let current: PointerLook | undefined;
  const set = (next: PointerLook | undefined): void => {
    if (current === next) return;
    current = next;
    onChange(next);
  };
  element.addEventListener('pointerenter', () => set('hovered'));
  element.addEventListener('pointerleave', () => set(undefined));
  element.addEventListener('pointerdown', (event) =>
    set(event.button === 'left' ? 'pressed' : 'hovered'),
  );
  element.addEventListener('pointerup', () => {
    if (current !== undefined) set('hovered');
  });
}

export interface HeaderFlex {
  readonly text: string;
  readonly style?: (text: string) => string;
  readonly keep: 'head' | 'tail';
}

export interface HeaderSegments {
  readonly marker?: string;
  readonly head: string;
  readonly flex: HeaderFlex;
  readonly tail: string;
  readonly unselectableHead?: boolean;
  readonly unselectableTail?: boolean;
}

export type HeaderContent = string | HeaderSegments;

interface TextUnit {
  readonly text: string;
  readonly width: number;
}

function* textUnits(text: string): Generator<TextUnit> {
  const segmenter = new Intl.Segmenter();
  let offset = 0;
  for (const match of text.matchAll(ANSI_ESCAPE_PATTERN)) {
    if (match.index > offset) {
      for (const segment of segmenter.segment(text.slice(offset, match.index))) {
        yield { text: segment.segment, width: visibleWidth(segment.segment) };
      }
    }
    yield { text: match[0], width: 0 };
    offset = match.index + match[0].length;
  }
  for (const segment of segmenter.segment(text.slice(offset))) {
    yield { text: segment.segment, width: visibleWidth(segment.segment) };
  }
}

function keepHead(text: string, width: number): string {
  const budget = width - visibleWidth(TRUNCATION_ELLIPSIS);
  let out = '';
  let used = 0;
  let truncated = false;
  for (const unit of textUnits(text)) {
    if (used + unit.width > budget) {
      truncated = true;
      break;
    }
    out += unit.text;
    used += unit.width;
  }
  return truncated ? `${out}${TRUNCATION_ELLIPSIS}` : out;
}

function keepTail(text: string, width: number): string {
  const budget = width - visibleWidth(TRUNCATION_ELLIPSIS);
  const window = budget * TAIL_WINDOW_UNITS_PER_CELL + 64;
  const windowed = text.length > window ? text.slice(-window) : text;
  const units = [...textUnits(windowed)];
  if (windowed.length < text.length) units.shift();
  let out = '';
  let used = 0;
  let truncated = windowed.length < text.length;
  for (const unit of units.toReversed()) {
    if (used + unit.width > budget) {
      truncated = true;
      break;
    }
    out = unit.text + out;
    used += unit.width;
  }
  return truncated ? `${TRUNCATION_ELLIPSIS}${out}` : out;
}

function fits(text: string, width: number): boolean {
  let used = 0;
  for (const unit of textUnits(text)) {
    used += unit.width;
    if (used > width) return false;
  }
  return true;
}

function fitFlex(flex: HeaderFlex, width: number): string {
  if (fits(flex.text, width)) return flex.text;
  return flex.keep === 'tail' ? keepTail(flex.text, width) : keepHead(flex.text, width);
}

function layoutHeaderContent(
  content: HeaderContent,
  width: number,
): { line: string; truncated: boolean } {
  const safeWidth = Math.max(1, width);
  if (typeof content === 'string') {
    return {
      line: truncateToWidth(content, safeWidth, TRUNCATION_ELLIPSIS),
      truncated: visibleWidth(content) > safeWidth,
    };
  }
  const head = content.marker === undefined ? content.head : `${content.marker}${content.head}`;
  const { flex, tail } = content;
  const style = flex.style ?? ((text: string) => text);
  const available = safeWidth - visibleWidth(head) - visibleWidth(tail);
  if (available < 2) {
    const headWidth = visibleWidth(head);
    const tailWidth = visibleWidth(tail);
    if (headWidth + tailWidth <= safeWidth) {
      const marker =
        flex.text.length > 0 && safeWidth - headWidth - tailWidth >= 1
          ? style(TRUNCATION_ELLIPSIS)
          : '';
      return { line: `${head}${marker}${tail}`, truncated: flex.text.length > 0 };
    }
    if (safeWidth - tailWidth >= 2) {
      return {
        line: `${truncateToWidth(head, safeWidth - tailWidth, TRUNCATION_ELLIPSIS)}${tail}`,
        truncated: true,
      };
    }
    return {
      line: truncateToWidth(`${head}${tail}`, safeWidth, TRUNCATION_ELLIPSIS),
      truncated: true,
    };
  }
  const fitted = fitFlex(flex, available);
  return { line: `${head}${style(fitted)}${tail}`, truncated: fitted !== flex.text };
}

export function renderHeaderContent(content: HeaderContent, width: number): string {
  return layoutHeaderContent(content, width).line;
}

function sameContent(a: HeaderContent, b: HeaderContent): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return (
    a.marker === b.marker &&
    a.head === b.head &&
    a.tail === b.tail &&
    a.unselectableHead === b.unselectableHead &&
    a.unselectableTail === b.unselectableTail &&
    a.flex.text === b.flex.text &&
    a.flex.keep === b.flex.keep &&
    a.flex.style === b.flex.style
  );
}

export function unselectableAnsiNodes(ansi: string): Span[] {
  const nodes: Span[] = [];
  for (const part of spansFromAnsi(ansi)) {
    if (typeof part === 'string') {
      const span = new Span(part);
      span.style.userSelect = 'none';
      nodes.push(span);
    } else {
      part.style.userSelect = 'none';
      nodes.push(part);
    }
  }
  return nodes;
}

function buildHeaderDomNodes(content: HeaderContent): (Span | string)[] {
  if (typeof content === 'string') {
    return spansFromAnsi(content);
  }
  const nodes: (Span | string)[] = [];
  if (content.marker !== undefined && content.marker.length > 0) {
    nodes.push(...unselectableAnsiNodes(content.marker));
  }
  if (content.head.length > 0) {
    nodes.push(
      ...(content.unselectableHead === true
        ? unselectableAnsiNodes(content.head)
        : spansFromAnsi(content.head)),
    );
  }
  if (content.flex.text.length > 0) {
    const style = content.flex.style ?? ((text: string) => text);
    nodes.push(...spansFromAnsi(style(content.flex.text)));
  }
  if (content.tail.length > 0) {
    nodes.push(
      ...(content.unselectableTail === true
        ? unselectableAnsiNodes(content.tail)
        : spansFromAnsi(content.tail)),
    );
  }
  return nodes;
}

export class TruncatedHeaderLine implements Component, DomComponent {
  private cache:
    | { content: HeaderContent; width: number; lines: string[]; truncated: boolean }
    | undefined;
  private domBox: Box | undefined;
  private domBlock: TextBlock | undefined;
  private pointerLook: PointerLook | undefined;

  constructor(private content: HeaderContent) {}

  protected getContent(): HeaderContent {
    return this.content;
  }

  setText(content: HeaderContent): void {
    if (sameContent(this.content, content)) return;
    this.content = content;
    this.cache = undefined;
    this.syncDomElement();
  }

  invalidate(): void {
    this.cache = undefined;
    this.syncDomElement();
  }

  wasTruncated(): boolean {
    return this.cache?.truncated ?? false;
  }

  wasTruncatedAt(width: number): boolean {
    return layoutHeaderContent(this.content, width).truncated;
  }

  setPointerLook(look: PointerLook | undefined): void {
    if (this.pointerLook === look) return;
    this.pointerLook = look;
    this.applyDomPointerLook();
  }

  protected getPointerBackground(): AlphaColor | undefined {
    return this.pointerLook === undefined ? undefined : POINTER_BACKGROUNDS[this.pointerLook];
  }

  protected applyDomPointerLook(): void {
    if (this.domBlock !== undefined) {
      this.domBlock.style.backgroundColor = this.getPointerBackground();
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.domBox === undefined) {
      const box = new Box();
      const block = new TextBlock();
      Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
      box.append(block);
      this.domBox = box;
      this.domBlock = block;
      this.syncDomElement();
    }
    return this.domBox;
  }

  createDomElement(): Box {
    const box = new Box();
    this.populateHeaderBox(box, undefined);
    return box;
  }

  protected syncDomElement(): void {
    if (this.domBox === undefined) return;
    if (this.domBlock === undefined) {
      const block = new TextBlock();
      Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
      this.domBlock = block;
    }
    this.populateHeaderBlock(this.domBlock, this.getPointerBackground());
    if (this.domBox.children.length !== 1 || this.domBox.children[0] !== this.domBlock) {
      this.domBox.replaceChildren(this.domBlock);
    }
  }

  private populateHeaderBox(box: Box, background: AlphaColor | undefined): void {
    const block = new TextBlock();
    Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
    this.populateHeaderBlock(block, background);
    box.replaceChildren(block);
  }

  private populateHeaderBlock(block: TextBlock, background: AlphaColor | undefined): void {
    const nodes = buildHeaderDomNodes(this.content);
    block.style.backgroundColor = background;
    if (nodes.length === 0) {
      block.replaceChildren(' ');
      block.style.userSelect = 'none';
      return;
    }
    block.style.userSelect = undefined;
    block.replaceChildren(...nodes);
  }

  render(width: number): string[] {
    const cache = this.cache;
    if (cache !== undefined && cache.content === this.content && cache.width === width) {
      return cache.lines;
    }
    const { line, truncated } = layoutHeaderContent(this.content, width);
    const lines = [line];
    this.cache = { content: this.content, width, lines, truncated };
    return lines;
  }
}
