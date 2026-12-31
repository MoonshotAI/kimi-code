export { createAssetDownload, createWebbridge, type WebbridgeOptions } from '#/services/download';
export { createGitHubSource, type GitHubSourceOptions } from '#/services/github-source';
export { startOAuthServer, type OAuthWireReply } from '#/services/oauth-server';
export type { HoldOutcome } from '#/services/hold';
export { OFFICIAL_CONFIGS } from '#/services/kimi-configs';
export {
  createKimiServices,
  serviceError,
  startKimiServices,
  type AccountReply,
  type ConfigEndpoint,
  type FeedbackRecord,
  type HeldServiceRequest,
  type HoldableEndpoint,
  type KimiEndpoint,
  type KimiServiceConfigs,
  type KimiServices,
  type KimiServicesOptions,
  type ManagedModel,
  type PluginArchiveOptions,
  type PublishedPluginArchive,
  type ServiceFailure,
  type ServiceHold,
  type ServiceHoldAll,
  type ServiceRequest,
  type SignIn,
  type SignInState,
  type TitleReply,
  type UploadRecord,
} from '#/services/kimi-services';
export {
  createRemoteControlRelay,
  registrationRejected,
  startRemoteControlRelay,
  type ExchangeReply,
  type RegistrationRejection,
  type RegistrationReply,
  type RelayDevice,
  type RelayEndpoint,
  type RelayHold,
  type RelayRegistration,
  type RelayRequest,
  type RemoteControlRelay,
  type RemoteControlRelayOptions,
} from '#/services/remote-control-relay';
export { startHttpProxy, type HttpProxy, type ProxyEndpoint, type ProxyRequest } from '#/services/http-proxy';
export {
  createModelCatalog,
  startModelCatalog,
  type CatalogEndpoint,
  type CatalogRequest,
  type ModelCatalog,
  type ModelCatalogOptions,
} from '#/services/model-catalog';
