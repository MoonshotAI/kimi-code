import {
  type Component,
  Container,
  Marked,
  Markdown as PiMarkdown,
  Spacer,
  type DefaultTextStyle,
  type MarkdownOptions,
  type MarkdownTheme,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, Box, DOM_ELEMENT, type DomComponent, type Element } from '@moonshot-ai/pi-tui/dom';

import type { KimiMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { getMarkdownMermaidMode, type MermaidRenderMode } from '#/tui/utils/markdown-options';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

import { MermaidBlock } from './mermaid-block';

export interface KimiMarkdownOptions extends MarkdownOptions {
  copySource?: boolean;
  onVisualStateChange?: () => void;
}

type MermaidSegment =
  | { kind: 'prose'; source: string; spacedBefore: boolean }
  | { kind: 'mermaid'; body: string; raw: string; spacedBefore: boolean };

const markdownParser = new Marked();

function splitMermaidSegments(source: string): MermaidSegment[] {
  const segments: MermaidSegment[] = [];
  let prose = '';
  let proseSpacedBefore = true;
  let previousWasSpace = true;
  for (const token of markdownParser.lexer(source)) {
    if (token.type === 'code' && isMermaidInfoString(token.lang)) {
      if (prose !== '') {
        segments.push({ kind: 'prose', source: prose, spacedBefore: proseSpacedBefore });
        prose = '';
      }
      segments.push({
        kind: 'mermaid',
        body: token.text,
        raw: token.raw,
        spacedBefore: previousWasSpace,
      });
      previousWasSpace = false;
      continue;
    }
    if (prose === '') {
      proseSpacedBefore = previousWasSpace || token.type === 'space';
    }
    prose += token.raw;
    previousWasSpace = token.type === 'space';
  }
  if (prose !== '') {
    segments.push({ kind: 'prose', source: prose, spacedBefore: proseSpacedBefore });
  }
  return segments;
}

function isMermaidInfoString(lang: string | undefined): boolean {
  return lang?.trim().split(/\s+/)[0]?.toLowerCase() === 'mermaid';
}

interface MarkdownStructure {
  text: string;
  mode: MermaidRenderMode;
  transient: boolean;
}

export class Markdown extends Container implements DomComponent {
  private sourceText: string;
  private readonly paddingX: number;
  private readonly paddingY: number;
  private theme: MarkdownTheme;
  private readonly defaultTextStyle?: DefaultTextStyle;
  private readonly options: KimiMarkdownOptions;
  private structure: MarkdownStructure | undefined;
  private childCache: { width: number; refs: Component[]; childLines: (readonly string[])[]; lines: string[] } | undefined;
  private element: Box | undefined;
  private readonly childElements = new WeakMap<Component, Element>();

  constructor(
    text: string,
    paddingX: number,
    paddingY: number,
    theme: MarkdownTheme,
    defaultTextStyle?: DefaultTextStyle,
    options?: KimiMarkdownOptions,
  ) {
    super();
    this.sourceText = text;
    this.paddingX = paddingX;
    this.paddingY = paddingY;
    this.theme = theme;
    this.defaultTextStyle = defaultTextStyle;
    this.options = options ? { ...options } : {};
  }

  setText(text: string): void {
    this.sourceText = text;
    this.structure = undefined;
    this.childCache = undefined;
    if (this.element !== undefined) this.updateElement(this.element);
  }

  setTheme(theme: MarkdownTheme): void {
    this.theme = theme;
    this.structure = undefined;
    this.childCache = undefined;
    for (const child of this.children) {
      if (child instanceof PiMarkdown || child instanceof MermaidBlock) child.setTheme(theme);
    }
    if (this.element !== undefined) this.updateElement(this.element);
  }

  override invalidate(): void {
    this.structure = undefined;
    this.childCache = undefined;
    super.invalidate();
    if (this.element !== undefined) this.updateElement(this.element);
  }

  private renderChildren(width: number): string[] {
    const cache = this.childCache;
    const refs = this.children;
    const childLines = refs.map((child) => child.render(width));
    if (
      isRenderCacheEnabled() &&
      cache?.width === width &&
      cache.refs.length === refs.length &&
      cache.refs.every((child, index) => child === refs[index] && cache.childLines[index] === childLines[index])
    ) {
      return cache.lines;
    }
    const lines = childLines.flat();
    if (isRenderCacheEnabled()) this.childCache = { width, refs: [...refs], childLines, lines };
    return lines;
  }

  override render(width: number): string[] {
    if (this.sourceText.trim() === '') return [];
    this.ensureStructure();
    const lines = this.renderChildren(width);
    if (this.paddingY === 0) return lines;
    const bgFn = this.defaultTextStyle?.bgColor;
    const empty = ' '.repeat(Math.max(0, width));
    const margins = Array.from({ length: this.paddingY }, () => (bgFn ? bgFn(empty) : empty));
    return [...margins, ...lines, ...margins];
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (this.paddingY === 0) return super.handleMouse(event);
    if (event.y < this.paddingY) return undefined;
    return super.handleMouse({
      ...event,
      y: event.y - this.paddingY,
      height: event.height - this.paddingY * 2,
    });
  }

  [DOM_ELEMENT](): Box {
    if (this.element === undefined) {
      this.element = new Box();
      this.updateElement(this.element);
    }
    return this.element;
  }

  private updateElement(element: Box): void {
    this.ensureStructure();
    const hasText = this.sourceText.trim() !== '';
    element.style.paddingTop = hasText ? this.paddingY : 0;
    element.style.paddingBottom = element.style.paddingTop;
    const children = hasText ? this.children.map((child) => this.childElement(child)) : [];
    reconcileChildren(element, children);
  }

  private childElement(child: Component): Element {
    if (child instanceof PiMarkdown || child instanceof MermaidBlock) return child[DOM_ELEMENT]();
    let element = this.childElements.get(child);
    if (element === undefined) {
      if (child instanceof Spacer) {
        const spacer = new Box();
        Object.assign(spacer.style, { height: 1, userSelect: 'none' });
        element = spacer;
      } else {
        element = new AnsiComponentElement(child);
      }
      this.childElements.set(child, element);
    }
    return element;
  }

  private ensureStructure(): void {
    const mode = getMarkdownMermaidMode();
    const transient = (this.theme as KimiMarkdownTheme).transient === true;
    if (
      this.structure !== undefined &&
      this.structure.text === this.sourceText &&
      this.structure.mode === mode &&
      this.structure.transient === transient
    ) {
      return;
    }
    this.structure = { text: this.sourceText, mode, transient };
    const segments: MermaidSegment[] =
      mode === 'off' || transient
        ? [{ kind: 'prose', source: this.sourceText, spacedBefore: true }]
        : splitMermaidSegments(this.sourceText);
    const previous = this.children;
    const children: Component[] = [];
    for (const [index, segment] of segments.entries()) {
      if (index > 0 && !segment.spacedBefore) {
        const kept = previous[children.length];
        children.push(kept instanceof Spacer ? kept : new Spacer(1));
      }
      children.push(this.segmentComponent(segment, previous[children.length]));
    }
    this.children = children;
  }

  private segmentComponent(segment: MermaidSegment, previous: Component | undefined): Component {
    if (segment.kind === 'mermaid') {
      if (previous instanceof MermaidBlock && previous.matches(segment.body, segment.raw)) {
        previous.setTheme(this.theme);
        return previous;
      }
      return new MermaidBlock(segment.body, segment.raw, this.paddingX, this.theme, this.options);
    }
    if (previous instanceof PiMarkdown) {
      previous.setText(segment.source);
      return previous;
    }
    return new PiMarkdown(
      segment.source,
      this.paddingX,
      0,
      this.theme,
      this.defaultTextStyle,
      this.options,
    );
  }
}

function reconcileChildren(box: Box, desired: readonly Element[]): void {
  const current = box.children;
  if (current.length === desired.length && desired.every((child, index) => current[index] === child)) {
    return;
  }
  const kept = new Set(desired);
  for (let index = current.length - 1; index >= 0; index--) {
    const child = current[index]!;
    if (!kept.has(child)) child.remove();
  }
  for (const [index, child] of desired.entries()) {
    if (current[index] !== child) box.insertBefore(child, current[index] ?? null);
  }
}
