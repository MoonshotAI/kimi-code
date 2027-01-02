import type { ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

export function formatManagedLoginSuccessLabel(
  profile:
    | Pick<ManagedAccountProfile, 'hasBusinessWorkspace' | 'activeWorkspaceName' | 'workspaces'>
    | undefined,
  fallbackLabel: string,
): string {
  const workspaceName = profile?.activeWorkspaceName.trim() ?? '';
  if (profile?.hasBusinessWorkspace === true && workspaceName.length > 0) {
    const personal = profile.workspaces.some((entry) => entry.current && entry.kind === 'personal');
    const name = personal ? t({ en: workspaceName, zh: '个人空间' }) : workspaceName;
    return profile.workspaces.length > 1
      ? t({
          en: `Logged in to ${name}. Run /workspace to switch.`,
          zh: `已登录「${name}」。运行 /workspace 可以切换工作空间。`,
        })
      : t({ en: `Logged in to ${name}.`, zh: `已登录「${name}」。` });
  }
  return fallbackLabel;
}
