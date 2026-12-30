import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';

import type { LocalizedText } from '#/tui/i18n';

export const PERMISSION_MODE_DISPLAY_NAMES: Readonly<Record<PermissionMode, LocalizedText>> = {
  manual: { en: 'Always Ask', zh: '始终询问' },
  yolo: { en: 'Ask When Needed', zh: '必要时询问' },
  auto: { en: 'Never Ask', zh: '完全自动' },
};

export const PERMISSION_MODE_DESCRIPTIONS: Readonly<Record<PermissionMode, LocalizedText>> = {
  manual: {
    en: 'Reads run automatically, as do file edits in a Git repository (except on Windows); everything else asks first.',
    zh: '自动读取，在 Git 仓库里也自动改文件（Windows 除外）；其余操作先问你。',
  },
  yolo: {
    en: 'Routine edits and commands run automatically; risky actions, questions, and plans still ask.',
    zh: '常规修改和命令自动执行；高危操作、提问和计划仍会等你处理。',
  },
  auto: {
    en: 'Everything runs and is decided automatically; only plans in Plan mode wait for your review.',
    zh: '所有操作和判断自动完成，只有计划模式下的计划会等你审阅。',
  },
};
