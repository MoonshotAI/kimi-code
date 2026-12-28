import { Text, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  eventMap,
  Span,
  TextBlock,
  TuiCustomEvent,
  type DomComponent,
  type Element,
  type ElementEventMap,
  type SpanStyle,
} from '@moonshot-ai/pi-tui/dom';

import { RESULT_PREVIEW_LINES } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';
import { hasLayoutWidth } from '#/tui/utils/component-capabilities';

export interface RendererContext {
  readonly expanded: boolean;
}

export type ResultRenderer = (
  toolCall: ToolCallBlockData,
  result: ToolResultBlockData,
  ctx: RendererContext,
) => Component[];

export const PREVIEW_LINES = RESULT_PREVIEW_LINES;

export interface CloneableDomComponent extends DomComponent {
  createDomElement(): Box;
}

export function hasCloneableDomElement(value: unknown): value is CloneableDomComponent {
  return (
    typeof value === 'object' &&
    value !== null &&
    DOM_ELEMENT in value &&
    'createDomElement' in value &&
    typeof (value as CloneableDomComponent).createDomElement === 'function'
  );
}

export function domElementForCard(child: Component): Element {
  if (DOM_ELEMENT in child) return (child as DomComponent)[DOM_ELEMENT]();
  return new AnsiComponentElement(child);
}

export function domElementForDetail(child: Component): Element {
  if (hasCloneableDomElement(child)) return child.createDomElement();
  if (DOM_ELEMENT in child) {
    const el = (child as DomComponent)[DOM_ELEMENT]();
    if (el.parentElement === undefined) return el;
  }
  return new AnsiComponentElement(child);
}

export class CardOnly implements Component, DomComponent {
  private element: Box | undefined;

  constructor(private readonly inner: Component) {}

  render(width: number): readonly string[] {
    return this.inner.render(width);
  }

  invalidate(): void {
    this.inner.invalidate();
    if (this.element !== undefined) {
      this.element.replaceChildren(domElementForCard(this.inner));
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.element === undefined) {
      this.element = new Box();
      this.element.append(domElementForCard(this.inner));
    }
    return this.element;
  }

  setLayoutWidth(width: number): void {
    if (hasLayoutWidth(this.inner)) this.inner.setLayoutWidth(width);
  }
}

export interface ToolTextDomSpec {
  readonly paddingLeft?: number;
  readonly paddingRight?: number;
  readonly userSelect?: 'text' | 'none';
  readonly prefix?: { readonly width: number; readonly build: () => (Span | string)[] };
  readonly build: () => (Span | string)[];
}

export abstract class CloneableDomBox implements Component, CloneableDomComponent {
  private element: Box | undefined;

  abstract render(width: number): readonly string[];

  invalidate(): void {
    this.onInvalidate();
    if (this.element !== undefined) {
      this.populateDomBox(this.element);
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.element === undefined) {
      this.element = this.createDomElement();
    }
    return this.element;
  }

  createDomElement(): Box {
    const box = new Box();
    this.populateDomBox(box);
    return box;
  }

  protected onInvalidate(): void {}

  protected abstract populateDomBox(box: Box): void;
}

export abstract class WidthAwareDomBox implements Component, CloneableDomComponent {
  private domElement: Box | undefined;
  private cardLayoutWidth = 76;
  private renderedCardWidth = 0;
  private detailLayoutWidth = 76;
  private readonly detailBoxes: { readonly box: Box; width: number }[] = [];

  abstract render(width: number): readonly string[];

  private pruneDetachedDetailBoxes(dropAllUnmounted = false): void {
    const keepUnmounted = !dropAllUnmounted && !this.detailBoxes.some((entry) => entry.box.parentElement !== null);
    if (keepUnmounted) return;
    for (let index = this.detailBoxes.length - 1; index >= 0; index -= 1) {
      if (this.detailBoxes[index]!.box.parentElement === null) {
        this.detailBoxes.splice(index, 1);
      }
    }
  }

  invalidate(): void {
    this.onInvalidate();
    this.pruneDetachedDetailBoxes();
    if (this.domElement !== undefined) {
      const width = this.domElement.getBoundingClientRect().width || this.cardLayoutWidth;
      this.renderedCardWidth = width;
      this.populateDomBox(this.domElement, width);
    }
    for (const entry of this.detailBoxes) {
      const width = entry.box.getBoundingClientRect().width || this.detailLayoutWidth;
      entry.width = width;
      this.populateDomBox(entry.box, width);
    }
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (
      next === this.cardLayoutWidth &&
      (this.domElement === undefined || this.renderedCardWidth === next)
    ) {
      return;
    }
    this.cardLayoutWidth = next;
    if (this.domElement !== undefined && this.renderedCardWidth !== next) {
      this.renderedCardWidth = next;
      this.populateDomBox(this.domElement, next);
    }
  }

  setDetailLayoutWidth(width: number): void {
    this.pruneDetachedDetailBoxes();
    const next = Math.max(1, width);
    if (next === this.detailLayoutWidth && this.detailBoxes.every((entry) => entry.width === next)) {
      return;
    }
    this.detailLayoutWidth = next;
    for (const entry of this.detailBoxes) {
      if (entry.width !== next) {
        entry.width = next;
        this.populateDomBox(entry.box, next);
      }
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      const box = new Box();
      this.renderedCardWidth = this.cardLayoutWidth;
      this.populateDomBox(box, this.cardLayoutWidth);
      this.domElement = box;
    }
    return this.domElement;
  }

  createDomElement(width?: number): Box {
    const targetWidth = Math.max(1, width ?? this.detailLayoutWidth);
    const box = new Box();
    this.populateDomBox(box, targetWidth);
    if (width === undefined) {
      this.pruneDetachedDetailBoxes(true);
      this.detailBoxes.push({ box, width: targetWidth });
    }
    return box;
  }

  protected onInvalidate(): void {}

  protected abstract populateDomBox(box: Box, width: number): void;
}

export interface ConnectionBoxEventMap extends ElementEventMap {
  connectchange: TuiCustomEvent<{ readonly connected: boolean }>;
}

export class ConnectionBox extends Box {
  declare readonly [eventMap]: ConnectionBoxEventMap;

  override connectedCallback(): void {
    this.dispatchEvent(new TuiCustomEvent('connectchange', { detail: { connected: true } }));
  }

  override disconnectedCallback(): void {
    this.dispatchEvent(new TuiCustomEvent('connectchange', { detail: { connected: false } }));
  }
}

export interface ToolCardFrame {
  readonly root: ConnectionBox;
  readonly headerRow: Box;
  readonly bodyBox: Box;
}

export function createToolCardFrame(headerChild: Element): ToolCardFrame {
  const root = new ConnectionBox();
  root.style.paddingTop = 1;
  const headerRow = new Box();
  headerRow.append(headerChild);
  const bodyBox = new Box();
  root.append(headerRow, bodyBox);
  return { root, headerRow, bodyBox };
}

export class ToolTextComponent extends CloneableDomBox {
  private readonly text: Text;

  constructor(
    ansiText: string,
    paddingX: number,
    paddingY: number,
    private readonly domSpec: ToolTextDomSpec,
  ) {
    super();
    this.text = new Text(ansiText, paddingX, paddingY);
  }

  render(width: number): readonly string[] {
    return this.text.render(width);
  }

  protected override onInvalidate(): void {
    this.text.invalidate();
  }

  protected override populateDomBox(box: Box): void {
    const { paddingLeft, paddingRight, userSelect, prefix, build } = this.domSpec;
    Object.assign(box.style, {
      paddingLeft,
      paddingRight,
      userSelect,
      flexDirection: prefix === undefined ? 'column' : 'row',
    });
    const nodes = build();
    if (prefix === undefined) {
      if (nodes.length === 0) {
        const blank = new Box();
        blank.style.height = 1;
        box.replaceChildren(blank);
        return;
      }
      const block = new TextBlock();
      block.append(...nodes);
      box.replaceChildren(block);
      return;
    }
    const prefixBlock = new TextBlock();
    prefixBlock.style.width = prefix.width;
    prefixBlock.style.flexShrink = 0;
    prefixBlock.style.userSelect = 'none';
    prefixBlock.style.pointerEvents = 'none';
    prefixBlock.append(...prefix.build());
    const bodyBlock = new TextBlock();
    Object.assign(bodyBlock.style, { flexGrow: 1, flexBasis: 0 });
    bodyBlock.append(...nodes);
    box.replaceChildren(prefixBlock, bodyBlock);
  }
}

export function styledToolSpan(text: string, style: SpanStyle): Span {
  const span = new Span(text);
  Object.assign(span.style, style);
  return span;
}

export function dimPaddedText(
  text: string,
  paddingX: number,
  userSelect?: 'text' | 'none',
): ToolTextComponent {
  return new ToolTextComponent(currentTheme.dim(text), paddingX, 0, {
    paddingLeft: paddingX,
    paddingRight: paddingX,
    userSelect,
    build: () => (text.length === 0 ? [] : [styledToolSpan(text, { dim: true })]),
  });
}

export function indentedDimText(
  indentSpaces: number,
  text: string,
  userSelect?: 'text' | 'none',
): ToolTextComponent {
  return new ToolTextComponent(`${' '.repeat(indentSpaces)}${currentTheme.dim(text)}`, 0, 0, {
    paddingLeft: indentSpaces,
    userSelect,
    build: () => (text.length === 0 ? [] : [styledToolSpan(text, { dim: true })]),
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes)}m ${String(remainder)}s`;
}

export function isSpilledToolOutput(output: string): boolean {
  return output.startsWith('Tool output exceeded ');
}

export function strArg(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = args[key];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

const PER_LINE_SPILL_POINTER = '[Per-line truncation occurred;';

export function stripSpillPointer(output: string): string {
  if (output.startsWith(PER_LINE_SPILL_POINTER)) return '';
  const at = output.indexOf(`\n${PER_LINE_SPILL_POINTER}`);
  return at < 0 ? output : output.slice(0, at);
}
