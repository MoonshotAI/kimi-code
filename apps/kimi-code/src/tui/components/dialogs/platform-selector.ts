import { OPEN_PLATFORMS } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/open-platform';

import { t } from '#/tui/i18n';
import { KIMI_CODE_GLOBAL_PLATFORM_VALUE } from '#/utils/region';

import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

const KIMI_CODE_MAINLAND_CN_OPTION: ChoiceOption = {
  value: 'kimi-code',
  label: 'Kimi Code (kimi.com/code)',
};
const KIMI_CODE_GLOBAL_OPTION: ChoiceOption = {
  value: KIMI_CODE_GLOBAL_PLATFORM_VALUE,
  label: 'Kimi Code (kimi.ai/code)',
};

function platformOptions(): readonly ChoiceOption[] {
  return [
    KIMI_CODE_MAINLAND_CN_OPTION,
    KIMI_CODE_GLOBAL_OPTION,
    ...OPEN_PLATFORMS.map((platform) => ({ value: platform.id, label: platform.name })),
  ];
}

export interface PlatformSelectorOptions {
  readonly onSelect: (platformId: string) => void;
  readonly onCancel: () => void;
}

export class PlatformSelectorComponent extends ChoicePickerComponent {
  constructor(opts: PlatformSelectorOptions) {
    super({
      title: t({ en: 'Select a platform', zh: '选择平台' }),
      options: [...platformOptions()],
      onSelect: opts.onSelect,
      onCancel: opts.onCancel,
    });
  }
}
