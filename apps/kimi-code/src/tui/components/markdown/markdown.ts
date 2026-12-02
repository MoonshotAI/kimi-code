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
const MAY_CONTAIN_MERMAID_RE = /mermaid/i;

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

export class Markdown extends Container {
  private sourceText: string;
  private readonly paddingX: number;
  private readonly paddingY: number;
  private readonly theme: MarkdownTheme;
  private readonly defaultTextStyle?: DefaultTextStyle;
  private readonly options: KimiMarkdownOptions;
  private structure: MarkdownStructure | undefined;
  private prose: PiMarkdown | undefined;
  private childCache: { width: number; refs: Component[]; childLines: (readonly string[])[]; lines: string[] } | undefined;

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
  }

  override invalidate(): void {
    this.structure = undefined;
    this.childCache = undefined;
    super.invalidate();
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
    if (mode === 'off' || transient || !MAY_CONTAIN_MERMAID_RE.test(this.sourceText)) {
      const prose = this.prose;
      if (prose !== undefined && this.children.length === 1 && this.children[0] === prose) {
        prose.setText(this.sourceText);
        return;
      }
      this.clear();
      const created = new PiMarkdown(
        this.sourceText,
        this.paddingX,
        0,
        this.theme,
        this.defaultTextStyle,
        this.options,
      );
      this.prose = created;
      this.addChild(created);
      return;
    }
    this.clear();
    this.prose = undefined;
    for (const [index, segment] of splitMermaidSegments(this.sourceText).entries()) {
      if (index > 0 && !segment.spacedBefore) this.addChild(new Spacer(1));
      this.addChild(
        segment.kind === 'prose'
          ? new PiMarkdown(
              segment.source,
              this.paddingX,
              0,
              this.theme,
              this.defaultTextStyle,
              this.options,
            )
          : new MermaidBlock(segment.body, segment.raw, this.paddingX, this.theme, this.options),
      );
    }
  }
}
