import { arch, platform, release } from 'node:os';

import { isSendAborted } from './transport';
import type {
  EnrichedTelemetryEvent,
  TelemetryContext,
  TelemetryEvent,
  TelemetryIdentity,
  TelemetryPrimitive,
  TelemetrySendOptions,
  TelemetryTransport,
  TelemetryRegionResolution,
} from './types';

export interface EventSinkContextOptions {
  readonly appName: string;
  readonly version: string;
  readonly uiMode?: string;
  readonly model?: string;
  readonly buildSha?: string;
  readonly terminal?: string;
  readonly locale?: string;
  readonly region?: TelemetryRegionResolution['region'];
  readonly regionSource?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface EventSinkOptions {
  readonly transport: TelemetryTransport;
  readonly context: EventSinkContextOptions;
  readonly resolveRegion?: () => TelemetryRegionResolution;
  readonly getIdentity?: () => Promise<TelemetryIdentity | null>;
  readonly flushIntervalMs?: number;
  readonly flushThreshold?: number;
}

const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
const DEFAULT_FLUSH_THRESHOLD = 50;

export class EventSink {
  private readonly transport: TelemetryTransport;
  private readonly context: TelemetryContext;
  private readonly resolveRegion: (() => TelemetryRegionResolution) | undefined;
  private readonly getIdentity: (() => Promise<TelemetryIdentity | null>) | undefined;
  private readonly flushIntervalMs: number;
  private readonly flushThreshold: number;
  private readonly pendingIdentity = new WeakSet<EnrichedTelemetryEvent>();
  private identity: TelemetryIdentity | null = null;
  private identityResolved = false;
  private buffer: EnrichedTelemetryEvent[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EventSinkOptions) {
    this.transport = options.transport;
    this.context = buildContext(options.context);
    this.resolveRegion = options.resolveRegion;
    this.getIdentity = options.getIdentity;
    this.refreshRegion();
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.flushThreshold = options.flushThreshold ?? DEFAULT_FLUSH_THRESHOLD;
  }

  accept(event: TelemetryEvent): void {
    this.refreshRegion();
    const enriched: EnrichedTelemetryEvent = { ...event, context: { ...this.context } };
    applyIdentity(enriched, this.identity);
    if (!this.identityResolved) {
      this.pendingIdentity.add(enriched);
    }
    this.buffer.push(enriched);
    if (this.buffer.length >= this.flushThreshold) {
      void this.flush().catch(() => {});
    }
  }

  setIdentity(identity: TelemetryIdentity | null): void {
    this.identity = identity;
    this.identityResolved = identity === null || identity.businessId !== undefined;
    for (const pending of this.buffer) {
      if (!this.pendingIdentity.has(pending)) continue;
      applyIdentity(pending, identity);
      if (this.identityResolved) this.pendingIdentity.delete(pending);
    }
  }

  async refreshIdentity(): Promise<void> {
    if (this.getIdentity === undefined) return;
    try {
      this.setIdentity(await this.getIdentity());
    } catch {}
  }

  private refreshRegion(): void {
    const resolution = this.resolveRegion?.();
    if (resolution === undefined) return;
    setPrimitive(this.context, 'region', resolution.region);
    setPrimitive(this.context, 'region_source', resolution.source);
  }

  setModel(model: string): void {
    setPrimitive(this.context, 'model', model);
  }

  startPeriodicFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setInterval(() => {
      void this.flush().catch(() => {});
    }, this.flushIntervalMs);
    this.flushTimer.unref?.();
  }

  stopPeriodicFlush(): void {
    if (this.flushTimer === null) return;
    clearInterval(this.flushTimer);
    this.flushTimer = null;
  }

  async retryDiskEvents(): Promise<void> {
    await this.transport.retryDiskEvents();
  }

  clearBuffer(): void {
    this.buffer = [];
  }

  async flush(options: TelemetrySendOptions = {}): Promise<void> {
    await this.refreshIdentity();
    if (this.buffer.length === 0) return;
    const events = this.buffer;
    this.buffer = [];
    try {
      await this.transport.send(events, options);
    } catch (error) {
      if (!isSendAborted(error, options.signal)) this.buffer = [...events, ...this.buffer];
      throw error;
    }
  }

  flushSync(): void {
    if (this.buffer.length === 0) return;
    const events = this.buffer;
    this.buffer = [];
    try {
      this.transport.saveToDisk(events);
    } catch {}
  }
}

function buildContext(options: EventSinkContextOptions): TelemetryContext {
  const env = options.env ?? process.env;
  const context: TelemetryContext = {
    app_name: options.appName,
    version: options.version,
    runtime: 'node',
    platform: platform(),
    arch: arch(),
    node_version: process.versions.node,
    os_version: release(),
    ci: env['CI'] !== undefined,
    locale: options.locale ?? env['LANG'] ?? '',
    terminal: options.terminal ?? env['TERM_PROGRAM'] ?? '',
    ui_mode: options.uiMode ?? 'shell',
  };
  setPrimitive(context, 'model', options.model);
  setPrimitive(context, 'build_sha', options.buildSha);
  setPrimitive(context, 'region', options.region);
  setPrimitive(context, 'region_source', options.regionSource);
  return context;
}

function applyIdentity(event: EnrichedTelemetryEvent, identity: TelemetryIdentity | null): void {
  if (identity === null) return;
  event.user_id ??= identity.userId;
  if (event.user_id === identity.userId) {
    setPrimitive(event.context, 'business_id', identity.businessId);
  }
}

function setPrimitive(
  target: TelemetryContext,
  key: string,
  value: TelemetryPrimitive | undefined,
): void {
  if (value === undefined) return;
  if (typeof value === 'string' && value.length === 0) return;
  target[key] = value;
}
