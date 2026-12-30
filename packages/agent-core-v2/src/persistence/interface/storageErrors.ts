import { toStorageIoError as toCoreStorageIoError } from '@moonshot-ai/core/store/storage';

import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';
import { Error2, type Error2Options } from '#/_base/errors/errors';

export const StorageErrors = {
  codes: {
    STORAGE_NOT_FOUND: 'storage.not_found',
    STORAGE_DECODE_FAILED: 'storage.decode_failed',
    STORAGE_CORRUPTED: 'storage.corrupted',
    STORAGE_IO_FAILED: 'storage.io_failed',
    STORAGE_LOCKED: 'storage.locked',
    STORAGE_PERMISSION_DENIED: 'storage.permission_denied',
    STORAGE_DISK_FULL: 'storage.disk_full',
  },
  retryable: ['storage.io_failed', 'storage.locked'],
  info: {
    'storage.not_found': {
      title: 'Stored value not found',
      retryable: false,
      public: true,
    },
    'storage.decode_failed': {
      title: 'Stored value could not be decoded',
      retryable: false,
      public: true,
      action: 'Inspect the stored document; it is not valid for its declared format.',
    },
    'storage.corrupted': {
      title: 'Stored data is corrupted',
      retryable: false,
      public: true,
      action: 'Inspect the backing store; the corrupted entry must be repaired or dropped.',
    },
    'storage.io_failed': {
      title: 'Storage I/O failed',
      retryable: true,
      public: true,
    },
    'storage.locked': {
      title: 'Storage is locked',
      retryable: true,
      public: true,
      action: 'Another process holds the store; close it or retry later.',
    },
    'storage.permission_denied': {
      title: 'Storage permission denied',
      retryable: false,
      public: true,
      action: 'Check the permissions of the storage directory.',
    },
    'storage.disk_full': {
      title: 'Storage disk full',
      retryable: false,
      public: true,
      action: 'Free up disk space and retry.',
    },
  },
} as const satisfies ErrorDomain;

registerErrorDomain(StorageErrors);

export type StorageErrorCode = (typeof StorageErrors.codes)[keyof typeof StorageErrors.codes];

export class StorageError extends Error2 {
  declare readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, message: string, options?: Error2Options) {
    super(code, message, options);
    this.name = 'StorageError';
  }
}

export function isStorageError(error: unknown, code: StorageErrorCode): boolean {
  return error instanceof StorageError && error.code === code;
}

export function toStorageIoError(error: unknown, ctx: { path: string; op: string }): StorageError {
  if (error instanceof StorageError) return error;
  const mapped = toCoreStorageIoError(error, ctx);
  return new StorageError(mapped.code, mapped.message, {
    details: mapped.details,
    cause: mapped.cause,
  });
}
