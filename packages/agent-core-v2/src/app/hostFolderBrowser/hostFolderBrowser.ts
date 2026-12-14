import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { CoreErrors } from '#/_base/errors/codes';
import { Error2 } from '#/_base/errors/errors';
import { FsErrors } from '#/project/projectFs/internal/errors';

export interface FsBrowseQuery {
  path?: string;
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  is_dir: true;
}

export interface FsBrowseResponse {
  path: string;
  parent: string | null;
  entries: FsBrowseEntry[];
}

export interface FsHomeResponse {
  home: string;
  recent_roots: string[];
}

export class HostFolderNotAbsoluteError extends Error2 {
  readonly path: string;
  constructor(path: string) {
    super(CoreErrors.codes.VALIDATION_FAILED, `path must be absolute: ${path}`, {
      details: { path },
    });
    this.name = 'HostFolderNotAbsoluteError';
    this.path = path;
  }
}

export class HostFolderNotFoundError extends Error2 {
  readonly path: string;
  constructor(path: string) {
    super(FsErrors.codes.FS_PATH_NOT_FOUND, `path not found: ${path}`, { details: { path } });
    this.name = 'HostFolderNotFoundError';
    this.path = path;
  }
}

export class HostFolderPermissionError extends Error2 {
  readonly path: string;
  constructor(path: string) {
    super(FsErrors.codes.FS_PERMISSION_DENIED, `permission denied: ${path}`, { details: { path } });
    this.name = 'HostFolderPermissionError';
    this.path = path;
  }
}

export interface IHostFolderBrowser {
  readonly _serviceBrand: undefined;

  browse(absPath?: string): Promise<FsBrowseResponse>;
  home(): Promise<FsHomeResponse>;
}

export const IHostFolderBrowser: ServiceIdentifier<IHostFolderBrowser> =
  createDecorator<IHostFolderBrowser>('hostFolderBrowser');

export const RECENT_ROOTS_LIMIT = 8;
