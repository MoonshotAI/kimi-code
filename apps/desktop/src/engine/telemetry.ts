import {
  createCloudAppender,
  IConfigService,
  IOAuthService,
  IOAuthToolkit,
  ITelemetryService,
  type Scope,
  type TelemetryProperties,
} from '@moonshot-ai/agent-core-v2';
import { ISessionIndex } from '@moonshot-ai/agent-core-v2/app/sessionIndex/sessionIndex';
import { IProjectService } from '@moonshot-ai/agent-core-v2/app/project/project';

import { DESKTOP_PRODUCT_NAME, DESKTOP_UI_MODE } from '../shared/identity';
import type { EngineLog } from './host';

const SHUTDOWN_TIMEOUT_MS = 3_000;
const DISABLE_ENV = 'KIMI_DISABLE_TELEMETRY';
const TRUE_ENV_VALUES = new Set(['1', 'true', 't', 'yes', 'y']);

export type EngineTrack = (event: string, properties?: TelemetryProperties) => void;

export interface EngineTelemetryOptions {
  readonly deviceId: string;
  readonly firstLaunch: boolean;
  readonly onTrackReady: (track: EngineTrack) => void;
}

export interface EngineTelemetry {
  readonly shutdown: () => Promise<void>;
}

export function isTelemetryConsentEnabled(
  configValue: unknown,
  envValue: string | undefined,
): boolean {
  if (envValue !== undefined && TRUE_ENV_VALUES.has(envValue.trim().toLowerCase())) {
    return false;
  }
  return configValue !== false;
}

export async function countSessions(core: Scope): Promise<number> {
  const workspaces = await core.accessor.get(IProjectService).list();
  return core.accessor.get(ISessionIndex).count({ projectIds: workspaces.map((w) => w.id) });
}

export async function wireEngineTelemetry(
  core: Scope,
  log: EngineLog,
  options: EngineTelemetryOptions,
): Promise<EngineTelemetry | null> {
  try {
    const configService = core.accessor.get(IConfigService);
    await configService.ready;
    let configValue: unknown;
    try {
      configValue = configService.get('telemetry');
    } catch {
      configValue = undefined;
    }
    if (!isTelemetryConsentEnabled(configValue, process.env[DISABLE_ENV])) {
      log.info('[kimi-desktop] telemetry disabled by config or env');
      return null;
    }

    const telemetry = core.accessor.get(ITelemetryService);
    const startedAt = Date.now();
    const auth = core.accessor.get(IOAuthToolkit);
    const oauth = core.accessor.get(IOAuthService);
    const appender = createCloudAppender(core.accessor, {
      deviceId: options.deviceId,
      appName: DESKTOP_PRODUCT_NAME,
      uiMode: DESKTOP_UI_MODE,
      getAccessToken: async () => (await auth.getCachedAccessToken()) ?? null,
      getIdentity: () => oauth.getTelemetryIdentity(),
    });
    telemetry.addAppender(appender);
    void appender.refreshIdentity();
    options.onTrackReady((event, properties) => {
      const { session_id, ...eventProperties } = properties ?? {};
      appender.track({
        event,
        context: typeof session_id === 'string' ? { session_id } : {},
        properties: eventProperties,
      });
    });
    appender.startPeriodicFlush();
    void appender.retryDiskEvents().catch(() => {});
    if (options.firstLaunch) telemetry.track2('first_launch');
    log.info('[kimi-desktop] telemetry wired (cloud appender)');

    let shutdownOnce: Promise<void> | undefined;
    return {
      shutdown: () =>
        (shutdownOnce ??= (async () => {
          telemetry.track2('exit', { duration_ms: Date.now() - startedAt });
          appender.stopPeriodicFlush();
          await raceTimeout(telemetry.shutdown(), SHUTDOWN_TIMEOUT_MS);
        })()),
    };
  } catch (error) {
    log.error(
      `[kimi-desktop] telemetry wiring failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function raceTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch {} finally {
    clearTimeout(timer);
  }
}
