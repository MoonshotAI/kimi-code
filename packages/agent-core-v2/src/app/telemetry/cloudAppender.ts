import { randomUUID } from 'node:crypto';
import { release } from 'node:os';

import { kimiRegionProfile } from '#/features/serviceRegion/profile';
import type { KimiRegionResolution } from '#/features/serviceRegion/resolve';

import type { ServicesAccessor } from '#/_base/di/instantiation';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import type { ITelemetryAppender, TelemetryAppenderRecord } from './telemetry';
import type { TelemetryIdentity, TelemetryProperties } from './context';
import {
  type CloudContext,
  type CloudPrimitive,
  type CloudProperties,
  CloudTransport,
  type EnrichedCloudEvent,
  isCloudPrimitive,
} from './cloudTransport';
import { resolveCoreVersion } from './coreVersion';
import { cleanTelemetryProperties } from './privacy';

export interface CloudAppenderOptions {
  readonly storage: IFileSystemStorageService;
  readonly bootstrap: IBootstrapService;
  readonly resolveRegion: () => KimiRegionResolution;
  readonly deviceId: string;
  readonly sessionId?: string;
  readonly appName: string;
  readonly uiMode?: string;
  readonly model?: string;
  readonly buildSha?: string;
  readonly terminal?: string;
  readonly locale?: string;
  readonly getAccessToken?: () => string | null | Promise<string | null>;
  readonly getIdentity?: () => Promise<TelemetryIdentity | null>;
  readonly endpoint?: string;
  readonly flushThreshold?: number;
  readonly flushIntervalMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly retryBackoffsMs?: readonly number[];
  readonly requestTimeoutMs?: number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
}

export interface CloudAppenderHostOptions {
  readonly deviceId: string;
  readonly appName: string;
  readonly uiMode?: string;
  readonly model?: string;
  readonly buildSha?: string;
  readonly sessionId?: string;
  readonly getAccessToken?: () => string | null | Promise<string | null>;
  readonly getIdentity?: () => Promise<TelemetryIdentity | null>;
}

export function createCloudAppender(
  accessor: ServicesAccessor,
  host: CloudAppenderHostOptions,
): CloudAppender {
  const regions = accessor.get(IRegionService);
  return new CloudAppender({
    storage: accessor.get(IFileSystemStorageService),
    bootstrap: accessor.get(IBootstrapService),
    resolveRegion: () => regions.current(),
    ...host,
  });
}

const DEFAULT_FLUSH_THRESHOLD = 50;
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;

export class CloudAppender implements ITelemetryAppender {
  private readonly transport: CloudTransport;
  private readonly context: CloudContext;
  private readonly resolveRegion: () => KimiRegionResolution;
  private readonly getIdentity: (() => Promise<TelemetryIdentity | null>) | undefined;
  private readonly flushThreshold: number;
  private readonly flushIntervalMs: number;
  private readonly pendingIdentity = new WeakSet<EnrichedCloudEvent>();
  private identity: TelemetryIdentity | null = null;
  private identityResolved = false;
  private deviceId: string;
  private sessionId: string | null;
  private buffer: EnrichedCloudEvent[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: CloudAppenderOptions) {
    this.deviceId = options.deviceId;
    this.sessionId = options.sessionId ?? null;
    this.resolveRegion = options.resolveRegion;
    this.getIdentity = options.getIdentity;
    this.flushThreshold = options.flushThreshold ?? DEFAULT_FLUSH_THRESHOLD;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.context = buildContext(options);
    this.refreshRegionContext();
    this.transport = new CloudTransport({
      storage: options.storage,
      deviceId: options.deviceId,
      endpoint: options.endpoint,
      resolveEndpoint:
        options.endpoint === undefined
          ? () => kimiRegionProfile(this.resolveRegion().region).telemetryEndpoint
          : undefined,
      getAccessToken: options.getAccessToken,
      fetchImpl: options.fetchImpl,
      retryBackoffsMs: options.retryBackoffsMs,
      requestTimeoutMs: options.requestTimeoutMs,
      sleep: options.sleep,
      now: options.now,
    });
  }

  setIdentity(identity: TelemetryIdentity | null): void {
    this.identity = identity;
    this.identityResolved = identity === null || identity.businessId !== undefined;
    this.buffer.forEach((event) => {
      if (!this.pendingIdentity.has(event)) return;
      applyIdentity(event, identity);
      if (this.identityResolved) this.pendingIdentity.delete(event);
    });
  }

  async refreshIdentity(): Promise<void> {
    if (this.getIdentity === undefined) return;
    try {
      this.setIdentity(await this.getIdentity());
    } catch {}
  }

  track(record: TelemetryAppenderRecord): void {
    this.refreshRegionContext();
    const ambientSessionId = record.context['session_id'];
    const enriched: EnrichedCloudEvent = {
      event_id: randomUUID().replaceAll('-', ''),
      device_id: this.deviceId,
      session_id:
        typeof ambientSessionId === 'string' ? ambientSessionId : this.sessionId,
      event: record.event,
      timestamp: Date.now() / 1000,
      properties: cleanTelemetryProperties(sanitizeProperties(record.properties)),
      context: this.envelopeContext(record.context),
    };
    applyIdentity(enriched, this.identity);
    if (!this.identityResolved) this.pendingIdentity.add(enriched);
    this.buffer.push(enriched);
    if (this.buffer.length >= this.flushThreshold) {
      void this.flush().catch(() => {});
    }
  }

  private refreshRegionContext(): void {
    const resolution = this.resolveRegion();
    setPrimitive(this.context, 'region', resolution.region);
    setPrimitive(this.context, 'region_source', resolution.source);
  }

  private envelopeContext(ambient: TelemetryProperties): CloudContext {
    const context: CloudContext = { ...this.context };
    const ambientModel = ambient['model'];
    if (typeof ambientModel === 'string' && ambientModel.length > 0) {
      context['model'] = ambientModel;
    }
    return context;
  }

  async flush(): Promise<void> {
    await this.refreshIdentity();
    if (this.buffer.length === 0) return;
    const events = this.buffer;
    this.buffer = [];
    try {
      await this.transport.send(events);
    } catch (error) {
      this.buffer = [...events, ...this.buffer];
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    this.stopPeriodicFlush();
    this.transport.stopRetrying();
    await this.flush();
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
}

function sanitizeProperties(input?: TelemetryProperties): CloudProperties {
  const out: CloudProperties = {};
  if (input === undefined) return out;
  for (const [key, value] of Object.entries(input)) {
    if (isCloudPrimitive(value)) {
      out[key] = value;
    } else {
      onUnexpectedError(
        new Error(`telemetry property "${key}" is not a primitive and was dropped`),
      );
    }
  }
  return out;
}

function buildContext(options: CloudAppenderOptions): CloudContext {
  const { bootstrap } = options;
  const context: CloudContext = {
    app_name: options.appName,
    client_version: bootstrap.clientIdentity.version,
    version: bootstrap.clientIdentity.version,
    core_version: resolveCoreVersion(),
    runtime: 'node',
    platform: bootstrap.platform,
    arch: bootstrap.arch,
    node_version: process.versions.node,
    os_version: release(),
    ci: bootstrap.getEnv('CI') !== undefined,
    locale: options.locale ?? bootstrap.getEnv('LANG') ?? '',
    terminal: options.terminal ?? bootstrap.getEnv('TERM_PROGRAM') ?? '',
    ui_mode: options.uiMode ?? 'shell',
  };
  setPrimitive(context, 'model', options.model);
  setPrimitive(context, 'build_sha', options.buildSha);
  return context;
}

function applyIdentity(event: EnrichedCloudEvent, identity: TelemetryIdentity | null): void {
  if (identity === null) return;
  event.user_id ??= identity.userId;
  if (event.user_id === identity.userId) {
    setPrimitive(event.context, 'business_id', identity.businessId);
  }
}

function setPrimitive(target: CloudContext, key: string, value: CloudPrimitive): void {
  if (value === undefined) return;
  if (typeof value === 'string' && value.length === 0) return;
  target[key] = value;
}
