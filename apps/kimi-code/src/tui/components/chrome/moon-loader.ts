import { Text, visibleWidth } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ResizeObserver,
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

const SPINNER_FRAMES: Readonly<Record<SpinnerStyle, readonly string[]>> = {
  moon: MOON_SPINNER_FRAMES,
  braille: BRAILLE_SPINNER_FRAMES,
};

function frameAt(style: SpinnerStyle, elapsedMs: number): string {
  const frames = SPINNER_FRAMES[style];
  return frames[Math.floor(Math.max(0, elapsedMs) / MOON_LOADER_FRAME_MS) % frames.length]!;
}

function labelAt(label: SpinnerLabel, time: number): string {
  return typeof label === 'string' ? label : label(time);
}

export interface MoonLoaderViewOptions {
  spinnerStyle?: SpinnerStyle;
  colorFn?: (text: string) => string;
  label?: SpinnerLabel;
  tip?: string;
  content?: string;
  startedAt?: number;
  active?: boolean;
}

export class MoonLoaderView extends Box {
  readonly #row = new Box();
  readonly #block = new TextBlock();
  readonly #frame = new Span();
  readonly #label = new Span();
  readonly #tip = new Span();
  #spinnerStyle: SpinnerStyle = 'moon';
  #colorFn: ((text: string) => string) | undefined;
  #colorSample: string | undefined;
  #labelSource: SpinnerLabel = '';
  #shownLabel = '';
  #tipText = '';
  #content: string | undefined;
  #shownContent: string | undefined;
  #startedAt = 0;
  #time = 0;
  #width = WIDTH_BEFORE_LAYOUT;
  #active = false;
  #frameRequest: number | null = null;
  #resizeObserver: ResizeObserver | null = null;

  constructor(options: MoonLoaderViewOptions = {}) {
    super();

    this.style.userSelect = 'none';
    this.#row.style.paddingLeft = 1;
    this.#row.style.paddingRight = 1;
    this.#tip.style.color = themeColor('textDim');
    this.#block.append(this.#frame, this.#label, this.#tip);
    this.#row.append(this.#block);
    this.append(this.#row);

    this.#spinnerStyle = options.spinnerStyle ?? 'moon';
    this.#colorFn = options.colorFn;
    this.#labelSource = options.label ?? '';
    this.#tipText = options.tip ?? '';
    this.#content = options.content;
    this.#startedAt = options.startedAt ?? performance.now();
    this.#time = this.#startedAt;
    this.#active = options.active ?? false;
    this.#sync();
  }

  get spinnerStyle(): SpinnerStyle {
    return this.#spinnerStyle;
  }

  set spinnerStyle(value: SpinnerStyle) {
    this.#spinnerStyle = value;
    this.#sync();
  }

  get colorFn(): ((text: string) => string) | undefined {
    return this.#colorFn;
  }

  set colorFn(value: ((text: string) => string) | undefined) {
    this.#colorFn = value;
    this.refreshColor();
  }

  get label(): SpinnerLabel {
    return this.#labelSource;
  }

  set label(value: SpinnerLabel) {
    this.#labelSource = value;
    this.#sync();
  }

  get tip(): string {
    return this.#tipText;
  }

  set tip(value: string) {
    this.#tipText = value;
    this.#sync();
  }

  get content(): string | undefined {
    return this.#content;
  }

  set content(value: string | undefined) {
    this.#content = value;
    this.#sync();
  }

  get startedAt(): number {
    return this.#startedAt;
  }

  set startedAt(value: number) {
    this.#startedAt = value;
    this.showTime(value);
  }

  get active(): boolean {
    return this.#active;
  }

  set active(value: boolean) {
    if (value === this.#active) return;
    this.#active = value;
    if (value) this.#requestFrame();
    else this.#cancelFrame();
  }

  showTime(time: number): void {
    this.#time = time;
    this.#sync();
  }

  refreshColor(): boolean {
    const sample = this.#colorFn?.('X') ?? 'X';
    if (sample === this.#colorSample) return false;
    this.#colorSample = sample;
    const [first] = spansFromAnsi(sample);
    const style = first instanceof Span ? first.style : undefined;
    this.#frame.style.color = style?.color;
    this.#frame.style.backgroundColor = style?.backgroundColor;
    this.#frame.style.bold = style?.bold;
    this.#frame.style.dim = style?.dim;
    this.#frame.style.italic = style?.italic;
    this.#frame.style.underline = style?.underline;
    this.#frame.style.strikethrough = style?.strikethrough;
    return true;
  }

  override connectedCallback(): void {
    this.#resizeObserver = new ResizeObserver(([entry]) => {
      this.#resize(entry?.contentRect.width ?? 0);
    });
    this.#resizeObserver.observe(this);
    this.#requestFrame();
  }

  override disconnectedCallback(): void {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    this.#cancelFrame();
  }

  #requestFrame(): void {
    if (!this.#active || !this.isConnected || this.#frameRequest !== null) return;
    this.#frameRequest = requestAnimationFrame((time) => {
      this.#frameRequest = null;
      this.showTime(time);
      this.#requestFrame();
    });
  }

  #cancelFrame(): void {
    if (this.#frameRequest === null) return;
    cancelAnimationFrame(this.#frameRequest);
    this.#frameRequest = null;
  }

  #resize(width: number): void {
    if (width <= 0) return;
    this.#width = width;
    const padding = width >= 3 ? 1 : 0;
    this.#row.style.paddingLeft = padding;
    this.#row.style.paddingRight = padding;
    this.#sync();
  }

  #sync(): void {
    if (this.#content !== undefined) {
      this.hidden = this.#content.trim() === '';
      if (this.#content !== this.#shownContent) {
        this.#block.replaceChildren(...spansFromAnsi(this.#content));
      }
      this.#shownContent = this.#content;
      return;
    }
    this.hidden = false;
    if (this.#shownContent !== undefined) {
      this.#block.replaceChildren(this.#frame, this.#label, this.#tip);
      this.#shownContent = undefined;
    }
    const frame = frameAt(this.#spinnerStyle, this.#time - this.#startedAt);
    if (this.#frame.textContent !== frame) this.#frame.textContent = frame;
    this.refreshColor();
    const label = labelAt(this.#labelSource, this.#time);
    this.#showLabel(label);
    const inline = label === '' ? frame : `${frame} ${label}`;
    const tipFits = visibleWidth(inline) + visibleWidth(this.#tipText) <= this.#width;
    const tip = tipFits ? this.#tipText : '';
    if (this.#tip.textContent !== tip) this.#tip.textContent = tip;
    this.#tip.hidden = tip === '';
  }

  #showLabel(label: string): void {
    if (label === this.#shownLabel) return;
    this.#shownLabel = label;
    if (label === '') this.#label.textContent = '';
    else if (label.includes('\u001B')) this.#label.replaceChildren(' ', ...spansFromAnsi(label));
    else this.#label.textContent = ` ${label}`;
  }
}

export class MoonLoader extends Text implements DomComponent {
  private startedAt = 0;
  private frameTime = 0;
  private frameRequest: number | undefined;
  private active = false;
  private inlineText = '';
  private tip = '';
  private availableWidth = 0;
  private content: string | undefined;
  private view: MoonLoaderView | undefined;

  constructor(
    private readonly ui: TUI,
    private readonly style: SpinnerStyle = 'moon',
    private colorFn?: (s: string) => string,
    private label: SpinnerLabel = '',
  ) {
    super('', 1, 0);
    this.start();
  }

  start(): void {
    this.stop();
    this.active = true;
    this.startedAt = performance.now();
    this.frameTime = this.startedAt;
    if (this.view !== undefined) {
      this.view.startedAt = this.startedAt;
      this.view.active = true;
    }
    this.updateDisplay();
    this.scheduleFrame();
  }

  stop(): void {
    this.catchUp();
    this.active = false;
    if (this.view !== undefined) this.view.active = false;
    if (this.frameRequest === undefined) return;
    this.ui.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }

  dispose(): void {
    this.stop();
  }

  get currentLabel(): string {
    this.catchUp();
    return labelAt(this.label, this.frameTime);
  }

  setLabel(label: SpinnerLabel): void {
    this.label = label;
    if (this.view !== undefined) this.view.label = label;
    this.updateDisplay();
  }

  setColorFn(colorFn: (s: string) => string): void {
    this.colorFn = colorFn;
    if (this.view !== undefined) this.view.colorFn = colorFn;
    this.updateDisplay();
  }

  setTip(tip: string): void {
    this.tip = tip;
    if (this.view !== undefined) this.view.tip = tip;
    this.updateDisplay();
  }

  setAvailableWidth(width: number): void {
    if (this.availableWidth === width) return;
    this.availableWidth = width;
    if (this.content === undefined) this.updateDisplay();
  }

  override setText(text: string): void {
    super.setText(text);
    this.content = text;
    if (this.view !== undefined) this.view.content = text;
    this.ui.requestRender();
  }

  override invalidate(): void {
    super.invalidate();
    this.view?.refreshColor();
  }

  override render(width: number): readonly string[] {
    if (this.active && this.frameRequest === undefined) {
      this.catchUp();
      this.scheduleFrame();
    }
    return super.render(width);
  }

  renderInline(): string {
    this.catchUp();
    return this.inlineText;
  }

  consumeLayoutChange(): boolean {
    return this.view?.isConnected === true && this.view.refreshColor();
  }

  [DOM_ELEMENT](): MoonLoaderView {
    if (this.view === undefined) {
      this.view = new MoonLoaderView({
        spinnerStyle: this.style,
        colorFn: this.colorFn,
        label: this.label,
        tip: this.tip,
        content: this.content,
        startedAt: this.startedAt,
        active: this.active,
      });
      this.view.showTime(this.frameTime);
    }
    return this.view;
  }

  private scheduleFrame(): void {
    if (!this.active || this.frameRequest !== undefined || this.view?.isConnected === true) return;
    this.frameRequest = this.ui.requestAnimationFrame((time) => {
      this.frameRequest = undefined;
      if (!this.active || this.view?.isConnected === true) return;
      const { inlineText } = this;
      this.frameTime = time;
      this.view?.showTime(time);
      this.syncText();
      if (this.inlineText !== inlineText || typeof this.label === 'function') this.ui.requestRender();
      this.scheduleFrame();
    });
  }

  private catchUp(): void {
    if (!this.active || this.frameRequest !== undefined) return;
    this.frameTime = performance.now();
    this.syncText();
  }

  private updateDisplay(): void {
    this.content = undefined;
    if (this.view !== undefined) this.view.content = undefined;
    this.syncText();
    this.ui.requestRender();
  }

  private syncText(): void {
    if (this.content !== undefined) return;
    const frame = frameAt(this.style, this.frameTime - this.startedAt);
    const coloredFrame = this.colorFn?.(frame) ?? frame;
    const label = labelAt(this.label, this.frameTime);
    this.inlineText = label === '' ? coloredFrame : `${coloredFrame} ${label}`;
    const withTip = this.inlineText + currentTheme.fg('textDim', this.tip);
    const tipFits = this.availableWidth === 0 || visibleWidth(withTip) <= this.availableWidth;
    super.setText(this.tip !== '' && tipFits ? withTip : this.inlineText);
  }
}
