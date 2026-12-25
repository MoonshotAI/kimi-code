import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ClientKind, VisibilityClientKind } from '#/app/clientKind/clientKind';

import type { ImplicitDecision } from './implicitProject';

export type ProjectKind = 'managed' | 'implicit';

export interface Project {
  readonly id: string;
  readonly root: string;
  readonly name: string;
  readonly kind: ProjectKind;
  readonly additionalDirs: readonly string[];
  readonly createdAt: number;
  readonly lastOpenedAt: number;
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly VisibilityClientKind[];
}

export interface ProjectCreate {
  readonly root: string;
  readonly name?: string;
  readonly additionalDirs?: readonly string[];
  readonly idempotencyKey?: string;
  readonly clientKind?: ClientKind;
}

export interface ProjectUpdate {
  readonly name?: string;
  readonly additionalDirs?: readonly string[];
}

export interface IProjectService {
  readonly _serviceBrand: undefined;

  list(): Promise<readonly Project[]>;
  get(id: string): Promise<Project | undefined>;
  create(input: ProjectCreate): Promise<Project>;
  /** `projectChat`: a folder that is new here is only registered for the chat of a Tower Project. */
  resolveImplicit(dir: string, clientKind?: ClientKind, projectChat?: boolean): Promise<Project>;
  peekImplicit(dir: string): Promise<ImplicitDecision>;
  reviveImplicit(id: string, workDir: string): Promise<Project>;
  projectDirAt(project: Pick<Project, 'root'>, dir: string): Promise<string | undefined>;
  acceptsWorkDir(project: Pick<Project, 'root'>, dir: string): Promise<boolean>;
  touch(id: string): Promise<Project | undefined>;
  update(id: string, patch: ProjectUpdate): Promise<Project | undefined>;
  setPrimary(id: string, path: string): Promise<Project | undefined>;
  addVisibleClients(id: string, clientKinds: readonly VisibilityClientKind[] | undefined): Promise<Project | undefined>;
  /** Stores that these implicit folders only hold project chats. */
  markProjectChatFolders(ids: readonly string[]): Promise<void>;
  readProjectConfigDirs(root: string): Promise<readonly string[]>;
  delete(id: string): Promise<void>;
}

export const IProjectService: ServiceIdentifier<IProjectService> =
  createDecorator<IProjectService>('workspaceService');
