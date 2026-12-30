
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { v4 as randomUUID } from 'uuid';
import { buildRestUrl, buildWsUrl } from '../config';
import { noopTracer } from '../../contracts';
import { camelKeys, snakeKeys } from '../../lib/caseKeys';
import type { ClientIdentity, CredentialStore, Tracer } from '../../contracts';
import type { UiPreferenceOperation } from '@moonshot-ai/kimi-code-product/ui-preferences';
import {
  FETCH_MODELS_MAX_TIMEOUT_MS,
  FETCH_MODELS_TIMEOUT_MS,
  type FetchProviderModelsInput,
  type FetchProviderModelsResult,
} from '@moonshot-ai/kimi-code-product/provider-models';
import type {
  AddProviderInput,
  AddProviderModelInput,
  AppSessionInteractions,
  AppCatalogProvider,
  AppConfig,
  AppConfigPatch,
  AppResourceConfigItem,
  AppUiPreferences,
  EditableTextFile,
  AppHost,
  AppHostConnectFailure,
  AppHostDefinition,
  AppHostTestResult,
  AppModel,
  AppProvider,
  AppProviderDetail,
  AuthResult,
  CreateFeedbackInput,
  FeedbackAttachmentInput,
  UpdateFeedbackInput,
  ImportCatalogProviderInput,
  ImportCatalogProviderResult,
  ImportCustomRegistryInput,
  ImportCustomRegistryResult,
  ProviderRefreshResult,
  AppCapabilityStatus,
  AppCapabilityInstallOptions,
  AppMcpAuthBeginResult,
  AppMcpAuthStatus,
  AppMcpEditTarget,
  AppMcpEntriesQuery,
  AppMcpEntry,
  AppMcpEntryConfig,
  AppMcpEntryContent,
  AppMcpParseResult,
  AppMcpTestResult,
  AppMcpServerLocator,
  AppExportedPluginPackage,
  AppPluginCapabilities,
  AppPluginDiagnosticReportInput,
  AppPluginFsEntry,
  AppPluginGovernancePatch,
  AppPluginInstallInput,
  AppPluginListState,
  AppCustomPluginMarketplace,
  AppPluginMarketplaceEntry,
  AppPluginMcpToolCallResult,
  AppPluginNetFetchInput,
  AppPluginNetFetchResult,
  AppPluginPreviewInput,
  AppPluginSummary,
  AppProjectDetail,
  DeleteSessionThreadResult,
  PutProjectRoleResult,
  AppProjectFile,
  AppProjectMemoryDetail,
  AppProjectMemoryEntry,
  AppProjectFileSearchHit,
  AppProjectFolderEntry,
  AppProjectFreeSpacePlan,
  AppProjectMergePreview,
  AppProjectMergeResult,
  AppProjectRepoInfo,
  AppProjectClone,
  AppProjectCloneCheck,
  CheckProjectCloneInput,
  StartProjectCloneInput,
  AppProjectScriptKind,
  AppProjectScriptState,
  AppProjectUsage,
  AppProjectDailyUsage,
  AppProjectWorktree,
  AppProjectWorktreeForgetResult,
  AppProjectWorktreeInventory,
  AppProjectWorktreeRemoval,
  AppWorktreeLossCheck,
  RemoveProjectWorktreesInput,
  UpdateProjectFileInput,
  AppProjectSummary,
  AppProjectThread,
  AppProjectToolServer,
  AppPluginUiGovernance,
  AppPluginWorkspaceGitStatus,
  AppPluginWorkspaceGitStatusInput,
  AppPluginWorkspaceListFilesInput,
  AppPluginWorkspaceListFilesResult,
  AppPluginWorkspaceReadTextInput,
  AppPluginWorkspaceReadTextResult,
  AppRegisterPluginProviderInput,
  AppRegisterPluginProviderResult,
  PluginWsBridgeHandlers,
  PluginWsHookRegisterInput,
  PluginWsHookResultInput,
  PluginWsHookUnregisterInput,
  PluginWsToolRegisterInput,
  PluginWsToolResultInput,
  PluginWsToolUnregisterInput,
  AppSession,
  AddProjectFileInput,
  AttachProjectSessionInput,
  CheckProjectPathAccessResult,
  CreateProjectInput,
  CreateProjectSessionInput,
  CreateProjectThreadInput,
  CreatedProjectThread,
  ProjectSessionActionResult,
  PutProjectRoleInput,
  SessionThreadsSnapshot,
  UpdateProjectInput,
  UpdateProjectThreadInput,
  AppSessionProfileUpdate,
  UpdateSessionInput,
  AppSessionRatingReport,
  AppSessionRatingOffer,
  ServerMeta,
  SessionContextItemDetail,
  SessionContextItemsResponse,
  SessionContextSummary,
  AppSkill,
  AppSkillAttachment,
  AppSkillActivationOptions,
  AppSkillEntriesQuery,
  AppSkillEntry,
  AppSkillFileContent,
  AppSkillFileEntry,
  AppSkillFileTarget,
  AppSshConfigHosts,
  AppProviderCopyResult,
  AppWorkspace,
  AppClientKind,
  AppImportableSessionsPage,
  AppVisibilityClientKind,
  ListImportableSessionsOptions,
  ApprovalResponse,
  DeleteProviderResult,
  FsBrowseResult,
  FsEntry,
  InteractionRespondResult,
  KimiEventConnection,
  TaskCommandResult,
  KimiEventHandlers,
  KimiWebApi,
  MediaBlobOptions,
  ListSessionIdsInput,
  ListSessionGroupsInput,
  ListSessionsInput,
  ManagedQuotaResult,
  ManagedUserInfoResult,
  ManagedWorkspace,
  ManagedWorkspacesResult,
  ManagedWorkspaceSwitchResult,
  ManagedWorkspaceTarget,
  OAuthLoginStartResult,
  OAuthRegion,
  PromptSubmission,
  PromptSubmitResult,
  PromptPredictionCancelReason,
  QuestionResponse,
  QuotaResetCard,
  QuotaResetCardActionOptions,
  QuotaResetCardEligibilityResult,
  QuotaResetCardsQuery,
  QuotaResetCardsResult,
  QuotaResetCardUseResult,
  ReadRequestOptions,
  RemoteControlStatus,
  TurnFileHistoryChange,
  TurnFileHistoryContent,
  AgentTurnsQuery,
  UpdateProviderInput,
  UpdateProviderResult,
  SessionIdsPage,
  SessionGroupsPage,
  SessionsPage,
  BatchSessionResponse,
  GitChangeScope,
  GitStatusEntry,
  GitStatusQuery,
  GitStatusBatchResult,
  PullRequestBatchResult,
  UrlMetadataResult,
  PullRequestResult,
  AppWorktreeSetupRequest,
  AppTakeoverSessionResponse,
  DeleteSessionInput,
  DeleteSessionResult,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  SessionWorktreeAction,
  SessionWorktreeRetryInput,
  WorkspaceGitBranches,
  WorktreeInspection,
  WorktreeList,
  WorktreeLookup,
  SuggestFilesOptions,
  SuggestFilesResult,
} from '../types';
import type { RcDeviceList } from '../../lib/rcDevicesApi';
import { DaemonHttpClient, FORK_TIMEOUT_MS, type DaemonRequestOptions, type RestQuery } from './http';
import { DaemonApiError, FileTooLargeError, isDaemonApiError, isDaemonTimeoutError } from '../errors';

const HOST_READ_MAX_BYTES = 10_485_760;

const OAUTH_REGION_PROBE_TIMEOUT_MS = 5_000;

const AGENT_TURNS_TIMEOUT_MS = 2 * 60_000;
const FEEDBACK_UPLOAD_TIMEOUT_MS = Infinity;
const CAPABILITY_PERMISSIONS_TIMEOUT_MS = 250_000;

const WORKTREE_SLOW_REQUEST_TIMEOUT_MS = 2 * 60_000;

const MCP_DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const MCP_TEST_TIMEOUT_MARGIN_MS = 10_000;
const MCP_TEST_TIMEOUT_MAX_MS = 2_147_483_647;

function mcpTestTimeoutMs(entry: AppMcpEntryConfig): number {
  const configured = entry['startupTimeoutMs'];
  const startup = typeof configured === 'number' && Number.isFinite(configured) && configured > 0
    ? configured
    : MCP_DEFAULT_STARTUP_TIMEOUT_MS;
  return Math.min(startup + MCP_TEST_TIMEOUT_MARGIN_MS, MCP_TEST_TIMEOUT_MAX_MS);
}

function fromWireManagedError(data: {
  message: string;
  status?: number;
  error_code?: string;
}): {
  readonly kind: 'error';
  readonly message: string;
  readonly status?: number;
  readonly errorCode?: string;
} {
  return {
    kind: 'error',
    message: data.message,
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.error_code !== undefined ? { errorCode: data.error_code } : {}),
  };
}

function fromWireQuotaResetCard(entry: WireQuotaResetCard): QuotaResetCard {
  return {
    id: entry.id,
    cardName: entry.card_name,
    status: entry.status,
    expiredAt: entry.expired_at,
    ...(entry.used_at !== undefined ? { usedAt: entry.used_at } : {}),
  };
}

const CREATE_ID_KEY = 'client_create_id';
const CREATED_SESSION_LOOKUP_MS = 30_000;
const CREATED_SESSION_LOOKUP_PAUSE_MS = 2_000;
const CREATED_SESSION_LOOKUP_PAGE = 20;
const VALIDATION_FAILED_CODE = 40001;
const sigOpt = (v: unknown): { signal?: AbortSignal } =>
  (v as { signal?: AbortSignal } | undefined)?.signal ? { signal: (v as { signal: AbortSignal }).signal } : {};
import {
  toAppAgentState,
  toAppCapabilityStatus,
  toAppCatalogProvider,
  toAppConfig,
  toAppEvent,
  toAppInteractionEvent,
  toAppSessionInteractions,
  toAppFsEntry,
  toAppGoal,
  toAppMcpAuthBeginResult,
  toAppMcpAuthStatus,
  toAppMcpEntry,
  toAppMcpEntryContent,
  toAppMcpParseResult,
  toAppModel,
  toAppPluginCapabilities,
  toAppCustomPluginMarketplace,
  toAppPluginMarketplaceEntry,
  toAppPluginSummary,
  toAppProjectDetail,
  toAppProjectFile,
  toAppProjectMemoryDetail,
  toAppProjectMemoryEntry,
  toAppProjectSummary,
  toAppProjectThread,
  toPutProjectRoleResult,
  toWireProjectRoleInput,
  toSessionThreadsSnapshot,
  toAppPluginUiGovernance,
  toWirePluginUiPermissions,
  toAppProvider,
  toAppQueuedInput,
  toAppSession,
  toSessionTask,
  toWireApprovalResponse,
  toAppSessionRatingOffer,
  toAppSkillEntry,
  toWireMcpEditTarget,
  toWireMcpServerLocator,
  toWireMessageContent,
  toWirePromptSubmission,
  toWireQuestionResponse,
  toWireSessionRatingReport,
  toAppWorkspace,
  toAppHost,
  wireEventSessionId,
  sessionWorktreeActionSegment,
  toDeleteSessionResult,
  toGitStatusBatchResult,
  toGitStatusEntry,
  toPullRequestBatchResult,
  toPullRequestResult,
  toWireSessionWorktreeRetry,
  toWireWorktreeSetupRequest,
  toWorkspaceGitBranches,
  toWorktreeInspection,
  toWorktreeList,
  toWorktreeLookup,
} from './mappers';
import type {
  fsDiffResponseSchema,
  fsListResponseSchema,
  fsReadResponseSchema,
  fsSearchResponseSchema,
  fsSuggestStreamDataSchema,
  interactionRespondResultSchema,
  metaResponseSchema,
  promptAbortResponseSchema,
  skillDescriptorSchema,
  UrlMetadataResponse,
  z,
} from '@moonshot-ai/kap-server/contract';
import type {
  WireAgentState,
  WireArchiveResult,
  WireAuthResult,
  WireCapabilityStatus,
  WireCatalogProvider,
  WireCheckProjectPathAccessResponse,
  WireConfig,
  WireCreateProviderModel,
  WireCreateProviderRequest,
  WireEvent,
  WireHost,
  WireHostDefinition,
  WireHostTestResult,
  WirePendingInteraction,
  WireSshConfigHosts,
  WireFileMeta,
  WireFsBrowseResult,
  WireFsHomeResult,
  WireFsMkdirResult,
  WireFetchProviderModelsResult,
  WireImportCatalogProviderRequest,
  WireImportCatalogProviderResult,
  WireImportCustomRegistryRequest,
  WireImportCustomRegistryResult,
  WireMcpAuthBeginResult,
  WireMcpAuthStatus,
  WireMcpEntry,
  WireMcpEntryContent,
  WireMcpParseResult,
  WireMcpTestResult,
  WireMcpServerAuthInspection,
  WireManagedWorkspacesResult,
  WireModel,
  WireOAuthCancelResult,
  WireOAuthLoginPollResult,
  WireOAuthLoginStartResult,
  WireOAuthRegionResult,
  WireQuotaResetCard,
  WireQuotaResetCardEligibilityResult,
  WireQuotaResetCardsResult,
  WireQuotaResetCardUseResult,
  WireWorkspaceSwitchResult,
  WirePage,
  WireListPluginsResponse,
  WirePluginCapabilities,
  WirePluginDiagnosticReportResponse,
  WirePluginFsListResponse,
  WirePluginFsMutationResponse,
  WirePluginFsReadResponse,
  WirePluginInfo,
  WirePluginKvGet,
  WirePluginKvList,
  WirePluginCustomMarketplacesResponse,
  WirePluginMarketplaceResponse,
  WirePluginBackendCallResponse,
  WireRegisterPluginProviderResponse,
  WireUnregisterPluginProviderResponse,
  WirePluginMcpToolCallResponse,
  WirePluginNetFetchResponse,
  WirePluginPackageExportResponse,
  WirePluginSummary,
  WireListProjectsResponse,
  WireListSessionThreadsResponse,
  WireProjectDetail,
  WireProjectFile,
  WireProjectMemoryDetail,
  WireProjectMemoryEntry,
  WireDeleteSessionThreadResponse,
  WireListProjectToolsResponse,
  WirePutProjectRoleResponse,
  WireProjectSessionActionResponse,
  WireProjectSummary,
  WireProjectThread,
  WireCreatedProjectThread,
  WireProjectModelFallback,
  WireContinueSessionThreadsResponse,
  WireForgetProjectWorktreesResponse,
  WireInspectProjectWorktreesResponse,
  WireLeaveProjectWorktreesOnBranchResponse,
  WireListProjectFileEntriesResponse,
  WireListProjectScriptsResponse,
  WireMergeProjectThreadsResponse,
  WireProjectFreeSpacePlan,
  WireProjectMergePreview,
  WireProjectRepoInfo,
  WireProjectClone,
  WireProjectCloneCheck,
  WireProjectScriptState,
  WireProjectUsage,
  WireProjectDailyUsage,
  WireProjectWorktreesResponse,
  WireRemoveProjectWorktreesResponse,
  WireSearchProjectFilesResponse,
  WireSendNowResponse,
  WirePluginUiGovernance,
  WirePluginWorkspaceGitStatusResponse,
  WirePluginWorkspaceListFilesResponse,
  WirePluginWorkspaceReadTextResponse,
  WirePluginWorktreeCheckMergedResponse,
  WireResolvedPluginSettings,
  WirePromptSubmitResult,
  WirePromptSteerResult,
  WireProvider,
  WireProviderDetail,
  WireProviderRefreshResult,
  WireSession,
  WireSessionCancelResult,
  WireSessionWarning,
  WireSessionWarningsResponse,
  WireUpdateProviderRequest,
  WireUpdateProviderResult,
  WireSessionIdsPage,
  WireSessionGroupsPage,
  WireSessionsPage,
  WireBatchSessionResponse,
  WireSkillEntry,
  WireSkillFileContent,
  WireSkillFileEntry,
  WireWorkspace,
  WireLogoutResult,
  WireSessionRatingResult,
  WireDeleteSessionResponse,
  WireTakeoverSessionResponse,
  WireGitStatusBatchResult,
  WireGitStatusResult,
  WireInspectWorktreesResponse,
  WireListWorktreesResponse,
  WireLookupWorktreeResponse,
  WirePullRequest,
  WirePullRequestBatchResult,
  WireRemoveWorktreeResponse,
  WireWorkspaceGitBranches,
} from './wire';
import { DaemonEventSocket } from './ws';
import type { ConversationTurnsPage } from '../../conversation/types';

function cloudRead(options?: ReadRequestOptions): DaemonRequestOptions {
  return { signal: options?.signal, cloud: options?.background ?? true };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

function safeExportFileName(contentDisposition: string | undefined, fallback: string): string {
  if (contentDisposition === undefined) return fallback;
  let candidate: string | undefined;
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition)?.[1]?.trim();
  if (encoded !== undefined) {
    try {
      candidate = decodeURIComponent(encoded.replaceAll(/^"|"$/g, ''));
    } catch {
      return fallback;
    }
  } else {
    candidate =
      /filename\s*=\s*"([^"]*)"/i.exec(contentDisposition)?.[1] ??
      /filename\s*=\s*([^;]+)/i.exec(contentDisposition)?.[1]?.trim();
  }
  if (
    candidate === undefined ||
    candidate.length === 0 ||
    candidate.length > 200 ||
    candidate === '.' ||
    candidate === '..' ||
    /[\u0000-\u001F\u007F/\\]/.test(candidate) ||
    !candidate.toLowerCase().endsWith('.zip')
  ) {
    return fallback;
  }
  return candidate;
}

function errorTraceMetadata(err: unknown): Record<string, string | number | undefined> {
  if (typeof err !== 'object' || err === null) return { errorName: typeof err };
  const value = err as {
    name?: unknown;
    code?: unknown;
    requestId?: unknown;
    phase?: unknown;
    status?: unknown;
  };
  return {
    errorName: typeof value.name === 'string' ? value.name : 'Error',
    errorCode: typeof value.code === 'number' ? value.code : undefined,
    requestId: typeof value.requestId === 'string' ? value.requestId : undefined,
    phase: typeof value.phase === 'string' ? value.phase : undefined,
    httpStatus: typeof value.status === 'number' ? value.status : undefined,
  };
}

interface WireHealth {
  status: 'ok';
  uptime_sec: number;
}

type WireMeta = z.infer<typeof metaResponseSchema>;

type WireAbortResult = z.infer<typeof promptAbortResponseSchema>;

type WireInteractionRespondResult = z.infer<typeof interactionRespondResultSchema>;

type WireSkillDescriptor = Omit<z.infer<typeof skillDescriptorSchema>, 'scopes'> & { scopes?: string[] };

type WireListDirectoryResult = z.infer<typeof fsListResponseSchema>;

type WireReadFileResult = z.infer<typeof fsReadResponseSchema>;

type WireSearchFilesResult = z.infer<typeof fsSearchResponseSchema>;

type WireSuggestStreamData = z.infer<typeof fsSuggestStreamDataSchema>;

type WireSuggestStreamFrame =
  | WireSuggestStreamData
  | WireSearchFilesResult
  | { phase: 'error'; error: { code: number; message: string } };

function mapSuggestResult(data: WireSearchFilesResult): SuggestFilesResult {
  return {
    items: data.items.map((item) => ({
      path: item.path,
      name: item.name,
      kind: item.kind,
      score: item.score,
      matchPositions: item.match_positions,
    })),
    truncated: data.truncated,
  };
}


type WireDiffResult = z.infer<typeof fsDiffResponseSchema>;

export interface DaemonKimiWebApiOptions {
  origin: string;
  identity: ClientIdentity;
  tracer?: Tracer;
  credentialStore?: CredentialStore;
  includeHosts?: boolean;
  reachable?: Promise<void>;
}

function projectFileContentPath(
  projectId: string,
  fileId: string,
  options?: { path?: string; head?: number },
): string {
  const params = new URLSearchParams();
  if (options?.path !== undefined) params.set('path', options.path);
  if (options?.head !== undefined) params.set('head', String(options.head));
  const query = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/content${query === '' ? '' : `?${query}`}`;
}

export class DaemonKimiWebApi implements KimiWebApi {
  private readonly http: DaemonHttpClient;
  private readonly tracer: Tracer;

  constructor(private readonly opts: DaemonKimiWebApiOptions) {
    this.tracer = opts.tracer ?? noopTracer;
    this.http = new DaemonHttpClient({
      origin: opts.origin,
      identity: opts.identity,
      tracer: this.tracer,
      credentialStore: opts.credentialStore,
      reachable: opts.reachable,
    });
  }

  dispose(): void {
    this.http.dispose();
  }

  async getHealth(): Promise<{ status: 'ok'; uptimeSec: number }> {
    const data = await this.http.get<Partial<WireHealth>>('/healthz');
    return { status: 'ok', uptimeSec: data.uptime_sec ?? 0 };
  }

  async getMeta(): Promise<ServerMeta> {
    const data = await this.http.get<WireMeta>('/meta');
    return {
      protocolVersion: data.kimi_agent_protocol_version ?? '',
      serverVersion: data.server_version,
      serverId: data.server_id,
      startedAt: data.started_at,
      homeDir: data.home_dir,
      capabilities: data.capabilities,
      openInApps: Array.isArray(data.open_in_apps) ? data.open_in_apps : [],
      dangerousBypassAuth: data.dangerous_bypass_auth,
      experimentalFlags: data.experimental_flags ?? {},
      experimentalBeta: data.experimental_beta
        ? {
            profile: data.experimental_beta.profile ?? 'cli',
            enabled: data.experimental_beta.enabled,
            source: data.experimental_beta.source,
            env: data.experimental_beta.env,
            ...(data.experimental_beta.config_value !== undefined
              ? { configValue: data.experimental_beta.config_value }
              : {}),
          }
        : undefined,
      experimentalFeatures: Array.isArray(data.experimental_features)
        ? data.experimental_features.map((feature) => ({
            id: feature.id,
            title: feature.title,
            description: feature.description,
            stage: feature.stage,
            effectTiming: feature.effect_timing,
            env: feature.env,
            enabled: feature.enabled,
            active: feature.active,
            source: feature.source,
            ...(feature.config_value !== undefined
              ? { configValue: feature.config_value }
              : {}),
          }))
        : undefined,
      backend: 'v2',
      webTitle: data.web_title ?? '',
    };
  }

  async getRemoteControlStatus(): Promise<RemoteControlStatus> {
    return this.http.get<RemoteControlStatus>('/remote-control');
  }

  async setRemoteControlEnabled(enabled: boolean): Promise<RemoteControlStatus> {
    return this.http.post<RemoteControlStatus>('/remote-control', { enabled });
  }

  async listRemoteControlDevices(): Promise<RcDeviceList> {
    return this.http.get<RcDeviceList>('/remote-control/devices');
  }

  async renameRemoteControlDevice(deviceId: string, alias: string): Promise<void> {
    await this.http.patch<{ ok: true }>(
      `/remote-control/devices/${encodeURIComponent(deviceId)}`,
      { alias },
    );
  }

  async deactivateRemoteControlDevice(deviceId: string): Promise<void> {
    await this.http.post<{ ok: true }>(
      `/remote-control/devices/${encodeURIComponent(deviceId)}/deactivate`,
      {},
    );
  }

  async deleteRemoteControlDevice(deviceId: string): Promise<void> {
    await this.http.delete<{ ok: true }>(
      `/remote-control/devices/${encodeURIComponent(deviceId)}`,
    );
  }

  async listSessions(
    input?: ListSessionsInput,
    options?: ReadRequestOptions,
  ): Promise<SessionsPage> {
    const hasWorkspaceCursor =
      input?.workspaceId !== undefined &&
      input.workspaceIds === undefined &&
      (input.beforeId !== undefined || input.afterId !== undefined);
    const query: RestQuery = {
      before_id: input?.beforeId,
      after_id: input?.afterId,
      page_size: input?.pageSize,
      page_token: input?.pageToken,
      page: input?.page,
      busy: input?.busy,
      activity: input?.activities,
      workspace_id: input?.workspaceIds ?? input?.workspaceId,
      archived: input?.archived === undefined ? undefined : String(input.archived),
      has_prompt: input?.hasPrompt,
      exclude_project_chats: input?.excludeProjectChats,
      updated_after: input?.updatedAfter,
      updated_before: input?.updatedBefore,
      query: input?.query,
      sort: input?.sort,
      include: input?.include,
      hosts: input?.localOnly === true || hasWorkspaceCursor ? undefined : this.hostsQuery(),
    };
    const data = await this.http.get<WireSessionsPage>('/sessions', query, options);
    return {
      items: data.items.map(toAppSession),
      hasMore: data.has_more,
      nextPageToken: data.next_page_token ?? null,
      total: data.total ?? data.items.length,
      unavailableHosts: data.unavailable_hosts,
    };
  }

  async listSessionIds(input?: ListSessionIdsInput): Promise<SessionIdsPage> {
    const query: RestQuery = {
      sort: input?.sort,
      page_size: input?.pageSize,
      page_token: input?.pageToken,
      page: input?.page,
      updated_after: input?.updatedAfter,
      updated_before: input?.updatedBefore,
      archived: input?.archived === undefined ? undefined : String(input.archived),
      has_prompt: input?.hasPrompt,
      exclude_project_chats: input?.excludeProjectChats,
      fields: 'id,archived',
      workspace_id: input?.workspaceIds,
      busy: input?.busy,
      activity: input?.activities,
      hosts: this.hostsQuery(),
    };
    const data = await this.http.get<WireSessionIdsPage>('/sessions', query);
    return {
      items: data.items,
      hasMore: data.has_more,
      nextPageToken: data.next_page_token ?? null,
      total: data.total,
      unavailableHosts: data.unavailable_hosts,
    };
  }

  async listSessionGroups(
    input?: ListSessionGroupsInput,
    options?: ReadRequestOptions,
  ): Promise<SessionGroupsPage> {
    const query: RestQuery = {
      view: 'by_workspace',
      group_page_size: input?.groupPageSize,
      has_prompt: input?.hasPrompt,
      sort: input?.sort,
      include: input?.include,
      page_size: input?.pageSize,
      page_token: input?.pageToken,
      page: input?.page,
      archived: input?.archived === undefined ? undefined : String(input.archived),
      workspace_id: input?.workspaceIds,
      busy: input?.busy,
      activity: input?.activities,
      hosts: this.hostsQuery(),
    };
    const data = await this.http.get<WireSessionGroupsPage>('/sessions', query, options);
    return {
      groups: data.groups.map((group) => ({
        workspaceId: group.workspace_id,
        sessions: group.sessions.map(toAppSession),
        total: group.total,
        hostId: group.host_id,
      })),
      hasMore: data.has_more,
      nextPageToken: data.next_page_token ?? null,
      total: data.total,
      unavailableHosts: data.unavailable_hosts,
    };
  }

  async createSession(input: {
    waitForPromptOnRecovery?: boolean;
    title?: string;
    cwd?: string;
    model?: string;
    workspaceId?: string;
    projectId?: string;
    planMode?: boolean;
    hidden?: boolean;
    tools?: 'none' | 'default';
    worktree?: AppWorktreeSetupRequest;
    agentProfileId?: string;
  }): Promise<AppSession> {
    const createId = randomUUID();
    const metadata: Record<string, unknown> = { [CREATE_ID_KEY]: createId };
    if (input.cwd !== undefined) metadata['cwd'] = input.cwd;
    const body: Record<string, unknown> = {
      metadata,
    };
    if (input.workspaceId !== undefined) body['workspace_id'] = input.workspaceId;
    if (input.projectId !== undefined) body['project_id'] = input.projectId;
    if (input.title !== undefined) body['title'] = input.title;
    if (input.hidden !== undefined) body['hidden'] = input.hidden;
    if (input.worktree !== undefined) body['worktree'] = toWireWorktreeSetupRequest(input.worktree);
    const agentConfig: Record<string, unknown> = {};
    if (input.model !== undefined) agentConfig['model'] = input.model;
    if (input.planMode !== undefined) agentConfig['plan_mode'] = input.planMode;
    if (input.agentProfileId !== undefined) agentConfig['profile'] = input.agentProfileId;
    if (input.tools !== undefined) agentConfig['tools'] = input.tools;
    if (Object.keys(agentConfig).length > 0) body['agent_config'] = agentConfig;
    try {
      return toAppSession(await this.http.post<WireSession>('/sessions', body, sigOpt(input)));
    } catch (error) {
      if (!isDaemonTimeoutError(error) || sigOpt(input).signal?.aborted) throw error;
      const made = await this.findCreatedSession(createId, input.worktree === undefined ? input.workspaceId : undefined);
      if (made === undefined) throw error;
      if (input.waitForPromptOnRecovery) {
        await this.http.get(`/sessions/${encodeURIComponent(made.id)}/prompts`, undefined, sigOpt(input));
      }
      return toAppSession(made);
    }
  }

  private async findCreatedSession(createId: string, workspaceId: string | undefined): Promise<WireSession | undefined> {
    const giveUpAt = Date.now() + CREATED_SESSION_LOOKUP_MS;
    for (;;) {
      const outOfTime = new AbortController();
      const timer = setTimeout(() => outOfTime.abort(), giveUpAt - Date.now());
      const newest = await this.http
        .get<WireSessionsPage>(
          '/sessions',
          { sort: 'created_at_desc', page_size: CREATED_SESSION_LOOKUP_PAGE, workspace_id: workspaceId },
          { signal: outOfTime.signal },
        )
        .catch(() => undefined)
        .finally(() => clearTimeout(timer));
      const made = newest?.items.find((item) => item.metadata?.[CREATE_ID_KEY] === createId);
      if (made !== undefined) return made;
      if (Date.now() + CREATED_SESSION_LOOKUP_PAUSE_MS > giveUpAt) return undefined;
      await new Promise((resolve) => setTimeout(resolve, CREATED_SESSION_LOOKUP_PAUSE_MS));
    }
  }

  async getSession(sessionId: string, options?: ReadRequestOptions): Promise<AppSession> {
    const data = await this.http.get<WireSession>(
      `/sessions/${encodeURIComponent(sessionId)}`,
      undefined,
      options,
    );
    return toAppSession(data);
  }

  async findSession(sessionId: string): Promise<AppSession> {
    const data = await this.http.get<WireSession>(`/sessions/${encodeURIComponent(sessionId)}`, { hosts: 'include' });
    return toAppSession(data);
  }

  async updateSession(sessionId: string, input: UpdateSessionInput): Promise<AppSessionProfileUpdate> {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body['title'] = input.title;
    if (input.cwd !== undefined) body['metadata'] = { cwd: input.cwd };
    const agentConfig: Record<string, unknown> = {};
    if (input.model !== undefined) agentConfig['model'] = input.model;
    if (input.permissionMode !== undefined) agentConfig['permission_mode'] = input.permissionMode;
    if (input.planMode !== undefined) agentConfig['plan_mode'] = input.planMode;
    if (input.swarmMode !== undefined) agentConfig['swarm_mode'] = input.swarmMode;
    if (input.towerMode !== undefined) agentConfig['tower_mode'] = input.towerMode;
    if (input.towerBase !== undefined) agentConfig['tower_base'] = input.towerBase;
    if (input.pluginDevMode !== undefined) agentConfig['plugin_dev_mode'] = input.pluginDevMode;
    if (input.goalObjective !== undefined) agentConfig['goal_objective'] = input.goalObjective;
    if (input.goalControl !== undefined) agentConfig['goal_control'] = input.goalControl;
    if (input.thinking !== undefined) agentConfig['thinking'] = input.thinking;
    if (Object.keys(agentConfig).length > 0) body['agent_config'] = agentConfig;
    const data = await this.http.post<{ session: WireSession; agent?: WireAgentState }>(
      `/sessions/${encodeURIComponent(sessionId)}/profile`,
      body,
    );
    const session = toAppSession(data.session);
    return data.agent === undefined ? { session } : { session, agent: toAppAgentState(data.agent) };
  }

  async evaluateSessionRating(sessionId: string, turnId: string): Promise<AppSessionRatingOffer | null> {
    const data = await this.http.post<WireSessionRatingResult>(
      `/sessions/${encodeURIComponent(sessionId)}/rating`,
      { op: 'evaluate', turn_id: turnId },
    );
    return toAppSessionRatingOffer(data);
  }

  async reportSessionRating(sessionId: string, report: AppSessionRatingReport): Promise<void> {
    await this.http.post<null>(
      `/sessions/${encodeURIComponent(sessionId)}/rating`,
      toWireSessionRatingReport(report),
    );
  }

  async getTurnFileChanges(
    sessionId: string,
    turnNumber: number,
    { agentId, ...options }: ReadRequestOptions & { agentId?: string } = {},
  ): Promise<TurnFileHistoryChange[] | 'unrecorded'> {
    const data = await this.http.get<{
      changes?: TurnFileHistoryChange[];
      recorded?: boolean;
    }>(
      `/sessions/${encodeURIComponent(sessionId)}/file-history/changes`,
      { turn_number: turnNumber, agent_id: agentId },
      { ...options, background: options.background ?? true },
    );
    if (data.recorded === false) return 'unrecorded';
    return data.changes ?? [];
  }

  async getTurnFileContent(
    sessionId: string,
    turnNumber: number,
    path: string,
    phase?: 'start' | 'end',
    agentId?: string,
  ): Promise<TurnFileHistoryContent | null> {
    const data = await this.http.get<{ content?: TurnFileHistoryContent | null }>(
      `/sessions/${encodeURIComponent(sessionId)}/file-history/content`,
      { turn_number: turnNumber, path, phase, agent_id: agentId },
    );
    return data.content ?? null;
  }

  async getSessionWarnings(sessionId: string, options?: ReadRequestOptions): Promise<WireSessionWarning[]> {
    const data = await this.http.get<WireSessionWarningsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/warnings`,
      undefined,
      { ...options, background: options?.background ?? true },
    );
    return data.warnings ?? [];
  }

  async archiveSession(sessionId: string): Promise<{ archived: true }> {
    const data = await this.http.post<WireArchiveResult>(
      `/sessions/${encodeURIComponent(sessionId)}:archive`,
      {},
    );
    return data;
  }

  async restoreSession(sessionId: string): Promise<AppSession> {
    const data = await this.http.post<WireSession>(
      `/sessions/${encodeURIComponent(sessionId)}:restore`,
      {},
    );
    return toAppSession(data);
  }

  async reloadSession(sessionId: string): Promise<AppSession> {
    const data = await this.http.post<WireSession>(
      `/sessions/${encodeURIComponent(sessionId)}:reload`,
      {},
    );
    return toAppSession(data);
  }

  async takeoverSessionLock(
    sessionId: string,
    options?: { mode?: 'graceful' | 'kill_background' | 'cancel' },
  ): Promise<AppTakeoverSessionResponse> {
    const data = await this.http.post<WireTakeoverSessionResponse>(
      `/sessions/${encodeURIComponent(sessionId)}:takeover`,
      options?.mode === undefined ? {} : { mode: options.mode },
    );
    return {
      takenOver: data.taken_over,
      status: data.status,
      ...(data.reason === undefined ? {} : { reason: data.reason }),
      ...(data.background_tasks === undefined
        ? {}
        : {
            backgroundTasks: data.background_tasks.map((task) => ({
              taskId: task.task_id,
              ...(task.tool_name === undefined ? {} : { toolName: task.tool_name }),
              ...(task.description === undefined ? {} : { description: task.description }),
              ...(task.started_at === undefined ? {} : { startedAt: task.started_at }),
            })),
          }),
      ...(data.holder === undefined
        ? {}
        : {
            holder: {
              pid: data.holder.pid,
              hostname: data.holder.hostname,
              clientIdentity: data.holder.client_identity,
              ...(data.holder.client_display_name === undefined
                ? {}
                : { clientDisplayName: data.holder.client_display_name }),
              startedAt: data.holder.started_at,
            },
          }),
    };
  }

  async deleteSession(sessionId: string, input?: DeleteSessionInput): Promise<DeleteSessionResult> {
    const body: Record<string, unknown> = {};
    if (input?.removeWorktree !== undefined) body['remove_worktree'] = input.removeWorktree;
    if (input?.deleteBranch !== undefined) body['delete_branch'] = input.deleteBranch;
    const data = await this.http.post<WireDeleteSessionResponse>(
      `/sessions/${encodeURIComponent(sessionId)}:delete`,
      body,
      sigOpt(input),
    );
    return toDeleteSessionResult(data);
  }

  async sessionWorktreeAction(
    sessionId: string,
    action: SessionWorktreeAction,
    input?: SessionWorktreeRetryInput,
  ): Promise<AppSession> {
    const data = await this.http.post<WireSession>(
      `/sessions/${encodeURIComponent(sessionId)}/worktree:${sessionWorktreeActionSegment(action)}`,
      action === 'retry' ? toWireSessionWorktreeRetry(input) : {},
    );
    return toAppSession(data);
  }

  async archiveSessions(ids: string[]): Promise<BatchSessionResponse> {
    return this.http.post<WireBatchSessionResponse>('/sessions:archive', { ids });
  }

  async restoreSessions(ids: string[]): Promise<BatchSessionResponse> {
    return this.http.post<WireBatchSessionResponse>('/sessions:restore', { ids });
  }

  async listImportableSessions(options: ListImportableSessionsOptions): Promise<AppImportableSessionsPage> {
    const data = await this.http.get<{
      total: number;
      groups: {
        key: string;
        cwd?: string;
        workspace_id: string;
        total: number;
        items: {
          id: string;
          title?: string;
          client_kind?: AppClientKind;
          workspace_id: string;
          cwd?: string;
          updated_at: string;
          archived: boolean;
        }[];
      }[];
      next_cursor?: string;
    }>(
      '/sessions:importable',
      {
        target: options.target,
        client_kinds: options.clientKinds,
        q: nonEmpty(options.q),
        session_id: nonEmpty(options.sessionId),
        limit: options.limit,
        cursor: nonEmpty(options.cursor),
      },
      { background: true },
    );
    return {
      total: data.total,
      groups: data.groups.map((group) => ({
        key: group.key,
        cwd: group.cwd,
        workspaceId: group.workspace_id,
        total: group.total,
        items: group.items.map((item) => ({
          id: item.id,
          title: item.title,
          clientKind: item.client_kind,
          workspaceId: item.workspace_id,
          cwd: item.cwd,
          updatedAt: item.updated_at,
          archived: item.archived,
        })),
      })),
      nextCursor: data.next_cursor,
    };
  }

  async importSessions(ids: string[], target: AppVisibilityClientKind): Promise<BatchSessionResponse> {
    return this.http.post<WireBatchSessionResponse>('/sessions:import', { ids, target });
  }

  async createFeedback(input: CreateFeedbackInput): Promise<{ feedback_id: number }> {
    return this.http.post('/feedback', input, { sensitive: true });
  }

  async updateFeedback(feedbackId: number, input: UpdateFeedbackInput): Promise<{ feedback_id: number }> {
    return this.http.patch(`/feedback/${feedbackId}`, input, { sensitive: true });
  }

  async uploadFeedbackAttachment(feedbackId: number, input: FeedbackAttachmentInput, signal?: AbortSignal): Promise<{ upload_id: number }> {
    const form = new FormData();
    form.append('file', input.file, input.fileName);
    return this.http.postForm(`/feedback/${feedbackId}/attachments?kind=${input.kind}`, form, {
      sensitive: true,
      timeoutMs: FEEDBACK_UPLOAD_TIMEOUT_MS,
      signal,
    });
  }

  async uploadFeedbackSession(feedbackId: number, sessionId: string, signal?: AbortSignal, globalFeedback?: { hostId?: string }): Promise<{ upload_id: number }> {
    return this.http.post(`/feedback/${feedbackId}/attachments/session`, { session_id: sessionId, host_id: globalFeedback?.hostId }, {
      timeoutMs: FEEDBACK_UPLOAD_TIMEOUT_MS,
      signal,
      sensitive: true,
    });
  }

  async getAgentTurns(
    sessionId: string,
    agentId: string,
    input?: AgentTurnsQuery,
    options?: ReadRequestOptions,
  ): Promise<ConversationTurnsPage> {
    const data = await this.http.get<ConversationTurnsPage>(
      `/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/${input?.debugContext === true ? 'debug-turns' : 'turns'}`,
      { before_ordinal: input?.beforeOrdinal, page_size: input?.pageSize },
      { timeoutMs: AGENT_TURNS_TIMEOUT_MS, ...options },
    );
    return { turns: data.turns, has_more: data.has_more };
  }

  async exportSession(
    sessionId: string,
    webLog?: string,
    options?: { desktop?: boolean },
  ): Promise<{ blob: Blob; fileName: string }> {
    const webLogBytes = webLog === undefined ? 0 : new TextEncoder().encode(webLog).byteLength;
    const webLogEntries = webLog === undefined || webLog.length === 0 ? 0 : webLog.split('\n').length;
    const path = `/sessions/${encodeURIComponent(sessionId)}/export`;
    const traceBody = { web_log_bytes: webLogBytes, web_log_entries: webLogEntries };
    const withDesktop = options?.desktop === true;
    let result: { blob: Blob; contentDisposition?: string };
    try {
      result = await this.http.postZip(
        path,
        { web_log: webLog, ...(withDesktop ? { desktop: true } : {}) },
        traceBody,
      );
    } catch (error) {
      if (withDesktop && isDaemonApiError(error) && error.code === VALIDATION_FAILED_CODE) {
        result = await this.http.postZip(path, { web_log: webLog }, traceBody);
      } else {
        throw error;
      }
    }
    const fallback = `${sessionId}.zip`;
    return {
      blob: result.blob,
      fileName: safeExportFileName(result.contentDisposition, fallback),
    };
  }

  async submitPrompt(
    sessionId: string,
    input: PromptSubmission,
  ): Promise<PromptSubmitResult> {
    const startedAt = Date.now();
    this.tracer.traceKeyEvent?.('prompt:start', {
      sessionId,
      contentCount: input.content.length,
      mediaCount: input.content.filter((part) =>
        part.type === 'image' || part.type === 'video' || part.type === 'file'
      ).length,
    });
    try {
      const data = await this.http.put<WirePromptSubmitResult>(
        `/sessions/${encodeURIComponent(sessionId)}/prompts/${encodeURIComponent(input.promptId)}`,
        toWirePromptSubmission(input),
      );
      this.tracer.traceKeyEvent?.('prompt:accepted', {
        sessionId,
        promptId: data.prompt_id,
        status: data.status ?? data.accepted_as,
        durationMs: Date.now() - startedAt,
      });
      return {
        promptId: data.prompt_id,
        userMessageId: data.user_message_id,
        ...(data.status !== undefined ? { status: data.status } : {}),
        submitted: data.submitted,
        ...(data.aborted === true ? { aborted: true as const } : {}),
        ...(data.accepted_as !== undefined ? { acceptedAs: data.accepted_as } : {}),
      };
    } catch (error) {
      this.tracer.traceKeyEvent?.('prompt:failed', {
        sessionId,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        ...errorTraceMetadata(error),
      });
      throw error;
    }
  }

  async steerPrompts(
    sessionId: string,
    promptIds: string[],
  ): Promise<{ steered: boolean; promptIds: string[] }> {
    const data = await this.http.post<WirePromptSteerResult>(
      `/sessions/${encodeURIComponent(sessionId)}/prompts:steer`,
      { prompt_ids: promptIds },
    );
    return { steered: data.steered, promptIds: data.prompt_ids };
  }

  async abortPrompt(
    sessionId: string,
    promptId: string,
  ): Promise<{ aborted: boolean }> {
    const data = await this.http.post<WireAbortResult>(
      `/sessions/${encodeURIComponent(sessionId)}/prompts/${encodeURIComponent(promptId)}:abort`,
      undefined,
      { allowCodes: [40903] },
    );
    return { aborted: data.aborted };
  }

  async abortQueuedPrompt(
    sessionId: string,
    agentId: string,
    promptId: string,
  ): Promise<{ aborted: boolean }> {
    const data = await this.http.post<WireAbortResult>(
      `/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(promptId)}:abort`,
      {},
    );
    return { aborted: data.aborted };
  }

  async moveQueuedPrompt(
    sessionId: string,
    agentId: string,
    promptId: string,
    beforePromptId?: string,
  ): Promise<void> {
    await this.http.post(
      `/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(promptId)}:move`,
      { before_prompt_id: beforePromptId },
    );
  }

  async cancelSession(
    sessionId: string,
    options?: { agentId?: string; includeBackground?: boolean },
  ): Promise<{ cancelled: boolean }> {
    const body: Record<string, unknown> = {};
    if (options?.agentId !== undefined) body['agent_id'] = options.agentId;
    if (options?.includeBackground !== undefined) body['include_background'] = options.includeBackground;
    const data = await this.http.post<WireSessionCancelResult>(
      `/sessions/${encodeURIComponent(sessionId)}:cancel`,
      body,
    );
    return { cancelled: data.cancelled };
  }

  async continueSession(sessionId: string): Promise<{ continued: true }> {
    const data = await this.http.post<{ continued: true }>(
      `/sessions/${encodeURIComponent(sessionId)}:continue`,
      {},
    );
    return { continued: data.continued };
  }

  async compactSession(sessionId: string, instruction?: string, agentId?: string): Promise<{ acceptedAs: 'compact' | 'queue'; promptId: string }> {
    const data = await this.http.post<{ accepted_as: 'compact' | 'queue'; prompt_id: string }>(
      `/sessions/${encodeURIComponent(sessionId)}:compact`,
      { ...(instruction ? { instruction } : {}), ...(agentId === undefined ? {} : { agent_id: agentId }) },
    );
    return { acceptedAs: data.accepted_as, promptId: data.prompt_id };
  }

  async getSessionContextSummary(
    sessionId: string,
    agentId?: string,
    options?: ReadRequestOptions,
  ): Promise<SessionContextSummary> {
    return this.http.get<SessionContextSummary>(
      `/sessions/${encodeURIComponent(sessionId)}/context/summary`,
      { agent_id: agentId },
      options,
    );
  }

  async getSessionContextItems(
    sessionId: string,
    query?: { agentId?: string; role?: string; roles?: readonly string[]; offset?: number; limit?: number },
    options?: ReadRequestOptions,
  ): Promise<SessionContextItemsResponse> {
    return this.http.get<SessionContextItemsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/context/items`,
      {
        agent_id: query?.agentId,
        role: query?.roles?.length ? query.roles : query?.role,
        offset: query?.offset !== undefined ? String(query.offset) : undefined,
        limit: query?.limit !== undefined ? String(query.limit) : undefined,
      },
      options,
    );
  }

  async getSessionContextItem(
    sessionId: string,
    itemId: string,
    agentId?: string,
  ): Promise<SessionContextItemDetail> {
    return this.http.get<SessionContextItemDetail>(
      `/sessions/${encodeURIComponent(sessionId)}/context/items/${encodeURIComponent(itemId)}`,
      { agent_id: agentId },
    );
  }

  async undoSession(sessionId: string, turnId: string, agentId?: string): Promise<readonly string[]> {
    const data = await this.http.post<{ removed_turn_ids: string[] }>(
      `/sessions/${encodeURIComponent(sessionId)}:undo`,
      { turn_id: turnId, agent_id: agentId },
    );
    return data.removed_turn_ids;
  }

  async generateSessionTitle(
    sessionId: string,
    input?: { force?: boolean; source?: 'user_prompts' | 'first_turn' | 'digest' },
  ): Promise<string | null> {
    try {
      const body: Record<string, unknown> = {};
      if (input?.force === true) body['force'] = true;
      if (input?.source !== undefined) body['source'] = input.source;
      const data = await this.http.post<{ title?: string } | null>(
        `/sessions/${encodeURIComponent(sessionId)}/title/generate`,
        body,
      );
      return typeof data?.title === 'string' && data.title.length > 0 ? data.title : null;
    } catch {
      return null;
    }
  }

  async forkSession(sessionId: string, input?: { title?: string; turnIndex?: number }): Promise<AppSession> {
    const body: Record<string, unknown> = {};
    if (input?.title !== undefined) body['title'] = input.title;
    if (input?.turnIndex !== undefined) body['turn_index'] = input.turnIndex;
    const data = await this.http.post<WireSession>(
      `/sessions/${encodeURIComponent(sessionId)}:fork`,
      body,
      { timeoutMs: FORK_TIMEOUT_MS },
    );
    return toAppSession(data);
  }

  async startBtw(sessionId: string): Promise<{ agentId: string }> {
    const data = await this.http.post<{ agent_id: string }>(
      `/sessions/${encodeURIComponent(sessionId)}:btw`,
      {},
    );
    return { agentId: data.agent_id };
  }

  async closeAgent(sessionId: string, agentId: string): Promise<{ closed: true }> {
    await this.http.post<{ closed: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}:close`,
      {},
      { allowCodes: [40401] },
    );
    return { closed: true };
  }

  async predictNextPrompt(
    sessionId: string,
    input: { predictionId: string; expectedTurnId?: number },
  ): Promise<string | null> {
    const data = await this.http.post<{ prediction: string | null }>(
      `/sessions/${encodeURIComponent(sessionId)}:predict-prompt`,
      {
        prediction_id: input.predictionId,
        ...(input.expectedTurnId === undefined ? {} : { expected_turn_id: input.expectedTurnId }),
      },
    );
    return data.prediction;
  }

  async cancelPromptPrediction(sessionId: string, predictionId: string, reason?: PromptPredictionCancelReason): Promise<boolean> {
    const data = await this.http.post<{ cancelled: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}:cancel-prompt-prediction`,
      { prediction_id: predictionId, reason },
    );
    return data.cancelled;
  }

  respondApproval(
    sessionId: string,
    approvalId: string,
    response: ApprovalResponse,
  ): Promise<InteractionRespondResult> {
    return this.respondInteraction(sessionId, approvalId, {
      kind: 'approval',
      ...toWireApprovalResponse(response),
    });
  }

  respondQuestion(
    sessionId: string,
    questionId: string,
    response: QuestionResponse,
  ): Promise<InteractionRespondResult> {
    return this.respondInteraction(sessionId, questionId, {
      kind: 'question',
      ...toWireQuestionResponse(response),
    });
  }

  dismissQuestion(sessionId: string, questionId: string): Promise<InteractionRespondResult> {
    return this.respondInteraction(sessionId, questionId, { kind: 'question', dismissed: true });
  }

  async listInteractions(sessionId: string): Promise<AppSessionInteractions> {
    const data = await this.http.get<{ items: WirePendingInteraction[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/interactions`,
      undefined,
      { background: true },
    );
    return toAppSessionInteractions(data.items ?? []);
  }

  private async respondInteraction(
    sessionId: string,
    interactionId: string,
    body: Record<string, unknown>,
  ): Promise<InteractionRespondResult> {
    const data = await this.http.post<WireInteractionRespondResult>(
      `/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`,
      body,
    );
    return { outcome: data.outcome, endedAt: data.ended_at };
  }

  async listSkills(sessionId: string, options?: ReadRequestOptions): Promise<AppSkill[]> {
    const data = await this.http.get<{ skills: WireSkillDescriptor[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/skills`,
      undefined,
      { ...options, background: options?.background ?? true },
    );
    return this.toAppSkills(data.skills);
  }

  async listSkillsForWorkspace(workspaceId: string, options?: ReadRequestOptions): Promise<AppSkill[]> {
    const data = await this.http.get<{ skills: WireSkillDescriptor[] }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/skills`,
      undefined,
      { ...options, background: options?.background ?? true },
    );
    return this.toAppSkills(data.skills);
  }

  async listSkillEntries(query?: AppSkillEntriesQuery, options?: ReadRequestOptions): Promise<AppSkillEntry[]> {
    const data = await this.http.get<{ skills: WireSkillEntry[] }>(
      '/skills',
      {
        source: query?.sources,
        scope: query?.scopes,
        project_id: query?.projectId,
      },
      { ...options, background: options?.background ?? true },
    );
    return (data.skills ?? []).map(toAppSkillEntry);
  }

  async setSkillEntryEnabled(path: string, enabled: boolean): Promise<AppSkillEntry> {
    const data = await this.http.post<WireSkillEntry>('/skills:set-enabled', { path, enabled });
    return toAppSkillEntry(data);
  }

  async deleteSkillEntry(path: string): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>('/skills:delete', { path });
  }

  async listSkillFiles(target: AppSkillFileTarget): Promise<AppSkillFileEntry[]> {
    const data = await this.http.get<{ files: WireSkillFileEntry[] }>('/skills:files', {
      path: target.path,
      builtin: target.builtin,
    });
    return data.files;
  }

  async readSkillFile(target: AppSkillFileTarget, file: string): Promise<AppSkillFileContent> {
    const data = await this.http.get<WireSkillFileContent>('/skills:file', {
      path: target.path,
      builtin: target.builtin,
      file,
    });
    return {
      path: data.path,
      content: data.content,
      encoding: data.encoding,
      isBinary: data.is_binary,
      size: data.size,
    };
  }

  private toAppSkills(skills: WireSkillDescriptor[] | undefined): AppSkill[] {
    const uiMode = this.opts.identity.clientUiMode;
    return (skills ?? [])
      .filter((s) => s.scopes === undefined || s.scopes.includes(uiMode))
      .map((s) => ({
        name: s.name,
        description: s.description,
        path: s.path,
        source: s.source,
        workspaceDir: s.workspace_dir,
      }));
  }

  async activateSkill(
    sessionId: string,
    skillName: string,
    args?: string,
    attachments?: AppSkillAttachment[],
    options?: AppSkillActivationOptions,
  ): Promise<{ activated: true; skillName: string }> {
    const body: Record<string, unknown> = {};
    if (options?.skillPath !== undefined) body['path'] = options.skillPath;
    if (options?.metadata !== undefined) body['metadata'] = options.metadata;
    if (options?.promptId !== undefined) body['prompt_id'] = options.promptId;
    if (options?.agentId !== undefined) body['agent_id'] = options.agentId;
    if (args !== undefined && args.length > 0) body['args'] = args;
    if (attachments !== undefined && attachments.length > 0) {
      body['attachments'] = attachments.map(toWireMessageContent);
    }
    const data = await this.http.post<{ activated: true; skill_name: string }>(
      `/sessions/${encodeURIComponent(sessionId)}/skills/${encodeURIComponent(skillName)}:activate`,
      body,
    );
    return { activated: data.activated, skillName: data.skill_name };
  }

  async listCapabilities(): Promise<AppCapabilityStatus[]> {
    const data = await this.http.get<{ capabilities: WireCapabilityStatus[] }>('/capabilities');
    return (data.capabilities ?? []).map(toAppCapabilityStatus);
  }

  async getCapability(capabilityId: string): Promise<AppCapabilityStatus> {
    const data = await this.http.get<WireCapabilityStatus>(
      `/capabilities/${encodeURIComponent(capabilityId)}`,
    );
    return toAppCapabilityStatus(data);
  }

  async installCapability(capabilityId: string, options: AppCapabilityInstallOptions = {}): Promise<AppCapabilityStatus> {
    const body: Record<string, unknown> = {};
    if (options.stopRunningProcesses !== undefined) {
      body['stop_running_processes'] = options.stopRunningProcesses;
    }
    const data = await this.http.post<WireCapabilityStatus>(
      `/capabilities/${encodeURIComponent(capabilityId)}:install`,
      body,
    );
    return toAppCapabilityStatus(data);
  }

  async requestCapabilityPermissions(capabilityId: string): Promise<AppCapabilityStatus> {
    const data = await this.http.post<WireCapabilityStatus>(
      `/capabilities/${encodeURIComponent(capabilityId)}:request-permissions`,
      {},
      { timeoutMs: CAPABILITY_PERMISSIONS_TIMEOUT_MS },
    );
    return toAppCapabilityStatus(data);
  }

  async listPlugins(): Promise<AppPluginSummary[]> {
    const state = await this.listPluginsState();
    return state.plugins;
  }

  async listPluginsState(options?: {
    installedOnly?: boolean;
    locale?: string;
  }): Promise<AppPluginListState> {
    const query: Record<string, string> = {
      ...(options?.installedOnly ? { installed_only: 'true' } : {}),
      ...(options?.locale ? { locale: options.locale } : {}),
    };
    const data = await this.http.get<WireListPluginsResponse>(
      '/plugins',
      Object.keys(query).length > 0 ? query : undefined,
    );
    return {
      plugins: (data.plugins ?? []).map(toAppPluginSummary),
      uiPluginsEnabled: data.ui_plugins_enabled === true,
      ...(data.host_version !== undefined ? { hostVersion: data.host_version } : {}),
    };
  }

  async getPluginInfo(pluginId: string, locale?: string): Promise<AppPluginCapabilities> {
    const data = await this.http.get<WirePluginInfo>(`/plugins/${encodeURIComponent(pluginId)}`, { locale });
    return toAppPluginCapabilities(data);
  }

  async previewPlugin(input: AppPluginPreviewInput): Promise<AppPluginCapabilities> {
    const body: Record<string, unknown> =
      'source' in input
        ? {
            source: input.source,
            ...(input.locale !== undefined ? { locale: input.locale } : {}),
          }
        : {
            marketplace_id: input.marketplaceId,
            ...(input.expectedVersion !== undefined ? { expected_version: input.expectedVersion } : {}),
            ...(input.expectedSha256 !== undefined ? { expected_sha256: input.expectedSha256 } : {}),
            ...(input.locale !== undefined ? { locale: input.locale } : {}),
          };
    const data = await this.http.post<WirePluginCapabilities>('/plugins/preview', body, { timeoutMs: 180_000 });
    return toAppPluginCapabilities(data);
  }

  async listPluginMarketplace(): Promise<AppPluginMarketplaceEntry[]> {
    const data = await this.http.get<WirePluginMarketplaceResponse>('/plugins/marketplace');
    return (data.entries ?? []).map(toAppPluginMarketplaceEntry);
  }

  async listCustomPluginMarketplaces(locale?: string): Promise<AppCustomPluginMarketplace[]> {
    const data = await this.http.get<WirePluginCustomMarketplacesResponse>(
      '/plugins/custom-marketplaces',
      locale === undefined ? undefined : { locale },
    );
    return (data.custom_marketplaces ?? []).map(toAppCustomPluginMarketplace);
  }

  async installPlugin(
    input: AppPluginInstallInput,
    options?: { overwrite?: boolean },
  ): Promise<AppPluginSummary> {
    const overwrite = options?.overwrite === true ? { overwrite: true } : {};
    const body: Record<string, unknown> =
      typeof input === 'string'
        ? { source: input, ...overwrite }
        : 'source' in input
          ? {
              source: input.source,
              ...overwrite,
              ...(input.grantPermissions === undefined
                ? {}
                : { grant_permissions: input.grantPermissions }),
              ...(input.trustLocalProcess === undefined
                ? {}
                : { trust_local_process: input.trustLocalProcess }),
            }
          : {
              marketplace_id: input.marketplaceId,
              ...(input.expectedVersion === undefined ? {} : { expected_version: input.expectedVersion }),
              ...(input.expectedSha256 === undefined ? {} : { expected_sha256: input.expectedSha256 }),
              ...overwrite,
              ...(input.grantPermissions === undefined
                ? {}
                : { grant_permissions: input.grantPermissions }),
              ...(input.trustLocalProcess === undefined
                ? {}
                : { trust_local_process: input.trustLocalProcess }),
            };
    const data = await this.http.post<WirePluginSummary>(
      '/plugins',
      body,
      { timeoutMs: 180_000 },
    );
    return toAppPluginSummary(data);
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>(
      `/plugins/${encodeURIComponent(pluginId)}:${enabled ? 'enable' : 'disable'}`,
      {},
    );
  }

  async removePlugin(pluginId: string, options?: { deleteData?: boolean }): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>(
      `/plugins/${encodeURIComponent(pluginId)}:remove`,
      options?.deleteData !== undefined ? { delete_data: options.deleteData } : {},
    );
  }

  async reloadPlugin(pluginId: string): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>(`/plugins/${encodeURIComponent(pluginId)}:reload`, {});
  }

  async getPluginGovernance(pluginId: string): Promise<AppPluginUiGovernance> {
    const data = await this.http.get<WirePluginUiGovernance>(
      `/plugins/${encodeURIComponent(pluginId)}/governance`,
    );
    return toAppPluginUiGovernance(data);
  }

  async updatePluginGovernance(
    pluginId: string,
    patch: AppPluginGovernancePatch,
  ): Promise<AppPluginUiGovernance> {
    const body: Record<string, unknown> = {};
    if (patch.approvePermissions !== undefined) {
      body['approve_permissions'] = patch.approvePermissions;
    }
    if (patch.grantedPermissions !== undefined) {
      body['granted_permissions'] = toWirePluginUiPermissions(patch.grantedPermissions);
    }
    if (patch.localProcessTrusted !== undefined) {
      body['local_process_trusted'] = patch.localProcessTrusted;
    }
    if (patch.disabledCapabilities !== undefined) {
      body['disabled_capabilities'] = [...patch.disabledCapabilities];
    }
    if (patch.scopeMode !== undefined) {
      body['scope_mode'] = patch.scopeMode;
    }
    if (patch.enabledWorkspaceIds !== undefined) {
      body['enabled_workspace_ids'] = [...patch.enabledWorkspaceIds];
    }
    const data = await this.http.put<WirePluginUiGovernance>(
      `/plugins/${encodeURIComponent(pluginId)}/governance`,
      body,
    );
    return toAppPluginUiGovernance(data);
  }

  async updatePluginSettings(
    pluginId: string,
    values: Record<string, unknown>,
  ): Promise<AppPluginUiGovernance> {
    const data = await this.http.put<WirePluginUiGovernance>(
      `/plugins/${encodeURIComponent(pluginId)}/settings`,
      { values },
    );
    return toAppPluginUiGovernance(data);
  }

  async resolvePluginSettings(
    pluginId: string,
  ): Promise<{ pluginId: string; settings: Record<string, unknown> }> {
    const data = await this.http.post<WireResolvedPluginSettings>(
      `/plugins/${encodeURIComponent(pluginId)}/settings:resolve`,
      undefined,
      { sensitive: true },
    );
    return {
      pluginId: data.plugin_id,
      settings: { ...data.settings },
    };
  }

  async listPluginKvKeys(
    pluginId: string,
    options?: { workspaceId?: string },
  ): Promise<{ namespace: string; keys: string[] }> {
    const data = await this.http.get<WirePluginKvList>(
      `/plugins/${encodeURIComponent(pluginId)}/kv`,
      options?.workspaceId !== undefined ? { workspace_id: options.workspaceId } : undefined,
    );
    return { namespace: data.namespace, keys: [...data.keys] };
  }

  async getPluginKvValue(
    pluginId: string,
    key: string,
    options?: { workspaceId?: string },
  ): Promise<{ key: string; value: unknown }> {
    const data = await this.http.get<WirePluginKvGet>(
      `/plugins/${encodeURIComponent(pluginId)}/kv/${encodeURIComponent(key)}`,
      options?.workspaceId !== undefined ? { workspace_id: options.workspaceId } : undefined,
    );
    return { key: data.key, value: data.value };
  }

  async setPluginKvValue(
    pluginId: string,
    key: string,
    value: unknown,
    options?: { workspaceId?: string },
  ): Promise<{ ok: true }> {
    const query =
      options?.workspaceId !== undefined
        ? `?workspace_id=${encodeURIComponent(options.workspaceId)}`
        : '';
    return this.http.put<{ ok: true }>(
      `/plugins/${encodeURIComponent(pluginId)}/kv/${encodeURIComponent(key)}${query}`,
      { value },
    );
  }

  async deletePluginKvValue(
    pluginId: string,
    key: string,
    options?: { workspaceId?: string },
  ): Promise<{ ok: true }> {
    const query =
      options?.workspaceId !== undefined
        ? `?workspace_id=${encodeURIComponent(options.workspaceId)}`
        : '';
    return this.http.delete<{ ok: true }>(
      `/plugins/${encodeURIComponent(pluginId)}/kv/${encodeURIComponent(key)}${query}`,
    );
  }

  async pluginFsRead(
    pluginId: string,
    input: { path: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
  ): Promise<{ content: string; encoding: 'utf8' | 'base64' }> {
    const data = await this.http.post<WirePluginFsReadResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/fs:read`,
      {
        path: input.path,
        ...(input.encoding !== undefined ? { encoding: input.encoding } : {}),
        ...(input.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
      },
    );
    return { content: data.content, encoding: data.encoding };
  }

  async pluginFsWrite(
    pluginId: string,
    input: { path: string; content: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
  ): Promise<{ ok: true; dataDirBytes: number }> {
    const data = await this.http.post<WirePluginFsMutationResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/fs:write`,
      {
        path: input.path,
        content: input.content,
        ...(input.encoding !== undefined ? { encoding: input.encoding } : {}),
        ...(input.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
      },
    );
    return { ok: true, dataDirBytes: data.data_dir_bytes };
  }

  async pluginFsList(
    pluginId: string,
    input?: { path?: string; workspaceId?: string },
  ): Promise<{ entries: AppPluginFsEntry[] }> {
    const data = await this.http.post<WirePluginFsListResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/fs:list`,
      {
        ...(input?.path !== undefined ? { path: input.path } : {}),
        ...(input?.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
      },
    );
    return {
      entries: data.entries.map((entry) => ({
        name: entry.name,
        path: entry.path,
        isDirectory: entry.is_directory,
        size: entry.size,
        updatedAt: entry.updated_at,
      })),
    };
  }

  async pluginFsDelete(
    pluginId: string,
    input: { path: string; recursive?: boolean; workspaceId?: string },
  ): Promise<{ ok: true; dataDirBytes: number }> {
    const data = await this.http.post<WirePluginFsMutationResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/fs:delete`,
      {
        path: input.path,
        ...(input.recursive !== undefined ? { recursive: input.recursive } : {}),
        ...(input.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
      },
    );
    return { ok: true, dataDirBytes: data.data_dir_bytes };
  }

  async pluginWorktreeCheckMerged(
    pluginId: string,
    input: { path: string; baseRef?: string },
  ): Promise<{ merged: boolean; dirty: boolean }> {
    const data = await this.http.post<WirePluginWorktreeCheckMergedResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/worktrees:check-merged`,
      {
        path: input.path,
        ...(input.baseRef !== undefined ? { base_ref: input.baseRef } : {}),
      },
      sigOpt(input),
    );
    return { merged: data.merged, dirty: data.dirty };
  }

  async pluginWorkspaceGitStatus(
    pluginId: string,
    input?: AppPluginWorkspaceGitStatusInput,
  ): Promise<AppPluginWorkspaceGitStatus> {
    const data = await this.http.post<WirePluginWorkspaceGitStatusResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/workspace:git-status`,
      {
        ...(input?.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
        ...(input?.sessionId !== undefined ? { session_id: input.sessionId } : {}),
        ...(input?.cwd !== undefined ? { cwd: input.cwd } : {}),
      },
      sigOpt(input),
    );
    return {
      cwd: data.cwd,
      branch: data.branch,
      headSha: data.head_sha,
      ahead: data.ahead,
      behind: data.behind,
      detached: data.detached,
      clean: data.clean,
      ...(data.upstream !== undefined ? { upstream: data.upstream } : {}),
      entries: data.entries.map((entry) => ({
        path: entry.path,
        status: entry.status,
        staged: entry.staged,
        ...(entry.index_status !== undefined ? { indexStatus: entry.index_status } : {}),
        ...(entry.worktree_status !== undefined ? { worktreeStatus: entry.worktree_status } : {}),
        ...(entry.renamed_from !== undefined ? { renamedFrom: entry.renamed_from } : {}),
      })),
    };
  }

  async pluginWorkspaceListFiles(
    pluginId: string,
    input?: AppPluginWorkspaceListFilesInput,
  ): Promise<AppPluginWorkspaceListFilesResult> {
    const data = await this.http.post<WirePluginWorkspaceListFilesResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/workspace:list-files`,
      {
        ...(input?.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
        ...(input?.sessionId !== undefined ? { session_id: input.sessionId } : {}),
        ...(input?.subPath !== undefined ? { sub_path: input.subPath } : {}),
        ...(input?.glob !== undefined ? { glob: input.glob } : {}),
        ...(input?.maxEntries !== undefined ? { max_entries: input.maxEntries } : {}),
        ...(input?.includeHidden !== undefined ? { include_hidden: input.includeHidden } : {}),
      },
      sigOpt(input),
    );
    return {
      files: [...data.files],
      truncated: data.truncated,
    };
  }

  async pluginWorkspaceReadText(
    pluginId: string,
    input: AppPluginWorkspaceReadTextInput,
  ): Promise<AppPluginWorkspaceReadTextResult> {
    const data = await this.http.post<WirePluginWorkspaceReadTextResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/workspace:read-text`,
      {
        ...(input.workspaceId !== undefined ? { workspace_id: input.workspaceId } : {}),
        ...(input.sessionId !== undefined ? { session_id: input.sessionId } : {}),
        path: input.path,
        ...(input.maxBytes !== undefined ? { max_bytes: input.maxBytes } : {}),
      },
      sigOpt(input),
    );
    return {
      path: data.path,
      content: data.content,
      sizeBytes: data.size_bytes,
    };
  }

  async reportPluginDiagnostic(
    pluginId: string,
    input: AppPluginDiagnosticReportInput,
  ): Promise<{ ok: true }> {
    const data = await this.http.post<WirePluginDiagnosticReportResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/diagnostics`,
      {
        kind: input.kind,
        message: input.message,
        ...(input.timestamp !== undefined ? { timestamp: input.timestamp } : {}),
      },
    );
    return { ok: data.ok };
  }

  async callPluginMcpTool(
    pluginId: string,
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<AppPluginMcpToolCallResult> {
    const data = await this.http.post<WirePluginMcpToolCallResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/mcp/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}:call`,
      { arguments: args ?? {} },
    );
    return {
      content: data.content,
      isError: data.is_error,
      ...(data.structured_content !== undefined
        ? { structuredContent: data.structured_content }
        : {}),
    };
  }

  async callPluginBackend(
    pluginId: string,
    method: string,
    args?: unknown,
    options?: {
      hasArgs?: boolean;
      sessionId?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ result: unknown }> {
    const sessionId = options?.sessionId?.trim();
    const timeoutMs = options?.timeoutMs ?? 120_000;
    const hasArgs = options?.hasArgs ?? args !== undefined;
    const data = await this.http.post<WirePluginBackendCallResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/backend:call`,
      {
        method,
        ...(hasArgs ? { args } : {}),
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(options?.timeoutMs !== undefined ? { timeout_ms: options.timeoutMs } : {}),
      },
      {
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
        timeoutMs: Math.max(35_000, timeoutMs + 5_000),
      },
    );
    return { result: data.result };
  }

  async registerPluginProvider(
    pluginId: string,
    input: AppRegisterPluginProviderInput,
  ): Promise<AppRegisterPluginProviderResult> {
    const data = await this.http.post<WireRegisterPluginProviderResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/providers`,
      {
        id: input.id,
        name: input.name,
        transport:
          input.transport.kind === 'http'
            ? {
                kind: 'http' as const,
                protocol: input.transport.protocol,
                base_url: input.transport.baseUrl,
                ...(input.transport.apiKey !== undefined ? { api_key: input.transport.apiKey } : {}),
                ...(input.transport.headers !== undefined ? { headers: input.transport.headers } : {}),
              }
            : input.transport.kind === 'backend'
              ? {
                  kind: 'backend' as const,
                  method: input.transport.method,
                  ...(input.transport.params !== undefined ? { params: input.transport.params } : {}),
                }
              : {
                  kind: 'acp' as const,
                  command: input.transport.command,
                  ...(input.transport.args !== undefined ? { args: input.transport.args } : {}),
                  ...(input.transport.cwd !== undefined ? { cwd: input.transport.cwd } : {}),
                  ...(input.transport.env !== undefined ? { env: input.transport.env } : {}),
                  ...(input.transport.scrubEnv !== undefined
                    ? { scrub_env: input.transport.scrubEnv }
                    : {}),
                },
        models: input.models.map((m) => ({
          id: m.id,
          ...(m.name !== undefined ? { name: m.name } : {}),
          ...(m.wireModel !== undefined ? { wire_model: m.wireModel } : {}),
          ...(m.maxContextSize !== undefined ? { max_context_size: m.maxContextSize } : {}),
          ...(m.capabilities !== undefined ? { capabilities: m.capabilities } : {}),
          ...(m.supportEfforts !== undefined ? { support_efforts: m.supportEfforts } : {}),
          ...(m.defaultEffort !== undefined ? { default_effort: m.defaultEffort } : {}),
          ...(m.effortWireModels !== undefined
            ? { effort_wire_models: m.effortWireModels }
            : {}),
        })),
      },
    );
    return {
      providerId: data.provider_id,
      modelIds: data.model_ids,
    };
  }

  async unregisterPluginProvider(
    pluginId: string,
    providerId: string,
  ): Promise<{ ok: true; removed: boolean }> {
    const data = await this.http.delete<WireUnregisterPluginProviderResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/providers/${encodeURIComponent(providerId)}`,
    );
    return { ok: true, removed: data.removed };
  }

  async pluginNetFetch(
    pluginId: string,
    input: AppPluginNetFetchInput,
  ): Promise<AppPluginNetFetchResult> {
    const timeoutMs = input.timeoutMs ?? 30_000;
    const data = await this.http.post<WirePluginNetFetchResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/net:fetch`,
      {
        url: input.url,
        ...(input.method !== undefined ? { method: input.method } : {}),
        ...(input.headers !== undefined ? { headers: input.headers } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.bodyBase64 !== undefined ? { body_base64: input.bodyBase64 } : {}),
        ...(input.timeoutMs !== undefined ? { timeout_ms: input.timeoutMs } : {}),
        ...(input.redirect !== undefined ? { redirect: input.redirect } : {}),
      },
      {
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
        timeoutMs: Math.max(35_000, timeoutMs + 5_000),
      },
    );
    return {
      status: data.status,
      statusText: data.status_text,
      headers: { ...data.headers },
      bodyText: data.body_text,
      ...(data.body_base64 !== undefined ? { bodyBase64: data.body_base64 } : {}),
      ...(data.redirected !== undefined ? { redirected: data.redirected } : {}),
    };
  }

  async exportPluginPackage(pluginId: string): Promise<AppExportedPluginPackage> {
    const data = await this.http.get<WirePluginPackageExportResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/package`,
      undefined,
      { timeoutMs: 60_000 },
    );
    return {
      pluginId: data.plugin_id,
      version: data.version,
      fileName: data.file_name,
      zipBase64: data.zip_base64,
      sizeBytes: data.size_bytes,
    };
  }

  getPluginAssetUrl(assetToken: string, assetPath: string): string {
    const cleanPath = assetPath.replace(/^\/+/, '');
    return buildRestUrl(
      this.opts.origin,
      `/plugin-assets/${encodeURIComponent(assetToken)}/${cleanPath}`,
    );
  }

  async reloadPlugins(): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>('/plugins:reload', {});
  }

  async getMcpAuthStatuses(options?: { cwd?: string }): Promise<AppMcpAuthStatus[]> {
    const data = await this.http.get<WireMcpAuthStatus[]>('/mcp/auth-statuses', {
      verify: 'false',
      cwd: options?.cwd,
    });
    return data.map(toAppMcpAuthStatus);
  }

  async inspectMcpAuthStatuses(
    locators: AppMcpServerLocator[],
    options?: { cwd?: string },
  ): Promise<AppMcpAuthStatus[]> {
    const data = await this.http.post<WireMcpServerAuthInspection[]>('/mcp/servers:inspect', {
      targets: locators.map(toWireMcpServerLocator),
      cwd: options?.cwd,
    });
    return data.map((item) => ({ name: item.runtime_name, authStatus: item.auth_status }));
  }

  async beginMcpAuth(
    locator: AppMcpServerLocator,
    options?: { cwd?: string },
  ): Promise<AppMcpAuthBeginResult> {
    const query = options?.cwd === undefined ? '' : `?cwd=${encodeURIComponent(options.cwd)}`;
    const data = await this.http.post<WireMcpAuthBeginResult>(
      `/mcp/auth:begin${query}`,
      toWireMcpServerLocator(locator),
    );
    return toAppMcpAuthBeginResult(data);
  }

  async completeMcpAuth(input: {
    flowId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<null> {
    return this.http.post<null>(
      '/mcp/auth:complete',
      { flow_id: input.flowId, timeout_ms: input.timeoutMs },
      { signal: input.signal, timeoutMs: input.timeoutMs },
    );
  }

  async cancelMcpAuth(flowId: string): Promise<null> {
    return this.http.post<null>('/mcp/auth:cancel', { flow_id: flowId });
  }

  async resetMcpAuth(locator: AppMcpServerLocator, options?: { cwd?: string }): Promise<null> {
    const query = options?.cwd === undefined ? '' : `?cwd=${encodeURIComponent(options.cwd)}`;
    return this.http.post<null>(`/mcp/auth:reset${query}`, toWireMcpServerLocator(locator));
  }

  async listMcpEntries(query?: AppMcpEntriesQuery, options?: ReadRequestOptions): Promise<AppMcpEntry[]> {
    const data = await this.http.get<{ servers: WireMcpEntry[] }>(
      '/mcp/entries',
      {
        source: query?.sources,
        scope: query?.scopes,
        project_id: query?.projectId,
      },
      { ...options, background: options?.background ?? true },
    );
    return (data.servers ?? []).map(toAppMcpEntry);
  }

  async readMcpEntry(target: AppMcpEditTarget, name: string): Promise<AppMcpEntryContent> {
    const data = await this.http.post<WireMcpEntryContent>('/mcp/entries:read', {
      target: toWireMcpEditTarget(target),
      name,
    }, { sensitive: true });
    return toAppMcpEntryContent(data);
  }

  async parseMcpEntries(text: string, options?: ReadRequestOptions): Promise<AppMcpParseResult> {
    const data = await this.http.post<WireMcpParseResult>('/mcp/entries:parse', { text }, { ...options, sensitive: true });
    return toAppMcpParseResult(data);
  }

  async testMcpEntry(
    name: string,
    entry: AppMcpEntryConfig,
    target: AppMcpEditTarget = { scope: 'global' },
    options?: ReadRequestOptions,
  ): Promise<AppMcpTestResult> {
    const data = await this.http.post<WireMcpTestResult>('/mcp/entries:test', {
      name,
      entry,
      ...(target.scope === 'project' ? { project_id: target.projectId } : {}),
    }, { ...options, sensitive: true, timeoutMs: mcpTestTimeoutMs(entry) });
    return {
      status: data.status,
      message: data.message,
      ...(data.tool_count === undefined ? {} : { toolCount: data.tool_count }),
    };
  }

  async saveMcpEntries(
    target: AppMcpEditTarget,
    mode: 'create' | 'update',
    servers: readonly { name: string; entry: AppMcpEntryConfig }[],
    options?: { overwrite?: boolean },
  ): Promise<AppMcpEntry[]> {
    const data = await this.http.post<{ servers: WireMcpEntry[] }>('/mcp/entries:save', {
      target: toWireMcpEditTarget(target),
      mode,
      servers,
      ...(options?.overwrite === true ? { overwrite: true } : {}),
    }, { sensitive: true });
    return (data.servers ?? []).map(toAppMcpEntry);
  }

  async setMcpEntryEnabled(target: AppMcpEditTarget, name: string, enabled: boolean): Promise<AppMcpEntry> {
    const data = await this.http.post<WireMcpEntry>('/mcp/entries:set-enabled', {
      target: toWireMcpEditTarget(target),
      name,
      enabled,
    });
    return toAppMcpEntry(data);
  }

  async deleteMcpEntry(target: AppMcpEditTarget, name: string): Promise<{ ok: true }> {
    return this.http.post<{ ok: true }>('/mcp/entries:delete', {
      target: toWireMcpEditTarget(target),
      name,
    });
  }

  async listDirectory(
    sessionId: string,
    input: { path?: string; depth?: number; includeGitStatus?: boolean; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean },
  ): Promise<{
    items: FsEntry[];
    childrenByPath?: Record<string, FsEntry[]>;
    truncated: boolean;
  }> {
    const body: Record<string, unknown> = {};
    if (input.path !== undefined) body['path'] = input.path;
    if (input.depth !== undefined) body['depth'] = input.depth;
    if (input.includeGitStatus !== undefined) body['include_git_status'] = input.includeGitStatus;
    if (input.showHidden !== undefined) body['show_hidden'] = input.showHidden;
    if (input.allowIgnoredGlobs !== undefined) body['allow_ignored_globs'] = input.allowIgnoredGlobs;
    if (input.allowExternalSymlinks !== undefined) {
      body['allow_external_symlinks'] = input.allowExternalSymlinks;
    }
    const data = await this.http.post<WireListDirectoryResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:list`,
      body,
    );
    const childrenByPath = data.children_by_path
      ? Object.fromEntries(
          Object.entries(data.children_by_path).map(([k, v]) => [k, v.map(toAppFsEntry)]),
        )
      : undefined;
    return {
      items: data.items.map(toAppFsEntry),
      childrenByPath,
      truncated: data.truncated,
    };
  }

  async listWorkspaceDirectory(
    workspace: string,
    input: { path?: string; depth?: number; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean },
  ): Promise<{
    items: FsEntry[];
    childrenByPath?: Record<string, FsEntry[]>;
    truncated: boolean;
  }> {
    const body: Record<string, unknown> = { workspace };
    if (input.path !== undefined) body['path'] = input.path;
    if (input.depth !== undefined) body['depth'] = input.depth;
    if (input.showHidden !== undefined) body['show_hidden'] = input.showHidden;
    if (input.allowIgnoredGlobs !== undefined) body['allow_ignored_globs'] = input.allowIgnoredGlobs;
    if (input.allowExternalSymlinks !== undefined) {
      body['allow_external_symlinks'] = input.allowExternalSymlinks;
    }
    const data = await this.http.post<WireListDirectoryResult>('/workspace/fs:list', body);
    const childrenByPath = data.children_by_path
      ? Object.fromEntries(
          Object.entries(data.children_by_path).map(([k, v]) => [k, v.map(toAppFsEntry)]),
        )
      : undefined;
    return {
      items: data.items.map(toAppFsEntry),
      childrenByPath,
      truncated: data.truncated,
    };
  }

  async readFile(
    sessionId: string,
    input: { path: string; offset?: number; length?: number; allowExternalSymlinks?: boolean },
  ): Promise<{
    path: string;
    content: string;
    encoding: 'utf-8' | 'base64';
    size: number;
    truncated: boolean;
    etag: string;
    mime: string;
    languageId?: string;
    lineCount?: number;
    isBinary: boolean;
  }> {
    const body: Record<string, unknown> = { path: input.path };
    if (input.offset !== undefined) body['offset'] = input.offset;
    if (input.length !== undefined) body['length'] = input.length;
    if (input.allowExternalSymlinks !== undefined) {
      body['allow_external_symlinks'] = input.allowExternalSymlinks;
    }
    const data = await this.http.post<WireReadFileResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:read`,
      body,
    );
    return {
      path: data.path,
      content: data.content,
      encoding: data.encoding,
      size: data.size,
      truncated: data.truncated,
      etag: data.etag,
      mime: data.mime,
      languageId: data.language_id,
      lineCount: data.line_count,
      isBinary: data.is_binary,
    };
  }

  async searchFiles(
    workspace: string,
    input: { query: string; limit?: number },
    opts?: { signal?: AbortSignal },
  ): Promise<{
    items: Array<{
      path: string;
      name: string;
      kind: 'file' | 'directory' | 'symlink';
      score: number;
      matchPositions: number[];
    }>;
    truncated: boolean;
  }> {
    const body: Record<string, unknown> = { workspace, query: input.query };
    if (input.limit !== undefined) body['limit'] = input.limit;
    const data = await this.http.post<WireSearchFilesResult>(
      `/workspace/fs:search`,
      body,
      { signal: opts?.signal },
    );
    return {
      items: data.items.map((item) => ({
        path: item.path,
        name: item.name,
        kind: item.kind,
        score: item.score,
        matchPositions: item.match_positions,
      })),
      truncated: data.truncated,
    };
  }

  async suggestFiles(
    workspace: string,
    input: { query: string; limit?: number; showHidden?: boolean },
    opts?: SuggestFilesOptions,
  ): Promise<SuggestFilesResult> {
    const body: Record<string, unknown> = { workspace, query: input.query };
    if (input.limit !== undefined) body['limit'] = input.limit;
    if (input.showHidden !== undefined) body['show_hidden'] = input.showHidden;
    return this.requestSuggest(`/workspace/fs:suggest`, body, opts);
  }

  async suggestFilesAtRoots(
    roots: readonly string[],
    input: { query: string; limit?: number; showHidden?: boolean },
    opts?: SuggestFilesOptions,
  ): Promise<SuggestFilesResult> {
    const body: Record<string, unknown> = { roots: [...roots], query: input.query };
    if (input.limit !== undefined) body['limit'] = input.limit;
    if (input.showHidden !== undefined) body['show_hidden'] = input.showHidden;
    return this.requestSuggest(`/fs:suggest`, body, opts);
  }

  private async requestSuggest(
    path: string,
    body: Record<string, unknown>,
    opts?: SuggestFilesOptions,
  ): Promise<SuggestFilesResult> {
    if (opts?.onPreview === undefined) {
      const data = await this.http.post<WireSearchFilesResult>(path, body, { signal: opts?.signal });
      return mapSuggestResult(data);
    }
    const { onPreview } = opts;
    let finalResult: SuggestFilesResult | undefined;
    await this.http.postStream(
      path,
      { ...body, stream: true },
      {
        signal: opts.signal,
        onEvent: (data) => {
          const frame = data as WireSuggestStreamFrame;
          if ('error' in frame && frame.phase === 'error') {
            throw new DaemonApiError({
              code: frame.error.code,
              msg: frame.error.message,
              requestId: '',
              timestamp: Date.now(),
            });
          }
          if (!('phase' in frame)) {
            finalResult = mapSuggestResult(frame);
            return;
          }
          if (frame.phase === 'preview') {
            if (frame.items.length > 0) onPreview(mapSuggestResult(frame));
            return;
          }
          finalResult = mapSuggestResult(frame);
        },
      },
    );
    return finalResult ?? { items: [], truncated: false };
  }

  async getGitStatus(
    sessionId: string,
    input?: GitStatusQuery,
    options?: ReadRequestOptions,
  ): Promise<GitStatusEntry> {
    const body: Record<string, unknown> = {};
    if (input?.root !== undefined) body['root'] = input.root;
    if (input?.agentId !== undefined) body['agent_id'] = input.agentId;
    if (input?.paths !== undefined) body['paths'] = input.paths;
    if (input?.includePullRequest !== undefined) body['include_pull_request'] = input.includePullRequest;
    if (input?.includeUntracked !== undefined) body['include_untracked'] = input.includeUntracked;
    if (input?.includeFileDetails !== undefined) body['include_file_details'] = input.includeFileDetails;
    if (input?.includeRepoOperation !== undefined) body['include_repo_operation'] = input.includeRepoOperation;
    if (input?.commitLimit !== undefined) body['commit_limit'] = input.commitLimit;
    if (input?.includeRefs !== undefined) body['include_refs'] = input.includeRefs;
    if (input?.revision !== undefined) {
      const revision: Record<string, unknown> = { scope: input.revision.scope };
      if (input.revision.ref !== undefined) revision['ref'] = input.revision.ref;
      if (input.revision.base !== undefined) revision['base'] = input.revision.base;
      body['revision'] = revision;
    }
    const data = await this.http.post<WireGitStatusResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:git_status`,
      body,
      { ...options, background: options?.background ?? true },
    );
    return toGitStatusEntry(data);
  }

  async getPullRequest(
    sessionId: string,
    input?: { root?: string },
    options?: ReadRequestOptions,
  ): Promise<PullRequestResult> {
    const body: Record<string, unknown> = {};
    if (input?.root !== undefined) body['root'] = input.root;
    const { data, details } = await this.http.postWithDetails<WirePullRequest | null>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:pull_request`,
      body,
      { ...options, background: options?.background ?? true },
    );
    return toPullRequestResult(data, details);
  }

  async getGitStatusBatch(
    sessionId: string,
    input: { roots: string[]; agentId?: string; includePullRequest?: boolean; includeUntracked?: boolean },
    options?: ReadRequestOptions,
  ): Promise<GitStatusBatchResult> {
    const body: Record<string, unknown> = { roots: input.roots };
    if (input.agentId !== undefined) body['agent_id'] = input.agentId;
    if (input.includePullRequest !== undefined) body['include_pull_request'] = input.includePullRequest;
    if (input.includeUntracked !== undefined) body['include_untracked'] = input.includeUntracked;
    const data = await this.http.post<WireGitStatusBatchResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:git_status:batch`,
      body,
      { ...options, background: options?.background ?? true },
    );
    return toGitStatusBatchResult(data);
  }

  async getPullRequestBatch(
    sessionId: string,
    input: { roots: string[] },
    options?: ReadRequestOptions,
  ): Promise<PullRequestBatchResult> {
    const data = await this.http.post<WirePullRequestBatchResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:pull_request:batch`,
      { roots: input.roots },
      { ...options, background: options?.background ?? true },
    );
    return toPullRequestBatchResult(data);
  }

  async getFileDiff(
    sessionId: string,
    path: string,
    input?: { root?: string; agentId?: string; scope?: GitChangeScope; ref?: string; base?: string; contextLines?: number; originalPath?: string },
    options?: ReadRequestOptions,
  ): Promise<{ path: string; diff: string; truncated: boolean; binary?: boolean }> {
    const body: Record<string, unknown> = { path };
    if (input?.root !== undefined) body['root'] = input.root;
    if (input?.agentId !== undefined) body['agent_id'] = input.agentId;
    if (input?.agentId !== undefined) body['agent_id'] = input.agentId;
    if (input?.scope !== undefined) body['scope'] = input.scope;
    if (input?.ref !== undefined) body['ref'] = input.ref;
    if (input?.base !== undefined) body['base'] = input.base;
    if (input?.contextLines !== undefined) body['context_lines'] = input.contextLines;
    if (input?.originalPath !== undefined) body['original_path'] = input.originalPath;
    const data = await this.http.post<WireDiffResult>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:diff`,
      body,
      { ...options, background: options?.background ?? true },
    );
    return {
      path: data.path,
      diff: data.diff,
      truncated: data.truncated ?? false,
      ...(data.binary !== undefined ? { binary: data.binary } : {}),
    };
  }

  getFileDownloadUrl(
    sessionId: string,
    path: string,
    opts?: { allowExternalSymlinks?: boolean },
  ): string {
    const encodedPath = path.split('/').map((part) => encodeURIComponent(part)).join('/');
    const query = opts?.allowExternalSymlinks === true ? '?allow_external_symlinks=true' : '';
    return buildRestUrl(
      this.opts.origin,
      `/sessions/${encodeURIComponent(sessionId)}/fs/${encodedPath}:download${query}`,
    );
  }

  async downloadSessionFile(
    sessionId: string,
    path: string,
    opts?: { prefixBytes?: number; maxBytes?: number; allowExternalSymlinks?: boolean },
  ): Promise<Blob> {
    const encodedPath = path.split('/').map((part) => encodeURIComponent(part)).join('/');
    const query = opts?.allowExternalSymlinks === true ? '?allow_external_symlinks=true' : '';
    return this.http.getBlob(
      `/sessions/${encodeURIComponent(sessionId)}/fs/${encodedPath}:download${query}`,
      undefined,
      opts?.prefixBytes !== undefined
        ? { prefixBytes: opts.prefixBytes }
        : opts?.maxBytes !== undefined
          ? { maxBytes: opts.maxBytes }
          : undefined,
    );
  }

  async openFile(
    sessionId: string,
    input: { path: string; line?: number },
  ): Promise<{ opened: true }> {
    const body: Record<string, unknown> = { path: input.path };
    if (input.line !== undefined) body['line'] = input.line;
    return this.http.post<{ opened: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:open`,
      body,
    );
  }

  async revealFile(
    sessionId: string,
    input: { path: string },
  ): Promise<{ revealed: true }> {
    return this.http.post<{ revealed: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:reveal`,
      { path: input.path },
    );
  }

  async openInApp(
    sessionId: string,
    appId: string,
    path: string,
    line?: number,
  ): Promise<void> {
    const body: Record<string, unknown> = { app_id: appId, path };
    if (line !== undefined) body['line'] = line;
    await this.http.post<{ opened: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/fs:open-in`,
      body,
    );
  }

  private hostsQuery(): 'include' | undefined {
    return this.opts.includeHosts === true ? 'include' : undefined;
  }

  async listWorkspaces(): Promise<AppWorkspace[]> {
    try {
      const data = await this.http.get<WirePage<WireWorkspace>>('/workspaces', { hosts: this.hostsQuery() });
      return (data.items ?? []).map(toAppWorkspace);
    } catch {
      return [];
    }
  }

  async addWorkspace(input: {
    root: string;
    name?: string;
    additionalDirs?: string[];
    idempotencyKey: string;
  }): Promise<AppWorkspace> {
    const body: Record<string, unknown> = { root: input.root, idempotency_key: input.idempotencyKey };
    if (input.name !== undefined) body['name'] = input.name;
    if (input.additionalDirs !== undefined) body['additional_dirs'] = input.additionalDirs;
    const data = await this.http.post<WireWorkspace>('/workspaces', body);
    return toAppWorkspace(data);
  }

  async deleteWorkspace(id: string): Promise<void> {
    await this.http.delete(`/workspaces/${encodeURIComponent(id)}`);
  }

  async updateWorkspace(
    id: string,
    input: { name?: string; additionalDirs?: string[] },
  ): Promise<AppWorkspace> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body['name'] = input.name;
    if (input.additionalDirs !== undefined) body['additional_dirs'] = input.additionalDirs;
    const data = await this.http.patch<WireWorkspace>(
      `/workspaces/${encodeURIComponent(id)}`,
      body,
    );
    return toAppWorkspace(data);
  }

  async setWorkspacePrimary(id: string, path: string): Promise<AppWorkspace> {
    const data = await this.http.post<WireWorkspace>(
      `/workspaces/${encodeURIComponent(id)}/primary`,
      { path },
    );
    return toAppWorkspace(data);
  }

  async getWorkspaceProjectConfigDirs(root: string): Promise<string[]> {
    const data = await this.http.get<{ additional_dirs: string[] }>(
      '/workspaces/project-config-dirs',
      { root },
    );
    return data.additional_dirs;
  }

  async getWorkspaceTrust(workspaceId: string, options?: ReadRequestOptions): Promise<{ trusted: boolean }> {
    return this.http.get<{ trusted: boolean }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/trust`,
      undefined,
      { ...options, background: options?.background ?? true },
    );
  }

  async trustWorkspace(workspaceId: string): Promise<{ trusted: boolean }> {
    return this.http.post<{ trusted: boolean }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/trust`,
      {},
    );
  }

  async getWorkspaceGitBranches(workspaceId: string, options?: ReadRequestOptions): Promise<WorkspaceGitBranches> {
    const data = await this.http.get<WireWorkspaceGitBranches>(
      `/workspaces/${encodeURIComponent(workspaceId)}/git/branches`,
      undefined,
      options,
    );
    return toWorkspaceGitBranches(data);
  }

  async listWorktrees(input?: { refreshSizes?: boolean }, options?: ReadRequestOptions): Promise<WorktreeList> {
    const refresh = input?.refreshSizes === true;
    const data = await this.http.get<WireListWorktreesResponse>(
      '/worktrees',
      refresh ? { refresh: 'sizes', size_status: '1' } : { size_status: '1' },
      refresh ? { ...options, timeoutMs: WORKTREE_SLOW_REQUEST_TIMEOUT_MS } : options,
    );
    return toWorktreeList(data);
  }

  async inspectWorktrees(paths: string[]): Promise<WorktreeInspection> {
    const data = await this.http.post<WireInspectWorktreesResponse>('/worktrees:inspect', { paths }, sigOpt(paths));
    return toWorktreeInspection(data);
  }

  async removeWorktree(input: RemoveWorktreeInput): Promise<RemoveWorktreeResult> {
    const body: Record<string, unknown> = { path: input.path };
    if (input.deleteBranch !== undefined) body['delete_branch'] = input.deleteBranch;
    if (input.batchCount !== undefined) body['batch_count'] = input.batchCount;
    const data = await this.http.post<WireRemoveWorktreeResponse>('/worktrees:remove', body, {
      timeoutMs: WORKTREE_SLOW_REQUEST_TIMEOUT_MS,
      ...sigOpt(input),
    });
    return { removed: true, branchDeleted: data.branch_deleted };
  }

  async lookupWorktree(path: string): Promise<WorktreeLookup | null> {
    const data = await this.http.post<WireLookupWorktreeResponse>('/worktrees:lookup', { path });
    return toWorktreeLookup(data);
  }

  async enclosingRepoRoot(path: string): Promise<string | null> {
    const data = await this.http.post<WireLookupWorktreeResponse>('/worktrees:lookup', { path });
    return data.enclosing_repo_root;
  }

  async browseFs(path: string | undefined, signal?: AbortSignal): Promise<FsBrowseResult> {
    const data = await this.http.get<WireFsBrowseResult>('/fs:browse', { path }, { signal });
    return {
      path: data.path,
      parent: data.parent,
      entries: (data.entries ?? []).map((e) => ({
        name: e.name,
        path: e.path,
        isDir: e.is_dir,
      })),
    };
  }

  async listHosts(): Promise<AppHost[]> {
    const data = await this.http.get<{ hosts: WireHost[] }>('/hosts');
    return data.hosts.map(toAppHost);
  }

  async putHost(id: string, definition: AppHostDefinition): Promise<void> {
    await this.http.put(`/hosts/${encodeURIComponent(id)}`, toWireHostDefinition(definition));
  }

  async deleteHost(id: string): Promise<void> {
    await this.http.delete(`/hosts/${encodeURIComponent(id)}`);
  }

  async connectHost(id: string): Promise<AppHost> {
    return toAppHost(await this.http.post<WireHost>('/hosts:connect', { id }, { timeoutMs: 120_000 }));
  }

  async testHost(definition: AppHostDefinition, opts?: { signal?: AbortSignal }): Promise<AppHostTestResult> {
    const data = await this.http.post<WireHostTestResult>('/hosts:test', toWireHostDefinition(definition), {
      signal: opts?.signal,
      timeoutMs: 60_000,
    });
    return {
      connected: data.connected,
      remoteVersion: data.remote_version,
      connectError: data.connect_error,
      connectFailure: data.connect_failure as AppHostConnectFailure | undefined,
    };
  }

  async listHostSshConfig(): Promise<AppSshConfigHosts> {
    const data = await this.http.get<WireSshConfigHosts>('/hosts:ssh-hosts');
    return {
      configPath: data.config_path,
      exists: data.exists,
      hosts: data.hosts.map((host) => ({ alias: host.alias, hostName: host.host_name, user: host.user, port: host.port })),
    };
  }

  async copyProvidersToHost(id: string): Promise<AppProviderCopyResult> {
    return this.http.post<AppProviderCopyResult>('/hosts:copy-providers', { id }, { timeoutMs: 180_000 });
  }

  async getFsHome(): Promise<{ home: string; recentRoots: string[] }> {
    try {
      const data = await this.http.get<WireFsHomeResult>('/fs:home');
      return { home: data.home, recentRoots: data.recent_roots ?? [] };
    } catch {
      return { home: '', recentRoots: [] };
    }
  }

  async mkdirFs(path: string): Promise<{ path: string }> {
    const data = await this.http.post<WireFsMkdirResult>('/fs:mkdir', { path });
    return { path: data.path };
  }

  async listModels(): Promise<AppModel[]> {
    const data = await this.http.get<{ items: WireModel[] }>('/models');
    return data.items.map(toAppModel);
  }

  async listProviders(): Promise<AppProvider[]> {
    const data = await this.http.get<{ items: WireProvider[] }>('/providers');
    return data.items.map(toAppProvider);
  }

  async getProvider(id: string): Promise<AppProviderDetail> {
    const wire = await this.http.get<WireProviderDetail>(`/providers/${encodeURIComponent(id)}`);
    const app = toAppProvider(wire);
    return wire.api_key !== undefined ? { ...app, apiKey: wire.api_key } : app;
  }

  async addProvider(input: AddProviderInput): Promise<AppProvider> {
    const body: WireCreateProviderRequest = {
      id: input.id ?? '',
      type: input.type as WireCreateProviderRequest['type'],
      models: (input.models ?? []).map(toWireProviderModel),
      ...toWireProviderFields(input),
    };
    const data = await this.http.post<WireProvider>('/providers', body);
    return toAppProvider(data);
  }

  async updateProvider(id: string, input: UpdateProviderInput): Promise<UpdateProviderResult> {
    const body: WireUpdateProviderRequest = {
      type: input.type as WireUpdateProviderRequest['type'],
      models: (input.models ?? []).map(toWireProviderModel),
      ...toWireProviderFields(input),
    };
    const data = await this.http.put<WireUpdateProviderResult>(
      `/providers/${encodeURIComponent(id)}`,
      body,
    );
    return { provider: toAppProvider(data.provider) };
  }

  async deleteProvider(id: string): Promise<DeleteProviderResult> {
    await this.http.delete<null>(`/providers/${encodeURIComponent(id)}`);
    return { deleted: id };
  }

  async deleteProviderRegistry(id: string): Promise<void> {
    await this.http.delete<null>(`/provider_registries/${encodeURIComponent(id)}`);
  }

  async listCatalogProviders(): Promise<AppCatalogProvider[]> {
    const data = await this.http.get<{ items: WireCatalogProvider[] }>('/catalog/providers');
    return data.items.map(toAppCatalogProvider);
  }

  async getCatalogProvider(catalogId: string): Promise<AppCatalogProvider> {
    const wire = await this.http.get<WireCatalogProvider>(
      `/catalog/providers/${encodeURIComponent(catalogId)}`,
    );
    return toAppCatalogProvider(wire);
  }

  async importCatalogProvider(
    input: ImportCatalogProviderInput,
  ): Promise<ImportCatalogProviderResult> {
    const body: WireImportCatalogProviderRequest = { catalog_id: input.catalogId };
    if (input.apiKey !== undefined) body.api_key = input.apiKey;
    if (input.baseUrl !== undefined) body.base_url = input.baseUrl;
    if (input.id !== undefined) body.id = input.id;
    if (input.displayName !== undefined) body.display_name = input.displayName;
    const data = await this.http.post<WireImportCatalogProviderResult>(
      '/providers:import_catalog',
      body,
    );
    return { provider: toAppProvider(data.provider), modelsImported: data.models_imported };
  }

  async importCustomRegistry(
    input: ImportCustomRegistryInput,
  ): Promise<ImportCustomRegistryResult> {
    const body: WireImportCustomRegistryRequest = { url: input.url };
    if (input.apiKey !== undefined) body.api_key = input.apiKey;
    const data = await this.http.post<WireImportCustomRegistryResult>(
      '/providers:import_registry',
      body,
    );
    return {
      providers: data.providers.map(toAppProvider),
      modelsImported: data.models_imported,
    };
  }

  async fetchProviderModels(input: FetchProviderModelsInput): Promise<FetchProviderModelsResult> {
    const timeoutMs = input.timeoutMs ?? FETCH_MODELS_TIMEOUT_MS;
    const body: Record<string, unknown> = {
      type: input.type,
      base_url: input.baseUrl,
    };
    if (input.apiKey !== undefined && input.apiKey.trim() !== '') body.api_key = input.apiKey;
    if (input.providerId !== undefined) body.provider_id = input.providerId;
    if (input.headers !== undefined) body.headers = input.headers;
    if (input.timeoutMs !== undefined) body.timeout_ms = input.timeoutMs;
    const data = await this.http.post<WireFetchProviderModelsResult>(
      '/providers:fetch_models',
      body,
      {
        sensitive: true,
        timeoutMs: Math.min(timeoutMs, FETCH_MODELS_MAX_TIMEOUT_MS) + 5_000,
      },
    );
    return toFetchProviderModelsResult(data);
  }

  async refreshProvider(id: string): Promise<ProviderRefreshResult> {
    const data = await this.http.post<WireProviderRefreshResult>(
      `/providers/${encodeURIComponent(id)}:refresh`,
    );
    return toProviderRefreshResult(data);
  }

  async refreshAllProviders(): Promise<ProviderRefreshResult> {
    const data = await this.http.post<WireProviderRefreshResult>('/providers:refresh');
    return toProviderRefreshResult(data);
  }

  async refreshOAuthProviderModels(): Promise<ProviderRefreshResult> {
    const data = await this.http.post<WireProviderRefreshResult>('/providers:refresh_oauth');
    return toProviderRefreshResult(data);
  }

  async getConfig(): Promise<AppConfig> {
    const data = await this.http.get<WireConfig>('/config');
    return toAppConfig(data);
  }

  async setConfig(patch: AppConfigPatch): Promise<AppConfig> {
    const wirePatch: Record<string, unknown> = {};
    const keyMap: Partial<Record<keyof AppConfig, string>> = {
      providers: 'providers',
      defaultProvider: 'default_provider',
      defaultModel: 'default_model',
      secondaryModel: 'secondary_model',
      models: 'models',
      thinking: 'thinking',
      planMode: 'plan_mode',
      yolo: 'yolo',
      defaultPermissionMode: 'default_permission_mode',
      defaultPlanMode: 'default_plan_mode',
      autoSessionTitle: 'auto_session_title',
      permission: 'permission',
      hooks: 'hooks',
      services: 'services',
      mergeAllAvailableSkills: 'merge_all_available_skills',
      extraSkillDirs: 'extra_skill_dirs',
      loopControl: 'loop_control',
      promptPrediction: 'prompt_prediction',
      background: 'background',
      experimental: 'experimental',
      telemetry: 'telemetry',
      disableFeedbackSurvey: 'disable_feedback_survey',
      updateChannel: 'update_channel',
      raw: 'raw',
    };
    for (const [key, value] of Object.entries(patch)) {
      const wireKey = keyMap[key as keyof AppConfig];
      if (wireKey !== undefined) {
        wirePatch[wireKey] = value;
      }
    }
    const data = await this.http.post<WireConfig>('/config', wirePatch);
    return toAppConfig(data);
  }

  async readHostTextFile(path: string): Promise<EditableTextFile> {
    let blob: Blob;
    try {
      blob = await this.http.getBlob('/fs:content', { path }, { cache: 'no-store', maxBytes: HOST_READ_MAX_BYTES });
    } catch (error) {
      if (isDaemonApiError(error) && error.code === 40409) return { path, content: '', revision: null };
      throw error;
    }
    if (blob.size > HOST_READ_MAX_BYTES) throw new FileTooLargeError({ size: blob.size, limit: HOST_READ_MAX_BYTES });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (content.includes('\0')) throw new Error('Cannot edit a binary file as text');
    return { path, content, revision: bytesToHex(sha256(bytes)) };
  }

  writeHostTextFile(path: string, content: string, revision: string | null): Promise<{ revision: string }> {
    return this.http.putText('/fs:content', { path, revision: revision ?? 'missing' }, content);
  }

  async getAuth(): Promise<AuthResult> {
    const data = await this.http.get<WireAuthResult>('/auth');
    return {
      modelsReady: data.models_ready,
      providersCount: data.providers_count,
      managedProvider: data.managed_provider
        ? { status: data.managed_provider.status }
        : null,
    };
  }

  async startOAuthLogin(region?: OAuthRegion): Promise<OAuthLoginStartResult> {
    let data: WireOAuthLoginStartResult;
    try {
      data = await this.http.post<WireOAuthLoginStartResult>(
        '/oauth/login',
        region === undefined ? {} : { region },
      );
    } catch (error) {
      if (region !== undefined && isDaemonApiError(error) && error.code === VALIDATION_FAILED_CODE) {
        data = await this.http.post<WireOAuthLoginStartResult>('/oauth/login', {});
      } else {
        throw error;
      }
    }
    if (data.status === 'authenticated') {
      return {
        flowId: data.flow_id,
        provider: data.provider,
        status: 'authenticated',
      };
    }
    return {
      flowId: data.flow_id,
      provider: data.provider,
      status: 'pending',
      verificationUri: data.verification_uri,
      verificationUriComplete: data.verification_uri_complete,
      userCode: data.user_code,
      expiresIn: data.expires_in,
      interval: data.interval,
      expiresAt: data.expires_at,
    };
  }

  async pollOAuthLogin(): Promise<{
    flowId: string;
    status: 'pending' | 'authenticated' | 'denied' | 'expired' | 'cancelled';
    resolvedAt?: string;
    errorMessage?: string;
  } | null> {
    const data = await this.http.get<WireOAuthLoginPollResult | null>('/oauth/login');
    if (!data) return null;
    return {
      flowId: data.flow_id,
      status: data.status,
      resolvedAt: data.resolved_at,
      errorMessage: data.error_message,
    };
  }

  async cancelOAuthLogin(): Promise<{ cancelled: boolean; status: string }> {
    const data = await this.http.delete<WireOAuthCancelResult>('/oauth/login');
    return { cancelled: data.cancelled, status: data.status };
  }

  async logout(options?: { readonly reason?: 'revoked' }): Promise<{ loggedOut: boolean }> {
    const data = await this.http.post<WireLogoutResult>(
      '/oauth/logout',
      options?.reason === 'revoked' ? { reason: 'revoked' } : {},
    );
    return { loggedOut: data.logged_out };
  }

  async getUsage(): Promise<ManagedQuotaResult> {
    return this.http.get<ManagedQuotaResult>('/oauth/usage');
  }

  async getUserInfo(): Promise<ManagedUserInfoResult> {
    return this.http.get<ManagedUserInfoResult>('/oauth/userinfo');
  }

  async listManagedWorkspaces(): Promise<ManagedWorkspacesResult> {
    const data = await this.http.get<WireManagedWorkspacesResult>('/oauth/workspaces');
    if (data.kind === 'error') return fromWireManagedError(data);
    return {
      kind: 'ok',
      workspaces: data.workspaces.map((entry): ManagedWorkspace =>
        entry.kind === 'personal'
          ? {
              kind: 'personal',
              key: entry.key,
              name: entry.name,
              current: entry.current,
              disabled: entry.disabled,
              switchable: entry.switchable,
              roles: entry.roles,
            }
          : {
              kind: 'business',
              key: entry.key,
              businessId: entry.business_id,
              name: entry.name,
              status: entry.status,
              current: entry.current,
              disabled: entry.disabled,
              switchable: entry.switchable,
              ...(entry.nickname !== undefined ? { nickname: entry.nickname } : {}),
              roles: entry.roles,
            },
      ),
    };
  }

  async switchManagedWorkspace(
    target: ManagedWorkspaceTarget,
  ): Promise<ManagedWorkspaceSwitchResult> {
    const wireTarget =
      target.kind === 'personal'
        ? { kind: 'personal' as const }
        : { kind: 'business' as const, business_id: target.businessId };
    const data = await this.http.post<WireWorkspaceSwitchResult>('/oauth/workspaces/switch', {
      target: wireTarget,
    });
    if (data.kind === 'error') return fromWireManagedError(data);
    return {
      kind: 'ok',
      provider: data.provider,
      target:
        data.target.kind === 'personal'
          ? { kind: 'personal' }
          : { kind: 'business', businessId: data.target.business_id },
      ...(data.warning !== undefined ? { warning: data.warning } : {}),
    };
  }

  async listQuotaResetCards(query?: QuotaResetCardsQuery): Promise<QuotaResetCardsResult> {
    const data = await this.http.get<WireQuotaResetCardsResult>('/oauth/quota-reset-cards', {
      page_size: query?.pageSize,
      page_token: query?.pageToken,
      language: query?.language,
    });
    if (data.kind === 'error') return fromWireManagedError(data);
    return {
      kind: 'ok',
      availableCards: data.available_cards.map(fromWireQuotaResetCard),
      historyCards: data.history_cards.map(fromWireQuotaResetCard),
      ...(data.next_page_token !== undefined ? { nextPageToken: data.next_page_token } : {}),
    };
  }

  async getQuotaResetCardEligibility(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardEligibilityResult> {
    const data = await this.http.get<WireQuotaResetCardEligibilityResult>(
      `/oauth/quota-reset-cards/${encodeURIComponent(cardId)}/eligibility`,
      { language: options?.language },
    );
    if (data.kind === 'error') return fromWireManagedError(data);
    return {
      kind: 'ok',
      usable: data.usable,
      reason: data.reason,
      isLegacyPlan: data.is_legacy_plan,
      resetCode5h: data.reset_code_5h,
      resetCode7d: data.reset_code_7d,
    };
  }

  async useQuotaResetCard(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardUseResult> {
    const data = await this.http.post<WireQuotaResetCardUseResult>(
      `/oauth/quota-reset-cards/${encodeURIComponent(cardId)}/use`,
      options?.language !== undefined ? { language: options.language } : {},
    );
    if (data.kind === 'error') return fromWireManagedError(data);
    return {
      kind: 'ok',
      card: fromWireQuotaResetCard(data.card),
      quotaRefreshed: data.quota_refreshed,
    };
  }

  async getOAuthRegion(): Promise<OAuthRegion | null> {
    try {
      const data = await Promise.race([
        this.http.get<WireOAuthRegionResult>('/oauth/region'),
        new Promise<never>((_resolve, reject) => {
          setTimeout(
            () => reject(new Error('oauth region probe timed out')),
            OAUTH_REGION_PROBE_TIMEOUT_MS,
          );
        }),
      ]);
      return data.region === 'mainland-cn' || data.region === 'global' ? data.region : null;
    } catch {
      return null;
    }
  }

  async getClientConfig(name: string, options?: ReadRequestOptions): Promise<unknown> {
    const data = await this.http.get<{ name: string; config: unknown }>(
      `/client-configs/${encodeURIComponent(name)}`,
      undefined,
      cloudRead(options),
    );
    return data.config ?? null;
  }

  async getClientConfigs(
    names: readonly string[],
    options?: ReadRequestOptions,
  ): Promise<Record<string, unknown>> {
    const data = await this.http.post<{ configs: Record<string, unknown> }>(
      '/client-configs/batch',
      { names: [...names] },
      cloudRead(options),
    );
    return data.configs;
  }

  async getResourceConfigItem(
    name: string,
    clientVersion: string,
    options?: ReadRequestOptions,
  ): Promise<AppResourceConfigItem | null> {
    const data = await this.http.get<{ name: string; item: AppResourceConfigItem | null }>(
      `/resource-configs/${encodeURIComponent(name)}`,
      { client_version: clientVersion },
      cloudRead(options),
    );
    return data.item ?? null;
  }

  async markResourceConfigItemShown(name: string, id: string): Promise<void> {
    await this.http.post<{ recorded: boolean }>(`/resource-configs/${encodeURIComponent(name)}/shown`, { id });
  }

  getUiPreferences(): Promise<AppUiPreferences> {
    return this.http.get<AppUiPreferences>('/ui-preferences', undefined, { background: true });
  }

  async getUrlMetadata(url: string, options?: { signal?: AbortSignal }): Promise<UrlMetadataResult> {
    const data = await this.http.get<UrlMetadataResponse>(
      '/url-metadata',
      { url },
      { timeoutMs: 8_000, signal: options?.signal },
    );
    return { url: data.url, title: data.title, siteName: data.site_name };
  }

  patchUiPreferences(
    ops: readonly UiPreferenceOperation[],
    clientId: string,
  ): Promise<{ revision: number; changed: Record<string, unknown> }> {
    return this.http.patch('/ui-preferences', { ops, client_id: clientId });
  }

  importUiPreferences(
    values: Readonly<Record<string, unknown>>,
    clientId: string,
  ): Promise<{ revision: number; imported: string[]; skipped: string[] }> {
    return this.http.post('/ui-preferences:import', { values, client_id: clientId });
  }

  async uploadFile(input: { file: Blob; name?: string; onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }): Promise<{ id: string; name: string; mediaType: string; size: number }> {
    const formData = new FormData();
    formData.append('file', input.file, input.name ?? (input.file instanceof File ? input.file.name : 'upload'));
    if (input.name !== undefined) {
      formData.append('name', input.name);
    }
    const data = await this.http.postForm<WireFileMeta>('/files', formData, {
      onUploadProgress: input.onProgress,
      signal: input.signal,
      timeoutWhenStalled: true,
    });
    return {
      id: data.id,
      name: data.name,
      mediaType: data.media_type,
      size: data.size,
    };
  }

  getFileUrl(fileId: string): string {
    return buildRestUrl(this.opts.origin, `/files/${encodeURIComponent(fileId)}`);
  }

  async getFileBlob(fileId: string, options?: MediaBlobOptions): Promise<Blob> {
    return this.http.getBlob(`/files/${encodeURIComponent(fileId)}`, undefined, options);
  }

  getSessionMediaUrl(sessionId: string, fileId: string): string {
    return buildRestUrl(
      this.opts.origin,
      `/sessions/${encodeURIComponent(sessionId)}/media/${encodeURIComponent(fileId)}`,
    );
  }

  async getSessionMediaBlob(sessionId: string, fileId: string, options?: MediaBlobOptions): Promise<Blob> {
    return this.http.getBlob(
      `/sessions/${encodeURIComponent(sessionId)}/media/${encodeURIComponent(fileId)}`,
      undefined,
      options,
    );
  }

  async readHostFileContent(path: string): Promise<{
    path: string;
    content: string;
    encoding: 'utf-8' | 'base64';
    mime: string;
    isBinary: boolean;
    size: number;
  }> {
    const blob = await this.http.getBlob('/fs:content', { path }, { maxBytes: HOST_READ_MAX_BYTES });
    if (blob.size > HOST_READ_MAX_BYTES) {
      throw new FileTooLargeError({ size: blob.size, limit: HOST_READ_MAX_BYTES });
    }
    const rawMime = blob.type;
    const isBinary = !isTextLikeMime(rawMime);
    const mime = rawMime || (isBinary ? 'application/octet-stream' : 'text/plain');
    if (isBinary) {
      const content = await blobToBase64(blob);
      return { path, content, encoding: 'base64', mime, isBinary: true, size: blob.size };
    }
    const content = await blob.text();
    return { path, content, encoding: 'utf-8', mime, isBinary: false, size: blob.size };
  }

  async downloadHostFile(path: string, opts?: { prefixBytes?: number; maxBytes?: number }): Promise<Blob> {
    return this.http.getBlob(
      '/fs:content',
      { path },
      opts?.prefixBytes !== undefined
        ? { prefixBytes: opts.prefixBytes }
        : opts?.maxBytes !== undefined
          ? { maxBytes: opts.maxBytes }
          : undefined,
    );
  }

  async listProjects(
    options?: ReadRequestOptions & { archived?: 'false' | 'true' | 'all' },
  ): Promise<AppProjectSummary[]> {
    const data = await this.http.get<WireListProjectsResponse>(
      '/projects',
      options?.archived === undefined ? undefined : { archived: options.archived },
      options,
    );
    return data.projects.map(toAppProjectSummary);
  }

  async createProject(input: CreateProjectInput): Promise<AppProjectDetail> {
    return toAppProjectDetail(await this.http.post<WireProjectDetail>('/projects', snakeKeys(input)));
  }

  async getProject(projectId: string, options?: ReadRequestOptions): Promise<AppProjectDetail> {
    const data = await this.http.get<WireProjectDetail>(
      `/projects/${encodeURIComponent(projectId)}`,
      undefined,
      options,
    );
    return toAppProjectDetail(data);
  }

  async updateProject(projectId: string, input: UpdateProjectInput): Promise<AppProjectSummary> {
    const data = await this.http.patch<WireProjectSummary>(
      `/projects/${encodeURIComponent(projectId)}`,
      snakeKeys(input),
    );
    return toAppProjectSummary(data);
  }

  async deleteProject(projectId: string): Promise<{ deleted: true; projectId: string }> {
    const data = await this.http.delete<{ deleted: true; project_id: string }>(
      `/projects/${encodeURIComponent(projectId)}`,
    );
    return { deleted: data.deleted, projectId: data.project_id };
  }

  async updateProjectInstructions(
    projectId: string,
    content: string,
  ): Promise<{ projectId: string; content: string }> {
    const data = await this.http.put<{ project_id: string; content: string }>(
      `/projects/${encodeURIComponent(projectId)}/instructions`,
      { content },
    );
    return { projectId: data.project_id, content: data.content };
  }

  async getProjectMemory(
    projectId: string,
    file: string,
    options?: ReadRequestOptions,
  ): Promise<AppProjectMemoryDetail> {
    const data = await this.http.get<WireProjectMemoryDetail>(
      `/projects/${encodeURIComponent(projectId)}/memory/${encodeURIComponent(file)}`,
      undefined,
      options,
    );
    return toAppProjectMemoryDetail(data);
  }

  async putProjectMemory(
    projectId: string,
    file: string,
    content: string,
  ): Promise<AppProjectMemoryEntry> {
    const data = await this.http.put<WireProjectMemoryEntry>(
      `/projects/${encodeURIComponent(projectId)}/memory/${encodeURIComponent(file)}`,
      { content },
    );
    return toAppProjectMemoryEntry(data);
  }

  async deleteProjectMemory(projectId: string, file: string): Promise<{ deleted: true; file: string }> {
    return this.http.delete<{ deleted: true; file: string }>(
      `/projects/${encodeURIComponent(projectId)}/memory/${encodeURIComponent(file)}`,
    );
  }

  async putProjectRole(
    projectId: string,
    roleId: string,
    input: PutProjectRoleInput,
  ): Promise<PutProjectRoleResult> {
    const data = await this.http.put<WirePutProjectRoleResponse>(
      `/projects/${encodeURIComponent(projectId)}/roles/${encodeURIComponent(roleId)}`,
      toWireProjectRoleInput(input),
    );
    return toPutProjectRoleResult(data);
  }

  async deleteProjectRole(projectId: string, role: string): Promise<{ deleted: true; role: string }> {
    return this.http.delete<{ deleted: true; role: string }>(
      `/projects/${encodeURIComponent(projectId)}/roles/${encodeURIComponent(role)}`,
    );
  }

  async projectTools(projectId: string, options?: ReadRequestOptions): Promise<AppProjectToolServer[]> {
    const data = await this.http.get<WireListProjectToolsResponse>(
      `/projects/${encodeURIComponent(projectId)}/tools`,
      undefined,
      options,
    );
    return data.servers;
  }

  async addProjectFile(projectId: string, input: AddProjectFileInput): Promise<AppProjectFile> {
    const data = await this.http.post<WireProjectFile>(
      `/projects/${encodeURIComponent(projectId)}/files`,
      snakeKeys(input),
    );
    return toAppProjectFile(data);
  }

  async checkProjectFileAccess(
    projectId: string,
    path: string,
  ): Promise<CheckProjectPathAccessResult> {
    const data = await this.http.post<WireCheckProjectPathAccessResponse>(
      `/projects/${encodeURIComponent(projectId)}/access/check`,
      { path },
    );
    return {
      status: data.status,
      resolvedPath: data.resolved_path,
      ...(data.is_directory === undefined ? {} : { isDirectory: data.is_directory }),
      ...(data.reason === undefined ? {} : { reason: data.reason }),
    };
  }

  async grantProjectFileAccess(projectId: string, path: string): Promise<AppProjectSummary> {
    const data = await this.http.post<WireProjectSummary>(
      `/projects/${encodeURIComponent(projectId)}/access/grant`,
      { path },
    );
    return toAppProjectSummary(data);
  }

  async uploadProjectFile(
    projectId: string,
    input: { file: Blob; name?: string; note?: string; signal?: AbortSignal },
  ): Promise<AppProjectFile> {
    const form = new FormData();
    const fileName = input.name ?? (input.file instanceof File ? input.file.name : 'attachment');
    form.append('file', input.file, fileName);
    if (input.note !== undefined && input.note.length > 0) {
      form.append('note', input.note);
    }
    const data = await this.http.postForm<WireProjectFile>(
      `/projects/${encodeURIComponent(projectId)}/files`,
      form,
      { signal: input.signal },
    );
    return toAppProjectFile(data);
  }

  async deleteProjectFile(
    projectId: string,
    fileId: string,
  ): Promise<{ deleted: true; fileId: string }> {
    const data = await this.http.delete<{ deleted: true; file_id: string }>(
      `/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
    );
    return { deleted: data.deleted, fileId: data.file_id };
  }

  async downloadProjectFile(
    projectId: string,
    fileId: string,
    opts?: MediaBlobOptions & { maxBytes?: number; path?: string; head?: number },
  ): Promise<Blob> {
    const { path, head, ...blobOptions } = opts ?? {};
    return this.http.getBlob(
      projectFileContentPath(projectId, fileId, { path, head }),
      undefined,
      blobOptions,
    );
  }

  async createProjectSession(
    projectId: string,
    input?: CreateProjectSessionInput,
  ): Promise<ProjectSessionActionResult> {
    const data = await this.http.post<
      WireProjectSessionActionResponse & { model_fallback?: WireProjectModelFallback }
    >(
      `/projects/${encodeURIComponent(projectId)}/sessions`,
      snakeKeys(input ?? {}),
    );
    return {
      project: toAppProjectSummary(data.project),
      session: toAppSession(data.session),
      ...(data.model_fallback === undefined ? {} : { modelFallback: camelKeys(data.model_fallback) }),
    };
  }

  async attachProjectSession(
    projectId: string,
    input: AttachProjectSessionInput,
  ): Promise<ProjectSessionActionResult> {
    const body: Record<string, unknown> = { session_id: input.sessionId };
    if (input.setAsPrimary !== undefined) body['set_as_primary'] = input.setAsPrimary;
    const data = await this.http.post<WireProjectSessionActionResponse>(
      `/projects/${encodeURIComponent(projectId)}/sessions:attach`,
      body,
    );
    return { project: toAppProjectSummary(data.project), session: toAppSession(data.session) };
  }

  async listSessionThreadsSnapshot(
    sessionId: string,
    options?: ReadRequestOptions,
  ): Promise<SessionThreadsSnapshot> {
    const data = await this.http.get<WireListSessionThreadsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/threads`,
      undefined,
      options,
    );
    return toSessionThreadsSnapshot(data);
  }

  async listSessionThreads(
    sessionId: string,
    options?: ReadRequestOptions,
  ): Promise<AppProjectThread[]> {
    const snapshot = await this.listSessionThreadsSnapshot(sessionId, options);
    return snapshot.threads;
  }

  async createSessionThread(
    sessionId: string,
    input: CreateProjectThreadInput,
  ): Promise<CreatedProjectThread> {
    const data = await this.http.post<WireCreatedProjectThread>(
      `/sessions/${encodeURIComponent(sessionId)}/threads`,
      snakeKeys(input),
    );
    return camelKeys(data);
  }

  async updateSessionThread(
    sessionId: string,
    threadId: string,
    input: UpdateProjectThreadInput,
  ): Promise<AppProjectThread> {
    const data = await this.http.patch<WireProjectThread>(
      `/sessions/${encodeURIComponent(sessionId)}/threads/${encodeURIComponent(threadId)}`,
      snakeKeys(input),
    );
    return toAppProjectThread(data);
  }

  async deleteSessionThread(
    sessionId: string,
    threadId: string,
  ): Promise<DeleteSessionThreadResult> {
    const data = await this.http.delete<WireDeleteSessionThreadResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/threads/${encodeURIComponent(threadId)}`,
    );
    return camelKeys(data);
  }

  async continueSessionThreads(sessionId: string, threadIds?: string[]): Promise<AppProjectThread[]> {
    const data = await this.http.post<WireContinueSessionThreadsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/threads:continue`,
      snakeKeys({ threadIds }),
    );
    return data.threads.map(toAppProjectThread);
  }

  async sendQueuedPromptNow(sessionId: string, agentId: string, promptId: string): Promise<void> {
    await this.http.post<WireSendNowResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(promptId)}:send_now`,
      {},
    );
  }

  async sendPendingProjectMessageNow(sessionId: string, messageId: string): Promise<void> {
    await this.http.post<WireSendNowResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}:send_now`,
      {},
    );
  }

  async updateProjectFile(
    projectId: string,
    fileId: string,
    input: UpdateProjectFileInput,
  ): Promise<AppProjectFile> {
    const data = await this.http.patch<WireProjectFile>(
      `/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
      snakeKeys(input),
    );
    return toAppProjectFile(data);
  }

  async listProjectFileEntries(
    projectId: string,
    fileId: string,
    path?: string,
    options?: ReadRequestOptions,
  ): Promise<AppProjectFolderEntry[]> {
    const data = await this.http.get<WireListProjectFileEntriesResponse>(
      `/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/entries`,
      path === undefined ? undefined : { path },
      options,
    );
    return camelKeys(data).entries;
  }

  async searchProjectFiles(
    projectId: string,
    q: string,
    options?: ReadRequestOptions & { limit?: number },
  ): Promise<AppProjectFileSearchHit[]> {
    const data = await this.http.get<WireSearchProjectFilesResponse>(
      `/projects/${encodeURIComponent(projectId)}/files:search`,
      { q, limit: options?.limit },
      options,
    );
    return camelKeys(data).items;
  }

  async revokeProjectFileAccess(projectId: string, path: string): Promise<AppProjectSummary> {
    const data = await this.http.post<WireProjectSummary>(
      `/projects/${encodeURIComponent(projectId)}/access/revoke`,
      { path },
    );
    return toAppProjectSummary(data);
  }

  async retryCoordinator(projectId: string): Promise<void> {
    await this.http.post(`/projects/${encodeURIComponent(projectId)}/retry`, {});
  }

  async getProjectUsage(projectId: string, options?: ReadRequestOptions): Promise<AppProjectUsage> {
    const data = await this.http.get<WireProjectUsage>(
      `/projects/${encodeURIComponent(projectId)}/usage`,
      undefined,
      options,
    );
    return camelKeys(data);
  }

  async getProjectDailyUsage(
    projectId: string,
    timeZone: string | undefined,
    options?: ReadRequestOptions,
  ): Promise<AppProjectDailyUsage> {
    const data = await this.http.get<WireProjectDailyUsage>(
      `/projects/${encodeURIComponent(projectId)}/usage/daily`,
      { time_zone: timeZone },
      options,
    );
    return camelKeys(data);
  }

  async getProjectWorktrees(
    projectId: string,
    options?: ReadRequestOptions,
  ): Promise<AppProjectWorktreeInventory> {
    const data = await this.http.get<WireProjectWorktreesResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees`,
      undefined,
      options,
    );
    return camelKeys(data);
  }

  async inspectProjectWorktrees(
    projectId: string,
    worktreeIds: string[],
  ): Promise<AppWorktreeLossCheck[]> {
    const data = await this.http.post<WireInspectProjectWorktreesResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:inspect`,
      snakeKeys({ worktreeIds }),
    );
    return camelKeys(data).items;
  }

  async removeProjectWorktrees(
    projectId: string,
    input: RemoveProjectWorktreesInput,
  ): Promise<AppProjectWorktreeRemoval[]> {
    const data = await this.http.post<WireRemoveProjectWorktreesResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:remove`,
      snakeKeys(input),
    );
    return camelKeys(data).results;
  }

  async forgetProjectWorktrees(
    projectId: string,
    worktreeIds: string[],
  ): Promise<AppProjectWorktreeForgetResult[]> {
    const data = await this.http.post<WireForgetProjectWorktreesResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:forget`,
      snakeKeys({ worktreeIds }),
    );
    return camelKeys(data).results;
  }

  async leaveProjectWorktreesOnBranch(
    projectId: string,
    worktreeIds: string[],
  ): Promise<AppProjectWorktree[]> {
    const data = await this.http.post<WireLeaveProjectWorktreesOnBranchResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:leave_on_branch`,
      snakeKeys({ worktreeIds }),
    );
    return camelKeys(data).items;
  }

  async getProjectMergePreview(
    projectId: string,
    threadIds?: string[],
  ): Promise<AppProjectMergePreview> {
    const data = await this.http.get<WireProjectMergePreview>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:merge_preview`,
      threadIds === undefined ? undefined : { thread_ids: threadIds.join(',') },
    );
    return camelKeys(data);
  }

  async mergeProjectThreads(projectId: string, threadIds: string[]): Promise<AppProjectMergeResult[]> {
    const data = await this.http.post<WireMergeProjectThreadsResponse>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:merge`,
      snakeKeys({ threadIds }),
    );
    return camelKeys(data).results;
  }

  async getProjectFreeSpacePlan(projectId: string): Promise<AppProjectFreeSpacePlan> {
    const data = await this.http.get<WireProjectFreeSpacePlan>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:free_space`,
    );
    return camelKeys(data);
  }

  async initProjectRepo(projectId: string): Promise<AppProjectRepoInfo> {
    const data = await this.http.post<WireProjectRepoInfo>(
      `/projects/${encodeURIComponent(projectId)}/worktrees:init_repo`,
      {},
    );
    return camelKeys(data);
  }

  async checkProjectClone(input: CheckProjectCloneInput): Promise<AppProjectCloneCheck> {
    return camelKeys(await this.http.post<WireProjectCloneCheck>('/project_clones:check', snakeKeys(input)));
  }

  async startProjectClone(input: StartProjectCloneInput): Promise<AppProjectClone> {
    return camelKeys(await this.http.post<WireProjectClone>('/project_clones', snakeKeys(input)));
  }

  async getProjectClone(cloneId: string): Promise<AppProjectClone> {
    const data = await this.http.get<WireProjectClone>(
      `/project_clones/${encodeURIComponent(cloneId)}`,
      undefined,
      { background: true },
    );
    return camelKeys(data);
  }

  async cancelProjectClone(cloneId: string): Promise<AppProjectClone> {
    return camelKeys(await this.http.post<WireProjectClone>('/project_clones:cancel', { clone_id: cloneId }));
  }

  async getProjectScripts(projectId: string): Promise<AppProjectScriptState[]> {
    const data = await this.http.get<WireListProjectScriptsResponse>(
      `/projects/${encodeURIComponent(projectId)}/scripts`,
    );
    return camelKeys(data).scripts;
  }

  async putProjectScript(
    projectId: string,
    kind: AppProjectScriptKind,
    content: string,
  ): Promise<AppProjectScriptState> {
    const data = await this.http.put<WireProjectScriptState>(
      `/projects/${encodeURIComponent(projectId)}/scripts/${kind}`,
      { content },
    );
    return camelKeys(data);
  }

  async approveProjectScript(
    projectId: string,
    kind: AppProjectScriptKind,
    sha256: string,
  ): Promise<AppProjectScriptState> {
    const data = await this.http.post<WireProjectScriptState>(
      `/projects/${encodeURIComponent(projectId)}/scripts/${kind}:approve`,
      { sha256 },
    );
    return camelKeys(data);
  }

  connectEvents(handlers: KimiEventHandlers): KimiEventConnection {
    const wsUrl = buildWsUrl(this.opts.origin);

    const socket = new DaemonEventSocket({
      wsUrl,
      tracer: this.tracer,
      credentialStore: this.opts.credentialStore,
      handlers: {
      onWireEvent: (wireEvent: WireEvent) => {
        handlers.onEvent(toAppEvent(wireEvent), { sessionId: wireEventSessionId(wireEvent) });
      },

      onInteraction: (interaction) => {
        handlers.onEvent(toAppInteractionEvent(interaction), { sessionId: interaction.session_id });
      },

      onInteractionsReset: (sessionId) => {
        handlers.onEvent({ type: 'interactionsReset', sessionId }, { sessionId });
      },

      onConnectionState: (connected: boolean) => {
        handlers.onConnectionChange(connected);
      },

      onError: (code: number, msg: string, fatal: boolean) => {
        handlers.onError(code, msg, fatal);
      },

      onConversation: (sessionId, agentId, frame) => {
        handlers.onConversation?.(sessionId, agentId, frame);
      },

      onConversationFailed: (sessionId, code, msg) => {
        handlers.onConversationFailed?.(sessionId, code, msg);
      },

      onTaskList: (list) => {
        handlers.onTaskList?.(list.session_id, list.agent_id, list.tasks.map(toSessionTask));
      },

      onTask: (sessionId, agentId, task) => {
        handlers.onTask?.(sessionId, agentId, toSessionTask(task));
      },

      onAgentFeedFrame: (frame) => {
        const { session_id: sessionId, agent_id: agentId } = frame;
        switch (frame.type) {
          case 'agent':
            handlers.onAgentState?.(sessionId, agentId, toAppAgentState(frame));
            return;
          case 'context':
            handlers.onAgentUsage?.(sessionId, agentId, {
              contextTokens: frame.context_tokens,
              contextLimit: frame.max_context_tokens,
            });
            return;
          case 'goal':
            handlers.onAgentGoal?.(sessionId, agentId, toAppGoal(frame.goal));
            return;
          case 'todo':
            handlers.onAgentTodos?.(sessionId, agentId, frame.items);
            return;
          case 'queue':
            handlers.onAgentQueue?.(sessionId, agentId, frame.inputs.map(toAppQueuedInput), frame.canceled_prompt_ids);
            return;
        }
      },

      onTaskOutput: (sessionId, agentId, taskId, offset, text) => {
        handlers.onTaskOutput?.(sessionId, agentId, taskId, offset, text);
      },

      onTaskOutputFailed: (sessionId, agentId, taskId) => {
        handlers.onTaskOutputFailed?.(sessionId, agentId, taskId);
      },
    }
    });

    socket.connect();

    return {
      subscribeConversation(sessionId: string, agentId: string): void {
        socket.subscribeConversation(sessionId, agentId);
      },
      unsubscribeConversation(sessionId: string, agentIds?: string[]): void {
        socket.unsubscribeConversation(sessionId, agentIds);
      },
      setDebugContext(enabled: boolean): void {
        socket.setDebugContext(enabled);
      },
      watchTaskOutput(sessionId: string, agentId: string, taskId: string): void {
        socket.watchTaskOutput(sessionId, agentId, taskId);
      },
      unwatchTaskOutput(sessionId: string, agentId: string, taskId: string): void {
        socket.unwatchTaskOutput(sessionId, agentId, taskId);
      },
      stopTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult> {
        return socket.sendTaskCommand('task.stop', sessionId, agentId, taskId);
      },
      backgroundTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult> {
        return socket.sendTaskCommand('task.background', sessionId, agentId, taskId);
      },
      registerPluginTool(input: PluginWsToolRegisterInput): Promise<TaskCommandResult> {
        return socket.registerPluginTool(input);
      },
      unregisterPluginTool(input: PluginWsToolUnregisterInput): Promise<TaskCommandResult> {
        return socket.unregisterPluginTool(input);
      },
      sendPluginToolResult(input: PluginWsToolResultInput): void {
        socket.sendPluginToolResult(input);
      },
      registerPluginHook(input: PluginWsHookRegisterInput): Promise<TaskCommandResult> {
        return socket.registerPluginHook(input);
      },
      unregisterPluginHook(input: PluginWsHookUnregisterInput): Promise<TaskCommandResult> {
        return socket.unregisterPluginHook(input);
      },
      sendPluginHookResult(input: PluginWsHookResultInput): void {
        socket.sendPluginHookResult(input);
      },
      setPluginBridgeHandlers(pluginHandlers: PluginWsBridgeHandlers | null): void {
        socket.setPluginBridgeHandlers(pluginHandlers);
      },
      health(): { connected: boolean; open: boolean; stale: boolean } {
        return socket.health();
      },
      reconnect(): void {
        socket.reconnect();
      },
      close(): void {
        socket.close();
      },
    };
  }
}

function toWireProviderFields(
  input: Pick<UpdateProviderInput, 'displayName' | 'apiKey' | 'baseUrl' | 'defaultModel'>,
): Pick<WireUpdateProviderRequest, 'display_name' | 'api_key' | 'base_url' | 'default_model'> {
  const fields: Pick<WireUpdateProviderRequest, 'display_name' | 'api_key' | 'base_url' | 'default_model'> = {};
  if (input.displayName !== undefined) fields.display_name = input.displayName;
  if (input.apiKey !== undefined) fields.api_key = input.apiKey;
  if (input.baseUrl !== undefined) fields.base_url = input.baseUrl;
  if (input.defaultModel !== undefined) fields.default_model = input.defaultModel;
  return fields;
}

function toWireProviderModel(model: AddProviderModelInput): WireCreateProviderModel {
  const wire: WireCreateProviderModel = {
    model: model.model,
    max_context_size: model.maxContextSize,
  };
  if (model.displayName !== undefined) wire.display_name = model.displayName;
  if (model.capabilities !== undefined) wire.capabilities = model.capabilities;
  if (model.protocol !== undefined) wire.protocol = model.protocol;
  if (model.maxOutputSize !== undefined) wire.max_output_size = model.maxOutputSize;
  if (model.supportEfforts !== undefined) wire.support_efforts = model.supportEfforts;
  if (model.offEffort !== undefined) wire.off_effort = model.offEffort;
  if (model.adaptiveThinking !== undefined) wire.adaptive_thinking = model.adaptiveThinking;
  return wire;
}

function toProviderRefreshResult(data: WireProviderRefreshResult): ProviderRefreshResult {
  return {
    changed: data.changed.map((item) => ({
      providerId: item.provider_id,
      providerName: item.provider_name,
      added: item.added,
      removed: item.removed,
    })),
    unchanged: data.unchanged,
    failed: data.failed,
  };
}

const WIRE_FETCH_MODELS_ERROR_KINDS = {
  auth: 'auth',
  not_found: 'notFound',
  network: 'network',
  timeout: 'timeout',
  parse: 'parse',
  http: 'http',
  too_large: 'tooLarge',
} as const;

function toFetchProviderModelsResult(
  data: WireFetchProviderModelsResult,
): FetchProviderModelsResult {
  if (data.ok) {
    return {
      ok: true,
      models: data.models.map((model) => ({
        id: model.id,
        ...(model.owned_by !== undefined ? { ownedBy: model.owned_by } : {}),
      })),
    };
  }
  return {
    ok: false,
    kind: WIRE_FETCH_MODELS_ERROR_KINDS[data.kind],
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.detail !== undefined ? { detail: data.detail } : {}),
  };
}

function isTextLikeMime(mime: string): boolean {
  const m = mime.toLowerCase().split(';')[0]!.trim();
  if (m === '' || m === 'text/plain') return true;
  if (m.startsWith('text/')) return true;
  return /(json|xml|javascript|typescript|x-yaml|yaml|svg|x-sh|x-python|markdown|csv|html|css)$/.test(m);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function toWireHostDefinition(definition: AppHostDefinition): WireHostDefinition {
  return {
    host: definition.host,
    identity_file: definition.identityFile,
    remote_bin: definition.remoteBin,
    name: definition.name,
    enabled: definition.enabled,
  };
}
