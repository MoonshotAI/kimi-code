import type { ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';

export function formatManagedLoginSuccessLabel(
  profile: Pick<ManagedAccountProfile, 'hasBusinessWorkspace' | 'activeWorkspaceName'> | undefined,
  fallbackLabel: string,
): string {
  const workspaceName = profile?.activeWorkspaceName.trim() ?? '';
  if (profile?.hasBusinessWorkspace === true && workspaceName.length > 0) {
    return `Logged in to ${workspaceName}. Run /workspace to switch.`;
  }
  return fallbackLabel;
}
