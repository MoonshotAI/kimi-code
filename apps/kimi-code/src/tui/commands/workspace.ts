import {
  BusinessMembershipRevokedError,
  OAuthWorkspaceSwitchError,
} from '@moonshot-ai/kimi-code-oauth';
import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';
import { WorkspaceSelectorComponent } from '../components/dialogs/workspace-selector';
import { DEFAULT_OAUTH_PROVIDER_NAME } from '../constant/kimi-tui';
import {
  isBusinessMembershipRevokedError,
  isBusinessMembershipRevokedResult,
  resolveRevokedWorkspaceName,
  revokeCliBusinessMembership,
} from '../utils/business-membership';
import { formatErrorMessage } from '../utils/event-payload';
import type { SlashCommandHost } from './dispatch';

const NOT_LOGGED_IN_MESSAGE = t('tui.commands.workspace.notLoggedIn');
const NO_BUSINESS_WORKSPACES_MESSAGE = t('tui.commands.workspace.noBusinessWorkspaces');
const ACTIVE_PROMPT_DEFER_MESSAGE = t('tui.commands.workspace.activePrompt');
const STREAMING_DEFER_MESSAGE = t('tui.commands.workspace.streaming');

function isSessionBusy(host: SlashCommandHost): boolean {
  const appState = (host.state as SlashCommandHost['state'] | undefined)?.appState;
  if (appState === undefined) return false;
  return (
    (appState.streamingPhase !== undefined && appState.streamingPhase !== 'idle') ||
    appState.isCompacting
  );
}

function hasBlockingPrompt(host: SlashCommandHost): boolean {
  const state = host.state as SlashCommandHost['state'] | undefined;
  if (state === undefined) return false;
  return (
    state.editorReplacementMounted ||
    state.activeDialog !== null ||
    state.livePane.pendingApproval !== null ||
    state.livePane.pendingQuestion !== null
  );
}

function workspaceSelectionLabel(workspace: ManagedWorkspace): string {
  if (workspace.kind === 'business') return workspace.name;
  return workspace.name.length > 0 && workspace.name !== 'Personal'
    ? t('tui.commands.workspace.personalWorkspaceSuffix', { name: workspace.name })
    : t('tui.commands.workspace.personalWorkspace');
}

function promptWorkspaceSelection(
  host: SlashCommandHost,
  workspaces: readonly ManagedWorkspace[],
): Promise<ManagedWorkspace | null> {
  return new Promise((resolve) => {
    const selector = new WorkspaceSelectorComponent({
      workspaces,
      onSelect: (workspace) => {
        host.restoreEditor();
        resolve(workspace);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(null);
      },
    });
    host.mountEditorReplacement(selector, () => {
      resolve(null);
    });
  });
}

export async function handleWorkspaceCommand(host: SlashCommandHost): Promise<void> {
  const status = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
  const hasToken = status.providers.some(
    (provider) => provider.providerName === DEFAULT_OAUTH_PROVIDER_NAME && provider.hasToken,
  );
  if (!hasToken) {
    host.showError(NOT_LOGGED_IN_MESSAGE);
    return;
  }

  if (isSessionBusy(host)) {
    host.showError(STREAMING_DEFER_MESSAGE);
    return;
  }
  if (hasBlockingPrompt(host)) {
    host.showStatus(ACTIVE_PROMPT_DEFER_MESSAGE, 'warning');
    return;
  }

  const listResult = await host.harness.auth.listWorkspaces(DEFAULT_OAUTH_PROVIDER_NAME);
  if (listResult.kind === 'error') {
    if (isBusinessMembershipRevokedResult(listResult)) {
      host.showError(revokeCliBusinessMembership(host));
      await host.authFlow.waitForRevocationLogout?.();
      return;
    }
    host.showError(listResult.message);
    return;
  }

  const activeBusinessFromList = listResult.workspaces.find(
    (ws) => ws.current && ws.kind === 'business',
  )?.name;

  const hasBusinessWorkspace = listResult.workspaces.some((ws) => ws.kind === 'business');
  if (!hasBusinessWorkspace) {
    host.authFlow.clearManagedWorkspace?.();
    host.setAppState({ managedWorkspace: { hasBusinessWorkspace: false } });
    host.showStatus(NO_BUSINESS_WORKSPACES_MESSAGE);
    return;
  }

  if (isSessionBusy(host)) {
    host.showError(STREAMING_DEFER_MESSAGE);
    return;
  }
  if (hasBlockingPrompt(host)) {
    host.showStatus(ACTIVE_PROMPT_DEFER_MESSAGE, 'warning');
    return;
  }

  const chosen = await promptWorkspaceSelection(host, listResult.workspaces);
  if (chosen === null) return;
  if (isSessionBusy(host)) {
    host.showError(STREAMING_DEFER_MESSAGE);
    return;
  }

  const targetLabel = workspaceSelectionLabel(chosen);
  if (chosen.current) {
    host.showStatus(t('tui.commands.workspace.alreadyIn', { target: targetLabel }));
    return;
  }

  const releaseAuthBlock = host.beginAuthBlock();
  const spinner = host.showLoginProgressSpinner(
    t('tui.commands.workspace.switching', { target: targetLabel }),
  );
  try {
    const switched = await host.authFlow.switchWorkspace(chosen.target, chosen);
    spinner.stop({
      ok: true,
      label: t('tui.commands.workspace.switched', { name: switched.displayName }),
    });
    if (switched.warning !== undefined) {
      host.showStatus(t('tui.commands.workspace.warning', { warning: switched.warning }), 'warning');
    }
  } catch (error) {
    spinner.stop({ ok: false, label: t('tui.commands.workspace.switchFailed') });
    const message = formatErrorMessage(error);
    if (isBusinessMembershipRevokedError(error, message)) {
      const currentBusiness = resolveRevokedWorkspaceName(host, activeBusinessFromList);
      if (
        error instanceof OAuthWorkspaceSwitchError &&
        error.revokedScope === 'target' &&
        chosen.kind === 'business'
      ) {
        host.showError(
          revokeCliBusinessMembership(host, {
            fallbackWorkspaceName: chosen.name,
            useFallbackOnly: true,
          }),
        );
      } else if (error instanceof BusinessMembershipRevokedError) {
        if (currentBusiness !== undefined) {
          host.showError(
            revokeCliBusinessMembership(host, { fallbackWorkspaceName: activeBusinessFromList }),
          );
        } else {
          host.showError(revokeCliBusinessMembership(host, { useFallbackOnly: true }));
        }
      } else if (chosen.kind === 'personal') {
        host.showError(
          revokeCliBusinessMembership(host, { fallbackWorkspaceName: activeBusinessFromList }),
        );
      } else if (currentBusiness === undefined) {
        host.showError(
          revokeCliBusinessMembership(host, { fallbackWorkspaceName: chosen.name }),
        );
      } else {
        host.showError(revokeCliBusinessMembership(host, { useFallbackOnly: true }));
      }
      await host.authFlow.waitForRevocationLogout?.();
    } else {
      host.showError(t('tui.commands.workspace.failedToSwitch', { error: message }));
    }
  } finally {
    releaseAuthBlock();
  }
}
