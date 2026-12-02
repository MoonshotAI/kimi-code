import type { ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';

export function formatManagedLoginSuccessLabel(
  profile:
    | Pick<ManagedAccountProfile, 'hasBusinessWorkspace' | 'activeWorkspaceName' | 'workspaces'>
    | undefined,
  fallbackLabel: string,
): string {
  const workspaceName = profile?.activeWorkspaceName.trim() ?? '';
  if (profile?.hasBusinessWorkspace === true && workspaceName.length > 0) {
    return profile.workspaces.length > 1
      ? `Logged in to ${workspaceName}. Run /workspace to switch.`
      : `Logged in to ${workspaceName}.`;
  }
  return fallbackLabel;
}
