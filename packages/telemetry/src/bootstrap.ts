import { getDefaultTelemetryClient } from './client';
import { EventSink } from './sink';
import { SystemMetricsCollector } from './systemMetrics';
import { AsyncTransport } from './transport';
import type { TelemetryIdentity, TelemetryRegion, TelemetryRegionResolution } from './types';

export const TELEMETRY_DISABLE_ENV = 'KIMI_DISABLE_TELEMETRY';

const TRUE_ENV_VALUES = new Set(['1', 'true', 't', 'yes', 'y']);

export interface TelemetryBootstrapOptions {
  readonly enabled?: boolean;
  readonly initiallyEnabled?: boolean;
  readonly resendSavedEventsAfter?: Promise<void>;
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
  readonly getIdentity?: () => Promise<TelemetryIdentity | null>;
  readonly onUnexpectedError?: (error: Error) => void;
  readonly endpoint?: string | (() => string | undefined);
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
    getIdentity: options.getIdentity,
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

  const systemMetricsCollector = new SystemMetricsCollector({ client });
  client.setSystemMetricsCollector(systemMetricsCollector);
  systemMetricsCollector.start();

  if (intakeEnabled) {
    void sink.refreshIdentity();
    void resendSavedEvents(sink, options.resendSavedEventsAfter);
  }
}

async function resendSavedEvents(sink: EventSink, ready: Promise<void> | undefined): Promise<void> {
  try {
    if (ready !== undefined) await ready;
    await sink.retryDiskEvents();
  } catch {}
}

export function setTelemetryIdentity(identity: TelemetryIdentity | null): void {
  getDefaultTelemetryClient().setIdentity(identity);
}
