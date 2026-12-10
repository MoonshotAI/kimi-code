import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type SessionMediaDeliveryBudget = 'read';

export interface SessionMediaMaterializeInput {
  readonly fileId: string;
  readonly size: number;
  readonly name: string;
  readonly mimeType: string;
  readonly deliveryBudget?: SessionMediaDeliveryBudget;
  readonly stream: () => NodeJS.ReadableStream;
  readonly signal?: AbortSignal;
}

export interface SessionMediaReadRange {
  readonly start: number;
  readonly end: number;
}

export interface SessionMediaFile {
  readonly path?: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly deliveryBudget?: SessionMediaDeliveryBudget;
  readonly stream: (range?: SessionMediaReadRange) => AsyncIterable<Uint8Array>;
}

export interface SessionMediaPutInput {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename: string;
  readonly deliveryBudget?: SessionMediaDeliveryBudget;
  readonly signal?: AbortSignal;
}

export interface SessionMediaContent {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename: string;
}

export interface ISessionMediaStore {
  readonly _serviceBrand: undefined;

  put(input: SessionMediaPutInput): Promise<string>;

  get(reference: string, signal?: AbortSignal): Promise<SessionMediaContent | undefined>;

  pathFor(fileId: string, ext: string): string | undefined;

  resolveDisplayPath(fileId: string): Promise<string | undefined>;

  read(fileId: string): Promise<{ readonly data: Uint8Array; readonly name: string } | undefined>;

  open(fileId: string): Promise<SessionMediaFile | undefined>;

  materialize(input: SessionMediaMaterializeInput): Promise<string | undefined>;
}

export const ISessionMediaStore: ServiceIdentifier<ISessionMediaStore> =
  createDecorator<ISessionMediaStore>('sessionMediaStore');
