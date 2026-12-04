import type { ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';

export function formatManagedLoginSuccessLabel(
  profile:
    | Pick<ManagedAccountProfile, 'hasBusinessWorkspace' | 'activeWorkspaceName' | 'workspaces'>
    | undefined,
  fallbackLabel: string,
): string {
  const workspaceName = profile?.activeWorkspaceName.trim() ?? '';
  if (profile?.hasBusinessWorkspace === true && workspaceName.length > 0) {
    return profile.workspaces.length > 1
      ? t('tui.commands.auth.loggedInWorkspaceSwitch', { workspace: workspaceName })
      : t('tui.commands.auth.loggedInWorkspace', { workspace: workspaceName });
  }
  return fallbackLabel;
}
