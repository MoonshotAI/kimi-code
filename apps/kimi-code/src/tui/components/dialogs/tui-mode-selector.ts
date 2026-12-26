import { t } from '#/tui/i18n';
import type { TuiMode } from '../../config';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const tuiModeOptions = (): readonly ChoiceOption[] => [
  {
    value: 'regular',
    label: t({ en: 'Regular', zh: '常规' }),
    description: t({
      en: "Render into the terminal's native scrollback.",
      zh: '对话保留在终端自带的滚动缓冲区里。',
    }),
  },
  {
    value: 'fullscreen',
    label: t({ en: 'Fullscreen', zh: '全屏' }),
    description: t({
      en: 'Alternate screen with in-app scrolling, selection, and transcript search.',
      zh: '独占整个屏幕，可以在应用内滚动、选择文字和搜索对话内容。',
    }),
  },
];

export interface TuiModeSelectorOptions {
  readonly currentValue: TuiMode;
  readonly onSelect: (value: TuiMode) => void;
  readonly onCancel: () => void;
}

export class TuiModeSelectorComponent extends ChoicePickerComponent {
  constructor(opts: TuiModeSelectorOptions) {
    super({
      title: t({ en: 'TUI mode', zh: 'TUI 模式' }),
      options: tuiModeOptions(),
      currentValue: opts.currentValue,
      onSelect: (value) => {
        if (value === 'regular' || value === 'fullscreen') opts.onSelect(value);
      },
      onCancel: opts.onCancel,
    });
  }
}
