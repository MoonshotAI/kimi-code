import { TextBlock } from '@moonshot-ai/pi-tui/dom';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_HOVER_BG,
  interceptDisabledPointer,
} from '#/tui/components/ui/styles';

export interface LabelButtonOptions {
  label?: string;
  disabled?: boolean;
}

export class LabelButton extends TextBlock {
  #disabled = false;

  constructor(options: LabelButtonOptions = {}) {
    super();

    this.style.textWrap = 'nowrap';
    this.style.flexShrink = 0;
    interceptDisabledPointer(this, () => this.#disabled);

    this.label = options.label ?? '';
    this.disabled = options.disabled ?? false;
  }

  get label(): string {
    return this.textContent;
  }

  set label(value: string) {
    this.textContent = value;
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    this.#disabled = value;
    this.style['&:hover'] = value ? undefined : { backgroundColor: CONTROL_HOVER_BG };
    this.style['&:active'] = value ? undefined : { backgroundColor: CONTROL_ACTIVE_BG };
  }
}
