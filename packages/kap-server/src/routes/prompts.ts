import { createHash } from 'node:crypto';
import { join } from 'node:path';

import {
  IBootstrapService,
  visibilityClientKind,
  getOrRestoreAgent,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentEnvironmentBindingService,
  IAgentEnvironmentService,
  IAgentToolPolicyService,
  IAgentSkillService,
  IAgentSwarmService,
  IEventBus,
  IEventService,
  IFileService,
  ISessionManager,
  ISessionMediaStore,
  ISessionMetadata,
  ISessionSkillCatalog,
  isUserActivatableSkillType,
  promptMetadataTextFromContentParts,
  ProfileError,
  type ContextMessage,
  type PromptOrigin,
  type PromptState,
  type PromptWithSkillsResult,
  newMessageId,
  ISessionContext,
  reloadOnStale,
  resumeSessionById,
  IImageLimitsService,
  ITelemetryService,
  applyPromptMetadataUpdate,
  Error2,
  ErrorCodes,
  isError2,
  sessionMediaOriginalsDir,
  type ISessionScopeHandle,
  type ClientKind,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { ErrorCode } from '../protocol/error-codes';
import { projectPromptContentParts, projectUserContent } from '../services/messages/messageProjection';
import {
  legacyPromptSubmissionSchema,
  promptAbortResponseSchema,
  promptIdSchema,
  promptItemSchema,
  promptListResponseSchema,
  promptSteerRequestSchema,
  promptSteerResultSchema,
  promptSubmissionSchema,
  promptSubmitResultSchema,
  queueMoveRequestSchema,
  steerSubmissionSchema,
  type PromptItem,
  type PromptSkillActivation,
  type PromptSubmission,
  type QueueMoveRequest,
  type SteerSubmission,
} from '../protocol/rest-prompt';
import type { ConversationService } from '../services/conversation/conversationService';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import {
  sendMappedError as sendSessionMappedError,
  sessionConflictErrors,
} from './sessionErrors';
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
import { callerClientKind } from '../lib/requestClientKind';
import { requestLog } from '../lib/requestLog';
import { defineRoute, type GetRouteHost, type PostRouteHost, type PutRouteHost } from '../middleware/defineRoute';
import { ensureMainAgent, MAIN_AGENT_ID } from '../transport/mainAgent';
import { type ActionTable, resolveActionTarget, runAction } from './action-dispatch';
import { sendEnvironmentError } from '../lib/environmentError';
import { withdrawHeldPrompt } from '../services/worktrees/heldPrompts';
import { skillsForCheckout } from './checkoutSkillPaths';
import { holdSubmissionForWorktree } from './worktreeHold';
import { applyThinking } from './sessionAgentConfig';

type PromptRouteHost = GetRouteHost & PostRouteHost & PutRouteHost;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const promptParamsSchema = z.object({
  session_id: z.string().min(1),
  prompt_id: promptIdSchema,
});

const validationDetailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

async function resolveSession(core: Scope, sessionId: string): Promise<ISessionScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2('session.not_found', `session ${sessionId} does not exist`);
  }
  return session;
}

async function resolvePrompt(core: Scope, sessionId: string, agentId?: string) {
  return resolvePromptFromSession(await resolveSession(core, sessionId), agentId);
}

async function resolvePromptFromSession(session: ISessionScopeHandle, agentId?: string) {
  const agent =
    agentId === undefined || agentId === MAIN_AGENT_ID
      ? await ensureMainAgent(session)
      : await getOrRestoreAgent(session, agentId);
  if (agent === undefined) {
    throw new Error2('agent.not_found', `agent ${agentId} does not exist`);
  }
  return {
    agentId: agent.id,
    prompt: agent.accessor.get(IAgentLoopService),
    skill: agent.accessor.get(IAgentSkillService),
    events: agent.accessor.get(IEventBus),
    profile: agent.accessor.get(IAgentLoopService),
    toolPolicy: agent.accessor.get(IAgentToolPolicyService),
    permissionMode: agent.accessor.get(IAgentPermissionModeService),
    binding: agent.accessor.get(IAgentEnvironmentBindingService),
    environment: agent.accessor.get(IAgentEnvironmentService),
    swarm: agent.accessor.get(IAgentSwarmService),
  };
}

async function assertActivatableSkills(
  catalog: ISessionSkillCatalog,
  skills: readonly PromptSkillActivation[],
): Promise<void> {
  await catalog.ready;
  for (const skill of skills) {
    const definition = catalog.catalog.getSkill(skill.name, skill.path);
    if (definition === undefined) {
      if (catalog.catalog.isDisabled(skill.name, skill.path)) {
        throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skill.name}" is disabled`);
      }
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skill.name}" was not found`);
    }
    if (!isUserActivatableSkillType(definition.metadata.type)) {
      throw new Error2(
        ErrorCodes.SKILL_TYPE_UNSUPPORTED,
        `Skill "${definition.name}" cannot be activated by the user`,
      );
    }
  }
}

export function registerPromptsRoutes(app: PromptRouteHost, core: Scope, conversations?: ConversationService): void {
  core.accessor.get(ISessionManager).onWillDeleteSession?.((event) => {
    promptAttempts.delete(event.sessionId);
  });
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/prompts',
      params: sessionIdParamSchema,
      success: { data: promptListResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'List the active prompt and queued prompts for a session',
      tags: ['prompts'],
      operationId: 'listPrompts',
    },
    async (req, reply) => {
      try {
        const { session_id } = req.params;
        const result = projectPromptList((await resolvePrompt(core, session_id)).prompt);
        reply.send(okEnvelope(result, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<PromptRouteHost['get']>[2]);

  const runSubmit = async (
    req: { id: string; headers: Record<string, unknown> },
    reply: { send(payload: unknown): unknown },
    session_id: string,
    promptId: string | undefined,
    body: PromptSubmission | SteerSubmission,
    directSteer: boolean,
    legacy = false,
  ): Promise<void> => {
    const toData = (response: unknown): unknown => {
      if (!legacy) return response;
      const { accepted_as: _acceptedAs, turn_id: _turnId, ...item } = response as Record<string, unknown>;
      return item;
    };
    let attempt: PromptAttempt;
    try {
      attempt = beginPromptAttempt(session_id, promptId, {
        route: directSteer ? 'steer' : 'prompts',
        body,
      }, { stoppableBeforeHandOff: !directSteer });
      if (attempt.earlier !== undefined) {
        reply.send(okEnvelope(toData(await attempt.earlier), req.id));
        return;
      }
    } catch (error) {
      sendMappedError(reply, req, error);
      return;
    }
    const clientKind = callerClientKind(core, req.headers);
    try {
      const held = directSteer
        ? undefined
        : await holdSubmissionForWorktree(core, session_id, attempt.id, body as PromptSubmission, clientKind, () => attempt.handOff());
      if (held !== undefined) attempt.enqueued();
      const response = held === undefined
        ? await runPromptSubmission(core, session_id, body as PromptSubmission, attempt.id, directSteer, attempt, clientKind, conversations)
        : { ...held, accepted_as: 'queue' as const };
      attempt.succeed(response);
      reply.send(okEnvelope(toData(response), req.id));
    } catch (error) {
      attempt.fail(error);
      sendMappedError(reply, req, error);
    }
  };
  const promptSubmissionErrors = {
    [ErrorCode.VALIDATION_FAILED]: { detailsSchema: validationDetailsSchema },
    [ErrorCode.SKILL_NOT_FOUND]: {},
    [ErrorCode.SKILL_NOT_ACTIVATABLE]: {},
    [ErrorCode.SESSION_NOT_FOUND]: {},
    [ErrorCode.FILE_NOT_FOUND]: {},
    [ErrorCode.PROMPT_ID_CONFLICT]: {},
    [ErrorCode.AUTH_MODEL_NOT_RESOLVED]: {},
    [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
    [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
    ...sessionConflictErrors,
  };
  const submitRoute = defineRoute(
    {
      method: 'PUT',
      path: '/sessions/{session_id}/prompts/{prompt_id}',
      body: promptSubmissionSchema,
      params: promptParamsSchema,
      success: { data: promptSubmitResultSchema },
      errors: { ...promptSubmissionErrors, [ErrorCode.WORKTREE_STATE_INVALID]: {} },
      description: 'Submit a prompt to a session with a caller-chosen prompt_id',
      tags: ['prompts'],
      operationId: 'putPrompt',
    },
    async (req, reply) => {
      await runSubmit(req, reply, req.params.session_id, req.params.prompt_id, req.body, false);
    },
  );
  app.put(submitRoute.path, submitRoute.options, submitRoute.handler as Parameters<PromptRouteHost['put']>[2]);

  const legacySubmitRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts',
      body: legacyPromptSubmissionSchema,
      params: sessionIdParamSchema,
      success: { data: promptItemSchema },
      errors: { ...promptSubmissionErrors, [ErrorCode.WORKTREE_STATE_INVALID]: {} },
      deprecated: true,
      description: 'Submit a prompt to a session (deprecated: use PUT /sessions/{session_id}/prompts/{prompt_id} instead)',
      tags: ['prompts'],
      operationId: 'submitPrompt',
    },
    async (req, reply) => {
      await runSubmit(req, reply, req.params.session_id, req.body.prompt_id, req.body, false, true);
    },
  );
  app.post(legacySubmitRoute.path, legacySubmitRoute.options, legacySubmitRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const directSteerRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/steer',
      body: steerSubmissionSchema,
      params: sessionIdParamSchema,
      success: { data: promptItemSchema },
      errors: promptSubmissionErrors,
      description: 'Steer a message into the active turn',
      tags: ['prompts'],
      operationId: 'steerPromptContent',
    },
    async (req, reply) => {
      await runSubmit(req, reply, req.params.session_id, req.body.prompt_id, req.body, true);
    },
  );
  app.post(directSteerRoute.path, directSteerRoute.options, directSteerRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const steerManyRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts::steer',
      body: promptSteerRequestSchema,
      params: sessionIdParamSchema,
      success: { data: promptSteerResultSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Steer queued prompts into the active turn',
      tags: ['prompts'],
      operationId: 'steerPrompts',
    },
    async (req, reply) => {
      try {
        const { session_id } = req.params;
        const resolved = await resolvePrompt(core, session_id);
        await resolved.prompt.steer(req.body.prompt_ids);
        reply.send(okEnvelope({ steered: true, prompt_ids: [...req.body.prompt_ids] }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(steerManyRoute.path, steerManyRoute.options, steerManyRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const actionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/prompts/{tail}',
      success: { data: promptAbortResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Abort a prompt by prompt_id',
      tags: ['prompts'],
      operationId: 'promptAction',
    },
    async (req, reply) => {
      const { session_id, tail } = req.params as { session_id: string; tail: string };
      try {
        const target = resolveActionTarget({
          tail,
          actions: promptActions,
          resourceLabel: 'prompt',
        });
        if ('message' in target) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, target.message, req.id));
          return;
        }
        const resolved = await resolvePrompt(core, session_id);
        await runAction({
          action: target.action,
          id: target.id,
          actions: promptActions,
          extra: { core, resolved, session_id, req, reply },
        });
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(actionRoute.path, actionRoute.options, actionRoute.handler as Parameters<PromptRouteHost['post']>[2]);

  const queueActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/agents/{agent_id}/queue/{tail}',
      params: z.object({
        session_id: z.string().min(1),
        agent_id: z.string().min(1),
        tail: z.string().min(1),
      }),
      body: queueMoveRequestSchema.default({}),
      success: { data: promptAbortResponseSchema.partial() },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'Move or abort a queued prompt by prompt_id',
      tags: ['prompts'],
      operationId: 'queueAction',
    },
    async (req, reply) => {
      const { session_id, agent_id, tail } = req.params;
      try {
        const target = resolveActionTarget({ tail, actions: queueActions, resourceLabel: 'queued prompt' });
        if ('message' in target) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, target.message, req.id));
          return;
        }
        await runAction({
          action: target.action,
          id: target.id,
          actions: queueActions,
          extra: { core, resolved: await resolvePrompt(core, session_id, agent_id), session_id, req, reply },
          body: req.body,
        });
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(queueActionRoute.path, queueActionRoute.options, queueActionRoute.handler as Parameters<PromptRouteHost['post']>[2]);
}

type PromptActionExtra = {
  readonly core: Scope;
  readonly resolved: Awaited<ReturnType<typeof resolvePrompt>>;
  readonly session_id: string;
  readonly req: { readonly id: string };
  readonly reply: { readonly send: (payload: unknown) => unknown };
};

type PromptActionCtx = PromptActionExtra & { readonly id: string; readonly body: unknown };

const promptActions: ActionTable<'abort', PromptActionExtra> = {
  abort: { handle: abortPromptAction },
};

const queueActions: ActionTable<'move' | 'abort', PromptActionExtra> = {
  move: { body: queueMoveRequestSchema, handle: moveQueuedAction },
  abort: { handle: abortQueuedAction },
};

function moveQueuedAction(ctx: PromptActionCtx): void {
  const { resolved, req, reply, id, body } = ctx;
  const move = body as QueueMoveRequest;
  if (!resolved.prompt.moveQueued(id, move.before_prompt_id)) {
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} is not queued`);
  }
  reply.send(okEnvelope({}, req.id));
}

function abortQueuedAction(ctx: PromptActionCtx): void {
  const { resolved, session_id, req, reply, id } = ctx;
  if (!resolved.prompt.loop.cancel(id)?.canceled) {
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} is not queued`);
  }
  requestLog(req)?.info({ session_id, agent_id: resolved.agentId, prompt_id: id }, 'queued prompt aborted');
  reply.send(okEnvelope({ aborted: true }, req.id));
}

async function abortPromptAction(ctx: PromptActionCtx): Promise<void> {
  const { core, resolved, session_id, req, reply, id } = ctx;
  if (await withdrawHeldPrompt(core, session_id, id)) {
    requestLog(req)?.info({ session_id, prompt_id: id }, 'prompt aborted');
    reply.send(okEnvelope({ aborted: true }, req.id));
    return;
  }
  try {
    resolved.prompt.cancel({ promptId: id });
  } catch (error) {
    if (!isError2(error) || error.code !== ErrorCodes.PROMPT_NOT_FOUND || !stopBeforeHandOff(session_id, id)) throw error;
  }
  requestLog(req)?.info({ session_id, prompt_id: id }, 'prompt aborted');
  reply.send(okEnvelope({ aborted: true }, req.id));
}

function projectPromptList(loop: IAgentLoopService) {
  const snapshot = loop.snapshot();
  const active =
    snapshot.activePromptId === undefined
      ? undefined
      : loop.promptSnapshot(snapshot.activePromptId);
  return {
    active: active === undefined ? null : projectPromptSnapshot(active),
    queued: snapshot.queue
      .map((item) => {
        const { attributes: _attributes, ...coreMessage } = item;
        return projectPromptSnapshot({
          id: item.attributes?.promptId ?? '',
          userMessageId: item.attributes?.userMessageId ?? '',
          createdAt: item.attributes?.createdAt ?? '',
          state: 'pending',
          message: { ...coreMessage, origin: item.attributes?.origin as PromptOrigin | undefined },
        });
      }),
  };
}

export function projectPromptSnapshot(prompt: {
  readonly id: string;
  readonly userMessageId: string;
  readonly createdAt: string;
  readonly state: PromptState;
  readonly message: ContextMessage;
}): PromptItem {
  const status = prompt.state === 'running' || prompt.state === 'steered'
    ? 'running'
    : prompt.state === 'blocked' || prompt.state === 'failed' ? prompt.state : 'queued';
  const origin = prompt.message.origin;
  return {
    prompt_id: prompt.id,
    user_message_id: prompt.userMessageId,
    status,
    content: projectUserContent(prompt.message),
    created_at: prompt.createdAt,
    metadata: origin?.kind === 'user' || origin?.kind === 'skill_activation' ? origin.clientMetadata?.[0] : undefined,
  };
}

export async function runPromptSubmission(
  core: Scope,
  session_id: string,
  submission: PromptSubmission,
  promptId: string,
  directSteer: boolean,
  attempt: PromptHandOff = UNSTOPPABLE_HAND_OFF,
  clientKind?: ClientKind,
  conversations?: ConversationService,
): Promise<unknown> {
  const skills = await skillsForCheckout(core, session_id, submission.skills);
  const body: PromptSubmission = skills === undefined ? submission : { ...submission, skills };
  const submitOnce = async (): Promise<unknown> => {
    let preparedMedia: PromptMediaPreparation | undefined;
    let enqueued = false;
    try {
      const session = await resolveSession(core, session_id);
      let resolved: Awaited<ReturnType<typeof resolvePromptFromSession>> | undefined;
      if (contentHasPathRefs(body.content)) {
        resolved = await resolvePromptFromSession(session, body.agent_id);
        if (resolved.binding.current.environmentId !== 'local') {
          throw new Error2(
            ErrorCodes.REQUEST_INVALID,
            'file attachments by server-local path require the local environment',
          );
        }
      }
      await assertPromptFileRefs(body.content, core.accessor.get(IFileService));
      await assertPromptPathRefs(body.content);
      if (body.skills !== undefined) {
        await assertActivatableSkills(
          session.accessor.get(ISessionSkillCatalog),
          body.skills,
        );
      }
      const resolvedSessionMedia = await resolvePromptSessionMediaRefs(
        body.content,
        session.accessor.get(ISessionMediaStore),
      );
      resolved ??= await resolvePromptFromSession(session, body.agent_id);

      const telemetry = core.accessor.get(ITelemetryService).withContext({ session_id });
      const environmentMedia = environmentMediaTargets(resolved.binding.current, resolved.environment);
      try {
        preparedMedia = await resolvePromptMediaFiles(
          resolvedSessionMedia,
          core.accessor.get(IFileService),
          core.accessor.get(IBootstrapService).cacheDir,
          {
            telemetry,
            maxImageEdgePx: core.accessor.get(IImageLimitsService).maxEdgePx(),
            providerType: resolved.profile.getModelProviderType(body.model),
            resolveOriginalsTarget: environmentMedia.resolveOriginalsTarget ?? (async () => {
              try {
                const session = await resumeSessionById(core.accessor, session_id);
                return session === undefined
                  ? undefined
                  : { dir: sessionMediaOriginalsDir(session.accessor.get(ISessionContext).sessionDir) };
              } catch {
                return undefined;
              }
            }),
            resolveAttachmentsTarget: environmentMedia.resolveAttachmentsTarget ?? (async () => {
              try {
                const session = await resumeSessionById(core.accessor, session_id);
                return session === undefined
                  ? undefined
                  : { dir: join(session.accessor.get(ISessionContext).sessionDir, 'attachments') };
              } catch {
                return undefined;
              }
            }),
          },
        );
      } finally {
        environmentMedia.dispose();
      }
      const resolvedContent = preparedMedia.content;
      const promptAttachments =
        preparedMedia.attachments.length > 0 ? preparedMedia.attachments : undefined;

      if (body.model !== undefined) await resolved.prompt.setModel(body.model);
      if (body.thinking !== undefined) applyThinking(resolved.profile, body.thinking);
      if (body.permission_mode !== undefined) resolved.permissionMode.setMode(body.permission_mode);
      if (body.swarm_mode !== undefined && resolved.swarm.isActive !== body.swarm_mode) {
        if (body.swarm_mode) resolved.swarm.enter('manual');
        else resolved.swarm.exit();
      }
      if (body.disabled_tools !== undefined) {
        try {
          await resolved.toolPolicy.setSessionDisabledTools(body.disabled_tools);
        } catch (error) {
          if (error instanceof ProfileError) {
            throw new Error2(ErrorCodes.REQUEST_INVALID, error.message);
          }
          throw error;
        }
      }
      const parts = contentToCoreParts(resolvedContent);
      const clientMetadata = body.metadata === undefined ? undefined : [structuredClone(body.metadata)];
      if (body.skills !== undefined) {
        if (body.agent_id !== undefined && body.agent_id !== MAIN_AGENT_ID) {
          await applyPromptMetadataUpdate({
            metadata: session.accessor.get(ISessionMetadata),
            eventService: core.accessor.get(IEventService),
            sessionId: session_id,
          }, promptMetadataTextFromContentParts(parts, clientMetadata));
        }
        const settlement = watchPromptSettlements(resolved.events);
        let result: PromptWithSkillsResult;
        try {
          const launching = resolved.skill.promptWithSkills({
            input: parts,
            promptId: promptId,
            clientMetadata,
            skills: body.skills,
            attachments: promptAttachments,
            steerIfActive: directSteer || body.delivery === 'steer' || undefined,
          });
          if (attempt.handOff()) cancelHandedOffPrompt(resolved.prompt, promptId);
          result = await launching;
        } catch (error) {
          settlement.dispose();
          throw error;
        }
        attempt.enqueued();
        enqueued = true;
        settlement.settle(result.prompt_id, () => preparedMedia?.discard());
        const item = {
          prompt_id: result.prompt_id,
          user_message_id: result.prompt_id,
          status: result.state,
          content: projectPromptContentParts(parts),
          created_at: result.created_at,
          metadata: clientMetadata?.[0],
        };
        if (directSteer) return item;
        const acceptedAs = result.steered === true ? 'steer' : result.state === 'queued' ? 'queue' : 'turn';
        const turnId = acceptedAs === 'turn' && result.turn_id !== undefined
          ? await conversationTurnId(conversations, session_id, resolved.agentId, result.turn_id, () =>
              resolved.prompt.waitPrompt(result.prompt_id, 'completed').then(() => undefined, () => undefined),
            )
          : undefined;
        return {
          ...item,
          accepted_as: acceptedAs,
          ...(turnId === undefined ? {} : { turn_id: turnId }),
        };
      }
      await applyPromptMetadataUpdate({
        metadata: session.accessor.get(ISessionMetadata),
        eventService: core.accessor.get(IEventService),
        sessionId: session_id,
        clientKind:
          body.agent_id === undefined || body.agent_id === MAIN_AGENT_ID
            ? visibilityClientKind(clientKind ?? core.accessor.get(IBootstrapService).clientKind)
            : undefined,
      }, promptMetadataTextFromContentParts(parts, clientMetadata));
      const entry = {
        role: 'user' as const,
        content: parts,
        attributes: {
          promptId: promptId,
          origin: { kind: 'user', attachments: promptAttachments, clientMetadata } as PromptOrigin,
        },
      };
      if (directSteer) {
        const steerable = resolved.prompt.loop.state.status === 'running';
        const { id } = steerable ? resolved.prompt.sendNow(entry) : resolved.prompt.submit(entry);
        if (attempt.handOff()) cancelHandedOffPrompt(resolved.prompt, id);
        attempt.enqueued();
        enqueued = true;
        if (steerable || resolved.prompt.promptSnapshot(id)?.state === 'running') {
          await resolved.prompt.waitPrompt(id, 'launched-or-completed');
        }
        const staging = preparedMedia;
        void resolved.prompt.waitPrompt(id, 'launched-or-completed').then(
          () => staging?.discard(),
          () => staging?.discard(),
        );
        return projectPromptSnapshot(resolved.prompt.promptSnapshot(id)!);
      }
      const submitted = body.delivery === 'steer' && resolved.prompt.loop.state.status === 'running'
        ? resolved.prompt.sendNow(entry)
        : resolved.prompt.submit(entry);
      if (attempt.handOff()) cancelHandedOffPrompt(resolved.prompt, submitted.id);
      attempt.enqueued();
      enqueued = true;
      let turnId: string | undefined;
      if (submitted.acceptedAs === 'turn') {
        const { turn } = await resolved.prompt.waitPrompt(submitted.id, 'launched-or-completed');
        if (turn?.id !== undefined) {
          turnId = await conversationTurnId(conversations, session_id, resolved.agentId, turn.id, () =>
            resolved.prompt.waitPrompt(submitted.id, 'completed').then(() => undefined, () => undefined),
          );
        }
      }
      const staging = preparedMedia;
      void resolved.prompt.waitPrompt(submitted.id, 'launched-or-completed').then(
        () => staging?.discard(),
        () => staging?.discard(),
      );
      const projected = projectPromptSnapshot(resolved.prompt.promptSnapshot(submitted.id)!);
      const terminalStatus = projected.status === 'blocked' || projected.status === 'failed' ? projected.status : undefined;
      return {
        ...projected,
        status: terminalStatus ?? (submitted.acceptedAs === 'queue' ? 'queued' : 'running'),
        accepted_as: submitted.acceptedAs,
        ...(turnId === undefined ? {} : { turn_id: turnId }),
      };
    } catch (error) {
      if (!enqueued) {
        attempt.reopenHandOff();
        await preparedMedia?.discardStaged();
      }
      throw error;
    }
  };
  return reloadOnStale(core.accessor, session_id, submitOnce);
}

function cancelHandedOffPrompt(prompt: IAgentLoopService, promptId: string): void {
  try {
    prompt.cancel({ promptId });
  } catch (error) {
    if (!isError2(error) || error.code !== ErrorCodes.PROMPT_NOT_FOUND) throw error;
  }
}

async function conversationTurnId(
  conversations: ConversationService | undefined,
  sessionId: string,
  agentId: string,
  turnNumber: number,
  settled: () => Promise<void>,
): Promise<string | undefined> {
  if (conversations === undefined) return undefined;
  const feed = await conversations.feed(sessionId, agentId);
  const find = (): string | undefined => feed.turns().find((turn) => turn.turn_number === turnNumber)?.turn_id;
  const found = find();
  if (found !== undefined) return found;
  return new Promise((resolve) => {
    const subscription = feed.subscribe(() => {
      const turnId = find();
      if (turnId === undefined) return;
      subscription.dispose();
      resolve(turnId);
    });
    void settled().finally(() => {
      subscription.dispose();
      resolve(find());
    });
  });
}

export interface PromptHandOff {
  handOff(): boolean;
  reopenHandOff(): void;
  enqueued(): void;
}

const UNSTOPPABLE_HAND_OFF: PromptHandOff = { handOff: () => false, reopenHandOff: () => {}, enqueued: () => {} };

export interface PromptAttempt extends PromptHandOff {
  readonly id: string;
  readonly earlier?: Promise<unknown>;
  succeed(response: unknown): void;
  fail(error: unknown): void;
}

interface PromptAttemptRecord {
  readonly fingerprint: string;
  readonly response: Promise<unknown>;
  settled: boolean;
  beforeHandOff?: { stopped: boolean };
}

const PROMPT_ATTEMPTS_PER_SESSION = 256;
const promptAttempts = new Map<string, Map<string, PromptAttemptRecord>>();

export function beginPromptAttempt(
  sessionId: string,
  promptId: string | undefined,
  request: unknown,
  options: { readonly stoppableBeforeHandOff?: boolean } = {},
): PromptAttempt {
  if (promptId === undefined) return { id: newMessageId(), ...UNSTOPPABLE_HAND_OFF, succeed: () => {}, fail: () => {} };
  if (promptId.length === 0) throw new Error2(ErrorCodes.REQUEST_INVALID, 'prompt_id must not be empty');
  let attempts = promptAttempts.get(sessionId);
  if (attempts === undefined) {
    attempts = new Map();
    promptAttempts.set(sessionId, attempts);
  }
  const fingerprint = createHash('sha256').update(canonicalJson(request)).digest('hex');
  const earlier = attempts.get(promptId);
  if (earlier !== undefined) {
    if (earlier.fingerprint !== fingerprint) {
      throw new Error2(ErrorCodes.PROMPT_ID_CONFLICT, `prompt_id '${promptId}' is already used by a different request`);
    }
    return { id: promptId, earlier: earlier.response, ...UNSTOPPABLE_HAND_OFF, succeed: () => {}, fail: () => {} };
  }
  let resolve!: (response: unknown) => void;
  let reject!: (error: unknown) => void;
  const response = new Promise<unknown>((settleOk, settleError) => {
    resolve = settleOk;
    reject = settleError;
  });
  const beforeHandOff = options.stoppableBeforeHandOff === true ? { stopped: false } : undefined;
  const record: PromptAttemptRecord = { fingerprint, response, settled: false, beforeHandOff };
  const settle = (): void => {
    record.settled = true;
  };
  response.then(settle, settle);
  attempts.set(promptId, record);
  for (const [oldest, candidate] of attempts) {
    if (attempts.size <= PROMPT_ATTEMPTS_PER_SESSION) break;
    if (candidate.settled) attempts.delete(oldest);
  }
  let enqueued = false;
  return {
    id: promptId,
    handOff: () => {
      record.beforeHandOff = undefined;
      return beforeHandOff?.stopped === true;
    },
    reopenHandOff: () => {
      record.beforeHandOff = beforeHandOff;
    },
    enqueued: () => {
      enqueued = true;
    },
    succeed: resolve,
    fail: (error) => {
      if (!enqueued && attempts.get(promptId)?.response === response) {
        attempts.delete(promptId);
        if (attempts.size === 0 && promptAttempts.get(sessionId) === attempts) promptAttempts.delete(sessionId);
      }
      reject(error);
    },
  };
}

function stopBeforeHandOff(sessionId: string, promptId: string): boolean {
  const record = promptAttempts.get(sessionId)?.get(promptId);
  if (record?.beforeHandOff === undefined || record.settled) return false;
  record.beforeHandOff.stopped = true;
  return true;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field !== null && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field,
  );
}

export function watchPromptSettlements(events: IEventBus): {
  settle(promptId: string, discard: () => void | Promise<void>): void;
  dispose(): void;
} {
  const settledIds = new Set<string>();
  const parentOf = new Map<string, string>();
  let armed: { id: string; discard: () => void | Promise<void> } | undefined;
  const subscription = events.subscribe((event) => {
    if (event.type === 'prompt.steered') {
      const steered = event as {
        readonly promptIds?: unknown;
        readonly activePromptId?: unknown;
      };
      if (Array.isArray(steered.promptIds) && typeof steered.activePromptId === 'string') {
        for (const childId of steered.promptIds) {
          if (typeof childId === 'string') parentOf.set(childId, steered.activePromptId);
        }
        if (armed !== undefined && steered.promptIds.includes(armed.id)) {
          armed = { id: steered.activePromptId, discard: armed.discard };
        }
      }
      return;
    }
    if (event.type !== 'prompt.completed' && event.type !== 'prompt.aborted') return;
    const id = (event as { readonly promptId?: unknown }).promptId;
    if (typeof id !== 'string') return;
    settledIds.add(id);
    if (armed !== undefined && armed.id === id) {
      const { discard } = armed;
      armed = undefined;
      subscription.dispose();
      void discard();
    }
  });
  return {
    settle(promptId: string, discard: () => void | Promise<void>): void {
      if (settledIds.has(promptId) || settledIds.has(parentOf.get(promptId) ?? '')) {
        subscription.dispose();
        void discard();
        return;
      }
      armed = { id: promptId, discard };
    },
    dispose(): void {
      armed = undefined;
      subscription.dispose();
    },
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
