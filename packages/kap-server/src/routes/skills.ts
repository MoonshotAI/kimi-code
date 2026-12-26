import {
  Error2,
  ErrorCodes,
  IAgentEnvironmentBindingService,
  IAgentEnvironmentService,
  IAgentSkillService,
  IBootstrapService,
  IFileService,
  ISessionContext,
  ISessionIndex,
  ISessionMediaStore,
  ISessionMessagingService,
  ISessionSkillCatalog,
  ISessionThreadsService,
  MAIN_AGENT_ID,
  getOrRestoreAgent,

  IProjectService,
  ISkillManager,
  isError2,
  listProjectSkills,
  isUserActivatableSkillType,
  reloadOnStale,
  resumeSessionById,
  type IAgentScopeHandle,
  type ISessionScopeHandle,
  type Scope,
  type SkillEntry,
  type SkillFileTarget,
  IAgentLoopService,
  IEventBus,
} from '@moonshot-ai/agent-core-v2';
import { join } from 'node:path';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import {
  assertPromptFileRefs,
  assertPromptPathRefs,
  contentHasPathRefs,
  contentToCoreParts,
  resolvePromptMediaFiles,
  resolvePromptSessionMediaRefs,
  environmentMediaTargets,
  type PromptMediaPreparation,
} from '../lib/promptMedia';
import { acceptedPromptOf, isSameActivation, promptIdConflict } from '../lib/promptResend';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { ensureMainAgent as ensureMainAgentHandle } from '../transport/mainAgent';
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
  type ActivateSkillRequest,
  type SkillEntryWire,
} from '../protocol/rest-skill';
import { workspaceIdParamSchema } from '../protocol/rest-workspace';
import type { SkillDescriptor } from '../protocol/skill';
import { parseActionSuffix } from './action-suffix';
import { sendEnvironmentError } from '../lib/environmentError';
import { beginPromptAttempt, PROMPT_BODY_MAX_BYTES, watchPromptSettlements, type PromptAttempt } from './prompts';
import {
  sendMappedError as sendSessionMappedError,
  sessionConflictErrors,
} from './sessionErrors';
import { holdSkillActivationForWorktree } from './worktreeHold';
import { skillsForCheckout } from './checkoutSkillPaths';

type SkillsRouteHost = GetRouteHost & PostRouteHost;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const skillTailParamsSchema = z.object({
  session_id: z.string().min(1),
  tail: z.string().min(1),
});

type ResolvedSession =
  | { readonly handle: ISessionScopeHandle }
  | { readonly envelope: ReturnType<typeof errEnvelope> };

async function resolveActivatedSession(
  core: Scope,
  sessionId: string,
  requestId: string,
): Promise<ResolvedSession> {
  const handle = await resumeSessionById(core.accessor, sessionId);
  if (handle !== undefined) return { handle };

  const summary = await core.accessor.get(ISessionIndex).get(sessionId);
  const msg =
    summary === undefined
      ? `session ${sessionId} does not exist`
      : `session ${sessionId} is not activated, you need to activate it first`;
  return { envelope: errEnvelope(ErrorCode.SESSION_NOT_FOUND, msg, requestId) };
}

export function registerSkillsRoutes(app: SkillsRouteHost, core: Scope): void {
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
      const { session_id } = req.params;
      const resolved = await resolveActivatedSession(core, session_id, req.id);
      if ('envelope' in resolved) {
        reply.send(resolved.envelope);
        return;
      }
      const catalog = resolved.handle.accessor.get(ISessionSkillCatalog);
      await catalog.ready;
      const skills = catalog.catalog.listSkills().map(toProtocolSkill);
      reply.send(okEnvelope({ skills }, req.id));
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
      const { workspace_id } = req.params;
      const ws = await core.accessor.get(IProjectService).get(workspace_id);
      if (ws === undefined) {
        reply.send(
          errEnvelope(
            ErrorCode.WORKSPACE_NOT_FOUND,
            `workspace ${workspace_id} does not exist`,
            req.id,
          ),
        );
        return;
      }
      const skills = (
        await listProjectSkills(core.accessor, ws.root, ws.additionalDirs)
      ).map(toProtocolSkill);
      reply.send(okEnvelope({ skills }, req.id));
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
      try {
        const entries = await core.accessor.get(ISkillManager).list({
          ...(req.query.source === undefined ? {} : { sources: [req.query.source].flat() }),
          ...(req.query.scope === undefined ? {} : { scopes: [req.query.scope].flat() }),
          ...(req.query.project_id === undefined ? {} : { projectId: req.query.project_id }),
        });
        reply.send(okEnvelope({ skills: entries.map(toSkillEntryWire) }, req.id));
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.WORKSPACE_NOT_FOUND) {
          reply.send(errEnvelope(ErrorCode.WORKSPACE_NOT_FOUND, error.message, req.id));
          return;
        }
        throw error;
      }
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
      try {
        const entry = await core.accessor.get(ISkillManager).setEnabled(req.body.path, req.body.enabled);
        reply.send(okEnvelope(toSkillEntryWire(entry), req.id));
      } catch (error) {
        if (sendSkillManagerError(reply, req.id, error)) return;
        throw error;
      }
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
      try {
        await core.accessor.get(ISkillManager).delete(req.body.path);
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        if (sendSkillManagerError(reply, req.id, error)) return;
        throw error;
      }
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
      const target = toSkillFileTarget(req.query);
      if (target === undefined) {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Provide exactly one of path or builtin', req.id));
        return;
      }
      try {
        const files = await core.accessor.get(ISkillManager).listFiles(target);
        reply.send(okEnvelope({ files: files.map((file) => ({ ...file })) }, req.id));
      } catch (error) {
        if (sendSkillManagerError(reply, req.id, error)) return;
        throw error;
      }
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
      const target = toSkillFileTarget(req.query);
      if (target === undefined) {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Provide exactly one of path or builtin', req.id));
        return;
      }
      try {
        const file = await core.accessor.get(ISkillManager).readFile(target, req.query.file);
        reply.send(okEnvelope({
          path: file.path,
          content: file.content,
          encoding: file.encoding,
          is_binary: file.isBinary,
          size: file.size,
        }, req.id));
      } catch (error) {
        if (sendSkillManagerError(reply, req.id, error)) return;
        throw error;
      }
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
      const { session_id, tail } = req.params;
      const parsed = parseActionSuffix({
        tail,
        allowedActions: ['activate'] as const,
        resourceLabel: 'skill_name',
      });
      if (parsed.kind === 'invalid') {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, parsed.reason, req.id));
        return;
      }
      if (parsed.kind === 'bare') {
        reply.send(
          errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`, req.id),
        );
        return;
      }

      let attempt: PromptAttempt;
      try {
        attempt = beginPromptAttempt(session_id, req.body.prompt_id, { route: 'skills', tail, body: req.body });
        if (attempt.earlier !== undefined) {
          reply.send(okEnvelope(await attempt.earlier, req.id));
          return;
        }
      } catch (error) {
        sendMappedError(reply, req, error);
        return;
      }

      try {
        const held = await holdSkillActivationForWorktree(core, session_id, attempt.id, parsed.id, req.body);
        if (held !== undefined) attempt.enqueued();
        const response =
          held ??
          (await runSkillActivation(core, session_id, parsed.id, req.body, attempt.id, {
            requestId: req.id,
            onEnqueued: () => {
              attempt.enqueued();
            },
            onActivated: () => {
              requestLog(req)?.info({ session_id, skill_name: parsed.id }, 'skill activated');
            },
          }));
        attempt.succeed(response);
        reply.send(okEnvelope(response, req.id));
      } catch (error) {
        attempt.fail(error);
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    activateSkillRoute.path,
    { ...activateSkillRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES },
    activateSkillRoute.handler as Parameters<SkillsRouteHost['post']>[2],
  );
}

function isMainAgent(agentId: string | undefined): boolean {
  return agentId === undefined || agentId === MAIN_AGENT_ID;
}

async function targetAgent(session: ISessionScopeHandle, agentId: string | undefined): Promise<IAgentScopeHandle> {
  if (agentId === undefined || agentId === MAIN_AGENT_ID) return ensureMainAgentHandle(session);
  const known = (await session.accessor.get(ISessionThreadsService).get(agentId)) !== undefined;
  const agent = known ? await getOrRestoreAgent(session, agentId) : undefined;
  if (agent === undefined) throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `agent ${agentId} does not exist`);
  return agent;
}

export async function runSkillActivation(
  core: Scope,
  session_id: string,
  skillId: string,
  request: ActivateSkillRequest,
  promptId: string,
  context: { readonly requestId: string; readonly onEnqueued?: () => void; readonly onActivated?: () => void },
): Promise<unknown> {
  const [skill] = (await skillsForCheckout(core, session_id, [{ name: skillId, path: request.path }])) ?? [];
  const body: ActivateSkillRequest = skill?.path === request.path ? request : { ...request, path: skill?.path };
  const activateOnce = async (): Promise<unknown> => {
    const resolved = await resolveActivatedSession(core, session_id, context.requestId);
    if ('envelope' in resolved) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, resolved.envelope.msg);
    const { prompt_id } = body;
    if (prompt_id !== undefined) {
      const loop = (await targetAgent(resolved.handle, body.agent_id)).accessor.get(IAgentLoopService);
      const accepted = acceptedPromptOf(loop, prompt_id);
      if (accepted !== undefined) {
        const media = resolved.handle.accessor.get(ISessionMediaStore);
        const isSent = ({ path, args, attachments = [] }: ActivateSkillRequest) =>
          isSameActivation(accepted, { skill: { name: skillId, path, args }, attachments }, media);
        if (!(await isSent(body)) && !(await isSent(request))) throw promptIdConflict(prompt_id);
        return { activated: true, skill_name: skillId, prompt_id };
      }
    }

    let preparedMedia: PromptMediaPreparation | undefined;
    try {
      const attachments = body.attachments ?? [];
      const attachmentParts: ContentPart[] = [];
      if (attachments.length > 0) {
        if (contentHasPathRefs(attachments)) {
          const agent = await targetAgent(resolved.handle, body.agent_id);
          if (agent.accessor.get(IAgentEnvironmentBindingService).current.environmentId !== 'local') {
            throw new Error2(
              ErrorCodes.REQUEST_INVALID,
              'file attachments by server-local path require the local environment',
            );
          }
        }
        const catalog = resolved.handle.accessor.get(ISessionSkillCatalog);
        await catalog.ready;
        const skill = catalog.catalog.getSkill(skillId, body.path);
        if (skill === undefined) {
          if (catalog.catalog.isDisabled(skillId, body.path)) {
            throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skillId}" is disabled`);
          }
          throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skillId}" was not found`);
        }
        if (!isUserActivatableSkillType(skill.metadata.type)) {
          throw new Error2(
            ErrorCodes.SKILL_TYPE_UNSUPPORTED,
            `Skill "${skill.name}" cannot be activated by the user`,
          );
        }
        await assertPromptFileRefs(attachments, core.accessor.get(IFileService));
        await assertPromptPathRefs(attachments);
        const resolvedSessionMedia = await resolvePromptSessionMediaRefs(
          attachments,
          resolved.handle.accessor.get(ISessionMediaStore),
          core.accessor.get(IFileService),
        );
        const sessionDir = resolved.handle.accessor.get(ISessionContext).sessionDir;
        const agent = await targetAgent(resolved.handle, body.agent_id);
        const environmentMedia = environmentMediaTargets(
          agent.accessor.get(IAgentEnvironmentBindingService).current,
          agent.accessor.get(IAgentEnvironmentService),
        );
        try {
          preparedMedia = await resolvePromptMediaFiles(
            resolvedSessionMedia,
            core.accessor.get(IFileService),
            core.accessor.get(IBootstrapService).cacheDir,
            {
              providerType: agent.accessor
                .get(IAgentLoopService)
                .getModelProviderType(),
              resolveAttachmentsTarget: environmentMedia.resolveAttachmentsTarget ?? (async () => ({
                dir: join(sessionDir, 'attachments'),
              })),
            },
          );
        } finally {
          environmentMedia.dispose();
        }
        await preparedMedia.materializeToSession(
          resolved.handle.accessor.get(ISessionMediaStore),
        );
        attachmentParts.push(...contentToCoreParts(preparedMedia.content));
      }
      const agent = await targetAgent(resolved.handle, body.agent_id);
      const promptAttachments =
        preparedMedia !== undefined && preparedMedia.attachments.length > 0
          ? preparedMedia.attachments
          : undefined;
      if (!isMainAgent(body.agent_id)) resolved.handle.accessor.get(ISessionMessagingService).resetBounceCounter();
      const activation = agent.accessor.get(IAgentSkillService);
      const settlement = watchPromptSettlements(agent.accessor.get(IEventBus));
      const staging = preparedMedia;
      let activated: Awaited<ReturnType<typeof activation.activate>>;
      try {
        activated = await activation.activate({
          name: skillId,
          path: body.path,
          args: body.args,
          promptId: promptId,
          ...(isMainAgent(body.agent_id) ? {} : { delivery: 'queue' as const }),
          clientMetadata: body.metadata === undefined ? undefined : [structuredClone(body.metadata)],
          content: attachmentParts,
          attachments: promptAttachments,
        });
      } catch (error) {
        settlement.dispose();
        throw error;
      }
      context.onEnqueued?.();
      settlement.settle(activated.prompt_id, () => staging?.discard() ?? undefined);
      preparedMedia = undefined;
      context.onActivated?.();
      return { activated: true, skill_name: skillId, prompt_id: activated.prompt_id };
    } catch (error) {
      await preparedMedia?.discardStaged();
      throw error;
    }
  };
  return reloadOnStale(core.accessor, session_id, activateOnce);
}

function toSkillFileTarget(
  query: { readonly path?: string; readonly builtin?: string },
): SkillFileTarget | undefined {
  if ((query.path === undefined) === (query.builtin === undefined)) return undefined;
  return query.path !== undefined ? { path: query.path } : { builtin: query.builtin! };
}

function sendSkillManagerError(
  reply: { send(payload: unknown): unknown },
  reqId: string,
  error: unknown,
): boolean {
  if (!isError2(error)) return false;
  if (error.code === ErrorCodes.SKILL_NOT_FOUND) {
    reply.send(errEnvelope(ErrorCode.SKILL_NOT_FOUND, error.message, reqId));
    return true;
  }
  if (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID) {
    reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, reqId));
    return true;
  }
  return false;
}

function toSkillEntryWire(entry: SkillEntry): SkillEntryWire {
  return {
    name: entry.name,
    description: entry.description,
    source: entry.source,
    scope: entry.scope,
    ...(entry.path === undefined ? {} : { path: entry.path }),
    ...(entry.projectId === undefined ? {} : { project_id: entry.projectId }),
    ...(entry.projectDir === undefined ? {} : { project_dir: entry.projectDir }),
    ...(entry.plugin === undefined ? {} : { plugin: { ...entry.plugin } }),
    enabled: entry.enabled,
    toggleable: entry.toggleable,
    ...(entry.type === undefined ? {} : { type: entry.type }),
    ...(entry.overriddenBy === undefined
      ? {}
      : {
          overridden_by: {
            source: entry.overriddenBy.source,
            ...(entry.overriddenBy.scope === undefined ? {} : { scope: entry.overriddenBy.scope }),
            ...(entry.overriddenBy.projectId === undefined ? {} : { project_id: entry.overriddenBy.projectId }),
            ...(entry.overriddenBy.plugin === undefined ? {} : { plugin: { ...entry.overriddenBy.plugin } }),
          },
        }),
  };
}

type SkillElement = ReturnType<ISessionSkillCatalog['catalog']['listSkills']>[number];

function toProtocolSkill(skill: SkillElement): SkillDescriptor {
  const base: SkillDescriptor = {
    name: skill.name,
    description: skill.description,
    path: skill.path,
    source: skill.source,
    workspace_dir: skill.workspaceDir,
  };
  const type = skill.metadata.type;
  const disableModelInvocation = skill.metadata.disableModelInvocation;
  return {
    ...base,
    ...(type !== undefined ? { type } : {}),
    ...(disableModelInvocation !== undefined
      ? { disable_model_invocation: disableModelInvocation }
      : {}),
    scopes: skill.scopes === undefined ? undefined : [...skill.scopes],
  };
}

function sendMappedError(
  reply: { send(payload: unknown): unknown },
  req: { id: string },
  error: unknown,
): void {
  if (sendEnvironmentError(reply, req.id, error)) return;
  sendSessionMappedError(reply, req, error);
}
