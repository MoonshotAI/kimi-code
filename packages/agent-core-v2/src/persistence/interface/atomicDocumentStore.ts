import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';

export interface DocumentCodec {
  readonly format: string;
  encode(value: unknown): Uint8Array;
  decode(bytes: Uint8Array): unknown;
}

export interface IAtomicDocumentStore {
  readonly _serviceBrand: undefined;

  get<T>(scope: string, key: string): Promise<T | undefined>;
  set<T>(scope: string, key: string, value: T): Promise<void>;
  delete(scope: string, key: string): Promise<void>;
  list(scope: string, prefix?: string): Promise<readonly string[]>;
  acquire(scope: string, key: string): IDisposable;
}

export const IAtomicDocumentStore: ServiceIdentifier<IAtomicDocumentStore> =
  createDecorator<IAtomicDocumentStore>('atomicDocumentStore');

export interface TomlDocumentSnapshot {
  readonly value: unknown;
  readonly text: string;
}

export interface IAtomicTomlDocumentStore extends IAtomicDocumentStore {
  getText(scope: string, key: string): Promise<string | undefined>;
  setText(scope: string, key: string, text: string): Promise<void>;
  getWithText(scope: string, key: string): Promise<TomlDocumentSnapshot | undefined>;
}

export const IAtomicTomlDocumentStore: ServiceIdentifier<IAtomicTomlDocumentStore> =
  createDecorator<IAtomicTomlDocumentStore>('atomicTomlDocumentStore');
