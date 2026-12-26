import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

import type { ReviewedInstructions } from './projectStore';
import type { CoordinatorRecord, CoordinatorSetting, ProjectDirectoryPaths } from './projectTypes';

/** The project setting gave the coordinator this model. */
export interface AppliedCoordinatorModel {
  /** The entry of the project's list. */
  readonly entry: string;
  readonly model: string;
  readonly thinking: string | undefined;
}

export interface FollowedCoordinatorSetting {
  readonly setting: CoordinatorSetting;
  /** Absent when the coordinator keeps its model. */
  readonly applied?: AppliedCoordinatorModel;
}

export interface ISessionProjectService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly projectId: string | undefined;
  readonly paths: ProjectDirectoryPaths | undefined;
  readonly onDidChangeProjectBinding: Event<string | undefined>;
  readonly onDidFollowCoordinatorSetting?: Event<FollowedCoordinatorSetting>;

  bindProject(projectId: string | undefined): Promise<void>;
  /** Takes over what changed in the project since the chat last did; for a chat that is opened. */
  catchUpWithCoordinatorSetting?(known: CoordinatorRecord): Promise<void>;
  seedCoordinatorOpeningMessage(opts?: { readonly locale?: string }): Promise<boolean>;
  /** The project's Instructions as they are now; undefined without a project. */
  instructionsForReview?(): Promise<ReviewedInstructions | undefined>;
  sync(): void;
}

export const ISessionProjectService: ServiceIdentifier<ISessionProjectService> =
  createDecorator<ISessionProjectService>('sessionProjectService');
