import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

import type { ProjectDirectoryPaths } from './projectTypes';

export interface ISessionProjectService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly projectId: string | undefined;
  readonly paths: ProjectDirectoryPaths | undefined;
  readonly onDidChangeProjectBinding: Event<string | undefined>;

  bindProject(projectId: string | undefined): Promise<void>;
  seedCoordinatorOpeningMessage(opts?: { readonly locale?: string }): Promise<boolean>;
  sync(): void;
}

export const ISessionProjectService: ServiceIdentifier<ISessionProjectService> =
  createDecorator<ISessionProjectService>('sessionProjectService');
