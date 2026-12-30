import type {
  AgentFeedMessage,
  Envelope,
  PageResponse,
  agentEventMessageSchema,
  agentStateSchema,
  approvalResponseSchema,
  archiveSessionResponseSchema,
  authSummarySchema,
  batchSessionsResponseSchema,
  capabilityInstallProgressSchema,
  capabilityStatusSchema,
  catalogModelItemSchema,
  catalogProviderItemSchema,
  checkProjectPathAccessResponseSchema,
  configResponseSchema,
  contextEventMessageSchema,
  createProviderModelSchema,
  createProviderRequestSchema,
  deleteSessionResponseSchema,
  fetchProviderModelsResponseSchema,
  fileContentSchema,
  fileMetaSchema,
  fsBrowseEntrySchema,
  fsBrowseResponseSchema,
  fsEntrySchema,
  fsGitStatusBatchResponseSchema,
  fsGitStatusResponseSchema,
  fsHomeResponseSchema,
  fsKindSchema,
  fsPullRequestBatchResponseSchema,
  fsPullRequestLookupStatusSchema,
  fsPullRequestSchema,
  fsPullRequestStatusSchema,
  getProviderResponseSchema,
  getProjectMemoryResponseSchema,
  gitBranchSchema,
  goalEventMessageSchema,
  goalStateSchema,
  hostSnapshotSchema,
  hostTestResultSchema,
  hostWireObjectSchema,
  imageContentSchema,
  imageSourceSchema,
  importCatalogProviderResponseSchema,
  importCustomRegistryResponseSchema,
  inspectWorktreesResponseSchema,
  interactionEventMessageSchema,
  listProjectsResponseSchema,
  listSessionThreadsResponseSchema,
  listSessionsFlatResponseSchema,
  listSessionsGroupedResponseSchema,
  listWorkspacesResponseSchema,
  listWorktreesResponseSchema,
  lookupWorktreeResponseSchema,
  managedProviderSummarySchema,
  mcpServerAuthBeginResultSchema,
  mcpServerAuthStatusSchema,
  mcpServerInspectionSchema,
  mcpServerLocatorSchema,
  messageContentSchema,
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
  pendingProjectMessageSchema,
  pingMessageSchema,
  listPluginsResponseSchema,
  pluginBackendCallResponseSchema,
  pluginBackendInfoSchema,
  pluginCapabilitiesSchema,
  pluginDiagnosticReportResponseSchema,
  pluginFsListResponseSchema,
  pluginFsMutationResponseSchema,
  pluginFsReadResponseSchema,
  pluginInfoSchema,
  pluginKvGetResponseSchema,
  pluginKvListResponseSchema,
  pluginCustomMarketplaceSchema,
  pluginCustomMarketplacesResponseSchema,
  pluginMarketplaceEntrySchema,
  pluginMarketplaceResponseSchema,
  pluginMcpServerInfoSchema,
  pluginMcpToolCallResponseSchema,
  pluginNetFetchResponseSchema,
  pluginPackageExportResponseSchema,
  pluginSkillInfoSchema,
  pluginStaticAgentInfoSchema,
  pluginSummarySchema,
  projectChangeAreaSchema,
  roleFieldChangeSchema,
  putProjectRoleResponseSchema,
  projectFolderEntrySchema,
  listProjectFileEntriesResponseSchema,
  listProjectToolsResponseSchema,
  searchProjectFilesResponseSchema,
  projectUsageSchema,
  projectDailyUsageSchema,
  continueSessionThreadsResponseSchema,
  deleteSessionThreadResponseSchema,
  sendNowResponseSchema,
  projectWorktreeSchema,
  projectRepoInfoSchema,
  projectCloneCheckSchema,
  projectCloneStateSchema,
  projectWorktreesResponseSchema,
  worktreeLossCheckSchema,
  forgetProjectWorktreesResponseSchema,
  inspectProjectWorktreesResponseSchema,
  removeProjectWorktreesResponseSchema,
  leaveProjectWorktreesOnBranchResponseSchema,
  projectMergePreviewSchema,
  mergeProjectThreadsResponseSchema,
  projectFreeSpacePlanSchema,
  projectScriptStateSchema,
  listProjectScriptsResponseSchema,
  projectDetailSchema,
  projectFileSchema,
  projectMemoryEntrySchema,
  projectOutputSchema,
  projectRoleSchema,
  projectSessionActionResponseSchema,
  projectSummarySchema,
  projectThreadSchema,
  pluginUiGovernanceWireSchema,
  pluginUiManifestWireSchema,
  pluginUiPermissionsWireSchema,
  pluginUiSettingWireSchema,
  pluginWorkspaceGitStatusResponseSchema,
  pluginWorkspaceListFilesResponseSchema,
  pluginWorkspaceReadTextResponseSchema,
  pluginWorktreeCheckMergedResponseSchema,
  registerPluginProviderResponseSchema,
  resolvedPluginSettingsResponseSchema,
  unregisterPluginProviderResponseSchema,
  promptSkillActivationSchema,
  promptSteerResultSchema,
  promptSubmissionSchema,
  promptSubmitResultSchema,
  providerCatalogItemSchema,
  providerCollectionActionBodySchema,
  pendingInteractionSchema,
  providerConfigResponseSchema,
  pushEventSchema,
  questionAnswerSchema,
  questionItemSchema,
  questionOptionSchema,
  questionResponseSchema,
  queueEventMessageSchema,
  queuedInputSchema,
  refreshProviderModelsResponseSchema,
  removeWorktreeResponseSchema,
  replaceProviderRequestSchema,
  replaceProviderResponseSchema,
  sessionCancelResponseSchema,
  sessionGitSchema,
  sessionIdProjectionSchema,
  sessionPullRequestSchema,
  sessionRatingRequestSchema,
  sessionRatingResultSchema,
  sessionSchema,
  sessionWarningSchema,
  sessionWarningsResponseSchema,
  sessionWorkspaceGroupSchema,
  sessionWorktreeSchema,
  skillEntrySchema,
  skillFileContentSchema,
  skillFileEntrySchema,
  sshConfigHostsResponseSchema,
  takeoverSessionResponseSchema,
  taskEventMessageSchema,
  taskListMessageSchema,
  taskStateSchema,
  todoEventMessageSchema,
  videoContentSchema,
  worktreeBaseSchema,
  worktreeHeldPromptSchema,
  worktreeRiskSchema,
  worktreeSchema,
  worktreeSessionRefSchema,
  worktreeSetupFailureSchema,
  worktreeSetupRequestSchema,
  worktreeSetupSchema,
  worktreeSetupStepKindSchema,
  worktreeSetupStepSchema,
  worktreeUnavailableReasonSchema,
  workspaceFsMkdirResponseSchema,
  workspaceGitBranchesResponseSchema,
  z,
} from '@moonshot-ai/kap-server/contract';

export type WireEnvelope<T> = Envelope<T>;

export type WirePage<T> = PageResponse<T>;

export type WireSessionsPage = Omit<z.infer<typeof listSessionsFlatResponseSchema>, 'items' | 'next_page_token'> & {
  items: WireSession[];
  next_page_token?: string | null;
};

export type WireSessionIdsPage = Omit<z.infer<typeof listSessionsFlatResponseSchema>, 'items' | 'next_page_token'> & {
  items: z.infer<typeof sessionIdProjectionSchema>[];
  next_page_token?: string | null;
};

export type WireSessionGroup = Omit<z.infer<typeof sessionWorkspaceGroupSchema>, 'sessions'> & {
  sessions: WireSession[];
};

export type WireSessionGroupsPage = Omit<z.infer<typeof listSessionsGroupedResponseSchema>, 'groups' | 'next_page_token'> & {
  groups: WireSessionGroup[];
  next_page_token?: string | null;
};

export type WireBatchSessionResponse = z.infer<typeof batchSessionsResponseSchema>;

export type WireSessionPullRequest = z.infer<typeof sessionPullRequestSchema>;

export type WireSessionGit = z.infer<typeof sessionGitSchema>;

export type WireSession = Omit<z.infer<typeof sessionSchema>, 'worktree'> & {
  worktree?: WireSessionWorktree;
};

export type WireWorktreeBase = z.infer<typeof worktreeBaseSchema>;

export type WireWorktreeSetupRequest = z.infer<typeof worktreeSetupRequestSchema>;

export type WireWorktreeSetupStepKind = z.infer<typeof worktreeSetupStepKindSchema>;

export type WireWorktreeSetupStep = z.infer<typeof worktreeSetupStepSchema>;

export type WireWorktreeSetupFailure = z.infer<typeof worktreeSetupFailureSchema>;

export type WireWorktreeSetup = z.infer<typeof worktreeSetupSchema>;

export type WireSessionWorktree = Omit<z.infer<typeof sessionWorktreeSchema>, 'held_prompt'> & {
  held_prompt?: WireWorktreeHeldPrompt;
};

export type WireWorktreeHeldPrompt = Omit<z.infer<typeof worktreeHeldPromptSchema>, 'content'> & {
  content: WireMessageContent[];
};

export type WireSkillRef = z.infer<typeof promptSkillActivationSchema>;

export type WireWorktreeSessionRef = z.infer<typeof worktreeSessionRefSchema>;

export type WireWorktree = z.infer<typeof worktreeSchema>;

export type WireWorktreeRisk = z.infer<typeof worktreeRiskSchema>;

export type WireGitBranch = z.infer<typeof gitBranchSchema>;

export type WireWorktreeUnavailableReason = z.infer<typeof worktreeUnavailableReasonSchema>;

export type WireWorkspaceGitBranches = z.infer<typeof workspaceGitBranchesResponseSchema>;

export type WireListWorktreesResponse = z.infer<typeof listWorktreesResponseSchema>;

export type WireInspectWorktreesResponse = z.infer<typeof inspectWorktreesResponseSchema>;

export type WireRemoveWorktreeResponse = z.infer<typeof removeWorktreeResponseSchema>;

export type WireLookupWorktreeResponse = z.infer<typeof lookupWorktreeResponseSchema>;

export type WireDeleteSessionResponse = z.infer<typeof deleteSessionResponseSchema>;

export type WirePullRequest = z.infer<typeof fsPullRequestSchema>;

export type WirePullRequestStatus = z.infer<typeof fsPullRequestStatusSchema>;

export type WireGitStatusResult = z.infer<typeof fsGitStatusResponseSchema>;

export type WireGitStatusBatchResult = z.infer<typeof fsGitStatusBatchResponseSchema>;

export type WirePullRequestLookupStatus = z.infer<typeof fsPullRequestLookupStatusSchema>;

export type WirePullRequestBatchResult = z.infer<typeof fsPullRequestBatchResponseSchema>;

export type WireSessionRatingResult = z.infer<typeof sessionRatingResultSchema>;

export type WireSessionRatingReport = Exclude<z.infer<typeof sessionRatingRequestSchema>, { op: 'evaluate' }>;

export type WireSessionWarning = z.infer<typeof sessionWarningSchema>;

export type WireSessionWarningsResponse = z.infer<typeof sessionWarningsResponseSchema>;

export type WireWorkspace = z.infer<typeof listWorkspacesResponseSchema>['items'][number];

export type WireFsBrowseEntry = z.infer<typeof fsBrowseEntrySchema>;

export type WireFsBrowseResult = z.infer<typeof fsBrowseResponseSchema>;

export type WireFsHomeResult = z.infer<typeof fsHomeResponseSchema>;

export type WireFsMkdirResult = z.infer<typeof workspaceFsMkdirResponseSchema>;

export type WireImageSource = Exclude<z.infer<typeof imageSourceSchema>, { kind: 'path' }>;

export type WireFileContent = Omit<z.infer<typeof fileContentSchema>, 'file_id' | 'name' | 'media_type' | 'size'> & {
  file_id: string;
  name: string;
  media_type: string;
  size: number;
};

export type WireMessageContent =
  | Exclude<z.infer<typeof messageContentSchema>, { type: 'image' | 'video' | 'file' }>
  | (Omit<z.infer<typeof imageContentSchema>, 'source'> & { source: WireImageSource })
  | (Omit<z.infer<typeof videoContentSchema>, 'source'> & { source: WireImageSource })
  | WireFileContent;

export type WirePromptSubmission = Omit<z.infer<typeof promptSubmissionSchema>, 'content'> & {
  content: WireMessageContent[];
};

export type WirePromptSubmitResult = z.infer<typeof promptSubmitResultSchema>;

export type WirePromptSteerResult = z.infer<typeof promptSteerResultSchema>;

export type WireApprovalResponse = z.infer<typeof approvalResponseSchema>;

export type WireQuestionOption = z.infer<typeof questionOptionSchema>;

export type WireQuestionItem = z.infer<typeof questionItemSchema>;

export type WireQuestionAnswer = z.infer<typeof questionAnswerSchema>;

export type WireQuestionResponse = z.infer<typeof questionResponseSchema>;

export type WireInteraction = z.infer<typeof interactionEventMessageSchema>;

export type WirePendingInteraction = z.infer<typeof pendingInteractionSchema>;

export type WireTaskState = z.infer<typeof taskStateSchema>;

export type WireTaskEvent = z.infer<typeof taskEventMessageSchema>;

export type WireTaskList = z.infer<typeof taskListMessageSchema>;

export type WireAgentState = z.infer<typeof agentStateSchema>;

export type WireAgentStateFrame = z.infer<typeof agentEventMessageSchema>;

export type WireContextFrame = z.infer<typeof contextEventMessageSchema>;

export type WireGoalState = z.infer<typeof goalStateSchema>;

export type WireGoalFrame = z.infer<typeof goalEventMessageSchema>;

export type WireTodoFrame = z.infer<typeof todoEventMessageSchema>;

export type WireQueuedInput = Omit<z.infer<typeof queuedInputSchema>, 'content'> & {
  content?: WireMessageContent[];
};

export type WireQueueFrame = Omit<z.infer<typeof queueEventMessageSchema>, 'inputs'> & {
  inputs: WireQueuedInput[];
};

export type WireAgentFeedFrame = Exclude<AgentFeedMessage, { type: 'queue' }> | WireQueueFrame;

export type WireFsKind = z.infer<typeof fsKindSchema>;

export type WireFsEntry = z.infer<typeof fsEntrySchema>;

export type WireModel = z.infer<typeof modelCatalogItemSchema>;

export type WireProvider = z.infer<typeof providerCatalogItemSchema>;

export type WireProviderDetail = z.infer<typeof getProviderResponseSchema>;

export type WireProviderRefreshResult = z.infer<typeof refreshProviderModelsResponseSchema>;

export type WireCreateProviderModel = z.infer<typeof createProviderModelSchema>;

export type WireCreateProviderRequest = z.infer<typeof createProviderRequestSchema>;

export type WireUpdateProviderRequest = z.infer<typeof replaceProviderRequestSchema>;

export type WireUpdateProviderResult = z.infer<typeof replaceProviderResponseSchema>;

export type WireCatalogModel = z.infer<typeof catalogModelItemSchema>;

export type WireCatalogProvider = z.infer<typeof catalogProviderItemSchema>;

export type WireImportCatalogProviderRequest = Omit<z.infer<typeof providerCollectionActionBodySchema>, 'catalog_id'> & {
  catalog_id: string;
};

export type WireImportCatalogProviderResult = z.infer<typeof importCatalogProviderResponseSchema>;

export type WireImportCustomRegistryRequest = Omit<z.infer<typeof providerCollectionActionBodySchema>, 'url'> & {
  url: string;
};

export type WireImportCustomRegistryResult = z.infer<typeof importCustomRegistryResponseSchema>;

export type WireFetchProviderModelsResult = z.infer<typeof fetchProviderModelsResponseSchema>;

export type WireConfigProvider = z.infer<typeof providerConfigResponseSchema>;

export type WireConfig = z.infer<typeof configResponseSchema>;

export type WireHostDefinition = z.infer<typeof hostWireObjectSchema>;

export type WireHost = z.infer<typeof hostSnapshotSchema>;

export type WireHostTestResult = z.infer<typeof hostTestResultSchema>;

export type WireSshConfigHosts = z.infer<typeof sshConfigHostsResponseSchema>;

export type WireManagedProvider = z.infer<typeof managedProviderSummarySchema>;

export type WireAuthResult = z.infer<typeof authSummarySchema>;

export type WireOAuthLoginStartResult = z.infer<typeof oauthFlowStartSchema>;

export type WireOAuthLoginPollResult = z.infer<typeof oauthFlowSnapshotSchema>;

export type WireOAuthCancelResult = z.infer<typeof oauthLoginCancelResponseSchema>;

export type WireLogoutResult = z.infer<typeof oauthLogoutResponseSchema>;

export type WireOAuthRegionResult = z.infer<typeof oauthRegionResultSchema>;

export type WireManagedWorkspace = z.infer<typeof oauthManagedWorkspaceSchema>;

export type WireManagedWorkspacesResult = z.infer<typeof oauthManagedWorkspacesResultSchema>;

export type WireWorkspaceSwitchResult = z.infer<typeof oauthWorkspaceSwitchResponseSchema>;

export type WireQuotaResetCard = z.infer<typeof oauthQuotaResetCardSchema>;

export type WireQuotaResetCardsResult = z.infer<typeof oauthQuotaResetCardsResultSchema>;

export type WireQuotaResetCardEligibilityResult = z.infer<
  typeof oauthQuotaResetCardEligibilityResultSchema
>;

export type WireQuotaResetCardUseResult = z.infer<typeof oauthQuotaResetCardUseResultSchema>;

export type WireFileMeta = z.infer<typeof fileMetaSchema>;

export type WireServerFrame =
  | WirePing
  | WireEvent;

export type WirePing = z.infer<typeof pingMessageSchema>;

export type WireCapabilityInstallProgress = z.infer<typeof capabilityInstallProgressSchema>;

export type WireCapabilityStatus = z.infer<typeof capabilityStatusSchema>;

export type WireSkillEntry = z.infer<typeof skillEntrySchema>;
export type WireSkillFileEntry = z.infer<typeof skillFileEntrySchema>;
export type WireSkillFileContent = z.infer<typeof skillFileContentSchema>;

export type WirePluginSummary = z.infer<typeof pluginSummarySchema>;

export type WireListPluginsResponse = z.infer<typeof listPluginsResponseSchema>;

export type WirePluginInfo = z.infer<typeof pluginInfoSchema>;

export type WirePluginSkillInfo = z.infer<typeof pluginSkillInfoSchema>;

export type WirePluginStaticAgentInfo = z.infer<typeof pluginStaticAgentInfoSchema>;

export type WirePluginMcpServerInfo = z.infer<typeof pluginMcpServerInfoSchema>;

export type WirePluginBackendInfo = z.infer<typeof pluginBackendInfoSchema>;

export type WirePluginCapabilities = z.infer<typeof pluginCapabilitiesSchema>;

export type WirePluginMarketplaceEntry = z.infer<typeof pluginMarketplaceEntrySchema>;

export type WirePluginMarketplaceResponse = z.infer<typeof pluginMarketplaceResponseSchema>;

export type WirePluginCustomMarketplacesResponse = z.infer<
  typeof pluginCustomMarketplacesResponseSchema
>;

export type WireCustomPluginMarketplace = z.infer<typeof pluginCustomMarketplaceSchema>;

export type WirePluginUiPermissions = z.infer<typeof pluginUiPermissionsWireSchema>;

export type WirePluginUiSetting = z.infer<typeof pluginUiSettingWireSchema>;

export type WirePluginUiManifest = z.infer<typeof pluginUiManifestWireSchema>;

export type WirePluginUiGovernance = z.infer<typeof pluginUiGovernanceWireSchema>;

export type WireResolvedPluginSettings = z.infer<typeof resolvedPluginSettingsResponseSchema>;

export type WirePluginKvList = z.infer<typeof pluginKvListResponseSchema>;

export type WirePluginKvGet = z.infer<typeof pluginKvGetResponseSchema>;

export type WirePluginFsReadResponse = z.infer<typeof pluginFsReadResponseSchema>;

export type WirePluginFsMutationResponse = z.infer<typeof pluginFsMutationResponseSchema>;

export type WirePluginFsListResponse = z.infer<typeof pluginFsListResponseSchema>;

export type WirePluginWorktreeCheckMergedResponse = z.infer<typeof pluginWorktreeCheckMergedResponseSchema>;

export type WirePluginWorkspaceGitStatusResponse = z.infer<typeof pluginWorkspaceGitStatusResponseSchema>;

export type WirePluginWorkspaceListFilesResponse = z.infer<typeof pluginWorkspaceListFilesResponseSchema>;

export type WirePluginWorkspaceReadTextResponse = z.infer<typeof pluginWorkspaceReadTextResponseSchema>;

export type WirePluginDiagnosticReportResponse = z.infer<typeof pluginDiagnosticReportResponseSchema>;

export type WirePluginMcpToolCallResponse = z.infer<typeof pluginMcpToolCallResponseSchema>;

export type WirePluginBackendCallResponse = z.infer<typeof pluginBackendCallResponseSchema>;

export type WireRegisterPluginProviderResponse = z.infer<typeof registerPluginProviderResponseSchema>;

export type WireUnregisterPluginProviderResponse = z.infer<typeof unregisterPluginProviderResponseSchema>;

export type WirePluginNetFetchResponse = z.infer<typeof pluginNetFetchResponseSchema>;

export type WirePluginPackageExportResponse = z.infer<typeof pluginPackageExportResponseSchema>;

export type WireMcpAuthStatus = z.infer<typeof mcpServerAuthStatusSchema>;

export type WireMcpServerAuthInspection = z.infer<typeof mcpServerInspectionSchema>;

export type WireMcpServerLocator = z.infer<typeof mcpServerLocatorSchema>;

export type WireMcpAuthBeginResult = z.infer<typeof mcpServerAuthBeginResultSchema>;

export interface WireMcpEntry {
  name: string;
  source: 'custom' | 'plugin' | 'managed';
  scope: 'global' | 'project';
  config_path?: string;
  project_id?: string;
  project_dir?: string;
  plugin?: { id: string; name: string };
  description?: string;
  transport: 'stdio' | 'http' | 'sse';
  summary: string;
  enabled: boolean;
  editable: boolean;
  managed: boolean;
  overridden_by?: { source: 'managed' };
}

export type WireMcpEditTarget =
  | { scope: 'global' }
  | { scope: 'project'; project_id: string };

export interface WireMcpEntryContent {
  name: string;
  scope: 'global' | 'project';
  config_path: string;
  entry: Record<string, unknown>;
}

export interface WireMcpParseResult {
  servers: { name: string; transport: 'stdio' | 'http' | 'sse'; entry: Record<string, unknown> }[];
  errors: {
    server?: string;
    code: 'invalid-json' | 'empty' | 'missing-name' | 'missing-field' | 'unknown-type' | 'unsupported-type' | 'invalid-value';
    field?: string;
    message: string;
  }[];
}

export interface WireMcpTestResult {
  status: 'connected' | 'needs-auth' | 'failed';
  message: string;
  tool_count?: number;
}

export type WireSessionCancelResult = z.infer<typeof sessionCancelResponseSchema>;

export type WireArchiveResult = z.infer<typeof archiveSessionResponseSchema>;

export type WireProjectFile = z.infer<typeof projectFileSchema>;
export type WireProjectOutput = z.infer<typeof projectOutputSchema>;
export type WireProjectMemoryEntry = z.infer<typeof projectMemoryEntrySchema>;
export type WireProjectMemoryDetail = z.infer<typeof getProjectMemoryResponseSchema>;
export type WireProjectRole = z.infer<typeof projectRoleSchema>;
export type WireProjectSummary = z.infer<typeof projectSummarySchema>;
export type WireProjectDetail = z.infer<typeof projectDetailSchema>;
export type WireProjectChangeArea = z.infer<typeof projectChangeAreaSchema>;
export type WireListProjectsResponse = z.infer<typeof listProjectsResponseSchema>;
export type WireProjectSessionActionResponse = Omit<
  z.infer<typeof projectSessionActionResponseSchema>,
  'session'
> & {
  session: WireSession;
};
export type WireProjectThread = z.infer<typeof projectThreadSchema>;
export interface WireProjectModelFallback {
  setting: 'coordinator_model' | 'default_thread_model' | 'role_model';
  requested: string;
  used?: string;
  dropped_thinking?: string;
}
export type WireCreatedProjectThread = WireProjectThread & { model_fallback?: WireProjectModelFallback };
export type WirePendingProjectMessage = z.infer<typeof pendingProjectMessageSchema>;
export type WireListSessionThreadsResponse = z.infer<typeof listSessionThreadsResponseSchema>;
export type WireCheckProjectPathAccessResponse = z.infer<typeof checkProjectPathAccessResponseSchema>;
export type WireRoleFieldChange = z.infer<typeof roleFieldChangeSchema>;
export type WirePutProjectRoleResponse = z.infer<typeof putProjectRoleResponseSchema>;
export type WireProjectFolderEntry = z.infer<typeof projectFolderEntrySchema>;
export type WireListProjectToolsResponse = z.infer<typeof listProjectToolsResponseSchema>;
export type WireListProjectFileEntriesResponse = z.infer<typeof listProjectFileEntriesResponseSchema>;
export type WireSearchProjectFilesResponse = z.infer<typeof searchProjectFilesResponseSchema>;
export type WireProjectUsage = z.infer<typeof projectUsageSchema>;
export type WireProjectDailyUsage = z.infer<typeof projectDailyUsageSchema>;
export type WireContinueSessionThreadsResponse = z.infer<typeof continueSessionThreadsResponseSchema>;
export type WireDeleteSessionThreadResponse = z.infer<typeof deleteSessionThreadResponseSchema>;
export type WireSendNowResponse = z.infer<typeof sendNowResponseSchema>;
export type WireProjectWorktree = z.infer<typeof projectWorktreeSchema>;
export type WireProjectRepoInfo = z.infer<typeof projectRepoInfoSchema>;
export type WireProjectCloneCheck = z.infer<typeof projectCloneCheckSchema>;
export type WireProjectClone = z.infer<typeof projectCloneStateSchema>;
export type WireProjectWorktreesResponse = z.infer<typeof projectWorktreesResponseSchema>;
export type WireWorktreeLossCheck = z.infer<typeof worktreeLossCheckSchema>;
export type WireInspectProjectWorktreesResponse = z.infer<typeof inspectProjectWorktreesResponseSchema>;
export type WireRemoveProjectWorktreesResponse = z.infer<typeof removeProjectWorktreesResponseSchema>;
export type WireForgetProjectWorktreesResponse = z.infer<typeof forgetProjectWorktreesResponseSchema>;
export type WireLeaveProjectWorktreesOnBranchResponse = z.infer<typeof leaveProjectWorktreesOnBranchResponseSchema>;
export type WireProjectMergePreview = z.infer<typeof projectMergePreviewSchema>;
export type WireMergeProjectThreadsResponse = z.infer<typeof mergeProjectThreadsResponseSchema>;
export type WireProjectFreeSpacePlan = z.infer<typeof projectFreeSpacePlanSchema>;
export type WireProjectScriptState = z.infer<typeof projectScriptStateSchema>;
export type WireListProjectScriptsResponse = z.infer<typeof listProjectScriptsResponseSchema>;

export type WireTakeoverSessionResponse = z.infer<typeof takeoverSessionResponseSchema>;

export type WireEvent = z.infer<typeof pushEventSchema> | { type: string; event_created_at: string };
