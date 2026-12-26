import type {
  AuthSummary,
  ClientKind,
  FileMeta,
  FsBrowseResponse,
  FsDiffRequest,
  FsDiffResponse,
  FsEntry,
  FsGitRevisionRequest,
  FsGitRevisionResponse,
  FsGitStatusRequest,
  FsGitStatusResponse,
  FsGrepRequest,
  FsGrepResponse,
  FsHomeResponse,
  FsListManyRequest,
  FsListManyResponse,
  FsListRequest,
  FsListResponse,
  FsPullRequest,
  FsPullRequestBatchResponse,
  FsReadRequest,
  FsReadResponse,
  FsSearchRequest,
  FsSearchResponse,
  FsSuggestRequest,
  FsSuggestResponse,
  HookEventType,
  IMPORTABLE_CLIENT_KINDS,
  ManagedProviderSummary,
  ModelCatalogItem,
  PluginPermissionScope,
  PluginSandboxPermission,
  PluginTrustLevel,
  PluginUiSettingType,
  ProviderCatalogItem,
  RefreshProviderModelsResponse,
  SetDefaultModelResponse,
  VisibilityClientKind,
} from '@moonshot-ai/agent-core-v2';
import type {
  OAuthFlowSnapshot,
  OAuthFlowStart,
  OAuthLoginCancelResponse,
  OAuthLogoutResponse,
  OAuthManagedWorkspace,
  OAuthManagedWorkspacesResult,
  OAuthQuotaResetCard,
  OAuthQuotaResetCardEligibilityResult,
  OAuthQuotaResetCardsResult,
  OAuthQuotaResetCardUseResult,
  OAuthRegionResult,
  OAuthWorkspaceSwitchResponse,
  OAuthWorkspaceTarget,
  RefreshOAuthProviderModelsResponse,
} from '@moonshot-ai/agent-core-v2/features/auth/oauthProtocol';
import type {
  PermissionRule,
  PromptPermissionMode,
  PromptThinking,
  SessionAgentConfig,
  SessionAgentConfigPartial,
  SessionMetadata,
  SessionWarning,
  SessionWarningsResponse,
  UpdateSessionProfileRequest,
} from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';
import type { z } from 'zod';

import type {
  authSummarySchema,
  baseUpdateSessionProfileRequestSchema,
  clientKindSchema,
  fileMetaSchema,
  fsBrowseResponseSchema,
  fsDiffRequestSchema,
  fsDiffResponseSchema,
  fsEntrySchema,
  fsGitRevisionRequestSchema,
  fsGitRevisionResponseSchema,
  fsGitStatusRequestSchema,
  fsGitStatusResponseSchema,
  fsGrepRequestSchema,
  fsGrepResponseSchema,
  fsHomeResponseSchema,
  fsListManyRequestSchema,
  fsListManyResponseSchema,
  fsListRequestSchema,
  fsListResponseSchema,
  fsPullRequestBatchResponseSchema,
  fsPullRequestSchema,
  fsReadRequestSchema,
  fsReadResponseSchema,
  fsSearchRequestSchema,
  fsSearchResponseSchema,
  fsSuggestRequestSchema,
  fsSuggestResponseSchema,
  importableClientKindSchema,
  managedProviderSummarySchema,
  modelCatalogItemSchema,
  oauthFlowSnapshotSchema,
  oauthFlowStartSchema,
  oauthLoginCancelResponseSchema,
  oauthLogoutResponseSchema,
  oauthManagedWorkspaceSchema,
  oauthManagedWorkspacesResultSchema,
  oauthQuotaResetCardEligibilityResultSchema,
  oauthQuotaResetCardSchema,
  oauthQuotaResetCardsResultSchema,
  oauthQuotaResetCardUseResultSchema,
  oauthRegionResultSchema,
  oauthWorkspaceSwitchResponseSchema,
  oauthWorkspaceTargetSchema,
  permissionRuleSchema,
  pluginHookRegisterMessageSchema,
  pluginPermissionScopeWireSchema,
  pluginSandboxPermissionWireSchema,
  pluginTrustLevelWireSchema,
  pluginUiSettingWireSchema,
  promptPermissionModeSchema,
  promptThinkingSchema,
  providerCatalogItemSchema,
  refreshOAuthProviderModelsResponseSchema,
  refreshProviderModelsResponseSchema,
  sessionAgentConfigPartialSchema,
  sessionAgentConfigSchema,
  sessionMetadataSchema,
  sessionWarningSchema,
  sessionWarningsResponseSchema,
  setDefaultModelResponseSchema,
  visibilityClientKindSchema,
} from '../src/contract';

type MutableDeep<T> = T extends readonly (infer U)[]
  ? MutableDeep<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: MutableDeep<T[K]> }
    : T;

type AssertWire<TSchema extends z.ZodType, TEngine> = ([
  z.infer<TSchema>,
] extends [MutableDeep<TEngine>]
  ? true
  : never) &
  ([MutableDeep<TEngine>] extends [z.infer<TSchema>] ? true : never);

export const _clientKind: AssertWire<typeof clientKindSchema, ClientKind> = true;
export const _visibilityClientKind: AssertWire<typeof visibilityClientKindSchema, VisibilityClientKind> = true;
export const _importableClientKind: AssertWire<typeof importableClientKindSchema, (typeof IMPORTABLE_CLIENT_KINDS)[number]> = true;

export const _sessionWarning: AssertWire<typeof sessionWarningSchema, SessionWarning> = true;
export const _sessionWarnings: AssertWire<typeof sessionWarningsResponseSchema, SessionWarningsResponse> = true;
export const _promptThinking: AssertWire<typeof promptThinkingSchema, PromptThinking> = true;
export const _promptPermissionMode: AssertWire<typeof promptPermissionModeSchema, PromptPermissionMode> = true;
export const _sessionMetadata: AssertWire<typeof sessionMetadataSchema, SessionMetadata> = true;
export const _sessionAgentConfig: AssertWire<typeof sessionAgentConfigSchema, SessionAgentConfig> = true;
export const _sessionAgentConfigPartial: AssertWire<typeof sessionAgentConfigPartialSchema, SessionAgentConfigPartial> = true;
export const _permissionRule: AssertWire<typeof permissionRuleSchema, PermissionRule> = true;
export const _baseUpdateSessionProfile: AssertWire<typeof baseUpdateSessionProfileRequestSchema, UpdateSessionProfileRequest> = true;

export const _fileMeta: AssertWire<typeof fileMetaSchema, FileMeta> = true;
export const _modelCatalogItem: AssertWire<typeof modelCatalogItemSchema, ModelCatalogItem> = true;
export const _providerCatalogItem: AssertWire<typeof providerCatalogItemSchema, ProviderCatalogItem> = true;
export const _setDefaultModelResponse: AssertWire<typeof setDefaultModelResponseSchema, SetDefaultModelResponse> = true;
export const _refreshProviderModels: AssertWire<typeof refreshProviderModelsResponseSchema, RefreshProviderModelsResponse> = true;
export const _refreshOAuthProviderModels: AssertWire<typeof refreshOAuthProviderModelsResponseSchema, RefreshOAuthProviderModelsResponse> = true;

export const _authSummary: AssertWire<typeof authSummarySchema, AuthSummary> = true;
export const _managedProvider: AssertWire<typeof managedProviderSummarySchema, ManagedProviderSummary> = true;
export const _oauthFlowStart: AssertWire<typeof oauthFlowStartSchema, OAuthFlowStart> = true;
export const _oauthFlowSnapshot: AssertWire<typeof oauthFlowSnapshotSchema, OAuthFlowSnapshot> = true;
export const _oauthCancel: AssertWire<typeof oauthLoginCancelResponseSchema, OAuthLoginCancelResponse> = true;
export const _oauthLogout: AssertWire<typeof oauthLogoutResponseSchema, OAuthLogoutResponse> = true;
export const _oauthRegion: AssertWire<typeof oauthRegionResultSchema, OAuthRegionResult> = true;
export const _oauthTarget: AssertWire<typeof oauthWorkspaceTargetSchema, OAuthWorkspaceTarget> = true;
export const _oauthWorkspace: AssertWire<typeof oauthManagedWorkspaceSchema, OAuthManagedWorkspace> = true;
export const _oauthWorkspaces: AssertWire<typeof oauthManagedWorkspacesResultSchema, OAuthManagedWorkspacesResult> = true;
export const _oauthSwitch: AssertWire<typeof oauthWorkspaceSwitchResponseSchema, OAuthWorkspaceSwitchResponse> = true;
export const _oauthQuotaResetCard: AssertWire<typeof oauthQuotaResetCardSchema, OAuthQuotaResetCard> = true;
export const _oauthQuotaResetCards: AssertWire<typeof oauthQuotaResetCardsResultSchema, OAuthQuotaResetCardsResult> = true;
export const _oauthQuotaResetEligibility: AssertWire<typeof oauthQuotaResetCardEligibilityResultSchema, OAuthQuotaResetCardEligibilityResult> = true;
export const _oauthQuotaResetUse: AssertWire<typeof oauthQuotaResetCardUseResultSchema, OAuthQuotaResetCardUseResult> = true;

export const _fsBrowse: AssertWire<typeof fsBrowseResponseSchema, FsBrowseResponse> = true;
export const _fsHome: AssertWire<typeof fsHomeResponseSchema, FsHomeResponse> = true;
export const _fsEntry: AssertWire<typeof fsEntrySchema, FsEntry> = true;
export const _fsListReq: AssertWire<typeof fsListRequestSchema, FsListRequest> = true;
export const _fsListRes: AssertWire<typeof fsListResponseSchema, FsListResponse> = true;
export const _fsListManyReq: AssertWire<typeof fsListManyRequestSchema, FsListManyRequest> = true;
export const _fsListManyRes: AssertWire<typeof fsListManyResponseSchema, FsListManyResponse> = true;
export const _fsReadReq: AssertWire<typeof fsReadRequestSchema, FsReadRequest> = true;
export const _fsReadRes: AssertWire<typeof fsReadResponseSchema, FsReadResponse> = true;
export const _fsSearchReq: AssertWire<typeof fsSearchRequestSchema, FsSearchRequest> = true;
export const _fsSearchRes: AssertWire<typeof fsSearchResponseSchema, FsSearchResponse> = true;
export const _fsSuggestReq: AssertWire<typeof fsSuggestRequestSchema, FsSuggestRequest> = true;
export const _fsSuggestRes: AssertWire<typeof fsSuggestResponseSchema, FsSuggestResponse> = true;
export const _fsGrepReq: AssertWire<typeof fsGrepRequestSchema, FsGrepRequest> = true;
export const _fsGrepRes: AssertWire<typeof fsGrepResponseSchema, FsGrepResponse> = true;
export const _fsPullRequest: AssertWire<typeof fsPullRequestSchema, FsPullRequest> = true;
export const _fsPullRequestBatch: AssertWire<typeof fsPullRequestBatchResponseSchema, FsPullRequestBatchResponse> = true;
export const _fsGitStatusReq: AssertWire<typeof fsGitStatusRequestSchema, FsGitStatusRequest> = true;
export const _fsGitStatus: AssertWire<typeof fsGitStatusResponseSchema, FsGitStatusResponse> = true;
export const _fsGitRevisionReq: AssertWire<typeof fsGitRevisionRequestSchema, FsGitRevisionRequest> = true;
export const _fsGitRevisionRes: AssertWire<typeof fsGitRevisionResponseSchema, FsGitRevisionResponse> = true;
export const _fsDiffReq: AssertWire<typeof fsDiffRequestSchema, FsDiffRequest> = true;
export const _fsDiffRes: AssertWire<typeof fsDiffResponseSchema, FsDiffResponse> = true;

export const _pluginSandboxPermission: AssertWire<typeof pluginSandboxPermissionWireSchema, PluginSandboxPermission> = true;
export const _pluginPermissionScope: AssertWire<typeof pluginPermissionScopeWireSchema, PluginPermissionScope> = true;
export const _pluginTrustLevel: AssertWire<typeof pluginTrustLevelWireSchema, PluginTrustLevel> = true;
export const _pluginUiSettingType: AssertWire<(typeof pluginUiSettingWireSchema)['shape']['type'], PluginUiSettingType> = true;
export const _pluginHookEvent: AssertWire<(typeof pluginHookRegisterMessageSchema)['shape']['event'], HookEventType> = true;
