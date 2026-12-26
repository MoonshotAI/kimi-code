import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

import { formatErrorMessage } from '../utils/event-payload';
import type { SlashCommandHost } from './dispatch';

export async function setSessionPermission(
  host: Pick<SlashCommandHost, 'requireSession' | 'setAppState' | 'showError'>,
  mode: PermissionMode,
): Promise<boolean> {
  try {
    await host.requireSession().setPermission(mode);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to set permission mode: ${formatErrorMessage(error)}`,
        zh: `设置权限模式失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
  host.setAppState({ permissionMode: mode });
  return true;
}
