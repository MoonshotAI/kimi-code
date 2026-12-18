import { release as osRelease, type as osType } from 'node:os';

import type {
  ManagedAccountProfile,
  McpServerInfo,
  SessionStatus,
  SessionUsage,
} from '@moonshot-ai/kimi-code-sdk';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import type { Element } from '@moonshot-ai/pi-tui/dom';

import { mcpReportContent, statusReportContent, usageReportContent } from '../components/dialogs/report-content';
import { ReportDialog } from '../components/dialogs/report-dialog';
import { buildMcpStatusReportLines } from '../components/messages/mcp-status-panel';
import { buildStatusReportLines } from '../components/messages/status-panel';
import { buildUsageReportLines, UsagePanelComponent, type ManagedUsageReport } from '../components/messages/usage-panel';
import type { ManagedWorkspaceSummary } from '../types';
import { isExperimentalFlagEnabled } from './experimental-flags';
import { quotaUsageRows } from '#/utils/usage/usage-format';
import {
  isBusinessMembershipRevokedResult,
  revokeCliBusinessMembership,
  toManagedWorkspaceSummary,
} from '../utils/business-membership';
import {
  FEEDBACK_ISSUE_URL,
  FEEDBACK_STATUS_CANCELLED,
  FEEDBACK_STATUS_FALLBACK,
  FEEDBACK_STATUS_NETWORK_ERROR,
  FEEDBACK_STATUS_NOT_SIGNED_IN,
  FEEDBACK_STATUS_SUBMITTING,
  FEEDBACK_STATUS_SUCCESS,
  FEEDBACK_STATUS_UPLOAD_FAILED,
  FEEDBACK_TELEMETRY_EVENT,
  feedbackIdLine,
  feedbackSessionLine,
  kimiCodeSignupUrl,
  withFeedbackVersionPrefix,
} from '../constant/feedback';
import { detectInstallSource } from '#/cli/update/source';
import { isManagedUsageProvider } from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import { sessionWorkDir } from '../utils/session-work-dir';
import { openUrl } from '#/utils/open-url';
import { detectShellEnvironment } from '#/utils/process/shell-env';
import { promptFeedbackAttachment, promptFeedbackInput } from './prompts';
import type { SlashCommandHost } from './dispatch';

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
    fallback(FEEDBACK_STATUS_FALLBACK);
    return;
  }
  if (availability.kind === 'needs-login') {
    host.showStatus(FEEDBACK_STATUS_NOT_SIGNED_IN);
    host.showStatus(kimiCodeSignupUrl());
    host.showStatus(FEEDBACK_ISSUE_URL);
    return;
  }
  if (availability.kind === 'error') {
    host.showStatus(availability.message);
    fallback(FEEDBACK_STATUS_FALLBACK);
    return;
  }

  const input = await promptFeedbackInput(host);
  if (input === undefined) {
    host.showStatus(FEEDBACK_STATUS_CANCELLED);
    return;
  }

  const remoteSession =
    host.state.appState.environment !== undefined &&
    host.state.appState.environment.environmentId !== 'local';
  if (remoteSession) {
    host.showStatus(
      'Codebase attachment is not supported for remote sessions — the scanner only reads the local filesystem.',
    );
  }
  const level = await promptFeedbackAttachment(host, remoteSession, availability.session);
  if (level === undefined) {
    host.showStatus(FEEDBACK_STATUS_CANCELLED);
    return;
  }

  const version = withFeedbackVersionPrefix(host.state.appState.version);
  const spinner = host.showLoginProgressSpinner(FEEDBACK_STATUS_SUBMITTING);
  let stopped = false;
  const stopSpinner = (opts: { ok: boolean; label: string }): void => {
    if (stopped) return;
    stopped = true;
    spinner.stop(opts);
  };
  try {
    const body = {
      content: input.value,
      ...(input.contact === undefined ? {} : { contact: input.contact }),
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
      stopSpinner({ ok: false, label: FEEDBACK_STATUS_NOT_SIGNED_IN });
      host.showStatus(kimiCodeSignupUrl());
      host.showStatus(FEEDBACK_ISSUE_URL);
      return;
    }
    if (res.kind !== 'ok') {
      stopSpinner({ ok: false, label: res.message });
      fallback(FEEDBACK_STATUS_FALLBACK);
      return;
    }

    stopSpinner({ ok: true, label: FEEDBACK_STATUS_SUCCESS });
    host.showStatus(feedbackSessionLine(host.state.appState.sessionId));
    host.showStatus(feedbackIdLine(res.feedbackId));
    host.track(FEEDBACK_TELEMETRY_EVENT);
    if (res.attachmentFailed === true) {
      host.showStatus(FEEDBACK_STATUS_UPLOAD_FAILED);
    }
  } catch (error) {
    stopSpinner({ ok: false, label: FEEDBACK_STATUS_NETWORK_ERROR });
    fallback(FEEDBACK_STATUS_FALLBACK);
    throw error;
  }
}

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
  showReport(host, ' Usage ', {
    lines: () => buildUsageReportLines(reportArgs),
    elements: () => usageReportContent(reportArgs),
  });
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
  const isManagedModel = isManagedUsageProvider(
    appState.availableModels[appState.model]?.provider,
  );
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
  showReport(host, ' Status ', {
    lines: () => buildStatusReportLines(reportArgs),
    elements: () => statusReportContent(reportArgs),
  });
}

export async function showMcpServers(host: SlashCommandHost): Promise<void> {
  let servers: readonly McpServerInfo[];
  try {
    if (host.session !== undefined) {
      servers = await host.session.listMcpServers();
    } else {
      servers = await host.harness.listWorkspaceMcpServers(
        host.state.appState.workDir,
        await host.environmentForNewSession(),
      );
    }
  } catch (error) {
    host.showError(`Failed to load MCP servers: ${formatErrorMessage(error)}`);
    return;
  }

  const title = servers.length > 0 ? ` MCP (${servers.length}) ` : ' MCP ';
  showReport(host, title, {
    lines: () => buildMcpStatusReportLines({ servers }),
    elements: () => mcpReportContent({ servers }),
  });
}

interface Report {
  readonly lines: () => readonly string[];
  readonly elements: () => readonly Element[];
}

function showReport(host: SlashCommandHost, title: string, report: Report): void {
  const { ui } = host.state;
  if (ui instanceof TuiDomScreen) {
    new ReportDialog(ui, host.state, title.trim(), report.elements).open();
    return;
  }
  host.state.transcriptContainer.addChild(new UsagePanelComponent(report.lines, 'primary', title));
  ui.requestRender();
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

async function loadManagedUsageReport(host: SlashCommandHost): Promise<ManagedUsageResult | undefined> {
  const res = await fetchManagedReportResult(host, (providerKey) =>
    host.harness.auth.getManagedUsage(providerKey),
  );
  if (res === undefined) return undefined;
  if (res.kind === 'error') return { error: res.error };
  return { usage: { rows: quotaUsageRows(res.value.quota), extraUsage: res.value.quota.extraUsage } };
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
