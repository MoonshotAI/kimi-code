import { t, type Locale } from '#/tui/i18n';

import { ChoicePickerComponent } from './choice-picker';

const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '简体中文' },
] as const satisfies readonly { readonly value: Locale; readonly label: string }[];

export interface LanguageSelectorOptions {
  readonly currentValue: Locale;
  readonly onSelect: (language: Locale) => void;
  readonly onCancel: () => void;
}

export class LanguageSelectorComponent extends ChoicePickerComponent {
  constructor(opts: LanguageSelectorOptions) {
    super({
      title: t({ en: 'Select language', zh: '选择语言' }),
      options: LANGUAGE_OPTIONS,
      currentValue: opts.currentValue,
      onSelect: (value) => {
        const matched = LANGUAGE_OPTIONS.find((option) => option.value === value);
        if (matched !== undefined) opts.onSelect(matched.value);
      },
      onCancel: opts.onCancel,
    });
  }
}
