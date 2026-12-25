import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';
import { PERMISSION_MODE_DESCRIPTIONS, PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';

import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const permissionOptions = (): readonly ChoiceOption[] => [
  {
    value: 'manual',
    label: t(PERMISSION_MODE_DISPLAY_NAMES.manual),
    description: t(PERMISSION_MODE_DESCRIPTIONS.manual),
  },
  {
    value: 'yolo',
    label: t(PERMISSION_MODE_DISPLAY_NAMES.yolo),
    description: t(PERMISSION_MODE_DESCRIPTIONS.yolo),
  },
  {
    value: 'auto',
    label: t(PERMISSION_MODE_DISPLAY_NAMES.auto),
    description: t(PERMISSION_MODE_DESCRIPTIONS.auto),
  },
];

function isPermissionModeChoice(value: string): value is PermissionMode {
  return value === 'manual' || value === 'auto' || value === 'yolo';
}

export interface PermissionSelectorOptions {
  readonly currentValue: PermissionMode;
  readonly initialValue?: PermissionMode;
  readonly onSelect: (mode: PermissionMode) => void;
  readonly onCancel: () => void;
}

export class PermissionSelectorComponent extends ChoicePickerComponent {
  constructor(opts: PermissionSelectorOptions) {
    super({
      title: t({ en: 'Select permission mode', zh: '选择权限模式' }),
      options: permissionOptions(),
      currentValue: opts.currentValue,
      initialValue: opts.initialValue,
      onSelect: (value) => {
        if (isPermissionModeChoice(value)) opts.onSelect(value);
      },
      onCancel: opts.onCancel,
    });
  }
}
