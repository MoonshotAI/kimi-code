import {
  activateSkill,
  deleteSkillEntry,
  listSessionSkills,
  listSkillEntries,
  listSkillFiles,
  listWorkspaceSkills,
  readSkillFile,
  setSkillEnabled,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { sendEnvironmentError } from '../lib/environmentError';
import { replyWithOperation } from '../lib/kapOperation';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  activateSkillRequestSchema,
  activateSkillResultSchema,
  deleteSkillRequestSchema,
  listSkillEntriesQuerySchema,
  listSkillEntriesResponseSchema,
  listSkillFilesQuerySchema,
  listSkillFilesResponseSchema,
  listSkillsResponseSchema,
  readSkillFileQuerySchema,
  setSkillEnabledRequestSchema,
  skillEntrySchema,
  skillFileContentSchema,
} from '../protocol/rest-skill';
import { workspaceIdParamSchema } from '../protocol/rest-workspace';
import { PROMPT_BODY_MAX_BYTES } from './prompts';
import { sendMappedError as sendSessionMappedError, sessionConflictErrors } from './sessionErrors';

type SkillsRouteHost = GetRouteHost & PostRouteHost;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const skillTailParamsSchema = z.object({
  session_id: z.string().min(1),
  tail: z.string().min(1),
});

export function registerSkillsRoutes(app: SkillsRouteHost, core: Scope): void {
  const context = { core };

  const listSkillsRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/skills',
      params: sessionIdParamSchema,
      success: { data: listSkillsResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'List the skills available to a session',
      tags: ['skills'],
      operationId: 'listSkills',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listSessionSkills(context, req.params));
    },
  );
  app.get(
    listSkillsRoute.path,
    listSkillsRoute.options,
    listSkillsRoute.handler as Parameters<SkillsRouteHost['get']>[2],
  );

  const listWorkspaceSkillsRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces/{workspace_id}/skills',
      params: workspaceIdParamSchema,
      success: { data: listSkillsResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'List the skills available to a workspace (no session required)',
      tags: ['skills'],
      operationId: 'listWorkspaceSkills',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listWorkspaceSkills(context, req.params));
    },
  );
  app.get(
    listWorkspaceSkillsRoute.path,
    listWorkspaceSkillsRoute.options,
    listWorkspaceSkillsRoute.handler as Parameters<SkillsRouteHost['get']>[2],
  );

  const listSkillEntriesRoute = defineRoute(
    {
      method: 'GET',
      path: '/skills',
      querystring: listSkillEntriesQuerySchema,
      success: { data: listSkillEntriesResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description:
        'List skills on this machine for skill management. `source` (custom | plugin | builtin) is where a skill comes from; `scope` (global | project) is where it applies. Both are repeatable filters (OR within a field, AND across fields); omitting both returns everything, including the project skills of every local project. `project_id` (ids from `GET /workspaces`) narrows project-scope entries to one project, does not filter global ones, and makes that project the context for `overridden_by` on global entries. Unlike `/workspaces/{workspace_id}/skills`, same-named skills are all listed, a skill directory read by several projects appears once per project, and disabled skills are included with `enabled: false`. Entries shadowed by an enabled higher-priority same-named skill in the current view carry `overridden_by`. `custom` + `global` covers the user skill directories and `extra_skill_dirs`.',
      tags: ['skills'],
      operationId: 'listSkillEntries',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listSkillEntries(context, req.query));
    },
  );
  app.get(
    listSkillEntriesRoute.path,
    listSkillEntriesRoute.options,
    listSkillEntriesRoute.handler as Parameters<SkillsRouteHost['get']>[2],
  );

  const setSkillEnabledRoute = defineRoute(
    {
      method: 'POST',
      path: '/skills::set-enabled',
      body: setSkillEnabledRequestSchema,
      success: { data: skillEntrySchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SKILL_NOT_FOUND]: {},
      },
      description:
        'Enable or disable one custom skill (global or project) by its `SKILL.md` path, recorded as a path rule in `[[skills.config]]` of the user `config.toml`. Plugin and built-in skills are rejected with `40001`; unknown paths return `40415`. Returns the updated entry; when several local projects read the same skill, the first one is returned.',
      tags: ['skills'],
      operationId: 'setSkillEnabled',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => setSkillEnabled(context, req.body));
    },
  );
  app.post(
    setSkillEnabledRoute.path,
    setSkillEnabledRoute.options,
    setSkillEnabledRoute.handler as Parameters<SkillsRouteHost['post']>[2],
  );

  const deleteSkillRoute = defineRoute(
    {
      method: 'POST',
      path: '/skills::delete',
      body: deleteSkillRequestSchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SKILL_NOT_FOUND]: {},
      },
      description:
        'Delete one custom skill (global or project) by its `SKILL.md` path, removing its skill directory from disk and clearing matching path rules in `[[skills.config]]`. Plugin and built-in skills are rejected with `40001`; unknown paths return `40415`.',
      tags: ['skills'],
      operationId: 'deleteSkillEntry',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => deleteSkillEntry(context, req.body));
    },
  );
  app.post(
    deleteSkillRoute.path,
    deleteSkillRoute.options,
    deleteSkillRoute.handler as Parameters<SkillsRouteHost['post']>[2],
  );

  const listSkillFilesRoute = defineRoute(
    {
      method: 'GET',
      path: '/skills::files',
      querystring: listSkillFilesQuerySchema,
      success: { data: listSkillFilesResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SKILL_NOT_FOUND]: {},
      },
      description:
        'List files inside one skill directory as paths relative to that directory (`SKILL.md` first, then directories and files per level; `.git`, `node_modules`, `__pycache__`, `.DS_Store` and symlinks are skipped). Pass `path` (absolute `SKILL.md` path of a custom or plugin skill) or `builtin` (built-in skill name, which lists a single `SKILL.md`).',
      tags: ['skills'],
      operationId: 'listSkillFiles',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listSkillFiles(context, req.query));
    },
  );
  app.get(
    listSkillFilesRoute.path,
    listSkillFilesRoute.options,
    listSkillFilesRoute.handler as Parameters<SkillsRouteHost['get']>[2],
  );

  const readSkillFileRoute = defineRoute(
    {
      method: 'GET',
      path: '/skills::file',
      querystring: readSkillFileQuerySchema,
      success: { data: skillFileContentSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SKILL_NOT_FOUND]: {},
      },
      description:
        'Read one file inside a skill directory by its relative `file` path (from `GET /skills:files`), plus `path` or `builtin`. Paths escaping the skill directory are rejected with `40001`; files larger than 2 MiB are rejected; binary files return base64 with `is_binary: true`.',
      tags: ['skills'],
      operationId: 'readSkillFile',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => readSkillFile(context, req.query));
    },
  );
  app.get(
    readSkillFileRoute.path,
    readSkillFileRoute.options,
    readSkillFileRoute.handler as Parameters<SkillsRouteHost['get']>[2],
  );

  const activateSkillRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/skills/{tail}',
      body: activateSkillRequestSchema,
      params: skillTailParamsSchema,
      success: { data: activateSkillResultSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.SKILL_NOT_FOUND]: {},
        [ErrorCode.SKILL_NOT_ACTIVATABLE]: {},
        [ErrorCode.FILE_NOT_FOUND]: {},
        [ErrorCode.PROMPT_ID_CONFLICT]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
        [ErrorCode.WORKTREE_STATE_INVALID]: {},
        [ErrorCode.REQUEST_BODY_TOO_LARGE]: {},
        ...sessionConflictErrors,
      },
      description: 'Activate a skill in a session (REST analogue of the /<skill> slash command)',
      tags: ['skills'],
      operationId: 'activateSkill',
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        () =>
          activateSkill(context, req.params, req.body, {
            onActivated: (skill_name) => {
              requestLog(req)?.info({ session_id: req.params.session_id, skill_name }, 'skill activated');
            },
          }),
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(
    activateSkillRoute.path,
    { ...activateSkillRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES },
    activateSkillRoute.handler as Parameters<SkillsRouteHost['post']>[2],
  );
}

function sendMappedError(
  reply: { send(payload: unknown): unknown },
  req: { id: string },
  error: unknown,
): void {
  if (sendEnvironmentError(reply, req.id, error)) return;
  sendSessionMappedError(reply, req, error);
}
