export { removeProviderFromConfig } from './v2/config-mapper';
import type { KimiHarnessEnvironmentOptions } from '#/kimi-harness';
export { KimiHarness } from '#/kimi-harness';
export type { KimiHarnessEnvironmentOptions, KimiHarnessRuntimeOptions } from '#/kimi-harness';
export { Session } from '#/session';
export { KimiAuthFacade } from '#/auth';
export { createKimiHarness, SDKRpcClientV2, type SDKRpcClientV2Options } from '#/sdk-rpc-client-v2';
export {
  createKimiConfigRpc,
  KimiConfigRpcClient,
  type KimiConfigRpc,
  type KimiConfigValidationIssue,
  type KimiConfigValidationPathSegment,
  type ResolveKimiConfigPathInput,
  type ValidateKimiConfigTomlInput,
} from '#/config-rpc';
export { SDKRpcClientBase } from '#/rpc';
export type { ConfigSectionChange } from '#/rpc';
export { KimiForCodingProvider } from '#/kimi-code-model-provider';
export type { KimiForCodingProviderOptions } from '#/kimi-code-model-provider';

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
  configureDiagnosticLogging,
  flushDiagnosticLogs,
  flushDiagnosticLogsSync,
  onDiagnosticLogFailure,
  log,
  redact,
  resolveGlobalLogPath,
} from '#/logging/index';
export { KIMI_NODE_FALLBACK_SUBCOMMAND, resolveKimiHome } from '@moonshot-ai/agent-core-v2';
export {
  ProbeShellNotFoundError,
  SHELL_PAYLOAD_MANIFEST,
  ShellPayloadStatusCorruptError,
  type ShellPayloadKind,
  type ShellPayloadPin,
  type ShellPayloadStatus,
  type ShellPayloadVerifyResult,
  type PowerShellExecutable,
  type PowerShellExecutableKind,
  ShellPayloadExtractError,
  ShellPayloadIntegrityError,
  type ShellPayloadArchiveDownload,
  findShellPayloadPin,
  probeHostEnvironmentFromNode,
  readShellPayloadStatus,
  resolvePowerShellExecutable,
  resolveShellPayloadHome,
  shellPayloadExePath,
  shellPayloadInstallDir,
  shellPayloadPinOf,
  shellPayloadsDir,
  verifyShellPayload,
  applyDownloadMirror,
  createWindowsShellProvisionDeps,
  downloadShellPayloadArchive,
  provisionShellPayload,
  resolveDownloadCandidates,
} from '@moonshot-ai/agent-core-v2';
export type { LogContext, LogLevel, LogPayload, Logger } from '#/logging/index';

export { effectiveModelAlias, loadRuntimeConfigSafe } from '#/config/index';
export { resolveConfigPath } from '@moonshot-ai/agent-core-v2';
export { sameDir } from '@moonshot-ai/agent-core-v2';
export { limitAgentReplayByTurns } from '#/replay';
export { normalizeThinkingTags } from '@moonshot-ai/agent-core-v2';
export { parseAgentFileText, resolveAgentPath } from '@moonshot-ai/agent-core-v2';
export { SECONDARY_DERIVED_MODEL_ALIAS } from '#/config/index';

export { installGlobalProxyDispatcher } from '#/proxy';

export {
  buildImageCompressionCaption,
  buildUnsupportedImageNotice,
  gateImageFormatParts,
  isModelAcceptedImageMime,
  normalizeImageMime,
  parseImageDataUrl,
  persistOriginalImage,
  sessionMediaOriginalsDir,
  IMAGE_BYTE_BUDGET,
  MAX_IMAGE_EDGE_PX,
} from '@moonshot-ai/agent-core-v2';
export { compressBase64ForModel, compressImageForModel, ImageLimits } from '#/image';
export type {
  CompressImageOptions,
  CompressImageResult,
  CompressBase64Result,
  ImageCompressionCaptionInput,
  ImageCompressionTelemetry,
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
  parseDaemonFileUrl,
} from '@moonshot-ai/agent-core-v2/agent/media/mediaRef';
export type { DaemonFileRef, MediaKind } from '@moonshot-ai/agent-core-v2/agent/media/mediaRef';

export type {
  FeedbackAttachmentLevel,
  FeedbackAvailability,
  FeedbackSessionPreview,
  FeedbackSubmitInput,
  FeedbackSubmitResult,
} from '@moonshot-ai/agent-core-v2/app/auth/feedback';
export type {
  KimiAuthLoginResult,
  KimiAuthLogoutResult,
  KimiAuthWorkspaceSwitchResult,
} from '#/auth';
export {
  BUSINESS_MEMBERSHIP_REVOKED_CODES,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
} from '@moonshot-ai/kimi-code-oauth';
export type {
  BusinessMembershipRevokedCode,
  ManagedAccountProfile,
  ManagedAccountProfileResult,
  ManagedWorkspace,
  ManagedWorkspacesResult,
  WorkspaceTarget,
} from '@moonshot-ai/kimi-code-oauth';

export * from '#/events';
export type * from '#/types';

export { SKILL_ACTIVATION_PART_SOURCE } from '@moonshot-ai/agent-core-v2/human/agent/origin';
export { USER_PROMPT_SUBMIT_HOOK_SOURCE } from '@moonshot-ai/agent-core-v2/agent/contextMemory/hookParts';
