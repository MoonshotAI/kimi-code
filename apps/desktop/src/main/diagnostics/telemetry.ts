import { statSync } from 'node:fs';
import { join } from 'node:path';

import { nativeTheme } from 'electron';
import type { TelemetryProperties } from '@moonshot-ai/agent-core-v2';
import { resolveKimiHome } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';

import type { EventLoopDelay } from '../../engine/event-loop';
import type { EngineTelemetry, EngineTelemetryOptions } from '../../engine/telemetry';
import type { EngineProcessMode } from '../server/engine-mode';
import { launchChannel, launchId, log } from './log';
import { startDesktopSystemMetrics, stopDesktopSystemMetrics } from './system-metrics';
import { getRuntimeLocale, setDesktopTrackImpl } from './track';
import { markFirstLaunchReported, shouldReportFirstLaunch } from '../app/ui-state';

export interface DesktopTelemetryHandle {
  readonly shutdown: () => Promise<void>;
}

export interface DesktopTelemetryIdentity {
  readonly deviceId: string;
  readonly engineProcess?: EngineProcessMode;
  readonly engineEventLoopDelay?: () => Promise<EventLoopDelay | undefined>;
}

export interface DesktopTelemetryEngine {
  wireTelemetry(options: EngineTelemetryOptions): Promise<EngineTelemetry | null>;
  sessionCount(): Promise<number>;
}

const DAY_MS = 86_400_000;

export function daysSince(birthtimeMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - birthtimeMs) / DAY_MS));
}

const DAYS_SINCE_INSTALL_TTL_MS = 3_600_000;
let daysSinceInstallCache: { at: number; value: number | undefined } | undefined;

function readDaysSinceInstall(): number | undefined {
  const now = Date.now();
  if (
    daysSinceInstallCache !== undefined &&
    now - daysSinceInstallCache.at < DAYS_SINCE_INSTALL_TTL_MS
  ) {
    return daysSinceInstallCache.value;
  }
  let value: number | undefined;
  try {
    const { birthtimeMs } = statSync(join(resolveKimiHome(), 'device_id'));
    if (birthtimeMs > 0) value = daysSince(birthtimeMs, now);
  } catch {
    value = undefined;
  }
  daysSinceInstallCache = { at: now, value };
  return value;
}

export function resetDaysSinceInstallCacheForTests(): void {
  daysSinceInstallCache = undefined;
}

function withSuperProperties(properties: TelemetryProperties | undefined): TelemetryProperties {
  const injected: Record<string, string | number> = {
    app_uptime_ms: Math.round(process.uptime() * 1000),
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    launch_id: launchId(),
    release_channel: launchChannel(),
  };
  const daysSinceInstall = readDaysSinceInstall();
  if (daysSinceInstall !== undefined) injected['days_since_install'] = daysSinceInstall;
  const locale = getRuntimeLocale();
  if (locale !== undefined) injected['locale'] = locale;
  return { ...injected, ...properties };
}

export async function wireDesktopTelemetry(
  engine: DesktopTelemetryEngine,
  identity: DesktopTelemetryIdentity,
): Promise<DesktopTelemetryHandle | null> {
  try {
    const firstLaunch = shouldReportFirstLaunch();
    const telemetry = await engine.wireTelemetry({
      deviceId: identity.deviceId,
      firstLaunch,
      onTrackReady: (track) => {
        setDesktopTrackImpl((event, properties) => track(event, withSuperProperties(properties)));
      },
    });
    if (telemetry === null) return null;
    startDesktopSystemMetrics({
      sessionCount: () => engine.sessionCount(),
      ...(identity.engineProcess === undefined ? {} : { engineProcess: identity.engineProcess }),
      ...(identity.engineEventLoopDelay === undefined ? {} : { engineEventLoopDelay: identity.engineEventLoopDelay }),
    });
    if (firstLaunch) markFirstLaunchReported();

    let shutdownOnce: Promise<void> | undefined;
    return {
      shutdown: () =>
        (shutdownOnce ??= (async () => {
          stopDesktopSystemMetrics();
          await telemetry.shutdown();
          setDesktopTrackImpl(null);
        })()),
    };
  } catch (error) {
    log.error(
      `[kimi-desktop] telemetry wiring failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}
