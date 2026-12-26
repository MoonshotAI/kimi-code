import type { Scope } from '@moonshot-ai/agent-core-v2';

import { okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  checkProjectCloneRequestSchema,
  projectCloneCheckSchema,
  projectCloneIdParamSchema,
  projectCloneStateSchema,
  startProjectCloneRequestSchema,
} from '../protocol/rest-project-clone';
import { ProjectClones } from '../services/projectClones/projectClones';
import { sendMappedError } from './sessionErrors';

type ProjectClonesRouteHost = GetRouteHost & PostRouteHost;

const cloneErrors = { [ErrorCode.VALIDATION_FAILED]: {} } as const;

async function answer<T>(req: { id: string }, reply: { send(payload: unknown): unknown }, run: () => Promise<T> | T): Promise<void> {
  try {
    reply.send(okEnvelope(await run(), req.id));
  } catch (error) {
    sendMappedError(reply, req, error);
  }
}

export function registerProjectCloneRoutes(app: ProjectClonesRouteHost, core: Scope): void {
  const clones = new ProjectClones(core);

  const checkRoute = defineRoute(
    {
      method: 'POST',
      path: '/project_clones::check',
      body: checkProjectCloneRequestSchema,
      success: { data: projectCloneCheckSchema },
      errors: cloneErrors,
      description:
        'Read a repository address (https, SSH, owner/name on GitHub or a pasted git clone command) and ask the host for its branches with git ls-remote. target is the new folder in parent: the repository name, or the next free one when that is taken. existing_folder is a folder, at that name or among known_folders, that already holds this repository. Never asks for a password',
      tags: ['projects'],
      operationId: 'checkProjectClone',
    },
    (req, reply) => answer(req, reply, () => clones.check(req.body)),
  );
  app.post(checkRoute.path, checkRoute.options, checkRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const startRoute = defineRoute(
    {
      method: 'POST',
      path: '/project_clones',
      body: startProjectCloneRequestSchema,
      success: { data: projectCloneStateSchema },
      errors: cloneErrors,
      description:
        'Start cloning a repository into a new folder in parent on this computer. Creates no project. The copy is made in a hidden folder and renamed into place when it is complete; on failure or cancel it is removed. A clone nobody asks about with GET for about a minute is cancelled',
      tags: ['projects'],
      operationId: 'startProjectClone',
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const state = await clones.start(req.body);
        requestLog(req)?.info(
          { clone_id: state.id, repository: state.repository.address, action: 'project_clones:start' },
          'project clone started',
        );
        return state;
      }),
  );
  app.post(startRoute.path, startRoute.options, startRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/project_clones/{clone_id}',
      params: projectCloneIdParamSchema,
      success: { data: projectCloneStateSchema },
      errors: cloneErrors,
      description: "A clone's progress and result. Asking keeps it going",
      tags: ['projects'],
      operationId: 'getProjectClone',
    },
    (req, reply) => answer(req, reply, () => clones.get(req.params.clone_id)),
  );
  app.get(getRoute.path, getRoute.options, getRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const cancelRoute = defineRoute(
    {
      method: 'POST',
      path: '/project_clones::cancel',
      body: projectCloneIdParamSchema,
      success: { data: projectCloneStateSchema },
      errors: cloneErrors,
      description: 'Stop a clone and remove the unfinished copy before answering. A finished clone is left as it is',
      tags: ['projects'],
      operationId: 'cancelProjectClone',
    },
    (req, reply) => answer(req, reply, () => clones.cancel(req.body.clone_id)),
  );
  app.post(cancelRoute.path, cancelRoute.options, cancelRoute.handler as Parameters<PostRouteHost['post']>[2]);
}
