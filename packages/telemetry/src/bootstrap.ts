import { getDefaultTelemetryClient } from './client';
import { EventSink } from './sink';
import { SystemMetricsCollector, type SystemMetricsTimers } from './systemMetrics';
import { AsyncTransport } from './transport';
import type { TelemetryRegion, TelemetryRegionResolution } from './types';

export const TELEMETRY_DISABLE_ENV = 'KIMI_DISABLE_TELEMETRY';
export const DISK_RETRY_INTERVAL_MS = 5 * 60 * 1000;
export const DISK_RETRY_MAX_RUNS = 24;

const TRUE_ENV_VALUES = new Set(['1', 'true', 't', 'yes', 'y']);

export interface TelemetryDiskRetryTimerHandle {
  unref?(): void;
}

export interface TelemetryDiskRetryTimers {
  setInterval(callback: () => void, intervalMs: number): TelemetryDiskRetryTimerHandle;
  clearInterval(handle: TelemetryDiskRetryTimerHandle): void;
}

const DEFAULT_DISK_RETRY_TIMERS: TelemetryDiskRetryTimers = {
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

let activeDiskRetryStop: (() => void) | undefined;

export interface TelemetryBootstrapOptions {
  readonly enabled?: boolean;
  readonly initiallyEnabled?: boolean;
  readonly homeDir: string;
  readonly deviceId: string;
  readonly sessionId?: string;
  readonly appName: string;
  readonly version: string;
  readonly uiMode?: string;
  readonly model?: string;
  readonly buildSha?: string;
  readonly terminal?: string;
  readonly locale?: string;
  readonly region?: TelemetryRegion;
  readonly regionSource?: string;
  readonly resolveRegion?: () => TelemetryRegionResolution;
  readonly getAccessToken?: () => string | null | Promise<string | null>;
  readonly onUnexpectedError?: (error: Error) => void;
  readonly endpoint?: string | (() => string | undefined);
  /**
   * Timer source for the periodic system-metrics sampler. Defaults to the
   * process timers; a host that owns its own scheduler passes one here.
   */
  readonly systemMetricsTimers?: SystemMetricsTimers;
  readonly diskRetryTimers?: TelemetryDiskRetryTimers;
}

export function isTelemetryDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[TELEMETRY_DISABLE_ENV];
  return value !== undefined && TRUE_ENV_VALUES.has(value.trim().toLowerCase());
}

export function shouldEnableTelemetry(
  input: { readonly enabled?: boolean; readonly env?: NodeJS.ProcessEnv } = {},
): boolean {
  return input.enabled !== false && !isTelemetryDisabledByEnv(input.env ?? process.env);
}

export function initializeTelemetry(options: TelemetryBootstrapOptions): void {
  const client = getDefaultTelemetryClient();
  client.setUnexpectedErrorHandler(options.onUnexpectedError ?? null);
  if (!shouldEnableTelemetry({ enabled: options.enabled })) {
    client.teardown();
    return;
  }

  const intakeEnabled = options.initiallyEnabled !== false;
  client.setEnabled(intakeEnabled);
  client.setContext({
    deviceId: options.deviceId,
    sessionId: options.sessionId,
  });

  const transport = new AsyncTransport({
    homeDir: options.homeDir,
    deviceId: options.deviceId,
    endpoint: options.endpoint,
    getAccessToken: options.getAccessToken,
  });
  const sink = new EventSink({
    transport,
    resolveRegion: options.resolveRegion,
    context: {
      appName: options.appName,
      version: options.version,
      uiMode: options.uiMode,
      model: options.model,
      buildSha: options.buildSha,
      terminal: options.terminal,
      locale: options.locale,
      region: options.region,
      regionSource: options.regionSource,
    },
  });

  client.attachSink(sink);
  sink.startPeriodicFlush();

  const systemMetricsCollector = new SystemMetricsCollector({
    client,
    timers: options.systemMetricsTimers,
  });
  client.setSystemMetricsCollector(systemMetricsCollector);
  systemMetricsCollector.start();

  activeDiskRetryStop?.();
  activeDiskRetryStop = undefined;
  if (intakeEnabled) {
    void sink.retryDiskEvents().catch(() => {});
    activeDiskRetryStop = startDiskRetryLoop(
      sink,
      options.diskRetryTimers ?? DEFAULT_DISK_RETRY_TIMERS,
    );
  }
}

function startDiskRetryLoop(
  sink: { retryDiskEvents(): Promise<void> },
  timers: TelemetryDiskRetryTimers,
): () => void {
  let runs = 0;
  let inFlight = false;
  let stopped = false;
  const handle = timers.setInterval(() => {
    if (stopped || inFlight) return;
    runs += 1;
    if (runs > DISK_RETRY_MAX_RUNS) {
      stopped = true;
      timers.clearInterval(handle);
      return;
    }
    inFlight = true;
    void sink
      .retryDiskEvents()
      .catch(() => {})
      .finally(() => {
        inFlight = false;
      });
  }, DISK_RETRY_INTERVAL_MS);
  handle.unref?.();
  return () => {
    stopped = true;
    timers.clearInterval(handle);
  };
}
