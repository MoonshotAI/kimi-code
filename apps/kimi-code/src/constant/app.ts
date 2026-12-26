import { ErrorCodes, type ClientKind, type HostUiCapability } from '@moonshot-ai/kimi-code-sdk/lite';

import { currentKimiManagedRuntimeAuth, currentKimiProfile } from '#/utils/region';

export * from './names';

export const CLI_USER_AGENT_PRODUCT = 'kimi-code-cli';
export const CLI_MSH_PLATFORM = 'kimi_code_cli';
export const CLI_CLIENT_KIND = 'cli' satisfies ClientKind;
export const CLI_UI_MODE = 'shell';
export const TUI_HOST_UI_CAPABILITIES: readonly HostUiCapability[] = ['update_panel'];
export const WEB_UI_MODE = 'web';
export const WEB_USER_AGENT_SUFFIX = 'web';

export const CLI_SHUTDOWN_TIMEOUT_MS = 3000;

export const PROMPT_FILE_HISTORY_TIMEOUT_MS = 1500;

export const PROMPT_CLEANUP_TIMEOUT_MS = 8000;

export const HEADLESS_FORCE_EXIT_GRACE_MS = 2000;

export const HEADLESS_STDIO_DRAIN_TIMEOUT_MS = 10000;

export const PROMPT_READER_CHECK_TIMEOUT_MS = 1000;

export const NPM_PACKAGE_NAME = '@moonshot-ai/kimi-code';

export const OAUTH_LOGIN_REQUIRED_CODE = ErrorCodes.AUTH_LOGIN_REQUIRED;

export const FEEDBACK_ISSUE_URL = 'https://github.com/MoonshotAI/kimi-code/issues';
export function kimiCodeSignupUrl(): string {
  return `${currentKimiProfile().siteBase}/code`;
}

export const FEEDBACK_VERSION_PREFIX = 'kimi-code-';

export const FEEDBACK_TELEMETRY_EVENT = 'feedback_submitted';

export function kimiCodeCdnBase(): string {
  return currentKimiProfile().cdnBase;
}
export function kimiCodeCdnLatestUrl(): string {
  return `${kimiCodeCdnBase()}/latest`;
}
export function kimiCodeCdnLatestJsonUrl(): string {
  return `${kimiCodeCdnBase()}/latest.json`;
}
export function kimiCodeCdnCanaryChannelUrl(): string {
  return `${kimiCodeCdnBase()}/channels/canary.json`;
}
export function kimiCodeCdnStableChannelUrl(): string {
  return `${kimiCodeCdnBase()}/channels/stable.json`;
}
export function kimiCodeCdnBinariesBase(): string {
  return `${kimiCodeCdnBase()}/binaries`;
}
export {
  isTrustedPluginMarketplaceUrl as isTrustedKimiCodePluginMarketplace,
  KIMI_CODE_PLUGIN_MARKETPLACE_URL_ENV,
} from '@moonshot-ai/kimi-code-sdk/lite';
export function kimiCodePluginMarketplaceUrl(): string {
  const auth = currentKimiManagedRuntimeAuth();
  const baseUrl = (auth.baseUrl ?? currentKimiProfile().baseUrl).trim().replace(/\/+$/, '');
  return `${baseUrl}/plugins/marketplace`;
}
export const MARKETPLACE_VERSION_LOOKUP_TIMEOUT_MS = 5000;
export const INTERACTIVE_UPDATE_CHECK_TIMEOUT_MS = 10_000;
export const QUOTA_CONSUMING_PLUGIN_IDS: readonly string[] = ['kimi-datasource'];
export function kimiCodeInstallShUrl(): string {
  return `${kimiCodeCdnBase()}/install.sh`;
}
export function kimiCodeInstallPs1Url(): string {
  return `${kimiCodeCdnBase()}/install.ps1`;
}
export function kimiCodeOfficialInstallUrl(): string {
  return `${currentKimiProfile().siteBase}/code`;
}

export function nativeInstallCommandUnix(): string {
  return `curl -fsSL ${kimiCodeInstallShUrl()} | bash`;
}
export function nativeInstallCommandWin(): string {
  return `irm ${kimiCodeInstallPs1Url()} | iex`;
}
