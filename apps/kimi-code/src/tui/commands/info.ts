import { release as osRelease, type as osType } from 'node:os';

import type {
  ManagedAccountProfile,
  McpServerInfo,
  SessionStatus,
  SessionUsage,
} from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';
import { detectInstallSource } from '#/cli/update/source';
import { openUrl } from '#/utils/open-url';
import { detectShellEnvironment } from '#/utils/process/shell-env';
import { quotaUsageRows } from '#/utils/usage/usage-format';

import { buildMcpStatusReportLines } from '../components/messages/mcp-status-panel';
import { buildStatusReportLines } from '../components/messages/status-panel';
import {
  buildUsageReportLines,
  UsagePanelComponent,
  type ManagedUsageReport,
} from '../components/messages/usage-panel';
import type { ManagedWorkspaceSummary } from '../types';
import {
  isBusinessMembershipRevokedResult,
  revokeCliBusinessMembership,
  toManagedWorkspaceSummary,
} from '../utils/business-membership';
import {
  FEEDBACK_ISSUE_URL,
  FEEDBACK_TELEMETRY_EVENT,
  feedbackIdLine,
  feedbackSessionLine,
  getFeedbackStatusCancelled,
  getFeedbackStatusFallback,
  getFeedbackStatusNetworkError,
  getFeedbackStatusNotSignedIn,
  getFeedbackStatusRemoteCodebaseUnsupported,
  getFeedbackStatusSubmitting,
  getFeedbackStatusSuccess,
  getFeedbackStatusCodebaseTruncated,
  getFeedbackStatusUploadFailed,
  kimiCodeSignupUrl,
  withFeedbackVersionPrefix,
} from '../constant/feedback';
import { isManagedUsageProvider } from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import { sessionWorkDir } from '../utils/session-work-dir';
import { nextTranscriptId } from '../utils/transcript-id';
import type { SlashCommandHost } from './dispatch';
import { isExperimentalFlagEnabled } from './experimental-flags';
import { promptFeedbackAttachment, promptFeedbackInput } from './prompts';

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export async function handleFeedbackCommand(host: SlashCommandHost): Promise<void> {
  const fallback = (reason: string): void => {
    host.showStatus(reason);
    host.showStatus(FEEDBACK_ISSUE_URL);
    openUrl(FEEDBACK_ISSUE_URL);
  };

  const modelAlias = host.state.appState.model.length > 0 ? host.state.appState.model : undefined;
  let availability: Awaited<ReturnType<SlashCommandHost['harness']['feedbackAvailability']>>;
  try {
    availability = await host.harness.feedbackAvailability(
      modelAlias,
      host.state.appState.sessionId,
    );
  } catch {
    // The sign-in state is unreadable — keep the feedback entry usable by
    // falling back to GitHub Issues instead of failing the command.
    fallback(getFeedbackStatusFallback());
    return;
  }
  if (availability.kind === 'needs-login') {
    host.showStatus(getFeedbackStatusNotSignedIn());
    host.showStatus(kimiCodeSignupUrl());
    host.showStatus(FEEDBACK_ISSUE_URL);
    return;
  }
  if (availability.kind === 'error') {
    host.showStatus(availability.message);
    fallback(getFeedbackStatusFallback());
    return;
  }

  // Stage 1: collect the free-form feedback text.
  const input = await promptFeedbackInput(host);
  if (input === undefined) {
    host.showStatus(getFeedbackStatusCancelled());
    return;
  }

  // Stage 2: ask whether to attach diagnostics (logs / codebase).
  // The codebase scanner reads the local filesystem, so a remote-bound
  // session cannot package its codebase — drop the option with a hint
  // instead of scanning the wrong machine.
  const remoteSession =
    host.state.appState.environment !== undefined &&
    host.state.appState.environment.environmentId !== 'local';
  if (remoteSession) {
    host.showStatus(getFeedbackStatusRemoteCodebaseUnsupported());
  }
  const level = await promptFeedbackAttachment(host, remoteSession, availability.session);
  if (level === undefined) {
    host.showStatus(getFeedbackStatusCancelled());
    return;
  }

  const version = withFeedbackVersionPrefix(host.state.appState.version);
  const spinner = host.showLoginProgressSpinner(getFeedbackStatusSubmitting());
  // Guarantee the spinner's underlying setInterval is always cleared, even when
  // submitFeedback throws — otherwise the interval (and its per-frame
  // requestRender) leaks for the rest of the session.
  let stopped = false;
  const stopSpinner = (opts: { ok: boolean; label: string }): void => {
    if (stopped) return;
    stopped = true;
    spinner.stop(opts);
  };
  try {
    const body = {
      content: input.value,
      sessionId: host.state.appState.sessionId,
      version,
      os: `${osType()} ${osRelease()}`,
      model: host.state.appState.model.length > 0 ? host.state.appState.model : null,
      attachmentLevel: level,
      workDir: host.state.appState.workDir,
      installSource: await detectInstallSource(),
      shellEnv: detectShellEnvironment(),
    };
    const res = await host.harness.submitFeedback(body, modelAlias);

    if (res.kind === 'needs-login') {
      stopSpinner({ ok: false, label: getFeedbackStatusNotSignedIn() });
      host.showStatus(kimiCodeSignupUrl());
      host.showStatus(FEEDBACK_ISSUE_URL);
      return;
    }
    if (res.kind !== 'ok') {
      stopSpinner({ ok: false, label: res.message });
      fallback(getFeedbackStatusFallback());
      return;
    }

    stopSpinner({ ok: true, label: getFeedbackStatusSuccess() });
    host.showStatus(feedbackSessionLine(host.state.appState.sessionId));
    host.showStatus(feedbackIdLine(res.feedbackId));
    host.track(FEEDBACK_TELEMETRY_EVENT);
    if (res.attachmentFailed === true) {
      host.showStatus(getFeedbackStatusUploadFailed());
    }
    // A truncated codebase archive is not a failure (the upload succeeded) but
    // it is also not a full attachment: say so instead of implying the whole
    // repository was sent.
    if (res.codebaseTruncated !== undefined) {
      host.showStatus(getFeedbackStatusCodebaseTruncated(res.codebaseTruncated));
    }
  } catch (error) {
    stopSpinner({ ok: false, label: getFeedbackStatusNetworkError() });
    fallback(getFeedbackStatusFallback());
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Info commands
// ---------------------------------------------------------------------------

interface SessionUsageResult {
  readonly usage?: SessionUsage;
  readonly error?: string;
}

interface RuntimeStatusResult {
  readonly status?: SessionStatus;
  readonly error?: string;
}

interface ManagedUsageResult {
  readonly usage?: ManagedUsageReport;
  readonly error?: string;
}

interface ManagedWorkspaceResult {
  readonly workspace?: ManagedWorkspaceSummary;
  readonly profile?: ManagedAccountProfile;
  readonly generation?: number;
  readonly error?: string;
}

export async function showUsage(host: SlashCommandHost): Promise<void> {
  const sessionUsage = await loadSessionUsageReport(host);
  const managedUsage = await loadManagedUsageReport(host);
  const reportArgs = {
    sessionUsage: sessionUsage.usage,
    sessionUsageError: sessionUsage.error,
    contextUsage: host.state.appState.contextUsage,
    contextTokens: host.state.appState.contextTokens,
    maxContextTokens: host.state.appState.maxContextTokens,
    managedUsage: managedUsage?.usage,
    managedUsageError: managedUsage?.error,
  };
  const panel = new UsagePanelComponent(() => buildUsageReportLines(reportArgs), 'primary');
  host.appendTranscriptEntry(
    {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: '',
    },
    panel,
  );
}

export async function showStatusReport(host: SlashCommandHost): Promise<void> {
  const [runtimeStatus, managedUsage, managedWorkspace] = await Promise.all([
    loadRuntimeStatusReport(host),
    loadManagedUsageReport(host),
    loadManagedWorkspaceReport(host),
  ]);
  let resolvedWorkspace = managedWorkspace?.workspace;
  if (managedWorkspace?.profile !== undefined) {
    if (host.authFlow !== undefined) {
      const currentGen = host.authFlow.captureWorkspaceGeneration?.();
      if (
        managedWorkspace.generation !== undefined &&
        currentGen !== undefined &&
        managedWorkspace.generation !== currentGen
      ) {
        resolvedWorkspace = undefined;
      } else {
        resolvedWorkspace = host.authFlow.applyAccountProfile(
          managedWorkspace.profile,
          managedWorkspace.generation,
        );
      }
    } else {
      host.setAppState({ managedWorkspace: managedWorkspace.workspace });
    }
  }
  const appState = host.state.appState;
  const isManagedModel = isManagedUsageProvider(appState.availableModels[appState.model]?.provider);
  const reportArgs = {
    version: appState.version,
    model: appState.model,
    workDir: sessionWorkDir(appState),
    sessionId: appState.sessionId,
    sessionTitle: appState.sessionTitle,
    thinkingEffort: appState.thinkingEffort,
    permissionMode: appState.permissionMode,
    planMode: appState.planMode,
    towerMode: appState.towerMode,
    specMode: appState.specMode,
    swarmMode: appState.swarmMode,
    helloWorldMode: appState.helloWorldMode,
    towerAvailable: isExperimentalFlagEnabled('tower'),
    contextUsage: appState.contextUsage,
    contextTokens: appState.contextTokens,
    maxContextTokens: appState.maxContextTokens,
    availableModels: appState.availableModels,
    status: runtimeStatus.status,
    statusError: runtimeStatus.error,
    managedUsage: managedUsage?.usage,
    managedUsageError: managedUsage?.error,
    managedWorkspace: isManagedModel
      ? (resolvedWorkspace ?? appState.managedWorkspace)
      : undefined,
    managedWorkspaceError: managedWorkspace?.error,
  };
  const panel = new UsagePanelComponent(
    () => buildStatusReportLines(reportArgs),
    'primary',
    ' Status ',
  );
  host.appendTranscriptEntry(
    {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: '',
    },
    panel,
  );
}

export async function showMcpServers(host: SlashCommandHost): Promise<void> {
  let servers: readonly McpServerInfo[];
  try {
    if (host.session !== undefined) {
      servers = await host.session.listMcpServers();
    } else {
      // v2 session-less: the MCP connection set is workspace-scoped, so it is
      // inspectable before the first session exists.
      servers = await host.harness.listWorkspaceMcpServers(host.state.appState.workDir);
    }
  } catch (error) {
    host.showError(t('tui.messages.infoMcpLoadFailed', { error: formatErrorMessage(error) }));
    return;
  }

  const title = servers.length > 0 ? ` MCP (${servers.length}) ` : ' MCP ';
  const panel = new UsagePanelComponent(
    () => buildMcpStatusReportLines({ servers }),
    'primary',
    title,
  );
  host.appendTranscriptEntry(
    {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: '',
    },
    panel,
  );
}

async function loadSessionUsageReport(host: SlashCommandHost): Promise<SessionUsageResult> {
  if (host.session === undefined) return {};
  try {
    return { usage: await host.session.getUsage() };
  } catch (error) {
    return { error: formatErrorMessage(error) };
  }
}

async function loadRuntimeStatusReport(host: SlashCommandHost): Promise<RuntimeStatusResult> {
  if (host.session === undefined) return {};
  try {
    return { status: await host.session.getStatus() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

type ManagedReportFetchResult<T> =
  | { readonly kind: 'ok'; readonly value: T; readonly generation?: number }
  | { readonly kind: 'error'; readonly error: string }
  | undefined;

async function fetchManagedReportResult<
  T extends
    | { readonly kind: 'ok' }
    | { readonly kind: 'error'; readonly errorCode?: unknown; readonly message: string },
>(
  host: SlashCommandHost,
  request: (providerKey: string) => Promise<T>,
): Promise<ManagedReportFetchResult<Extract<T, { readonly kind: 'ok' }>>> {
  const alias = host.state.appState.model;
  const providerKey = host.state.appState.availableModels[alias]?.provider;
  if (!isManagedUsageProvider(providerKey)) return undefined;

  const generation = host.authFlow?.captureWorkspaceGeneration?.();
  let res: T;
  try {
    res = await request(providerKey);
  } catch (error) {
    return { kind: 'error', error: formatErrorMessage(error) };
  }
  const stale =
    generation !== undefined &&
    host.authFlow !== undefined &&
    generation !== host.authFlow.captureWorkspaceGeneration?.();
  if (stale) return undefined;
  if (res.kind === 'error') {
    if (isBusinessMembershipRevokedResult(res)) {
      const error = revokeCliBusinessMembership(host);
      await host.authFlow?.waitForRevocationLogout?.();
      return { kind: 'error', error };
    }
    return { kind: 'error', error: res.message };
  }
  return {
    kind: 'ok',
    value: res as Extract<T, { readonly kind: 'ok' }>,
    ...(generation !== undefined ? { generation } : {}),
  };
}

async function loadManagedUsageReport(
  host: SlashCommandHost,
): Promise<ManagedUsageResult | undefined> {
  const res = await fetchManagedReportResult(host, (providerKey) =>
    host.harness.auth.getManagedUsage(providerKey),
  );
  if (res === undefined) return undefined;
  if (res.kind === 'error') return { error: res.error };
  return {
    usage: { rows: quotaUsageRows(res.value.quota), extraUsage: res.value.quota.extraUsage },
  };
}

async function loadManagedWorkspaceReport(
  host: SlashCommandHost,
): Promise<ManagedWorkspaceResult | undefined> {
  if (typeof host.harness.auth.getAccountProfile !== 'function') return undefined;
  const res = await fetchManagedReportResult(host, (providerKey) =>
    host.harness.auth.getAccountProfile(providerKey),
  );
  if (res === undefined) return undefined;
  if (res.kind === 'error') return { error: res.error };
  return {
    workspace: toManagedWorkspaceSummary(res.value.profile),
    profile: res.value.profile,
    generation: res.generation,
  };
}
