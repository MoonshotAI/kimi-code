export { KimiHarness } from '#/kimi-harness';
export type { KimiHarnessEnvironmentOptions } from '#/kimi-harness';
export { Session } from '#/session';
export { KimiAuthFacade } from '#/auth';
export { SDKRpcClientBase } from '#/rpc';
export type { ConfigSectionChange } from '#/rpc';

export {
  applyCatalogProvider,
  catalogBaseUrl,
  catalogModelToAlias,
  catalogProviderModels,
  CatalogFetchError,
  RegistryImportError,
  DEFAULT_CATALOG_URL,
  fetchCatalog,
  inferWireType,
  loadBuiltInCatalog,
  resolveCatalogImport,
} from '#/catalog';
export type {
  ApplyCatalogProviderOptions,
  Catalog,
  CatalogImportInvalidReason,
  CatalogImportResolution,
  CatalogModel,
  CatalogProviderEntry,
  FetchCatalogOptions,
} from '#/catalog';

export {
  ErrorCodes,
  KimiError,
  type KimiErrorCode,
  type KimiErrorInfo,
  type KimiErrorOptions,
  type KimiErrorPayload,
  KIMI_ERROR_INFO,
  fromKimiErrorPayload,
  isKimiError,
  toKimiErrorPayload,
} from '#/errors';

export {
  configureDiagnosticLogs,
  flushDiagnosticLogs,
  flushDiagnosticLogsSync,
  log,
  redact,
  resolveGlobalLogPath,
} from '#/logging/index';
export {
  computeUpdateStatus,
  isMissingMarketplaceTokenError,
  isTrustedPluginMarketplaceUrl,
  KIMI_CODE_PLUGIN_MARKETPLACE_URL_ENV,
  parsePluginMarketplace,
  marketplaceEntryInstallableOnHost,
  marketplaceEntrySupportsClient,
  marketplaceEntryVisibleOnHost,
  pluginClientForIdentity,
  PLUGIN_MARKETPLACE_CLASSIFICATIONS,
  PLUGIN_MARKETPLACE_CLIENTS,
  PLUGIN_MARKETPLACE_TIERS,
  readPluginMarketplace,
  withLatestVersions,
} from '@moonshot-ai/agent-core-v2/features/plugin/app/marketplace';
export {
  isRemoteOrGitPluginSource,
} from '@moonshot-ai/agent-core-v2/features/plugin/app/source';
export { PluginAvailabilityStore } from '@moonshot-ai/agent-core-v2/features/plugin/app/availability';
export { resolveConfigPath, resolveKimiHome } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
export { formatApprovalReviewTitle } from '@moonshot-ai/agent-core-v2/features/interaction/approval';
export { DEFAULT_INIT_PROMPT } from '@moonshot-ai/agent-core-v2/features/sessionInit/profile/init';
export { sameDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
export type { LogContext, LogLevel, LogPayload, Logger } from '#/logging/index';

export { effectiveModelAlias, loadRuntimeConfigSafe } from '#/config/index';
export { limitAgentReplayByTurns } from '#/replay';
export { parseAgentFileText } from '@moonshot-ai/agent-core-v2/project/projectAgentProfileLoader/internal/agentFile';
export { resolveAgentPath } from '@moonshot-ai/agent-core-v2/project/projectAgentProfileLoader/internal/paths';

export { installGlobalProxyDispatcher } from '#/proxy';

export {
  buildImageCompressionCaption,
  gateImageFormatParts,
  IMAGE_BYTE_BUDGET,
  IMAGE_COMPRESSION_CAPTION_OPENING,
  MAX_IMAGE_EDGE_PX,
} from '@moonshot-ai/agent-core-v2/features/media/image-compress';
export {
  buildUnsupportedImageNotice,
  isModelAcceptedImageMime,
  normalizeImageMime,
  parseImageDataUrl,
} from '@moonshot-ai/agent-core-v2/features/media/image-format-policy';
export { compressBase64ForModel, compressImageForModel } from '#/image';
export type {
  CompressImageOptions,
  CompressImageResult,
  CompressBase64Result,
  ImageCompressionCaptionInput,
  ImageCompressionTelemetry,
  ImageLimitsReader,
} from '#/image';

export { BETA_MASTER_CONFIG_KEY, EXPERIMENTAL_PROFILES, MASTER_ENV } from '#/flag';
export type {
  BetaMasterSwitchSource,
  BetaMasterSwitchState,
  ExperimentalBucketConfig,
  ExperimentalEffectTiming,
  ExperimentalFeatureState,
  ExperimentalFlagMap,
  ExperimentalFlagSource,
  ExperimentalProfile,
  ExperimentalStage,
  ExperimentalSurface,
  FlagDefinition,
  FlagDefinitionInput,
  FlagId,
  FlagSurface,
} from '#/flag';

export type {
  CreatedWorktree,
  CreateWorktreeInput,
  CreateWorktreeOptions,
  InspectWorktreeRemovalInput,
  KimiWorktree,
  RemoveWorktreeInput,
  WorkLocation,
  WorktreeCreateEvent,
  WorktreeCreateStep,
  WorktreeListing,
  WorktreeRemovalCheck,
} from '#/worktree';

export {
  buildDaemonFileUrl,
  buildMediaPathTag,
  isDaemonFileUrl,
  matchSingleMediaPathTag,
  mediaExtensionForMime,
  parseDaemonFileUrl,
} from '@moonshot-ai/agent-core-v2/features/media/mediaRef';
export type {
  DaemonFileRef,
  MediaKind,
} from '@moonshot-ai/agent-core-v2/features/media/mediaRef';

export type {
  FeedbackAttachmentLevel,
  FeedbackAvailability,
  FeedbackSessionPreview,
  FeedbackSubmitInput,
  FeedbackSubmitResult,
} from '@moonshot-ai/agent-core-v2/features/feedback/feedback';
export type {
  KimiAuthLoginResult,
  KimiAuthLogoutResult,
  KimiAuthWorkspaceSwitchResult,
} from '#/auth';
export {
  BUSINESS_MEMBERSHIP_REVOKED_CODES,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
} from '@moonshot-ai/kimi-code-account';
export type {
  BusinessMembershipRevokedCode,
  ManagedAccountProfile,
  ManagedAccountProfileResult,
  ManagedWorkspace,
  ManagedWorkspacesResult,
  WorkspaceTarget,
} from '@moonshot-ai/kimi-code-account';

export * from '#/events';
export type * from '#/types';
