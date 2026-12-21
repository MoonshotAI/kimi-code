import type { TuiMouseEvent, TuiMouseEventResult } from '@moonshot-ai/pi-tui';
import { themeColor, withAlpha, type AlphaColor, type Element } from '@moonshot-ai/pi-tui/dom';

import { POINTER_TEXT_ALPHA, type PointerLook } from '#/tui/theme/theme';

type ButtonLook = 'idle' | PointerLook;

export type ButtonAction = (event: TuiMouseEvent) => TuiMouseEventResult | void;

const BACKGROUNDS: Readonly<Record<ButtonLook, AlphaColor | undefined>> = {
  idle: undefined,
  hovered: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered),
  pressed: withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed),
};

export class ElementButton {
  private look: ButtonLook = 'idle';
  private off = false;

  constructor(
    readonly element: Element,
    readonly action: ButtonAction,
  ) {
    element.addEventListener('pointerenter', () => this.show('hovered'));
    element.addEventListener('pointerleave', () => this.show('idle'));
  }

  get disabled(): boolean {
    return this.off;
  }

  set disabled(disabled: boolean) {
    this.off = disabled;
    this.paint();
  }

  get pressed(): boolean {
    return this.look === 'pressed';
  }

  show(look: ButtonLook): void {
    this.look = look;
    this.paint();
  }

  contains(event: TuiMouseEvent): boolean {
    const { x, y, width, height } = this.element.getBoundingClientRect();
    return event.screenX >= x && event.screenX < x + width && event.screenY >= y && event.screenY < y + height;
  }

  private paint(): void {
    this.element.style.backgroundColor = this.off ? undefined : BACKGROUNDS[this.look];
  }
}

interface ButtonGesture {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  released: boolean;
}

export class ElementButtons {
  private readonly buttons = new Map<string, ElementButton>();
  private gesture: ButtonGesture | undefined;

  set(key: string, element: Element, action: ButtonAction): ElementButton {
    const button = new ElementButton(element, action);
    this.buttons.set(key, button);
    if (this.gesture?.released === false && this.gesture.key === key) button.show('pressed');
    return button;
  }

  get(key: string): ElementButton | undefined {
    return this.buttons.get(key);
  }

  clear(): void {
    this.buttons.clear();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    switch (event.type) {
      case 'press':
        return this.press(event);
      case 'drag':
        return this.gesture?.released === false ? { handled: true, render: false } : undefined;
      case 'release':
        return this.release(event);
      case 'click':
        return this.click(event);
      case 'move':
      case 'wheel':
        return undefined;
    }
  }

  private press(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    this.gesture = undefined;
    if (event.button !== 'left') return undefined;
    const key = this.keyAt(event);
    if (key === undefined) return undefined;
    this.gesture = { key, x: event.screenX, y: event.screenY, released: false };
    this.buttons.get(key)!.show('pressed');
    return { handled: true };
  }

  private release(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const { gesture } = this;
    if (gesture === undefined || gesture.released) return undefined;
    gesture.released = true;
    const button = this.buttons.get(gesture.key);
    if (button === undefined) return { handled: true };
    const inside = button.contains(event);
    if (button.pressed) button.show(inside ? 'hovered' : 'idle');
    const main = event.button === 'left' || event.button === 'none';
    if (!main || !inside || button.disabled) return { handled: true };
    return { handled: true, render: true, ...button.action(event) };
  }

  private click(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const { gesture } = this;
    if (gesture?.released === true && gesture.x === event.screenX && gesture.y === event.screenY) {
      this.gesture = undefined;
      return { handled: true };
    }
    return this.keyAt(event) === undefined ? undefined : { handled: true };
  }

  private keyAt(event: TuiMouseEvent): string | undefined {
    for (const [key, button] of this.buttons) {
      if (!button.disabled && button.contains(event)) return key;
    }
    return undefined;
  }
}
