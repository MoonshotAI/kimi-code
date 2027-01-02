import '@moonshot-ai/agent-core-v2';

export type { SessionTakeoverMode, SessionTakeoverResult } from '#/session';

export * from '#/lite';

export { SECONDARY_DERIVED_MODEL_ALIAS } from '#/config/index';
export type { KimiHarnessRuntimeOptions } from '#/kimi-harness';
export {
  createKimiHarness,
  SDKRpcClientV2,
  type SDKRpcClientV2Options,
} from '#/sdk-rpc-client-v2';
export {
  createKimiConfigRpc,
  KimiConfigRpcClient,
  type KimiConfigRpc,
  type KimiConfigValidationIssue,
  type KimiConfigValidationPathSegment,
  type ResolveKimiConfigPathInput,
  type ValidateKimiConfigTomlInput,
} from '#/config-rpc';
export { KimiForCodingProvider } from '#/kimi-code-model-provider';
export type { KimiForCodingProviderOptions } from '#/kimi-code-model-provider';
