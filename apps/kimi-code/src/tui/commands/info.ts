import { release as osRelease, type as osType } from 'node:os';

import type {
  ManagedAccountProfile,
  McpServerInfo,
  SessionStatus,
  SessionUsage,
} from '@moonshot-ai/kimi-code-sdk';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';

import {
  mcpReportContent,
  statusReportContent,
  usageReportContent,
  type Fetched,
  type McpServerRow,
  type StatusReportView,
  type UsageReportView,
} from '../components/dialogs/report-content';
import { openReportDialog } from '../components/dialogs/report-dialog';
import { mcpStatusReportParts, sortedServers } from '../components/messages/mcp-status-panel';
import { statusReportParts } from '../components/messages/status-panel';
import {
  usageReportParts,
  UsagePanelComponent,
  type ManagedUsageReport,
  type PanelLine,
} from '../components/messages/usage-panel';
import type { AppState, ManagedWorkspaceSummary } from '../types';
import { isExperimentalFlagEnabled } from './experimental-flags';
import { LiveReport, type ReportAction, type Resource } from './live-report';
import { t, type LocalizedText } from '#/tui/i18n';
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
    fallback(t(FEEDBACK_STATUS_FALLBACK));
    return;
  }
  if (availability.kind === 'needs-login') {
    host.showStatus(t(FEEDBACK_STATUS_NOT_SIGNED_IN));
    host.showStatus(kimiCodeSignupUrl());
    host.showStatus(FEEDBACK_ISSUE_URL);
    return;
  }
  if (availability.kind === 'error') {
    host.showStatus(availability.message);
    fallback(t(FEEDBACK_STATUS_FALLBACK));
    return;
  }

  const input = await promptFeedbackInput(host);
  if (input === undefined) {
    host.showStatus(t(FEEDBACK_STATUS_CANCELLED));
    return;
  }

  const remoteSession =
    host.state.appState.environment !== undefined &&
    host.state.appState.environment.environmentId !== 'local';
  if (remoteSession) {
    host.showStatus(
      t({
        en: 'Codebase attachment is not supported for remote sessions — the scanner only reads the local filesystem.',
        zh: '远程会话无法附带项目代码，因为只能扫描本地文件。',
      }),
    );
  }
  const level = await promptFeedbackAttachment(host, remoteSession, availability.session);
  if (level === undefined) {
    host.showStatus(t(FEEDBACK_STATUS_CANCELLED));
    return;
  }

  const version = withFeedbackVersionPrefix(host.state.appState.version);
  const spinner = host.showLoginProgressSpinner(t(FEEDBACK_STATUS_SUBMITTING));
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
      stopSpinner({ ok: false, label: t(FEEDBACK_STATUS_NOT_SIGNED_IN) });
      host.showStatus(kimiCodeSignupUrl());
      host.showStatus(FEEDBACK_ISSUE_URL);
      return;
    }
    if (res.kind !== 'ok') {
      stopSpinner({ ok: false, label: res.message });
      fallback(t(FEEDBACK_STATUS_FALLBACK));
      return;
    }

    stopSpinner({ ok: true, label: t(FEEDBACK_STATUS_SUCCESS) });
    host.showStatus(feedbackSessionLine(host.state.appState.sessionId));
    host.showStatus(feedbackIdLine(res.feedbackId));
    host.track(FEEDBACK_TELEMETRY_EVENT);
    if (res.attachmentFailed === true) {
      host.showStatus(t(FEEDBACK_STATUS_UPLOAD_FAILED));
    }
  } catch (error) {
    stopSpinner({ ok: false, label: t(FEEDBACK_STATUS_NETWORK_ERROR) });
    fallback(t(FEEDBACK_STATUS_FALLBACK));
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
  const { ui } = host.state;
  if (ui instanceof TuiDomScreen) {
    openStatusDialog(host, ui, 'Usage');
    return;
  }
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
  appendReportCard(
    host,
    () => t({ en: ' Usage ', zh: ' 用量 ' }),
    () => usageReportParts(reportArgs),
  );
}

export async function showStatusReport(host: SlashCommandHost): Promise<void> {
  const { ui } = host.state;
  if (ui instanceof TuiDomScreen) {
    openStatusDialog(host, ui, 'Status');
    return;
  }
  const [runtimeStatus, managedUsage, managedWorkspace] = await Promise.all([
    loadRuntimeStatusReport(host),
    loadManagedUsageReport(host),
    loadManagedWorkspaceReport(host),
  ]);
  const resolvedWorkspace = resolveWorkspace(host, managedWorkspace);
  const appState = host.state.appState;
  const isManagedModel = isManagedUsageProvider(
    appState.availableModels[appState.model]?.provider,
  );
  const reportArgs = {
    ...localStatusFields(appState),
    status: runtimeStatus.status,
    statusError: runtimeStatus.error,
    managedUsage: managedUsage?.usage,
    managedUsageError: managedUsage?.error,
    managedWorkspace: isManagedModel
      ? (resolvedWorkspace ?? appState.managedWorkspace)
      : undefined,
    managedWorkspaceError: managedWorkspace?.error,
  };
  appendReportCard(
    host,
    () => t({ en: ' Status ', zh: ' 状态 ' }),
    () => statusReportParts(reportArgs),
  );
}

export async function showMcpServers(host: SlashCommandHost): Promise<void> {
  const { ui } = host.state;
  if (ui instanceof TuiDomScreen) {
    openMcpDialog(host, ui);
    return;
  }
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
    host.showError(
      t({
        en: `Failed to load MCP servers: ${formatErrorMessage(error)}`,
        zh: `加载 MCP 服务器失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  const title = servers.length > 0 ? ` MCP (${servers.length}) ` : ' MCP ';
  appendReportCard(host, title, () => mcpStatusReportParts({ servers }));
}

function appendReportCard(
  host: SlashCommandHost,
  title: string | (() => string),
  lines: () => readonly PanelLine[],
): void {
  host.state.transcriptContainer.addChild(new UsagePanelComponent(lines, 'primary', title));
  host.state.ui.requestRender();
}

function localStatusFields(appState: AppState) {
  return {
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
  };
}

type McpSession = NonNullable<SlashCommandHost['session']>;

const STATUS_TABS = ['Status', 'Usage'] as const;

type StatusTab = (typeof STATUS_TABS)[number];

const STATUS_TAB_LABELS: Readonly<Record<StatusTab, LocalizedText>> = {
  Status: { en: 'Status', zh: '状态' },
  Usage: { en: 'Usage', zh: '用量' },
};

interface StatusDialogView {
  readonly status: StatusReportView;
  readonly usage: UsageReportView;
}

interface McpReportView {
  readonly servers: Fetched<readonly McpServerRow[]>;
  readonly reconnectingAll: boolean;
}

const lastProbes = new WeakMap<SlashCommandHost['harness'], Map<string, readonly McpServerRow[]>>();

function openStatusDialog(host: SlashCommandHost, ui: TuiDomScreen, tab: StatusTab): void {
  const dialog = openReportDialog(ui, host.state, {
    tabs: STATUS_TABS.map((name) => t(STATUS_TAB_LABELS[name])),
    selectedTab: STATUS_TABS.indexOf(tab),
  });
  const report = new LiveReport(dialog);
  const { session } = host;
  const managed = managedProviderKey(host) !== undefined;
  const status = session === undefined ? undefined : report.load(() => session.getStatus());
  const profile =
    managed && typeof host.harness.auth.getAccountProfile === 'function'
      ? report.load(() => refreshWorkspace(host))
      : undefined;
  const usage = session === undefined ? undefined : report.load(() => session.getUsage());
  const plan = managed ? report.load(() => planUsage(host)) : undefined;
  const shown = (): StatusTab => STATUS_TABS[dialog.selectedTab] ?? 'Status';
  report.show({
    view: (): StatusDialogView => {
      const { appState } = host.state;
      const runtime = status?.current;
      const workspace = managed ? workspaceRow(profile, appState) : undefined;
      const managedUsage = plan === undefined ? undefined : defined(plan.current);
      return {
        status: {
          ...localStatusFields(appState),
          ...(runtime?.state === 'ready' ? { status: runtime.value } : {}),
          ...(runtime?.state === 'failed' ? { statusError: runtime.error } : {}),
          ...(workspace === undefined ? {} : { managedWorkspace: workspace }),
        },
        usage: {
          ...(usage === undefined ? {} : { sessionUsage: usage.current }),
          contextUsage: appState.contextUsage,
          contextTokens: appState.contextTokens,
          maxContextTokens: appState.maxContextTokens,
          ...(managedUsage === undefined ? {} : { managedUsage }),
        },
      };
    },
    content: (view) => [statusReportContent(view.status), usageReportContent(view.usage)],
    action: () => report.retryFailed(shown() === 'Usage' ? [usage, plan] : [status, profile]),
  });
}

function openMcpDialog(host: SlashCommandHost, ui: TuiDomScreen): void {
  const report = new LiveReport(openReportDialog(ui, host.state, { title: 'MCP' }));
  const { session } = host;
  const servers = session === undefined ? probeServers(host, report) : sessionServers(session, report);
  const order = rowOrder();
  report.show({
    view: (): McpReportView => {
      const { current } = servers;
      return {
        servers: current.state === 'ready' ? { state: 'ready', value: order(current.value) } : current,
        reconnectingAll: session === undefined && current.state === 'ready' && servers.busy,
      };
    },
    title: ({ servers: rows }) =>
      rows.state === 'ready' && rows.value.length > 0 ? `MCP (${String(rows.value.length)})` : 'MCP',
    content: ({ servers: rows, reconnectingAll }) => [mcpReportContent(rows, reconnectingAll)],
    action: () => mcpAction(session, servers),
  });
}

function sessionServers(session: McpSession, report: LiveReport): Resource<readonly McpServerRow[]> {
  const servers: Resource<readonly McpServerRow[]> = report.load(
    async () => withLastErrors(await session.listMcpServers(), servers.value),
    { pollWhile: (rows) => rows.some((row) => row.status === 'pending') },
  );
  return servers;
}

function probeServers(host: SlashCommandHost, report: LiveReport): Resource<readonly McpServerRow[]> {
  const { workDir } = host.state.appState;
  const probes = lastProbes.get(host.harness) ?? new Map<string, readonly McpServerRow[]>();
  lastProbes.set(host.harness, probes);
  return report.load(
    async () => {
      const rows = await host.harness.listWorkspaceMcpServers(workDir, await host.environmentForNewSession());
      probes.set(workDir, rows);
      return rows;
    },
    { initial: probes.get(workDir) },
  );
}

function mcpAction(
  session: McpSession | undefined,
  servers: Resource<readonly McpServerRow[]>,
): ReportAction | undefined {
  const failed = failedServers(servers.value ?? []);
  if (session !== undefined && failed.length > 0) {
    return {
      label: t({ en: 'retry failed', zh: '重试失败项' }),
      run: () => {
        reconnect(session, servers, failed);
      },
    };
  }
  if (servers.busy || (servers.current.state !== 'failed' && failed.length === 0)) return undefined;
  return {
    label: t({ en: 'retry', zh: '重试' }),
    run: () => {
      servers.reload();
    },
  };
}

function reconnect(session: McpSession, servers: Resource<readonly McpServerRow[]>, names: readonly string[]): void {
  const reconnecting = new Set(names);
  servers.replace((servers.value ?? []).map((row) => (reconnecting.has(row.name) ? asReconnecting(row) : row)));
  const refresh = (): void => {
    servers.reload();
  };
  for (const name of names) void session.reconnectMcpServer(name).then(refresh, refresh);
}

function asReconnecting(row: McpServerRow): McpServerRow {
  const { error, ...rest } = row;
  return { ...rest, status: 'pending', lastError: error ?? row.lastError };
}

function withLastErrors(
  servers: readonly McpServerInfo[],
  previous: readonly McpServerRow[] | undefined,
): readonly McpServerRow[] {
  const before = new Map(previous?.map((row) => [row.name, row]));
  return servers.map((server) => {
    if (server.status !== 'pending') return server;
    const last = before.get(server.name);
    const lastError = last?.status === 'failed' ? last.error : last?.lastError;
    return lastError === undefined ? server : { ...server, lastError };
  });
}

function failedServers(servers: readonly McpServerRow[]): string[] {
  return servers.filter((server) => server.status === 'failed').map((server) => server.name);
}

function rowOrder(): (rows: readonly McpServerRow[]) => McpServerRow[] {
  const names: string[] = [];
  return (rows) => {
    const known = new Set(names);
    names.push(...sortedServers(rows.filter((row) => !known.has(row.name))).map((row) => row.name));
    const byName = new Map(rows.map((row) => [row.name, row]));
    return names.flatMap((name) => byName.get(name) ?? []);
  };
}

async function planUsage(host: SlashCommandHost): Promise<ManagedUsageReport | undefined> {
  const result = (await loadManagedUsageReport(host)) ?? (await loadManagedUsageReport(host));
  if (result?.error !== undefined) throw new Error(result.error);
  return result?.usage;
}

async function refreshWorkspace(host: SlashCommandHost): Promise<ManagedWorkspaceSummary | undefined> {
  const result = await loadManagedWorkspaceReport(host);
  if (result?.error !== undefined) throw new Error(result.error);
  return resolveWorkspace(host, result);
}

function resolveWorkspace(
  host: SlashCommandHost,
  result: ManagedWorkspaceResult | undefined,
): ManagedWorkspaceSummary | undefined {
  if (result?.profile === undefined) return result?.workspace;
  if (host.authFlow === undefined) {
    host.setAppState({ managedWorkspace: result.workspace });
    return result.workspace;
  }
  const currentGen = host.authFlow.captureWorkspaceGeneration?.();
  if (result.generation !== undefined && currentGen !== undefined && result.generation !== currentGen) {
    return undefined;
  }
  return host.authFlow.applyAccountProfile(result.profile, result.generation);
}

function workspaceRow(
  profile: Resource<ManagedWorkspaceSummary | undefined> | undefined,
  appState: AppState,
): Fetched<ManagedWorkspaceSummary | null> | undefined {
  const current = profile?.current;
  if (current?.state === 'failed') return current;
  const value = profile?.value ?? appState.managedWorkspace;
  if (value !== undefined) return { state: 'ready', value };
  return current?.state === 'loading' ? current : undefined;
}

function defined<T>(fetched: Fetched<T | undefined>): Fetched<T> | undefined {
  if (fetched.state !== 'ready') return fetched;
  const { value } = fetched;
  return value === undefined ? undefined : { state: 'ready', value };
}

function managedProviderKey(host: SlashCommandHost): string | undefined {
  const { appState } = host.state;
  const providerKey = appState.availableModels[appState.model]?.provider;
  return isManagedUsageProvider(providerKey) ? providerKey : undefined;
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
  const { quota } = res.value;
  return {
    usage: {
      get rows() {
        return quotaUsageRows(quota);
      },
      extraUsage: quota.extraUsage,
    },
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
