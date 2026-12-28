import {
  Box,
  eventMap,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_DISABLED_OPACITY,
  CONTROL_HOVER_BG,
  hasCommandModifier,
  interceptDisabledPointer,
  styleControlLabel,
} from './styles';

export interface SwitchOptions {
  checked?: boolean;
  onLabel?: string;
  offLabel?: string;
  disabled?: boolean;
  tabbable?: boolean;
}

export interface SwitchEventMap extends ElementEventMap {
  checkedchange: TuiCustomEvent<{ readonly checked: boolean }>;
}

const DEFAULT_ON_LABEL: LocalizedText = { en: 'On', zh: '开启' };
const DEFAULT_OFF_LABEL: LocalizedText = { en: 'Off', zh: '关闭' };

export class Switch extends Box {
  declare readonly [eventMap]: SwitchEventMap;

  readonly #onSegment = new Box();
  readonly #offSegment = new Box();
  readonly #onText = new TextBlock();
  readonly #offText = new TextBlock();
  #checked = false;
  #disabled = false;
  #onLabel: string | undefined;
  #offLabel: string | undefined;

  constructor(options: SwitchOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.gap = 2;
    this.style.userSelect = 'none';

    styleControlLabel(this.#onText);
    styleControlLabel(this.#offText);

    this.#onSegment.append(this.#onText);
    this.#offSegment.append(this.#offText);
    this.append(this.#onSegment, this.#offSegment);
    interceptDisabledPointer(this, () => this.#disabled);

    this.addEventListener('click', (event) => {
      if (this.#disabled || event.button !== 'left') {
        return;
      }
      const target = event.target;
      if (target !== null && this.#onSegment.contains(target)) {
        this.#requestChecked(true);
      } else if (target !== null && this.#offSegment.contains(target)) {
        this.#requestChecked(false);
      } else {
        this.#requestChecked(!this.#checked);
      }
    });

    this.addEventListener('keydown', (event) => {
      if (this.#disabled || hasCommandModifier(event)) {
        return;
      }
      if (event.key === ' ' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        this.#requestChecked(!this.#checked);
      }
    });

    if (options.onLabel !== undefined) {
      this.#onLabel = options.onLabel;
    }
    if (options.offLabel !== undefined) {
      this.#offLabel = options.offLabel;
    }
    this.checked = options.checked ?? false;
    this.disabled = options.disabled ?? false;
    this.tabbable = options.tabbable ?? true;
  }

  get checked(): boolean {
    return this.#checked;
  }

  set checked(value: boolean) {
    this.#checked = value;
    this.#syncVisualState();
  }

  get onLabel(): string {
    return this.#onLabel ?? t(DEFAULT_ON_LABEL);
  }

  set onLabel(value: string) {
    this.#onLabel = value;
    this.#syncVisualState();
  }

  get offLabel(): string {
    return this.#offLabel ?? t(DEFAULT_OFF_LABEL);
  }

  set offLabel(value: string) {
    this.#offLabel = value;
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

  #requestChecked(next: boolean): void {
    if (this.#disabled || next === this.#checked) {
      return;
    }

    const event = new TuiCustomEvent('checkedchange', {
      detail: { checked: next },
      cancelable: true,
    });

    if (this.dispatchEvent(event)) {
      this.checked = next;
    }
  }

  #syncVisualState(): void {
    const onText = this.onLabel;
    const offText = this.offLabel;
    this.#onText.textContent = this.#checked ? `[ ${onText} ]` : onText;
    this.#offText.textContent = !this.#checked ? `[ ${offText} ]` : offText;

    this.style.opacity = this.#disabled ? CONTROL_DISABLED_OPACITY : undefined;
    this.style.cursor = this.#disabled ? 'default' : 'pointer';

    this.#styleSegment(this.#onSegment, this.#onText, this.#checked);
    this.#styleSegment(this.#offSegment, this.#offText, !this.#checked);

    this.style['&:focus-visible'] = this.#disabled ? undefined : { backgroundColor: CONTROL_HOVER_BG };
  }

  #styleSegment(segment: Box, label: TextBlock, active: boolean): void {
    label.style.color = this.#disabled
      ? themeColor('textDim')
      : active
        ? themeColor('primary')
        : themeColor('textMuted');
    label.style.bold = active && !this.#disabled;

    if (this.#disabled || active) {
      segment.style['&:hover'] = undefined;
      segment.style['&:active'] = undefined;
      return;
    }

    segment.style['&:hover'] = { backgroundColor: CONTROL_HOVER_BG };
    segment.style['&:active'] = { backgroundColor: CONTROL_ACTIVE_BG };
  }
}
