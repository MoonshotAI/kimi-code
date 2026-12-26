import { Text, visibleWidth } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import {
  BRAILLE_SPINNER_FRAMES,
  MOON_LOADER_FRAME_MS,
  MOON_SPINNER_FRAMES,
  WIDTH_BEFORE_LAYOUT,
} from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';

export type SpinnerStyle = 'moon' | 'braille';

export type SpinnerLabel = string | ((now: number) => string);

interface MoonLoaderDom {
  readonly root: Box;
  readonly row: Box;
  readonly block: TextBlock;
  readonly frameSpan: Span;
  readonly labelSpan: Span;
  readonly tipSpan: Span;
  lastWidth: number;
  lastStyleSample: string;
  lastLabel: string;
  lastOverrideAnsiText: string | undefined;
}

export class MoonLoader extends Text implements DomComponent {
  private currentFrame = 0;
  private startedAt = 0;
  private frameTime = 0;
  private frameRequest: number | undefined;
  private active = false;
  private ui: TUI;
  private frames: string[];
  private colorFn?: (s: string) => string;
  private label: SpinnerLabel;
  private displayText = '';
  private inlineText = '';
  private tip: string = '';
  private availableWidth = 0;
  private overrideAnsiText: string | undefined;
  private dom: MoonLoaderDom | undefined;

  constructor(
    ui: TUI,
    style: SpinnerStyle = 'moon',
    colorFn?: (s: string) => string,
    label: SpinnerLabel = '',
  ) {
    super('', 1, 0);
    this.ui = ui;
    this.frames = style === 'moon' ? [...MOON_SPINNER_FRAMES] : [...BRAILLE_SPINNER_FRAMES];
    this.colorFn = colorFn;
    this.label = label;
    this.start();
  }

  start(): void {
    this.stop();
    this.active = true;
    this.currentFrame = 0;
    this.startedAt = performance.now();
    this.frameTime = this.startedAt;
    this.updateDisplay();
    this.scheduleFrame();
  }

  stop(): void {
    this.active = false;
    if (this.frameRequest === undefined) return;
    this.ui.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }

  dispose(): void {
    this.stop();
  }

  get currentLabel(): string {
    return typeof this.label === 'string' ? this.label : this.label(this.frameTime);
  }

  setLabel(label: SpinnerLabel): void {
    this.label = label;
    this.updateDisplay();
  }

  setColorFn(colorFn: (s: string) => string): void {
    this.colorFn = colorFn;
    this.updateDisplay();
  }

  setTip(tip: string): void {
    this.tip = tip;
    this.updateDisplay();
  }

  setAvailableWidth(width: number): void {
    if (this.availableWidth === width) return;
    this.availableWidth = width;
    if (this.overrideAnsiText !== undefined) return;
    this.updateDisplay();
  }

  override setText(text: string): void {
    super.setText(text);
    this.overrideAnsiText = text;
    this.syncDom();
    this.ui.requestRender();
  }

  override invalidate(): void {
    super.invalidate();
    if (this.dom !== undefined && this.overrideAnsiText === undefined) {
      this.syncFrameStyle(this.dom);
    }
  }

  renderInline(): string {
    return this.inlineText;
  }

  consumeLayoutChange(): boolean {
    const { dom } = this;
    if (dom?.root.isConnected !== true) return false;
    const width = dom.root.getBoundingClientRect().width;
    if (width <= 0) return this.syncFrameStyle(dom);
    return this.syncDomWidth(width);
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      const root = new Box();
      root.style.userSelect = 'none';
      const row = new Box();
      Object.assign(row.style, { paddingLeft: 1, paddingRight: 1 });
      const frameSpan = new Span('');
      const labelSpan = new Span('');
      const tipSpan = new Span('');
      tipSpan.style.color = themeColor('textDim');
      const block = new TextBlock('');
      block.append(frameSpan, labelSpan, tipSpan);
      row.append(block);
      root.append(row);
      this.dom = {
        root,
        row,
        block,
        frameSpan,
        labelSpan,
        tipSpan,
        lastWidth: 0,
        lastStyleSample: '',
        lastLabel: '',
        lastOverrideAnsiText: undefined,
      };
      this.syncDomWidth(this.availableWidth > 0 ? this.availableWidth : WIDTH_BEFORE_LAYOUT);
    }
    return this.dom.root;
  }

  private scheduleFrame(): void {
    if (!this.active || this.frameRequest !== undefined) return;
    this.frameRequest = this.ui.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    if (!this.active) return;
    this.frameTime = time;
    const frame = Math.floor(Math.max(0, time - this.startedAt) / MOON_LOADER_FRAME_MS) % this.frames.length;
    if (frame !== this.currentFrame || typeof this.label === 'function') {
      this.currentFrame = frame;
      this.updateDisplay();
    }
    this.scheduleFrame();
  };

  private updateDisplay(): void {
    const frame = this.frames[this.currentFrame]!;
    const coloredFrame = this.colorFn ? this.colorFn(frame) : frame;
    const label = this.currentLabel;
    const baseText = label ? `${coloredFrame} ${label}` : coloredFrame;
    this.inlineText = baseText;
    let text = baseText;
    if (this.tip) {
      const withTip = baseText + currentTheme.fg('textDim', this.tip);
      if (this.availableWidth === 0 || visibleWidth(withTip) <= this.availableWidth) {
        text = withTip;
      }
    }
    this.overrideAnsiText = undefined;
    this.displayText = text;
    super.setText(this.displayText);
    this.syncDom();
    this.ui.requestRender();
  }

  private syncDomWidth(width: number): boolean {
    const { dom } = this;
    if (dom === undefined) return false;
    const nextWidth = Math.max(1, width);
    const padX = nextWidth >= 3 ? 1 : 0;
    let changed = false;
    if (dom.row.style.paddingLeft !== padX) {
      dom.row.style.paddingLeft = padX;
      changed = true;
    }
    if (dom.row.style.paddingRight !== padX) {
      dom.row.style.paddingRight = padX;
      changed = true;
    }
    if (dom.lastWidth !== nextWidth) {
      dom.lastWidth = nextWidth;
      if (this.syncDom()) changed = true;
      return changed;
    }
    if (this.overrideAnsiText === undefined && this.syncFrameStyle(dom)) changed = true;
    return changed;
  }

  private syncFrameStyle(dom: MoonLoaderDom): boolean {
    const sample = this.colorFn ? this.colorFn('X') : 'X';
    if (sample === dom.lastStyleSample) return false;
    dom.lastStyleSample = sample;
    const [first] = spansFromAnsi(sample);
    const style = first instanceof Span ? first.style : undefined;
    dom.frameSpan.style.color = style?.color;
    dom.frameSpan.style.backgroundColor = style?.backgroundColor;
    dom.frameSpan.style.bold = style?.bold;
    dom.frameSpan.style.dim = style?.dim;
    dom.frameSpan.style.italic = style?.italic;
    dom.frameSpan.style.underline = style?.underline;
    dom.frameSpan.style.strikethrough = style?.strikethrough;
    return true;
  }

  private syncDom(): boolean {
    const { dom } = this;
    if (dom === undefined) return false;
    if (this.overrideAnsiText !== undefined) {
      const empty = this.overrideAnsiText.trim() === '';
      let changed = false;
      if (dom.root.hidden !== empty) {
        dom.root.hidden = empty;
        changed = true;
      }
      if (dom.lastOverrideAnsiText !== this.overrideAnsiText) {
        dom.lastOverrideAnsiText = this.overrideAnsiText;
        dom.block.replaceChildren(...spansFromAnsi(this.overrideAnsiText));
        changed = true;
      }
      return changed;
    }
    let changed = false;
    if (dom.root.hidden) {
      dom.root.hidden = false;
      changed = true;
    }
    if (dom.lastOverrideAnsiText !== undefined) {
      dom.lastOverrideAnsiText = undefined;
      dom.block.replaceChildren(dom.frameSpan, dom.labelSpan, dom.tipSpan);
      changed = true;
    }
    const frame = this.frames[this.currentFrame]!;
    if (dom.frameSpan.textContent !== frame) {
      dom.frameSpan.textContent = frame;
      changed = true;
    }
    if (this.syncFrameStyle(dom)) changed = true;
    const label = this.currentLabel;
    if (label !== dom.lastLabel) {
      dom.lastLabel = label;
      if (label === '') {
        dom.labelSpan.textContent = '';
      } else if (label.includes('\u001B')) {
        dom.labelSpan.replaceChildren(' ', ...spansFromAnsi(label));
      } else {
        dom.labelSpan.textContent = ` ${label}`;
      }
      changed = true;
    }
    const effectiveWidth = dom.lastWidth > 0 ? dom.lastWidth : this.availableWidth;
    const showTip =
      this.tip.length > 0 &&
      (effectiveWidth === 0 ||
        visibleWidth(this.inlineText) + visibleWidth(this.tip) <= effectiveWidth);
    const tipText = showTip ? this.tip : '';
    if (dom.tipSpan.textContent !== tipText) {
      dom.tipSpan.textContent = tipText;
      changed = true;
    }
    if (dom.tipSpan.hidden !== !showTip) {
      dom.tipSpan.hidden = !showTip;
      changed = true;
    }
    return changed;
  }
}
