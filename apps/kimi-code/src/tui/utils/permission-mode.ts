import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';

import type { LocalizedText } from '#/tui/i18n';
import type { AppState } from '#/tui/types';

import { sessionWorkDir } from './session-work-dir';

export const PERMISSION_MODE_DISPLAY_NAMES: Readonly<Record<PermissionMode, LocalizedText>> = {
  manual: { en: 'Always Ask', zh: '始终询问' },
  yolo: { en: 'Ask When Needed', zh: '必要时询问' },
  auto: { en: 'Never Ask', zh: '完全自动' },
};

export const PERMISSION_MODE_DESCRIPTIONS: Readonly<Record<PermissionMode, LocalizedText>> = {
  manual: {
    en: 'Reads run automatically, as do file edits in a Git repository; everything else asks first.',
    zh: '自动读取，在 Git 仓库里也自动改文件；其余操作先问你。',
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

const MANUAL_DESCRIPTION_ON_WINDOWS: LocalizedText = {
  en: 'Reads run automatically; everything else asks first.',
  zh: '自动读取；其余操作先问你。',
};

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/;

export function manualModeDescription(appState: Pick<AppState, 'workDir' | 'environment'>): LocalizedText {
  return WINDOWS_PATH.test(sessionWorkDir(appState))
    ? MANUAL_DESCRIPTION_ON_WINDOWS
    : PERMISSION_MODE_DESCRIPTIONS.manual;
}
