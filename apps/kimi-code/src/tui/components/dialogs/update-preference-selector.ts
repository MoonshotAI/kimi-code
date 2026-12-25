import { t } from '#/tui/i18n';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const updatePreferenceOptions = (): readonly ChoiceOption[] => [
  {
    value: 'on',
    label: t({ en: 'On', zh: '开启' }),
    description: t({ en: 'Install new versions in the background.', zh: '在后台安装新版本。' }),
  },
  {
    value: 'off',
    label: t({ en: 'Off', zh: '关闭' }),
    description: t({ en: 'Show the install prompt instead.', zh: '有新版本时提示你安装。' }),
  },
];

export interface UpdatePreferenceSelectorOptions {
  readonly currentValue: boolean;
  readonly onSelect: (value: boolean) => void;
  readonly onCancel: () => void;
}

export class UpdatePreferenceSelectorComponent extends ChoicePickerComponent {
  constructor(opts: UpdatePreferenceSelectorOptions) {
    super({
      title: t({ en: 'Automatic updates', zh: '自动更新' }),
      options: updatePreferenceOptions(),
      currentValue: opts.currentValue ? 'on' : 'off',
      onSelect: (value) => {
        opts.onSelect(value === 'on');
      },
      onCancel: opts.onCancel,
    });
  }
}
