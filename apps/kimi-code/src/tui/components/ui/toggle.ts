import {
  Box,
  eventMap,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_DISABLED_OPACITY,
  CONTROL_HOVER_BG,
  hasCommandModifier,
  interceptDisabledPointer,
  PRIMARY_ACTIVE_BG,
  PRIMARY_BG,
  PRIMARY_HOVER_BG,
  styleControlLabel,
  styleInlinePillBox,
} from './styles';

export interface ToggleOptions {
  label?: string;
  pressed?: boolean;
  disabled?: boolean;
  tabbable?: boolean;
}

export interface ToggleEventMap extends ElementEventMap {
  pressedchange: TuiCustomEvent<{ readonly value: boolean }>;
}

export class Toggle extends Box {
  declare readonly [eventMap]: ToggleEventMap;

  readonly #labelNode = new TextBlock();
  #pressed = false;
  #disabled = false;

  constructor(options: ToggleOptions = {}) {
    super();

    styleInlinePillBox(this);
    styleControlLabel(this.#labelNode);
    this.append(this.#labelNode);
    interceptDisabledPointer(this, () => this.#disabled);

    this.addEventListener('click', (event) => {
      if (event.button !== 'left') {
        return;
      }
      this.#activate();
    });

    this.addEventListener('keydown', (event) => {
      if (this.#disabled || hasCommandModifier(event)) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.#activate();
      }
    });

    this.label = options.label ?? '';
    this.pressed = options.pressed ?? false;
    this.disabled = options.disabled ?? false;
    this.tabbable = options.tabbable ?? true;
  }

  get label(): string {
    return this.#labelNode.textContent;
  }

  set label(value: string) {
    this.#labelNode.textContent = value;
  }

  get pressed(): boolean {
    return this.#pressed;
  }

  set pressed(value: boolean) {
    this.#pressed = value;
    this.#syncVisualState();
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    this.#disabled = value;
    this.focusable = !value;
    this.#syncVisualState();
  }

  #activate(): void {
    if (this.#disabled) {
      return;
    }

    const next = !this.#pressed;
    const event = new TuiCustomEvent('pressedchange', {
      detail: { value: next },
      cancelable: true,
    });

    if (this.dispatchEvent(event)) {
      this.pressed = next;
    }
  }

  #syncVisualState(): void {
    this.style.opacity = this.#disabled ? CONTROL_DISABLED_OPACITY : undefined;
    this.style.cursor = this.#disabled ? 'default' : 'pointer';
    this.style.backgroundColor = this.#pressed ? PRIMARY_BG : undefined;
    this.#labelNode.style.color = this.#disabled
      ? themeColor('textDim')
      : this.#pressed
        ? themeColor('primaryForeground')
        : themeColor('textMuted');
    this.#labelNode.style.bold = this.#pressed && !this.#disabled;

    if (this.#disabled) {
      this.style['&:hover'] = undefined;
      this.style['&:focus-visible'] = undefined;
      this.style['&:active'] = undefined;
      return;
    }

    const hoverBg = this.#pressed ? PRIMARY_HOVER_BG : CONTROL_HOVER_BG;
    const activeBg = this.#pressed ? PRIMARY_ACTIVE_BG : CONTROL_ACTIVE_BG;
    this.style['&:hover'] = { backgroundColor: hoverBg };
    this.style['&:focus-visible'] = { backgroundColor: hoverBg };
    this.style['&:active'] = { backgroundColor: activeBg };
  }
}
