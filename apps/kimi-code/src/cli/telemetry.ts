import { createKimiDeviceId, KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-oauth';
import {
  KimiAuthFacade,
  loadRuntimeConfigSafe,
  log,
  resolveConfigPath,
  resolveKimiHome,
  type KimiConfig,
  type TelemetryClient,
} from '@moonshot-ai/kimi-code-sdk';
import {
  flushTelemetry,
  initializeTelemetry,
  setTelemetryContext,
  track,
  withTelemetryContext,
} from '@moonshot-ai/kimi-telemetry';

import { CLI_USER_AGENT_PRODUCT, WEB_UI_MODE } from '#/constant/app';
import {
  currentKimiProfile,
  currentKimiRegionResolution,
  freshKimiProfile,
  resolveKimiRegionFresh,
} from '#/utils/region';

import type { PromptHarness } from './prompt-session';
import { createKimiCodeHostIdentity } from './version';

export interface CliTelemetryBootstrap {
  readonly homeDir: string;
  readonly deviceId: string;
  readonly firstLaunch: boolean;
}

export interface InitializeCliTelemetryOptions {
  readonly harness: PromptHarness;
  readonly bootstrap: CliTelemetryBootstrap;
  readonly config: Pick<KimiConfig, 'defaultModel' | 'telemetry'>;
  readonly version: string;
  readonly uiMode: string;
  readonly model?: string;
  readonly sessionId?: string;
}

export function createCliTelemetryBootstrap(): CliTelemetryBootstrap {
  let firstLaunch = false;
  const homeDir = resolveKimiHome();
  const deviceId = createKimiDeviceId(homeDir, {
    onFirstLaunch: () => {
      firstLaunch = true;
    },
  });
  return { homeDir, deviceId, firstLaunch };
}

export function initializeCliTelemetry(options: InitializeCliTelemetryOptions): void {
  const resolution = currentKimiRegionResolution();
  initializeTelemetry({
    homeDir: options.harness.homeDir,
    deviceId: options.bootstrap.deviceId,
    enabled: options.config.telemetry !== false,
    appName: CLI_USER_AGENT_PRODUCT,
    version: options.version,
    uiMode: options.uiMode,
    model: options.model ?? options.config.defaultModel,
    sessionId: options.sessionId,
    region: resolution.region,
    regionSource: resolution.source,
    resolveRegion: () => currentKimiRegionResolution(),
    endpoint: () => currentKimiProfile().telemetryEndpoint,
    getAccessToken: async () =>
      (await options.harness.auth.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME)) ?? null,
    onUnexpectedError: (error) => log.warn('telemetry property dropped', { error: String(error) }),
  });
  if (options.bootstrap.firstLaunch) {
    options.harness.track('first_launch');
  }
}

export interface InitializeServerTelemetryOptions {
  readonly version: string;
}

/**
 * Bootstrap telemetry for the `kimi web` host.
 *
 * Mirrors {@link initializeCliTelemetry}: mints the device id, reads config to
 * honor the `telemetry` toggle and pick up the default model, and attaches the
 * sink with `ui_mode = "web"` so the module-level `track` /
 * `withTelemetryContext` / `shutdownTelemetry` (used for the startup event,
 * `server_started`, and the shutdown flush) share the same client + sink.
 *
 * The returned {@link TelemetryClient} is not handed to `startServer` — the
 * web runner discards it. Engine events emitted inside the server process
 * (`mcp_connected`, `session_load_failed`, plan-mode / cron events, …) are
 * covered by kap-server's own telemetry appender, initialized inside
 * `startServer` when called with `telemetry: true` (still gated by the config
 * `telemetry` toggle).
 */
export function initializeServerTelemetry(
  options: InitializeServerTelemetryOptions,
): TelemetryClient {
  const bootstrap = createCliTelemetryBootstrap();
  const configPath = resolveConfigPath({ homeDir: bootstrap.homeDir });
  const config = readServerTelemetryConfig(configPath);
  const auth = new KimiAuthFacade({
    homeDir: bootstrap.homeDir,
    configPath,
    identity: createKimiCodeHostIdentity(options.version),
  });

  const resolution = resolveKimiRegionFresh();
  initializeTelemetry({
    homeDir: bootstrap.homeDir,
    deviceId: bootstrap.deviceId,
    enabled: config.telemetry !== false,
    appName: CLI_USER_AGENT_PRODUCT,
    version: options.version,
    uiMode: WEB_UI_MODE,
    model: config.defaultModel,
    region: resolution.region,
    regionSource: resolution.source,
    resolveRegion: () => currentKimiRegionResolution(),
    endpoint: () => freshKimiProfile().telemetryEndpoint,
    getAccessToken: async () => (await auth.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME)) ?? null,
    onUnexpectedError: (error) => log.warn('telemetry property dropped', { error: String(error) }),
  });

  return {
    track,
    withContext: withTelemetryContext,
    setContext: setTelemetryContext,
    flush: () => flushTelemetry(),
  };
}

function readServerTelemetryConfig(
  configPath: string,
): Pick<KimiConfig, 'telemetry' | 'defaultModel'> {
  try {
    const { config, fileError } = loadRuntimeConfigSafe(configPath);
    // A broken config surfaces as a startup diagnostic from the engine's own
    // config service; for telemetry just degrade to "enabled, no model" so we
    // never block startup.
    if (fileError !== undefined) {
      return { defaultModel: undefined, telemetry: undefined };
    }
    return {
      defaultModel: config.defaultModel,
      telemetry: config.telemetry,
    };
  } catch {
    return { defaultModel: undefined, telemetry: undefined };
  }
}
