import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Storage } from '@moonshot-ai/core/store/storage';

export type { StorageAppendOptions, StorageReadRange, StorageWriteOptions } from '@moonshot-ai/core/store/storage';
export {
  isStorageError,
  StorageError,
  type StorageErrorCode,
  StorageErrors,
  toStorageIoError,
} from './storageErrors';

export interface IFileSystemStorageService extends Storage {
  readonly _serviceBrand: undefined;
}

export const IFileSystemStorageService: ServiceIdentifier<IFileSystemStorageService> =
  createDecorator<IFileSystemStorageService>('fileSystemStorageService');
