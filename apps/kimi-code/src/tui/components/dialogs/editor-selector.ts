import { t } from '#/tui/i18n';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const editorOptions = (): readonly ChoiceOption[] => [
  { value: 'code --wait', label: 'VS Code (code --wait)' },
  { value: 'vim', label: 'Vim' },
  { value: 'nvim', label: 'Neovim' },
  { value: 'nano', label: 'Nano' },
  {
    value: '',
    label: t({ en: 'Auto-detect ($VISUAL / $EDITOR)', zh: '自动检测（$VISUAL / $EDITOR）' }),
  },
];

export interface EditorSelectorOptions {
  readonly currentValue: string;
  readonly onSelect: (value: string) => void;
  readonly onCancel: () => void;
}

export class EditorSelectorComponent extends ChoicePickerComponent {
  constructor(opts: EditorSelectorOptions) {
    super({
      title: t({ en: 'Select external editor', zh: '选择外部编辑器' }),
      options: editorOptions(),
      currentValue: opts.currentValue,
      onSelect: opts.onSelect,
      onCancel: opts.onCancel,
    });
  }
}
