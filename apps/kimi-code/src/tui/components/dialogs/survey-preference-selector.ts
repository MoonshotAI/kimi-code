import { t } from '#/tui/i18n';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const surveyPreferenceOptions = (): readonly ChoiceOption[] => [
  {
    value: 'on',
    label: t({ en: 'On', zh: '开启' }),
    description: t({
      en: 'Show the occasional rating prompt above the editor.',
      zh: '偶尔在输入框上方显示评分提示。',
    }),
  },
  {
    value: 'off',
    label: t({ en: 'Off', zh: '关闭' }),
    description: t({ en: 'Never show the rating prompt.', zh: '不再显示评分提示。' }),
  },
];

export interface SurveyPreferenceSelectorOptions {
  readonly currentValue: boolean;
  readonly onSelect: (value: boolean) => void;
  readonly onCancel: () => void;
}

export class SurveyPreferenceSelectorComponent extends ChoicePickerComponent {
  constructor(opts: SurveyPreferenceSelectorOptions) {
    super({
      title: t({ en: 'Feedback survey', zh: '反馈问卷' }),
      options: surveyPreferenceOptions(),
      currentValue: opts.currentValue ? 'on' : 'off',
      onSelect: (value) => {
        opts.onSelect(value === 'on');
      },
      onCancel: opts.onCancel,
    });
  }
}
