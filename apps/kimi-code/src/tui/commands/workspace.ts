import {
  BusinessMembershipRevokedError,
  OAuthWorkspaceSwitchError,
} from '@moonshot-ai/kimi-code-account';
import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';

import { t, type LocalizedText } from '#/tui/i18n';

import { WorkspaceSelectorComponent } from '../components/dialogs/workspace-selector';
import { DEFAULT_OAUTH_PROVIDER_NAME } from '../constant/kimi-tui';
import {
  businessWorkspaceLabel,
  isBusinessMembershipRevokedError,
  isBusinessMembershipRevokedResult,
  resolveRevokedWorkspaceName,
  revokeCliBusinessMembership,
} from '../utils/business-membership';
import { formatErrorMessage } from '../utils/event-payload';
import type { SlashCommandHost } from './dispatch';

const NOT_LOGGED_IN_MESSAGE: LocalizedText = {
  en: 'Not logged in to Kimi Code. Send /login to authenticate.',
  zh: '还没有登录 Kimi Code。运行 /login 登录。',
};
const NO_BUSINESS_WORKSPACES_MESSAGE: LocalizedText = {
  en: 'No business workspaces available for this account.',
  zh: '这个账号没有可用的企业空间。',
};
const ACTIVE_PROMPT_DEFER_MESSAGE: LocalizedText = {
  en: 'Finish or dismiss the active prompt before switching workspaces.',
  zh: '先处理或关闭打开的面板，再切换工作空间。',
};
const STREAMING_DEFER_MESSAGE: LocalizedText = {
  en: 'Cannot switch workspaces while streaming — press Esc or Ctrl-C first.',
  zh: '正在生成回复，无法切换工作空间。先按 Esc 或 Ctrl-C 中断。',
};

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
  if (workspace.kind === 'business') return businessWorkspaceLabel(workspace.name);
  return workspace.name.length > 0 && workspace.name !== 'Personal'
    ? t({ en: `${workspace.name} · Personal workspace`, zh: `${workspace.name} · 个人空间` })
    : t({ en: 'Personal workspace', zh: '个人空间' });
}

function promptWorkspaceSelection(
  host: SlashCommandHost,
  workspaces: readonly ManagedWorkspace[],
): Promise<ManagedWorkspace | undefined> {
  return new Promise((resolve) => {
    const selector = new WorkspaceSelectorComponent({
      workspaces,
      onSelect: (workspace) => {
        host.restoreEditor();
        resolve(workspace);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(selector, undefined, () => {
      resolve(undefined);
    });
  });
}

export async function handleWorkspaceCommand(host: SlashCommandHost): Promise<void> {
  const status = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME);
  const hasToken = status.providers.some(
    (provider) => provider.providerName === DEFAULT_OAUTH_PROVIDER_NAME && provider.hasToken,
  );
  if (!hasToken) {
    host.showError(t(NOT_LOGGED_IN_MESSAGE));
    return;
  }

  if (isSessionBusy(host)) {
    host.showError(t(STREAMING_DEFER_MESSAGE));
    return;
  }
  if (hasBlockingPrompt(host)) {
    host.showStatus(t(ACTIVE_PROMPT_DEFER_MESSAGE), 'warning');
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
    host.showStatus(t(NO_BUSINESS_WORKSPACES_MESSAGE));
    return;
  }

  if (isSessionBusy(host)) {
    host.showError(t(STREAMING_DEFER_MESSAGE));
    return;
  }
  if (hasBlockingPrompt(host)) {
    host.showStatus(t(ACTIVE_PROMPT_DEFER_MESSAGE), 'warning');
    return;
  }

  const chosen = await promptWorkspaceSelection(host, listResult.workspaces);
  if (chosen === undefined) return;
  if (isSessionBusy(host)) {
    host.showError(t(STREAMING_DEFER_MESSAGE));
    return;
  }

  const targetLabel = workspaceSelectionLabel(chosen);
  if (chosen.current) {
    host.showStatus(t({ en: `Already in ${targetLabel}.`, zh: `已经在「${targetLabel}」中。` }));
    return;
  }

  const releaseAuthBlock = host.beginAuthBlock();
  const spinner = host.showLoginProgressSpinner(
    t({ en: `Switching to ${targetLabel}…`, zh: `正在切换到「${targetLabel}」…` }),
  );
  try {
    const switched = await host.authFlow.switchWorkspace(chosen.target, chosen);
    spinner.stop({
      ok: true,
      label: t({
        en: `Switched to ${switched.displayName}. Usage will be billed accordingly.`,
        zh: `已切换到「${switched.displayName}」，之后的用量会计入这个工作空间。`,
      }),
    });
    if (switched.warning !== undefined) {
      host.showStatus(
        t({ en: `Warning: ${switched.warning}`, zh: `警告：${switched.warning}` }),
        'warning',
      );
    }
  } catch (error) {
    spinner.stop({ ok: false, label: t({ en: 'Workspace switch failed.', zh: '切换工作空间失败。' }) });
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
      host.showError(
        t({ en: `Failed to switch workspace: ${message}`, zh: `切换工作空间失败：${message}` }),
      );
    }
  } finally {
    releaseAuthBlock();
  }
}
