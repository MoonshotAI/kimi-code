import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { SessionWarningEntry } from './sessionWarnings';

export type AdditionalDirsMode = 'add' | 'replace';

export interface SessionAddDirInput {
  readonly path: string;
  readonly persist?: boolean;
}

export interface SessionAddDirResult {
  readonly additionalDirs: readonly string[];
  readonly persisted: boolean;
}

export interface ISessionAdditionalDirs {
  readonly _serviceBrand: undefined;

  readonly dirs: readonly string[];
  readonly missing: readonly string[];
  readonly missingWarning: SessionWarningEntry | undefined;
  add(input: SessionAddDirInput): Promise<SessionAddDirResult>;
  request(dirs: readonly string[], mode: AdditionalDirsMode): Promise<void>;
}

export const ISessionAdditionalDirs: ServiceIdentifier<ISessionAdditionalDirs> =
  createDecorator<ISessionAdditionalDirs>('sessionAdditionalDirs');
