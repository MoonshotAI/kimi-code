import { Text, visibleWidth } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';

import { BRAILLE_SPINNER_FRAMES, MOON_LOADER_FRAME_MS, MOON_SPINNER_FRAMES } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';

export type SpinnerStyle = 'moon' | 'braille';

export type SpinnerLabel = string | ((now: number) => string);

export class MoonLoader extends Text {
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
    this.updateDisplay();
  }

  renderInline(): string {
    return this.inlineText;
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
    this.displayText = text;
    this.setText(this.displayText);
    this.ui.requestRender();
  }
}
