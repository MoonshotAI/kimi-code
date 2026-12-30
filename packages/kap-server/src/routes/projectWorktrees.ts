import type { Scope } from '@moonshot-ai/agent-core-v2';
import type { z } from 'zod';

import { okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import {
  defineRoute,
  type GetRouteHost,
  type PostRouteHost,
  type PutRouteHost,
} from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { projectIdParamSchema } from '../protocol/rest-project';
import {
  approveProjectScriptRequestSchema,
  forgetProjectWorktreesRequestSchema,
  forgetProjectWorktreesResponseSchema,
  initProjectRepoRequestSchema,
  inspectProjectWorktreesRequestSchema,
  inspectProjectWorktreesResponseSchema,
  leaveProjectWorktreesOnBranchRequestSchema,
  leaveProjectWorktreesOnBranchResponseSchema,
  listProjectScriptsResponseSchema,
  mergeProjectThreadsRequestSchema,
  mergeProjectThreadsResponseSchema,
  projectFreeSpacePlanSchema,
  projectMergePreviewQuerySchema,
  projectMergePreviewSchema,
  projectRepoInfoSchema,
  projectScriptKindSchema,
  projectScriptParamSchema,
  projectScriptStateSchema,
  projectWorktreesResponseSchema,
  putProjectScriptRequestSchema,
  removeProjectWorktreesRequestSchema,
  removeProjectWorktreesResponseSchema,
} from '../protocol/rest-project-worktree';
import { ProjectWorktrees } from '../services/worktrees/projectWorktrees';
import { sendMappedError } from './sessionErrors';

type ProjectWorktreesRouteHost = GetRouteHost & PostRouteHost & PutRouteHost;

interface Reply {
  send(payload: unknown): unknown;
}

const projectErrors = {
  [ErrorCode.VALIDATION_FAILED]: {},
  [ErrorCode.PROJECT_NOT_FOUND]: {},
} as const;

async function answer<T>(req: { id: string }, reply: Reply, run: () => Promise<T>): Promise<void> {
  try {
    reply.send(okEnvelope(await run(), req.id));
  } catch (error) {
    sendMappedError(reply, req, error);
  }
}

export function registerProjectWorktreeRoutes(app: ProjectWorktreesRouteHost, core: Scope): void {
  const worktrees = new ProjectWorktrees(core);

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/worktrees',
      params: projectIdParamSchema,
      success: { data: projectWorktreesResponseSchema },
      errors: projectErrors,
      description:
        "List the worktrees of a Project's threads with the state of its repository, its worktree settings and free disk space. capabilities names the optional parts this server supports",
      tags: ['projects'],
      operationId: 'listProjectWorktrees',
    },
    (req, reply) => answer(req, reply, () => worktrees.overview(req.params.project_id)),
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const inspectRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::inspect',
      params: projectIdParamSchema,
      body: inspectProjectWorktreesRequestSchema,
      success: { data: inspectProjectWorktreesResponseSchema },
      errors: projectErrors,
      description:
        'Report what removing each worktree would lose. checked is false, with error set, when that could not be determined or the worktree is not part of the Project',
      tags: ['projects'],
      operationId: 'inspectProjectWorktrees',
    },
    (req, reply) =>
      answer(req, reply, async () => ({
        items: await worktrees.inspect(req.params.project_id, req.body.worktree_ids),
      })),
  );
  app.post(inspectRoute.path, inspectRoute.options, inspectRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const removeRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::remove',
      params: projectIdParamSchema,
      body: removeProjectWorktreesRequestSchema,
      success: { data: removeProjectWorktreesResponseSchema },
      errors: projectErrors,
      description:
        'Remove worktrees of a Project. allow states what may be lost: "nothing", "unmerged" (commits that are not in the target branch) or "files" (uncommitted files as well). save_copies first copies the uncommitted files into the Project folder. Each worktree succeeds or fails on its own',
      tags: ['projects'],
      operationId: 'removeProjectWorktrees',
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const results = await worktrees.remove(req.params.project_id, req.body);
        requestLog(req)?.info(
          {
            project_id: req.params.project_id,
            removed: results.filter((result) => result.removed).map((result) => result.worktree_id),
            action: 'project_worktrees:remove',
          },
          'project worktrees removed',
        );
        return { results };
      }),
  );
  app.post(removeRoute.path, removeRoute.options, removeRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const forgetRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::forget',
      params: projectIdParamSchema,
      body: forgetProjectWorktreesRequestSchema,
      success: { data: forgetProjectWorktreesResponseSchema },
      errors: projectErrors,
      description:
        'Stop tracking worktrees whose folder is no longer a working git worktree or was moved (attention "broken" or "moved"). Deletes nothing: path says where the folder is. Refused per worktree for any other state and while a thread holds it',
      tags: ['projects'],
      operationId: 'forgetProjectWorktrees',
    },
    (req, reply) =>
      answer(req, reply, async () => ({
        results: await worktrees.forget(req.params.project_id, req.body.worktree_ids),
      })),
  );
  app.post(forgetRoute.path, forgetRoute.options, forgetRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const leaveRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::leave_on_branch',
      params: projectIdParamSchema,
      body: leaveProjectWorktreesOnBranchRequestSchema,
      success: { data: leaveProjectWorktreesOnBranchResponseSchema },
      errors: { ...projectErrors, [ErrorCode.PROJECT_WORKTREE_NOT_FOUND]: {} },
      description:
        'Leave the unmerged commits of these worktrees on their branches, so that they no longer hold the worktrees back. Returns the updated worktrees',
      tags: ['projects'],
      operationId: 'leaveProjectWorktreesOnBranch',
    },
    (req, reply) =>
      answer(req, reply, async () => ({
        items: await worktrees.leaveOnBranch(req.params.project_id, req.body.worktree_ids),
      })),
  );
  app.post(leaveRoute.path, leaveRoute.options, leaveRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const previewRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/worktrees::merge_preview',
      params: projectIdParamSchema,
      querystring: projectMergePreviewQuerySchema,
      success: { data: projectMergePreviewSchema },
      errors: projectErrors,
      description:
        'Show what merging the work of threads into the target branch would do. thread_ids is a comma-separated list; without it every thread with a worktree is considered',
      tags: ['projects'],
      operationId: 'previewProjectMerge',
    },
    (req, reply) =>
      answer(req, reply, () => {
        const threadIds = req.query.thread_ids
          ?.split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        return worktrees.mergePreview(req.params.project_id, threadIds);
      }),
  );
  app.get(previewRoute.path, previewRoute.options, previewRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const mergeRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::merge',
      params: projectIdParamSchema,
      body: mergeProjectThreadsRequestSchema,
      success: { data: mergeProjectThreadsResponseSchema },
      errors: { ...projectErrors, [ErrorCode.PROJECT_MERGE_BLOCKED]: {} },
      description:
        'Merge the committed work of threads into the target branch, one after the other. A conflict leaves the main folder unchanged and asks the thread to resolve it in its worktree',
      tags: ['projects'],
      operationId: 'mergeProjectThreads',
    },
    (req, reply) =>
      answer(req, reply, async () => ({
        results: await worktrees.merge(req.params.project_id, req.body.thread_ids),
      })),
  );
  app.post(mergeRoute.path, mergeRoute.options, mergeRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const initRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/worktrees::init_repo',
      params: projectIdParamSchema,
      body: initProjectRepoRequestSchema,
      success: { data: projectRepoInfoSchema },
      errors: { ...projectErrors, [ErrorCode.FS_GIT_UNAVAILABLE]: {} },
      description:
        'Run git init in the main folder of a Project. Commits nothing, so unavailable_reason stays "no_commits" until the first commit',
      tags: ['projects'],
      operationId: 'initProjectRepo',
    },
    (req, reply) => answer(req, reply, () => worktrees.initRepo(req.params.project_id)),
  );
  app.post(initRoute.path, initRoute.options, initRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const spaceRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/worktrees::free_space',
      params: projectIdParamSchema,
      success: { data: projectFreeSpacePlanSchema },
      errors: projectErrors,
      description: 'Group the worktrees of a Project by what removing them would lose, with the space each group frees',
      tags: ['projects'],
      operationId: 'planProjectFreeSpace',
    },
    (req, reply) => answer(req, reply, () => worktrees.freeSpace(req.params.project_id)),
  );
  app.get(spaceRoute.path, spaceRoute.options, spaceRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const scriptsRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/scripts',
      params: projectIdParamSchema,
      success: { data: listProjectScriptsResponseSchema },
      errors: projectErrors,
      description: 'Read the setup and cleanup scripts of a Project and whether their current content is approved',
      tags: ['projects'],
      operationId: 'listProjectScripts',
    },
    (req, reply) =>
      answer(req, reply, async () => ({ scripts: await worktrees.scripts(req.params.project_id) })),
  );
  app.get(scriptsRoute.path, scriptsRoute.options, scriptsRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const putScriptRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/scripts/{kind}',
      params: projectScriptParamSchema,
      body: putProjectScriptRequestSchema,
      success: { data: projectScriptStateSchema },
      errors: projectErrors,
      description: 'Replace a script of a Project. The last approved version keeps running until the new one is approved',
      tags: ['projects'],
      operationId: 'putProjectScript',
    },
    (req, reply) =>
      answer(req, reply, () => worktrees.writeScript(req.params.project_id, req.params.kind, req.body.content)),
  );
  app.put(putScriptRoute.path, putScriptRoute.options, putScriptRoute.handler as Parameters<PutRouteHost['put']>[2]);

  for (const kind of projectScriptKindSchema.options) registerApproveRoute(app, worktrees, kind);
}

function registerApproveRoute(
  app: PostRouteHost,
  worktrees: ProjectWorktrees,
  kind: z.infer<typeof projectScriptKindSchema>,
): void {
  const route = defineRoute(
    {
      method: 'POST',
      path: `/projects/{project_id}/scripts/${kind}::approve`,
      params: projectIdParamSchema,
      body: approveProjectScriptRequestSchema,
      success: { data: projectScriptStateSchema },
      errors: { ...projectErrors, [ErrorCode.PROJECT_SCRIPT_CHANGED]: {} },
      description: `Approve the ${kind} script of a Project. sha256 names the content that was reviewed; the call fails if the script has changed since`,
      tags: ['projects'],
      operationId: `approveProject${kind === 'setup' ? 'Setup' : 'Cleanup'}Script`,
    },
    (req, reply) =>
      answer(req, reply, () => worktrees.approveScript(req.params.project_id, kind, req.body.sha256)),
  );
  app.post(route.path, route.options, route.handler as Parameters<PostRouteHost['post']>[2]);
}
