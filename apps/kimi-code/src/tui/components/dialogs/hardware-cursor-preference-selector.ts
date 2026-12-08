import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const HARDWARE_CURSOR_PREFERENCE_OPTIONS: readonly ChoiceOption[] = [
  {
    value: 'on',
    label: 'On',
    description: 'Show the terminal hardware cursor. Helps IME candidate placement in Windows terminals.',
  },
  {
    value: 'off',
    label: 'Off',
    description: 'Keep the simulated cursor.',
  },
];

export interface HardwareCursorPreferenceSelectorOptions {
  readonly currentValue: boolean;
  readonly onSelect: (value: boolean) => void;
  readonly onCancel: () => void;
}

export class HardwareCursorPreferenceSelectorComponent extends ChoicePickerComponent {
  constructor(opts: HardwareCursorPreferenceSelectorOptions) {
    super({
      title: 'Hardware cursor',
      options: [...HARDWARE_CURSOR_PREFERENCE_OPTIONS],
      currentValue: opts.currentValue ? 'on' : 'off',
      onSelect: (value) => {
        opts.onSelect(value === 'on');
      },
      onCancel: opts.onCancel,
    });
  }
}
