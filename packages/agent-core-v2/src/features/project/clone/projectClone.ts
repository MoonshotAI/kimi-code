import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { CloneFailureReason, ClonePhase } from './repoAddress';

export type ProjectCloneFailureReason = CloneFailureReason;
export type ProjectClonePhase = ClonePhase;

export interface ProjectCloneRepository {
  /** The address without a user name or password. */
  readonly address: string;
  readonly host: string;
  readonly path: string;
  readonly name: string;
  readonly ssh: boolean;
}

export interface ProjectCloneFailure {
  readonly reason: ProjectCloneFailureReason;
  /** One plain English sentence, for logs and for reasons a client does not know. */
  readonly message: string;
  /** What to run once in a terminal to sign in, for `access`. */
  readonly command?: string;
}

export interface ProjectCloneTarget {
  readonly parent: string;
  readonly name: string;
  readonly path: string;
  /** The repository's own name is taken in `parent`, so `name` is the next free one. */
  readonly renamed: boolean;
}

export interface ProjectCloneCheckInput {
  readonly address: string;
  readonly parent?: string;
  /** Folders of the person's projects; one that already holds this repository is named in `existingFolder`. */
  readonly knownFolders?: readonly string[];
}

export interface ProjectCloneCheck {
  readonly status: 'invalid' | 'found' | 'failed';
  readonly repository?: ProjectCloneRepository;
  readonly branches: readonly string[];
  readonly defaultBranch?: string;
  /** The branch to clone: the one the address names, else the default. */
  readonly branch?: string;
  readonly failure?: ProjectCloneFailure;
  readonly target?: ProjectCloneTarget;
  readonly existingFolder?: string;
}

export interface StartProjectCloneInput {
  readonly address: string;
  readonly parent: string;
  readonly branch?: string;
}

export interface ProjectCloneState {
  readonly id: string;
  readonly status: 'cloning' | 'done' | 'failed' | 'cancelled';
  readonly phase: ProjectClonePhase;
  readonly percent: number;
  readonly receivedBytes?: number;
  /** The folder the repository is cloned into; final once `status` is `done`. */
  readonly path: string;
  readonly repository: ProjectCloneRepository;
  readonly branch?: string;
  readonly failure?: ProjectCloneFailure;
}

/** Clones a repository into a new folder before a Tower Project is made for it. Creates no project itself. */
export interface IProjectCloneService {
  readonly _serviceBrand: undefined;
  check(input: ProjectCloneCheckInput): Promise<ProjectCloneCheck>;
  start(input: StartProjectCloneInput): Promise<ProjectCloneState>;
  /** The clone's state now. Asking keeps it alive: one nobody asks about for a minute is cancelled. */
  get(cloneId: string): ProjectCloneState;
  /** Stops the clone and removes the unfinished copy before it answers. */
  cancel(cloneId: string): Promise<ProjectCloneState>;
}

export const IProjectCloneService: ServiceIdentifier<IProjectCloneService> =
  createDecorator<IProjectCloneService>('projectCloneService');
