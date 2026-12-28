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

interface LaidOutHeaderParts {
  readonly marker: string;
  readonly head: string;
  readonly flex: string;
  readonly tail: string;
  readonly unselectableHead: boolean;
  readonly unselectableTail: boolean;
  readonly truncated: boolean;
}

function splitHeadAtBudget(
  marker: string,
  rawHead: string,
  budget: number,
): { readonly marker: string; readonly head: string } {
  if (marker.length === 0) {
    return { marker: '', head: truncateToWidth(rawHead, budget, TRUNCATION_ELLIPSIS) };
  }
  const markerWidth = visibleWidth(marker);
  if (budget <= markerWidth) {
    return {
      marker: truncateToWidth(`${marker}${rawHead}`, budget, TRUNCATION_ELLIPSIS),
      head: '',
    };
  }
  return {
    marker,
    head: truncateToWidth(rawHead, budget - markerWidth, TRUNCATION_ELLIPSIS),
  };
}

function layoutHeaderParts(content: HeaderContent, width: number): LaidOutHeaderParts {
  const safeWidth = Math.max(1, width);
  if (typeof content === 'string') {
    return {
      marker: '',
      head: truncateToWidth(content, safeWidth, TRUNCATION_ELLIPSIS),
      flex: '',
      tail: '',
      unselectableHead: false,
      unselectableTail: false,
      truncated: visibleWidth(content) > safeWidth,
    };
  }
  const marker = content.marker ?? '';
  const rawHead = content.head;
  const head = `${marker}${rawHead}`;
  const { flex, tail } = content;
  const unselectableHead = content.unselectableHead === true;
  const unselectableTail = content.unselectableTail === true;
  const style = flex.style ?? ((text: string) => text);
  const headWidth = visibleWidth(head);
  const tailWidth = visibleWidth(tail);
  const available = safeWidth - headWidth - tailWidth;
  if (available < 2) {
    if (headWidth + tailWidth <= safeWidth) {
      const ellipsis =
        flex.text.length > 0 && safeWidth - headWidth - tailWidth >= 1
          ? style(TRUNCATION_ELLIPSIS)
          : '';
      return {
        marker,
        head: rawHead,
        flex: ellipsis,
        tail,
        unselectableHead,
        unselectableTail,
        truncated: flex.text.length > 0,
      };
    }
    if (safeWidth - tailWidth >= 2) {
      const split = splitHeadAtBudget(marker, rawHead, safeWidth - tailWidth);
      return {
        marker: split.marker,
        head: split.head,
        flex: '',
        tail,
        unselectableHead,
        unselectableTail,
        truncated: true,
      };
    }
    const markerWidth = visibleWidth(marker);
    if (safeWidth <= markerWidth) {
      return {
        marker: truncateToWidth(`${head}${tail}`, safeWidth, TRUNCATION_ELLIPSIS),
        head: '',
        flex: '',
        tail: '',
        unselectableHead,
        unselectableTail,
        truncated: true,
      };
    }
    if (safeWidth <= headWidth) {
      return {
        marker,
        head: truncateToWidth(`${rawHead}${tail}`, safeWidth - markerWidth, TRUNCATION_ELLIPSIS),
        flex: '',
        tail: '',
        unselectableHead,
        unselectableTail,
        truncated: true,
      };
    }
    return {
      marker,
      head: rawHead,
      flex: '',
      tail: truncateToWidth(tail, safeWidth - headWidth, TRUNCATION_ELLIPSIS),
      unselectableHead,
      unselectableTail,
      truncated: true,
    };
  }
  const fitted = fitFlex(flex, available);
  return {
    marker,
    head: rawHead,
    flex: style(fitted),
    tail,
    unselectableHead,
    unselectableTail,
    truncated: fitted !== flex.text,
  };
}

function layoutHeaderContent(
  content: HeaderContent,
  width: number,
): { line: string; truncated: boolean } {
  const parts = layoutHeaderParts(content, width);
  return {
    line: `${parts.marker}${parts.head}${parts.flex}${parts.tail}`,
    truncated: parts.truncated,
  };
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

function decorationAnsiNodes(ansi: string): Span[] {
  const nodes = unselectableAnsiNodes(ansi);
  for (const node of nodes) node.style.pointerEvents = 'none';
  return nodes;
}

function buildHeaderDomNodes(content: HeaderContent, width: number): (Span | string)[] {
  const parts = layoutHeaderParts(content, width);
  const nodes: (Span | string)[] = [];
  if (parts.marker.length > 0) {
    nodes.push(...decorationAnsiNodes(parts.marker));
  }
  if (parts.head.length > 0) {
    nodes.push(
      ...(parts.unselectableHead
        ? decorationAnsiNodes(parts.head)
        : spansFromAnsi(parts.head)),
    );
  }
  if (parts.flex.length > 0) {
    nodes.push(...spansFromAnsi(parts.flex));
  }
  if (parts.tail.length > 0) {
    nodes.push(
      ...(parts.unselectableTail
        ? decorationAnsiNodes(parts.tail)
        : spansFromAnsi(parts.tail)),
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
  private layoutWidth = 76;
  private renderedDomWidth = 0;
  private detailWidth = 76;
  private readonly detailTargets: { readonly box: Box; readonly block: TextBlock; width: number }[] = [];
  private pointerLook: PointerLook | undefined;

  constructor(private content: HeaderContent) {}

  protected getContent(): HeaderContent {
    return this.content;
  }

  setText(content: HeaderContent): void {
    if (sameContent(this.content, content)) return;
    this.content = content;
    this.cache = undefined;
    this.refreshAllDomTargets();
  }

  invalidate(): void {
    this.cache = undefined;
    this.refreshAllDomTargets();
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.layoutWidth && (this.domBox === undefined || this.renderedDomWidth === next)) {
      return;
    }
    this.layoutWidth = next;
    if (this.domBox !== undefined && this.renderedDomWidth !== next) {
      this.syncDomElement(next);
    }
  }

  setDetailLayoutWidth(width: number): void {
    this.dropUnmountedDetails(false);
    const next = Math.max(1, width);
    if (next === this.detailWidth && this.detailTargets.every((item) => item.width === next)) {
      return;
    }
    this.detailWidth = next;
    for (const item of this.detailTargets) {
      if (item.width !== next) {
        item.width = next;
        this.populateHeaderBlock(item.block, undefined, next);
      }
    }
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
      this.syncDomElement(this.layoutWidth);
    }
    return this.domBox;
  }

  createDomElement(width?: number): Box {
    const targetWidth = Math.max(1, width ?? this.detailWidth);
    const box = new Box();
    const block = new TextBlock();
    Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
    this.populateHeaderBlock(block, undefined, targetWidth);
    box.append(block);
    if (width === undefined) {
      this.dropUnmountedDetails(true);
      this.detailTargets.push({ box, block, width: targetWidth });
    }
    return box;
  }

  protected syncDomElement(width?: number): void {
    if (this.domBox === undefined) return;
    const targetWidth = Math.max(
      1,
      width ?? (this.domBox.getBoundingClientRect().width || this.layoutWidth),
    );
    this.renderedDomWidth = targetWidth;
    if (this.domBlock === undefined) {
      const block = new TextBlock();
      Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
      this.domBlock = block;
    }
    this.populateHeaderBlock(this.domBlock, this.getPointerBackground(), targetWidth);
    if (this.domBox.children.length !== 1 || this.domBox.children[0] !== this.domBlock) {
      this.domBox.replaceChildren(this.domBlock);
    }
  }

  private dropUnmountedDetails(force: boolean): void {
    if (!force && !this.detailTargets.some((item) => item.box.parentElement !== null)) return;
    for (let idx = this.detailTargets.length - 1; idx >= 0; idx -= 1) {
      if (this.detailTargets[idx]!.box.parentElement === null) {
        this.detailTargets.splice(idx, 1);
      }
    }
  }

  private refreshAllDomTargets(): void {
    this.syncDomElement();
    this.dropUnmountedDetails(false);
    for (const item of this.detailTargets) {
      const width = item.box.getBoundingClientRect().width || this.detailWidth;
      item.width = width;
      this.populateHeaderBlock(item.block, undefined, width);
    }
  }

  private populateHeaderBlock(
    block: TextBlock,
    background: AlphaColor | undefined,
    width: number,
  ): void {
    const nodes = buildHeaderDomNodes(this.content, width);
    block.style.backgroundColor = background;
    if (nodes.length === 0) {
      block.replaceChildren(' ');
      block.style.userSelect = 'none';
      block.style.pointerEvents = 'none';
      return;
    }
    block.style.userSelect = undefined;
    block.style.pointerEvents = undefined;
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
