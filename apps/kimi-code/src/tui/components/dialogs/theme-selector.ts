import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

import { t } from '#/tui/i18n';
import { listCustomThemesSync } from '#/tui/theme/custom-theme-loader';
import type { ThemeName } from '#/tui/theme/index';

const themeOptions = (): readonly ChoiceOption[] => [
  { value: 'auto', label: t({ en: 'Auto (match terminal)', zh: '自动（跟随终端）' }) },
  { value: 'dark', label: t({ en: 'Dark', zh: '深色' }) },
  { value: 'light', label: t({ en: 'Light', zh: '浅色' }) },
];

export interface ThemeSelectorOptions {
  readonly currentValue: ThemeName;
  readonly onSelect: (theme: ThemeName) => void;
  readonly onCancel: () => void;
}

export class ThemeSelectorComponent extends ChoicePickerComponent {
  constructor(opts: ThemeSelectorOptions) {
    const customThemes = listCustomThemesSync();
    const options: ChoiceOption[] = [
      ...themeOptions(),
      ...customThemes.map((name) => ({
        value: name,
        label: t({ en: `Custom: ${name}`, zh: `自定义：${name}` }),
      })),
    ];
    super({
      title: t({ en: 'Select theme', zh: '选择主题' }),
      options,
      currentValue: opts.currentValue,
      onSelect: (value) => {
        opts.onSelect(value);
      },
      onCancel: opts.onCancel,
    });
  }
}
