import { t } from '#/tui/i18n';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const mermaidPreferenceOptions = (): readonly ChoiceOption[] => [
  {
    value: 'on',
    label: t({ en: 'On', zh: '开启' }),
    description: t({
      en: 'Draw mermaid code blocks as diagrams in the terminal.',
      zh: '在终端中把 mermaid 代码块画成图表。',
    }),
  },
  {
    value: 'off',
    label: t({ en: 'Off', zh: '关闭' }),
    description: t({
      en: 'Keep mermaid code blocks as highlighted source.',
      zh: '保留 mermaid 代码块的高亮源码。',
    }),
  },
];

export interface MermaidPreferenceSelectorOptions {
  readonly currentValue: boolean;
  readonly onSelect: (value: boolean) => void;
  readonly onCancel: () => void;
}

export class MermaidPreferenceSelectorComponent extends ChoicePickerComponent {
  constructor(opts: MermaidPreferenceSelectorOptions) {
    super({
      title: t({ en: 'Mermaid diagrams', zh: 'Mermaid 图表' }),
      options: mermaidPreferenceOptions(),
      currentValue: opts.currentValue ? 'on' : 'off',
      onSelect: (value) => {
        opts.onSelect(value === 'on');
      },
      onCancel: opts.onCancel,
    });
  }
}
