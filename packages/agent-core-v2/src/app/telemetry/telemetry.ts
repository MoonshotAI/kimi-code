import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';

import type {
  TelemetryContextPatch,
  TelemetryIdentity,
  TelemetryProperties,
} from './context';
import type {
  StrictPropertyCheck,
  TelemetryEventName,
  TelemetryEventPayload,
} from './events';

export type {
  TelemetryContextPatch,
  TelemetryIdentity,
  TelemetryPrimitive,
  TelemetryProperties,
} from './context';

export interface TelemetryAppenderRecord {
  readonly event: string;
  readonly context: TelemetryProperties;
  readonly properties: TelemetryProperties;
}

export interface ITelemetryAppender {
  track(record: TelemetryAppenderRecord): void;
  setIdentity?(identity: TelemetryIdentity | null): void;
  flush?(): Promise<void> | void;
  shutdown?(): Promise<void> | void;
}

export interface ITelemetryService {
  readonly _serviceBrand: undefined;

  track(event: string, properties?: TelemetryProperties): void;
  track2<K extends TelemetryEventName, E extends TelemetryEventPayload<K> = never>(
    event: K,
    properties?: StrictPropertyCheck<TelemetryEventPayload<K>, E>,
  ): void;
  withContext(patch: TelemetryContextPatch): ITelemetryService;
  setContext(patch: TelemetryContextPatch): void;
  getContext(): Readonly<TelemetryContextPatch>;
  setIdentity?(identity: TelemetryIdentity | null): void;
  addAppender(appender: ITelemetryAppender): IDisposable;
  removeAppender(appender: ITelemetryAppender): void;
  setEnabled(enabled: boolean): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export const nullTelemetryAppender: ITelemetryAppender = {
  track: () => {},
  flush: () => {},
  shutdown: () => {},
};

const EMPTY_CONTEXT: Readonly<TelemetryContextPatch> = Object.freeze({});

export const noopTelemetryService: ITelemetryService = {
  _serviceBrand: undefined,
  track: () => {},
  track2: () => {},
  withContext: () => noopTelemetryService,
  setContext: () => {},
  getContext: () => EMPTY_CONTEXT,
  setIdentity: () => {},
  addAppender: () => ({ dispose: () => {} }),
  removeAppender: () => {},
  setEnabled: () => {},
  flush: async () => {},
  shutdown: async () => {},
};

export const ITelemetryService = createDecorator<ITelemetryService>(
  'agentTelemetryService',
);
