import type { TuiMouseEvent, TuiMouseEventResult } from '@moonshot-ai/pi-tui';
import {
  themeColor,
  withAlpha,
  type AlphaColor,
  type Element,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { POINTER_TEXT_ALPHA, type PointerLook } from '#/tui/theme/theme';

type ButtonLook = 'idle' | PointerLook;

export type ButtonAction = (event: TuiPointerEvent) => TuiMouseEventResult | void;

export interface ElementButtonsOptions {
  readonly active?: () => boolean;
  readonly cancelsPress?: () => boolean;
  readonly onAct?: () => void;
}

const BACKGROUNDS: Readonly<Record<ButtonLook, AlphaColor | undefined>> = {
  idle: undefined,
  hovered: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered),
  pressed: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed),
};

export class ElementButton {
  private look: ButtonLook = 'idle';
  private off = false;
  private armed = false;

  constructor(
    readonly element: Element,
    readonly action: ButtonAction,
    private readonly options: ElementButtonsOptions = {},
  ) {
    element.addEventListener('pointerenter', () => this.show('hovered'));
    element.addEventListener('pointermove', () => {
      if (this.look === 'idle') this.show('hovered');
      else this.paint();
    });
    element.addEventListener('pointerleave', () => this.show('idle'));
    element.addEventListener('pointerdown', (event) => {
      if (this.off || !this.canAct() || event.button !== 'left') {
        this.armed = false;
        return;
      }
      this.armed = true;
      if (this.cancelsPress()) event.preventDefault();
      this.show('pressed');
    });
    element.addEventListener('pointerup', () => {
      if (this.pressed) this.show('hovered');
    });
    element.addEventListener('click', (event) => {
      const armed = this.armed;
      this.armed = false;
      if (!armed || this.off || !this.canAct() || event.button !== 'left') return;
      const result = this.action(event);
      this.options.onAct?.();
      if (result?.focus !== true || this.cancelsPress()) event.preventDefault();
    });
    this.paint();
  }

  get disabled(): boolean {
    return this.off;
  }

  set disabled(disabled: boolean) {
    this.off = disabled;
    if (disabled) this.armed = false;
    this.paint();
  }

  get pressed(): boolean {
    return this.look === 'pressed';
  }

  show(look: ButtonLook): void {
    this.look = look;
    this.paint();
  }

  refresh(): void {
    this.paint();
  }

  private canAct(): boolean {
    return this.options.active?.() ?? true;
  }

  private cancelsPress(): boolean {
    return this.options.cancelsPress?.() ?? true;
  }

  private paint(): void {
    this.element.style.backgroundColor = this.off ? undefined : BACKGROUNDS[this.look];
    this.element.style.cursor = this.off
      ? 'not-allowed'
      : this.canAct()
        ? 'pointer'
        : undefined;
  }
}

export class ElementButtons {
  private readonly buttons = new Map<string, ElementButton>();

  constructor(private readonly options: ElementButtonsOptions = {}) {}

  set(key: string, element: Element, action: ButtonAction): ElementButton {
    const button = new ElementButton(element, action, this.options);
    this.buttons.set(key, button);
    return button;
  }

  get(key: string): ElementButton | undefined {
    return this.buttons.get(key);
  }

  refresh(): void {
    for (const button of this.buttons.values()) button.refresh();
  }

  clear(): void {
    this.buttons.clear();
  }

  handleMouse(_event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return undefined;
  }
}
