import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

export interface ProjectAddDirInput {
  readonly path: string;
}

export interface ProjectAdditionalDirsResult {
  readonly projectRoot: string;
  readonly configPath: string;
  readonly additionalDirs: readonly string[];
  readonly persisted: boolean;
  readonly unshared: readonly string[];
}

export interface IProjectDirs {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly primary: string;
  readonly additionalDirs: readonly string[];
  readonly skippedDirs: readonly string[];
  readonly primaryByWorkspace: Readonly<Record<string, string>>;
  readonly onDidChange: Event<void>;
  addDir(input: ProjectAddDirInput): Promise<ProjectAdditionalDirsResult>;
  reload(): Promise<void>;
}

export const IProjectDirs: ServiceIdentifier<IProjectDirs> =
  createDecorator<IProjectDirs>('workspaceDirs');
