import {
  Box,
  colorMix,
  TextBlock,
  themeColor,
  TuiPointerEvent,
  withAlpha,
  type BoxStyle,
  type StyleColor,
} from '@moonshot-ai/pi-tui/dom';

import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_DISABLED_OPACITY,
  CONTROL_HOVER_BG,
  styleControlLabel,
  styleInlinePillBox,
} from './styles';

export type ButtonVariant = 'ghost' | 'primary' | 'danger';

export interface ButtonOptions {
  label?: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  tabbable?: boolean;
}

const DANGER_HOVER = withAlpha(themeColor('error'), POINTER_TEXT_ALPHA.hovered);
const DANGER_ACTIVE = withAlpha(themeColor('error'), POINTER_TEXT_ALPHA.pressed);
const PRIMARY_BG = themeColor('primary');
const PRIMARY_HOVER = colorMix(PRIMARY_BG, themeColor('textStrong'), 0.14);
const PRIMARY_ACTIVE = colorMix(PRIMARY_BG, themeColor('textDim'), 0.2);

export class Button extends Box {
  readonly #labelNode = new TextBlock();
  #label = '';
  #variant: ButtonVariant = 'ghost';
  #disabled = false;

  constructor(options: ButtonOptions = {}) {
    super();

    styleInlinePillBox(this);
    styleControlLabel(this.#labelNode);

    this.addEventListener('pointerdown', (event) => {
      if (this.#disabled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    });

    this.addEventListener('click', (event) => {
      if (this.#disabled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    });

    this.addEventListener('keydown', (event) => {
      if (this.#disabled) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const rect = this.getBoundingClientRect();
        this.dispatchEvent(
          new TuiPointerEvent(
            'click',
            { x: rect.x, y: rect.y, button: 'left', detail: 1 },
            { bubbles: true, cancelable: true },
          ),
        );
      }
    });

    this.variant = options.variant ?? 'ghost';
    this.disabled = options.disabled ?? false;
    this.tabbable = options.tabbable ?? true;
    this.label = options.label ?? '';
  }

  get label(): string {
    return this.#label;
  }

  set label(value: string) {
    this.#label = value;
    this.#labelNode.textContent = value;
    if (value !== '') {
      if (this.#labelNode.parentElement !== this) {
        this.prepend(this.#labelNode);
      }
    } else if (this.#labelNode.parentElement === this) {
      this.#labelNode.remove();
    }
  }

  get variant(): ButtonVariant {
    return this.#variant;
  }

  set variant(value: ButtonVariant) {
    this.#variant = value;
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

  #syncVisualState(): void {
    const palette = variantColors(this.#variant);
    this.style.backgroundColor = palette.bg;
    this.style.cursor = this.#disabled ? 'default' : 'pointer';
    this.style.opacity = this.#disabled ? CONTROL_DISABLED_OPACITY : undefined;
    this.#labelNode.style.color = this.#disabled ? themeColor('textDim') : palette.fg;
    this.#labelNode.style.bold = this.#variant === 'primary' && !this.#disabled;

    if (this.#disabled) {
      this.style['&:hover'] = undefined;
      this.style['&:focus-visible'] = undefined;
      this.style['&:active'] = undefined;
      return;
    }

    const hoverStyle: BoxStyle = { backgroundColor: palette.hover };
    const focusStyle: BoxStyle = { backgroundColor: palette.hover };
    const activeStyle: BoxStyle = { backgroundColor: palette.active };
    this.style['&:hover'] = hoverStyle;
    this.style['&:focus-visible'] = focusStyle;
    this.style['&:active'] = activeStyle;
  }
}

function variantColors(variant: ButtonVariant): {
  readonly bg: StyleColor | undefined;
  readonly fg: StyleColor;
  readonly hover: StyleColor;
  readonly active: StyleColor;
} {
  if (variant === 'primary') {
    return {
      bg: PRIMARY_BG,
      fg: themeColor('primaryForeground'),
      hover: PRIMARY_HOVER,
      active: PRIMARY_ACTIVE,
    };
  }
  if (variant === 'danger') {
    return {
      bg: undefined,
      fg: themeColor('error'),
      hover: DANGER_HOVER,
      active: DANGER_ACTIVE,
    };
  }
  return {
    bg: undefined,
    fg: themeColor('text'),
    hover: CONTROL_HOVER_BG,
    active: CONTROL_ACTIVE_BG,
  };
}
