import { randomUUID } from 'node:crypto';

import type { EventSink } from './sink';
import type { TelemetryEvent, TelemetryIdentity, TelemetryProperties } from './types';
import { isTelemetryPrimitive } from './types';

export interface TelemetryContextIds {
  readonly deviceId?: string | null;
  readonly sessionId?: string | null;
}

export interface TelemetryShutdownOptions {
  readonly timeoutMs?: number;
}

export interface SystemMetricsCollectorHandle {
  stop(): void;
}

const MAX_QUEUE_SIZE = 1000;

interface PendingTelemetryEvent extends TelemetryEvent {
  readonly contextOverrides?: {
    readonly deviceId?: boolean;
    readonly sessionId?: boolean;
  };
  readonly droppedPropertyKeys?: readonly string[];
}

export class TelemetryClient {
  private queue: PendingTelemetryEvent[] = [];
  private sink: EventSink | null = null;
  private systemMetricsCollector: SystemMetricsCollectorHandle | null = null;
  private deviceId: string | null = null;
  private sessionId: string | null = null;
  private disabled = false;
  private unexpectedErrorHandler: ((error: Error) => void) | null = null;

  setContext(input: TelemetryContextIds): void {
    if (input.deviceId !== undefined) this.deviceId = input.deviceId;
    if (input.sessionId !== undefined) this.sessionId = input.sessionId;
  }

  setUnexpectedErrorHandler(handler: ((error: Error) => void) | null): void {
    this.unexpectedErrorHandler = handler;
  }

  withContext(input: TelemetryContextIds): TelemetryClient {
    return new ScopedTelemetryClient(this, input);
  }

  setSystemMetricsCollector(collector: SystemMetricsCollectorHandle): void {
    if (this.systemMetricsCollector !== null && this.systemMetricsCollector !== collector) {
      this.systemMetricsCollector.stop();
    }
    this.systemMetricsCollector = collector;
  }

  attachSink(sink: EventSink): void {
    if (this.sink !== null && this.sink !== sink) {
      this.sink.stopPeriodicFlush();
      this.sink.flushSync();
    }
    this.sink = sink;
    for (const event of this.queue) {
      reportDroppedProperties(event.droppedPropertyKeys ?? [], this.unexpectedErrorHandler);
      const record = toTelemetryEvent(event);
      if (record.device_id === null && event.contextOverrides?.deviceId !== true) {
        record.device_id = this.deviceId;
      }
      if (record.session_id === null && event.contextOverrides?.sessionId !== true) {
        record.session_id = this.sessionId;
      }
      sink.accept(record);
    }
    this.queue = [];
  }

  teardown(): void {
    this.disabled = true;
    this.queue = [];
    this.systemMetricsCollector?.stop();
    this.systemMetricsCollector = null;
    if (this.sink !== null) {
      this.sink.stopPeriodicFlush();
      this.sink.clearBuffer();
      this.sink = null;
    }
  }

  setEnabled(enabled: boolean): void {
    this.disabled = !enabled;
    if (!enabled) {
      this.queue = [];
      this.sink?.clearBuffer();
    }
  }

  setIdentity(identity: TelemetryIdentity | null): void {
    this.sink?.setIdentity(identity);
  }

  track(event: string, properties: TelemetryProperties = {}): void {
    this.trackWithContext(event, properties, {});
  }

  trackWithContext(
    event: string,
    properties: TelemetryProperties = {},
    context: TelemetryContextIds,
  ): void {
    if (this.disabled) return;
    const { properties: sanitized, droppedKeys } = sanitizeProperties(properties);
    const record: PendingTelemetryEvent = {
      event_id: randomUUID().replaceAll('-', ''),
      device_id: context.deviceId === undefined ? this.deviceId : context.deviceId,
      session_id: context.sessionId === undefined ? this.sessionId : context.sessionId,
      event,
      timestamp: Date.now() / 1000,
      properties: sanitized,
      droppedPropertyKeys: droppedKeys.length > 0 ? droppedKeys : undefined,
      contextOverrides: {
        deviceId: context.deviceId !== undefined,
        sessionId: context.sessionId !== undefined,
      },
    };
    if (this.sink !== null) {
      reportDroppedProperties(droppedKeys, this.unexpectedErrorHandler);
      this.sink.accept(toTelemetryEvent(record));
      return;
    }
    this.queue.push(record);
    if (this.queue.length > MAX_QUEUE_SIZE) {
      this.queue = this.queue.slice(this.queue.length - MAX_QUEUE_SIZE);
    }
  }

  getSink(): EventSink | null {
    return this.sink;
  }

  async flush(signal?: AbortSignal): Promise<void> {
    await this.sink?.flush({ signal });
  }

  flushSync(): void {
    this.sink?.flushSync();
  }

  async shutdown(options: TelemetryShutdownOptions = {}): Promise<void> {
    this.systemMetricsCollector?.stop();
    this.systemMetricsCollector = null;
    const sink = this.sink;
    if (sink === null) return;
    sink.stopPeriodicFlush();
    if (options.timeoutMs === undefined) {
      await sink.flush({ retry: false });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, options.timeoutMs);
    try {
      await sink.flush({ signal: controller.signal, retry: false });
    } catch {
      sink.flushSync();
    } finally {
      clearTimeout(timer);
    }
  }

  resetForTests(): void {
    this.sink?.stopPeriodicFlush();
    this.systemMetricsCollector?.stop();
    this.systemMetricsCollector = null;
    this.queue = [];
    this.sink = null;
    this.deviceId = null;
    this.sessionId = null;
    this.disabled = false;
    this.unexpectedErrorHandler = null;
  }
}

class ScopedTelemetryClient extends TelemetryClient {
  constructor(
    private readonly parent: TelemetryClient,
    private readonly context: TelemetryContextIds,
  ) {
    super();
  }

  override setContext(input: TelemetryContextIds): void {
    this.parent.setContext(input);
  }

  override setUnexpectedErrorHandler(handler: ((error: Error) => void) | null): void {
    this.parent.setUnexpectedErrorHandler(handler);
  }

  override withContext(input: TelemetryContextIds): TelemetryClient {
    return new ScopedTelemetryClient(this.parent, mergeContext(this.context, input));
  }

  override setSystemMetricsCollector(collector: SystemMetricsCollectorHandle): void {
    this.parent.setSystemMetricsCollector(collector);
  }

  override attachSink(sink: EventSink): void {
    this.parent.attachSink(sink);
  }

  override teardown(): void {
    this.parent.teardown();
  }

  override setEnabled(enabled: boolean): void {
    this.parent.setEnabled(enabled);
  }

  override setIdentity(identity: TelemetryIdentity | null): void {
    this.parent.setIdentity(identity);
  }

  override track(event: string, properties: TelemetryProperties = {}): void {
    this.parent.trackWithContext(event, properties, this.context);
  }

  override getSink(): EventSink | null {
    return this.parent.getSink();
  }

  override async flush(signal?: AbortSignal): Promise<void> {
    await this.parent.flush(signal);
  }

  override flushSync(): void {
    this.parent.flushSync();
  }

  override async shutdown(options: TelemetryShutdownOptions = {}): Promise<void> {
    await this.parent.shutdown(options);
  }

  override resetForTests(): void {
    this.parent.resetForTests();
  }
}

const defaultClient = new TelemetryClient();

export function setContext(input: TelemetryContextIds): void {
  defaultClient.setContext(input);
}

export function setUnexpectedErrorHandler(handler: ((error: Error) => void) | null): void {
  defaultClient.setUnexpectedErrorHandler(handler);
}

export function attachSink(sink: EventSink): void {
  defaultClient.attachSink(sink);
}

export function setEnabled(enabled: boolean): void {
  defaultClient.setEnabled(enabled);
}

export function track(event: string, properties: TelemetryProperties = {}): void {
  defaultClient.track(event, properties);
}

export function withContext(input: TelemetryContextIds): TelemetryClient {
  return defaultClient.withContext(input);
}

export function getSink(): EventSink | null {
  return defaultClient.getSink();
}

export async function shutdown(options: TelemetryShutdownOptions = {}): Promise<void> {
  await defaultClient.shutdown(options);
}

export function getDefaultTelemetryClient(): TelemetryClient {
  return defaultClient;
}

export function resetDefaultTelemetryClientForTests(): void {
  defaultClient.resetForTests();
}

function mergeContext(base: TelemetryContextIds, patch: TelemetryContextIds): TelemetryContextIds {
  return {
    deviceId: patch.deviceId === undefined ? base.deviceId : patch.deviceId,
    sessionId: patch.sessionId === undefined ? base.sessionId : patch.sessionId,
  };
}

function toTelemetryEvent(event: PendingTelemetryEvent): TelemetryEvent {
  return {
    event_id: event.event_id,
    device_id: event.device_id,
    session_id: event.session_id,
    event: event.event,
    timestamp: event.timestamp,
    properties: event.properties,
  };
}

function reportDroppedProperties(
  keys: readonly string[],
  onUnexpectedError: ((error: Error) => void) | null,
): void {
  for (const key of keys) {
    try {
      onUnexpectedError?.(
        new Error(`telemetry property "${key}" is not a primitive and was dropped`),
      );
    } catch (handlerError) {
      console.error('[unexpected] telemetry error handler threw', handlerError);
    }
  }
}

function sanitizeProperties(input: TelemetryProperties): {
  readonly properties: TelemetryProperties;
  readonly droppedKeys: string[];
} {
  const properties: TelemetryProperties = {};
  const droppedKeys: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (isTelemetryPrimitive(value)) {
      properties[key] = value;
    } else {
      droppedKeys.push(key);
    }
  }
  return { properties, droppedKeys };
}
