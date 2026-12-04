import {
  flushSync,
  getDefaultTelemetryClient,
  getSink,
  setContext,
  setEnabled,
  shutdown,
  track as trackEvent,
  withContext,
} from './client';
import type { TelemetryContextIds, TelemetryClient } from './client';
import type { TelemetryProperties as TelemetryPropertiesType } from './types';

export function track(event: string, properties: TelemetryPropertiesType = {}): void {
  trackEvent(event, properties);
}

export function setTelemetryContext(patch: TelemetryContextIds): void {
  setContext(patch);
}

export function setTelemetryModel(model: string | undefined): void {
  if (model === undefined) return;
  getSink()?.setModel(model);
}

export function setTelemetryEnabled(enabled: boolean): void {
  setEnabled(enabled);
}

export function withTelemetryContext(patch: TelemetryContextIds): TelemetryClient {
  return withContext(patch);
}

export function flushTelemetrySync(): void {
  flushSync();
}

export async function flushTelemetry(
  options: { readonly timeoutMs?: number } = {},
): Promise<void> {
  try {
    await getDefaultTelemetryClient().flush(
      options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs),
    );
  } catch {}
}

export async function shutdownTelemetry(
  options: { readonly timeoutMs?: number } = {},
): Promise<void> {
  try {
    await shutdown(options);
  } catch {}
}

export { initializeTelemetry, isTelemetryDisabledByEnv, shouldEnableTelemetry } from './bootstrap';
export type { TelemetryBootstrapOptions } from './bootstrap';

export { installCrashHandlers, setCrashPhase } from './crash';
export type { CrashPhase } from './crash';

export { normalizeRemote } from './remote';

export type { SystemMetricsTimerHandle, SystemMetricsTimers } from './systemMetrics';

export type { TelemetryPrimitive, TelemetryProperties } from './types';
export type { TelemetryClient, TelemetryContextIds } from './client';
