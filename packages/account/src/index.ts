export {
  DeviceCodeExpiredError,
  DeviceCodeTimeoutError,
  OAuthAccessDeniedError,
  OAuthConnectionError,
  OAuthError,
  OAuthUnauthorizedError,
  OAuthWorkspaceSwitchError,
  RetryableRefreshError,
} from './errors';
export type { OAuthWorkspaceSwitchErrorOptions } from './errors';

export {
  BUSINESS_MEMBERSHIP_REVOKED_CODES,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  describeManagedOAuthFailure,
  isBusinessMembershipRevokedCode,
} from './business-membership';
export type { BusinessMembershipRevokedCode, ManagedOAuthFailureInfo } from './business-membership';

export type {
  DeviceAuthorization,
  DeviceHeaders,
  KimiTokenIdentity,
  OAuthFlowConfig,
  OAuthStorageBackend,
  TokenInfo,
  TokenInfoWire,
} from './types';
export { tokenFromWire, tokenToWire } from './types';
export { isCompleteIdentity, workspaceKindOf } from './token-identity';
export type { KimiWorkspaceKind } from './token-identity';

export type { TokenStorage } from './storage';
export { FileTokenStorage } from './storage';

export type { DevicePollResult, RefreshOptions } from './oauth';
export {
  pollDeviceToken,
  refreshAccessToken,
  requestDeviceAuthorization,
  switchWorkspaceToken,
  WORKSPACE_SWITCH_GRANT_TYPE,
} from './oauth';

export type { LoginOptions, OAuthManagerOptions, OAuthRefreshOutcome } from './oauth-manager';
export { OAuthManager, defaultRefreshThreshold, newInstanceId } from './oauth-manager';

export {
  assertKimiHostIdentity,
  createKimiDefaultHeaders,
  createKimiDeviceHeaders,
  createKimiDeviceId,
  createKimiUserAgent,
  KIMI_CODE_CUSTOM_HEADERS_ENV,
  parseKimiCodeCustomHeaders,
  readKimiDeviceId,
  replaceUserAgentProduct,
} from './identity';
export type { KimiHostIdentity, KimiIdentityOptions } from './identity';

export { KIMI_CODE_FLOW_CONFIG } from './constants';
export { readApiErrorDetails, readApiErrorMessage, type ApiErrorDetails } from './api-error';

export {
  KIMI_REGION_MARKER_FILENAME,
  KIMI_REGION_PROFILES,
  kimiCdnContentUrl,
  kimiRegionLoginHosts,
  kimiRegionProfile,
  kimiRegionSchema,
  readKimiRegionMarker,
  resolveKimiRegion,
  resolveKimiRegionDetailed,
  resolveKimiRegionFromParts,
  resolveKimiRemoteControlAuth,
} from './region';
export type {
  KimiRegion,
  KimiRegionProfile,
  KimiRegionResolution,
  KimiRegionSource,
  KimiRemoteControlAuth,
  ResolveKimiRegionOptions,
  ResolveKimiRegionParts,
} from './region';

export { createKimiRegionResolver, decideKimiRegion } from './region-resolver';
export type {
  CreateKimiRegionResolverOptions,
  KimiRegionAuthRead,
  KimiRegionAuthSnapshot,
  KimiRegionCacheAction,
  KimiRegionDecideInput,
  KimiRegionDecision,
  KimiRegionResolver,
} from './region-resolver';

export { collectLocalRegionSignals, detectKimiRegionFromLocalSignals } from './region-local';
export type { LocalRegionDetection, LocalRegionSignals } from './region-local';

export {
  kimiCodeEnvBaseUrl,
  kimiCodeEnvOAuthHost,
  KIMI_CODE_OAUTH_KEY,
  KIMI_CODE_PROVIDER_NAME,
  managedOAuthRef,
  resolveKimiCodeBaseUrl,
  resolveKimiCodeLoginAuth,
  resolveKimiCodeOAuthKey,
  resolveKimiCodeOAuthRef,
  resolveKimiCodeRuntimeAuth,
} from './managed-kimi-code';
export {
  applyManagedApiKeyProviderModels,
  applyManagedKimiCodeLogoutConfig,
  applyManagedKimiCodeConfig,
  clearManagedKimiCodeConfig,
  fetchManagedKimiCodeModels,
  KIMI_CODE_PLATFORM_ID,
  ManagedKimiCodeModelsAuthError,
  provisionManagedKimiCodeConfig,
  toManagedModelAlias,
} from './managedModels';
export type {
  ManagedKimiEnv,
  ManagedKimiLoginAuth,
  ManagedKimiOAuthRef,
  ManagedKimiOAuthRefInput,
  ManagedKimiRuntimeAuth,
} from './managed-kimi-code';
export type {
  FetchManagedKimiCodeModelsOptions,
  ManagedKimiCodeApplyResult,
  ManagedKimiCodeCleanupResult,
  ManagedKimiCodeProtocol,
  ManagedKimiCodeModelInfo,
  ManagedKimiCodeProvisionResult,
  ManagedKimiConfigAdapter,
  ManagedKimiConfigShape,
  ProvisionManagedKimiCodeConfigOptions,
} from './managedModels';

export {
  fetchManagedUserInfo,
  kimiCodeUserInfoUrl,
  managedUserInfoPhoneSchema,
  managedUserInfoResultSchema,
  managedUserInfoSchema,
  parseManagedUserInfoPayload,
} from './managed-userinfo';
export type {
  FetchManagedUserInfoError,
  FetchManagedUserInfoResult,
  ManagedUserInfo,
  ManagedUserInfoPhone,
  ManagedUserInfoResult,
} from './managed-userinfo';

export {
  boosterWalletInfoSchema,
  fetchManagedUsage,
  formatDuration,
  isManagedKimiCodeBaseUrl,
  kimiCodeBaseUrl,
  kimiCodeUsageUrl,
  managedQuotaEntrySchema,
  managedQuotaSchema,
  managedQuotaUsagesSchema,
  managedUsageResultSchema,
  parseManagedUsagePayload,
} from './managed-usage';
export type {
  BoosterWalletInfo,
  FetchManagedUsageError,
  FetchManagedUsageResult,
  ManagedQuota,
  ManagedQuotaEntry,
  ManagedQuotaUsages,
  ManagedUsageResult,
} from './managed-usage';

export { fetchChatTitle, kimiCodeToolsUrl } from './managed-tools';
export type {
  FetchChatTitleError,
  FetchChatTitleOk,
  FetchChatTitleResult,
} from './managed-tools';

export {
  FEEDBACK_PRESIGN_TIMEOUT_MS,
  FEEDBACK_REQUEST_TIMEOUT_MS,
  feedbackActionUrl,
  fetchSubmitFeedback,
  fetchUpdateFeedback,
  kimiCodeFeedbackUrl,
} from './managed-feedback';
export type {
  FeedbackAction,
  FetchSubmitFeedbackError,
  FetchSubmitFeedbackOk,
  FetchSubmitFeedbackResult,
  SubmitFeedbackBody,
  UpdateFeedbackBody,
} from './managed-feedback';

export {
  FEEDBACK_COMPLETE_TIMEOUT_MS,
  fetchCompleteFeedbackUpload,
  fetchCreateFeedbackUploadUrl,
  kimiCodeFeedbackUploadCompleteUrl,
  kimiCodeFeedbackUploadUrl,
} from './managed-feedback-upload';
export type {
  CompleteFeedbackUploadBody,
  CreateFeedbackUploadUrlBody,
  CreateFeedbackUploadUrlResponse,
  FetchCompleteFeedbackUploadResult,
  FetchCreateFeedbackUploadUrlResult,
  FetchFeedbackUploadError,
} from './managed-feedback-upload';

export {
  applyOpenPlatformConfig,
  capabilitiesForModel,
  fetchOpenPlatformModels,
  filterModelsByPrefix,
  getOpenPlatformById,
  isOpenPlatformId,
  OPEN_PLATFORMS,
  OpenPlatformApiError,
} from './open-platform';
export type {
  ApplyOpenPlatformResult,
  OpenPlatformDefinition,
} from './open-platform';

export {
  allocateProviderRegistryId,
  applyCustomRegistryEntries,
  applyCustomRegistryProvider,
  capabilitiesFromCustomEntry,
  credentialEnvHints,
  CustomRegistryApiError,
  CUSTOM_REGISTRY_DEFAULT_CAPABILITIES,
  CUSTOM_REGISTRY_DEFAULT_MAX_CONTEXT,
  customRegistryReplacementKeys,
  fetchCustomRegistry,
  findProviderRegistryId,
  isReservedProviderId,
  providerRegistryEnvMissingMessage,
  providerRegistryIdOf,
  removeCustomRegistryEntries,
  removeCustomRegistryProvider,
  resolveProviderRegistryApiKey,
  syncProviderRegistryCredential,
  withProviderRegistryCredential,
} from './custom-registry';
export type {
  CustomRegistryModelEntry,
  CustomRegistryProviderEntry,
  CustomRegistryProviderType,
  CustomRegistryRemoval,
  CustomRegistryReplacementKeys,
  CustomRegistryRequest,
  CustomRegistryTarget,
  FetchCustomRegistryOptions,
  ManagedKimiProviderRegistry,
} from './custom-registry';

export {
  apiKeyEnvMissingMessage,
  credentialConflictMessage,
  declaredProviderCredential,
  reconcileProviderCredentialUpdate,
} from './provider-credential';
export type {
  DeclaredProviderCredential,
  ProviderCredentialReconciliation,
  ProviderCredentialUpdate,
  ProviderCredentialView,
  ProviderRegistryCredentialView,
} from './provider-credential';

export {
  activeBusinessWorkspaceName,
  buildManagedAccountProfile,
  fetchManagedAccountProfile,
  fetchManagedWorkspaces,
  formatBusinessWorkspaceName,
  kimiCodeWorkspacesUrl,
  parseManagedWorkspacesPayload,
  UNNAMED_BUSINESS_WORKSPACE_NAME,
} from './managed-workspaces';
export type {
  FetchManagedAccountProfileOk,
  FetchManagedWorkspacesError,
  FetchManagedWorkspacesOk,
  ManagedAccountProfile,
  ManagedAccountProfileResult,
  ManagedEndpointFetchOptions,
  ManagedWorkspace,
  ManagedWorkspacesResult,
  WorkspaceTarget,
} from './managed-workspaces';

export {
  fetchManagedQuotaResetCardEligibility,
  fetchManagedQuotaResetCards,
  fetchManagedQuotaResetCardUse,
  kimiCodeQuotaResetCardEligibilityUrl,
  kimiCodeQuotaResetCardsUrl,
  kimiCodeQuotaResetCardUseUrl,
  parseQuotaResetCard,
  parseQuotaResetCardEligibilityPayload,
  parseQuotaResetCardsPayload,
  parseQuotaResetCardUsePayload,
  resolveQuotaResetCardsBaseUrl,
} from './managed-quota-reset-cards';
export type {
  ManagedQuotaResetCardEligibilityResult,
  ManagedQuotaResetCardsError,
  ManagedQuotaResetCardsResult,
  ManagedQuotaResetCardUseResult,
  QuotaResetCard,
  QuotaResetCardEligibility,
  QuotaResetCardsFetchOptions,
  QuotaResetCardsPage,
  QuotaResetCardsQuery,
  QuotaResetCardStatus,
  QuotaResetCardUseOutcome,
  QuotaResetIneligibleReason,
} from './managed-quota-reset-cards';

export { KimiOAuthToolkit, resolveKimiTokenStorageName } from './toolkit';
export type {
  AuthManagedUsageResult,
  AuthManagedUserInfoResult,
  AuthProviderStatus,
  AuthStatus,
  BearerTokenProvider,
  KimiOAuthLoginOptions,
  KimiOAuthLoginResult,
  LoginGrant,
  KimiOAuthLogoutResult,
  KimiOAuthQuotaResetCardsListOptions,
  KimiOAuthQuotaResetCardsOptions,
  KimiOAuthTokenRef,
  KimiOAuthToolkitOptions,
  KimiOAuthWorkspaceOptions,
  KimiOAuthWorkspaceSwitchResult,
  WorkspaceGrant,
} from './toolkit';

export { refreshProviderModels } from './refreshProviderModels';
export type {
  ProviderChange,
  RefreshProviderHost,
  RefreshProviderOptions,
  RefreshProviderScope,
  RefreshResult,
} from './refreshProviderModels';

export type { OAuthTokenTransactionOptions } from './oauth-token-transaction';
export { OAuthTokenTransaction } from './oauth-token-transaction';

export {
  CLIENT_CONFIGS_PATH,
  RESOURCE_CONFIGS_PATH,
  ClientConfigClient,
} from './client-configs';
export type {
  ClientConfigEnvironment,
  ClientConfigFetchOptions,
} from './client-configs';
