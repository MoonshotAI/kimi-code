import {
  IProjectCloneService,
  type ProjectCloneCheck as CoreCheck,
  type ProjectCloneState as CoreState,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import type {
  CheckProjectCloneRequest,
  ProjectCloneCheck,
  ProjectCloneState,
  StartProjectCloneRequest,
} from '../../protocol/rest-project-clone';

export class ProjectClones {
  constructor(private readonly core: Scope) {}

  private get engine(): IProjectCloneService {
    return this.core.accessor.get(IProjectCloneService);
  }

  async check(request: CheckProjectCloneRequest): Promise<ProjectCloneCheck> {
    return toWireCheck(
      await this.engine.check({
        address: request.address,
        ...(request.parent === undefined ? {} : { parent: request.parent }),
        ...(request.known_folders === undefined ? {} : { knownFolders: request.known_folders }),
      }),
    );
  }

  async start(request: StartProjectCloneRequest): Promise<ProjectCloneState> {
    return toWireState(
      await this.engine.start({
        address: request.address,
        parent: request.parent,
        ...(request.branch === undefined ? {} : { branch: request.branch }),
      }),
    );
  }

  get(cloneId: string): ProjectCloneState {
    return toWireState(this.engine.get(cloneId));
  }

  async cancel(cloneId: string): Promise<ProjectCloneState> {
    return toWireState(await this.engine.cancel(cloneId));
  }
}

function toWireCheck(check: CoreCheck): ProjectCloneCheck {
  return {
    status: check.status,
    ...(check.repository === undefined ? {} : { repository: { ...check.repository } }),
    branches: [...check.branches],
    ...(check.defaultBranch === undefined ? {} : { default_branch: check.defaultBranch }),
    ...(check.branch === undefined ? {} : { branch: check.branch }),
    ...(check.failure === undefined ? {} : { failure: { ...check.failure } }),
    ...(check.target === undefined ? {} : { target: { ...check.target } }),
    ...(check.existingFolder === undefined ? {} : { existing_folder: check.existingFolder }),
  };
}

function toWireState(state: CoreState): ProjectCloneState {
  return {
    id: state.id,
    status: state.status,
    phase: state.phase,
    percent: state.percent,
    ...(state.receivedBytes === undefined ? {} : { received_bytes: state.receivedBytes }),
    path: state.path,
    repository: { ...state.repository },
    ...(state.branch === undefined ? {} : { branch: state.branch }),
    ...(state.failure === undefined ? {} : { failure: { ...state.failure } }),
  };
}
