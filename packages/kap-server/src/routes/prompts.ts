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
  IAgentFullCompactionService,
  CoreLoopEvent,
  IEventBus,
  IEventService,
  IFileService,
  ISessionManager,
  ISessionMediaStore,
  ISessionMessagingService,
  ISessionMetadata,
  ISessionSkillCatalog,
  isUserActivatableSkillType,
  ProfileError,
  type ContextMessage,
  type PromptOrigin,
  type PromptState,
  type PromptWithSkillsResult,
  newMessageId,
  ISessionContext,
  reloadOnStale,
  resumeSessionById,
  recordPromptVisibility,
  Error2,
  ErrorCodes,
  isError2,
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
  type PromptStatus,
  type PromptSubmitResult,
  type PromptSubmission,
  type QueueMoveRequest,
  type SteerSubmission,
} from '../protocol/rest-prompt';
import type { ConversationService } from '../services/conversation/conversationService';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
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
import { promptIntake } from '../services/promptIntake/promptIntake';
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

export const PROMPT_BODY_MAX_BYTES = 8 * 1024 * 1024;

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
    compaction: agent.accessor.get(IAgentFullCompactionService),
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

export function registerPromptsRoutes(app: PromptRouteHost, core: Scope, _conversations?: ConversationService): void {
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
    reply: {
      send(payload: unknown): unknown;
      raw?: { on(event: 'close', listener: () => void): unknown; removeListener(event: 'close', listener: () => void): unknown };
    },
    session_id: string,
    promptId: string | undefined,
    body: PromptSubmission | SteerSubmission,
    directSteer: boolean,
    legacy = false,
  ): Promise<void> => {
    let attempt: PromptAttempt;
    try {
      attempt = beginPromptAttempt(session_id, promptId, {
        route: directSteer ? 'steer' : 'prompts',
        body,
      });
      if (attempt.earlier !== undefined) {
        reply.send(okEnvelope(await attempt.earlier, req.id));
        return;
      }
    } catch (error) {
      sendMappedError(reply, req, error);
      return;
    }
    const clientKind = callerClientKind(core, req.headers);
    const intake = directSteer
      ? undefined
      : promptIntake.begin(session_id, body.agent_id ?? MAIN_AGENT_ID, attempt.id);
    try {
      const held = intake === undefined
        ? undefined
        : await holdSubmissionForWorktree(core, session_id, attempt.id, body as PromptSubmission, clientKind, () => intake.signal.aborted);
      let response: unknown;
      if (held !== undefined) {
        attempt.enqueued();
        response = legacy
          ? held
          : {
              prompt_id: held.prompt_id,
              user_message_id: held.user_message_id,
              content: held.content,
              created_at: held.created_at,
              ...(held.metadata !== undefined ? { metadata: held.metadata } : {}),
              status: 'queued' as const,
              accepted_as: 'queue' as const,
              submitted: true as const,
            };
      } else {
        const outcome = await performPromptSubmission(
          core,
          session_id,
          body as PromptSubmission,
          attempt.id,
          directSteer,
          { signal: intake?.signal, enqueued: () => attempt.enqueued() },
          clientKind,
        );
        if (legacy) {
          const statusPromise = outcome.wasAcceptedEarlier === true && outcome.acceptedAs !== 'queue'
            ? Promise.resolve<PromptStatus>('running')
            : waitForLegacyPromptStatus(outcome.prompt, outcome.events, outcome.promptId, outcome.acceptedAs);
          void statusPromise.then((status) => {
            attempt.succeed(projectLegacyPromptItem(outcome, status));
          });
          const controller = new AbortController();
          const onClose = (): void => { controller.abort(); };
          reply.raw?.on('close', onClose);
          let status: PromptStatus | undefined;
          try {
            status = await Promise.race([
              statusPromise,
              new Promise<undefined>((resolve) => {
                controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
                if (controller.signal.aborted) resolve(undefined);
              }),
            ]);
          } finally {
            reply.raw?.removeListener('close', onClose);
          }
          if (status !== undefined) {
            reply.send(okEnvelope(projectLegacyPromptItem(outcome, status), req.id));
          }
          return;
        }
        response = projectSubmissionAck(outcome);
      }
      attempt.succeed(response);
      reply.send(okEnvelope(response, req.id));
    } catch (error) {
      if (intake?.signal.aborted === true) {
        const response = projectAbortedSubmission(attempt.id, body, legacy);
        attempt.succeed(response);
        reply.send(okEnvelope(response, req.id));
        return;
      }
      attempt.fail(error);
      sendMappedError(reply, req, error);
    } finally {
      if (intake !== undefined) promptIntake.end(intake);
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
    [ErrorCode.REQUEST_BODY_TOO_LARGE]: {},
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
  app.put(submitRoute.path, { ...submitRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, submitRoute.handler as Parameters<PromptRouteHost['put']>[2]);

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
  app.post(legacySubmitRoute.path, { ...legacySubmitRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, legacySubmitRoute.handler as Parameters<PromptRouteHost['post']>[2]);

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
      await runSubmit(req, reply, req.params.session_id, req.body.prompt_id, req.body, true, true);
    },
  );
  app.post(directSteerRoute.path, { ...directSteerRoute.options, bodyLimit: PROMPT_BODY_MAX_BYTES }, directSteerRoute.handler as Parameters<PromptRouteHost['post']>[2]);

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
      success: { data: queueActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.PROMPT_NOT_FOUND]: {},
        [ErrorCode.SESSION_BUSY]: {},
        ...sessionConflictErrors,
      },
      description:
        'Move, abort or send_now a queued prompt by prompt_id. send_now hands it to the running turn; without a running turn it fails and the prompt stays queued',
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

const queueActionResponseSchema = promptAbortResponseSchema.partial().extend({ sent: z.literal(true).optional() });

const queueActions: ActionTable<'move' | 'abort' | 'send_now', PromptActionExtra> = {
  move: { body: queueMoveRequestSchema, handle: moveQueuedAction },
  abort: { handle: abortQueuedAction },
  send_now: { handle: sendQueuedNowAction },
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
  if (!resolved.prompt.loop.cancel(id)?.canceled && !resolved.compaction.cancel(id)) {
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} is not queued`);
  }
  requestLog(req)?.info({ session_id, agent_id: resolved.agentId, prompt_id: id }, 'queued prompt aborted');
  reply.send(okEnvelope({ aborted: true }, req.id));
}

async function sendQueuedNowAction(ctx: PromptActionCtx): Promise<void> {
  const { resolved, session_id, req, reply, id } = ctx;
  const loop = resolved.prompt;
  const isQueued = () => loop.snapshot().queue.some((item) => item.attributes?.promptId === id);
  if (!isQueued()) throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} is not queued`);
  if (loop.snapshot().activeTurnId === undefined) throw noRunningTurn();
  try {
    await loop.sendNow([id]);
  } catch (error) {
    const kept = isError2(error) && error.code === ErrorCodes.PROMPT_NOT_FOUND && isQueued();
    throw kept ? noRunningTurn() : error;
  }
  requestLog(req)?.info({ session_id, agent_id: resolved.agentId, prompt_id: id }, 'queued prompt sent now');
  reply.send(okEnvelope({ sent: true }, req.id));
}

function noRunningTurn(): Error2 {
  return new Error2(ErrorCodes.SESSION_BUSY, 'no turn is running; the prompt stays queued');
}

async function abortPromptAction(ctx: PromptActionCtx): Promise<void> {
  const { core, resolved, session_id, req, reply, id } = ctx;
  if (!(await withdrawHeldPrompt(core, session_id, id))) {
    try {
      resolved.prompt.cancel({ promptId: id });
    } catch (error) {
      if (!isError2(error) || error.code !== ErrorCodes.PROMPT_NOT_FOUND || !promptIntake.stopPrompt(session_id, id)) throw error;
    }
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
      .filter((item) => (item.attributes?.origin as PromptOrigin | undefined)?.kind !== 'project_message')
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

interface SubmissionOutcome {
  readonly promptId: string;
  readonly userMessageId: string;
  readonly content: PromptItem['content'];
  readonly createdAt: string;
  readonly metadata?: Record<string, unknown>;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
  readonly wasAcceptedEarlier?: boolean;
  readonly prompt: IAgentLoopService;
  readonly events: IEventBus;
}

function projectSubmissionAck(outcome: SubmissionOutcome): PromptSubmitResult {
  return {
    prompt_id: outcome.promptId,
    user_message_id: outcome.userMessageId,
    content: outcome.content,
    created_at: outcome.createdAt,
    ...(outcome.metadata !== undefined ? { metadata: outcome.metadata } : {}),
    ...(outcome.acceptedAs === 'queue' ? { status: 'queued' as const } : {}),
    accepted_as: outcome.acceptedAs,
    submitted: true,
  };
}

function projectAbortedSubmission(
  promptId: string,
  body: PromptSubmission | SteerSubmission,
  legacy: boolean,
): PromptItem | PromptSubmitResult {
  const item = {
    prompt_id: promptId,
    user_message_id: promptId,
    content: projectPromptContentParts(contentToCoreParts(body.content)),
    created_at: new Date().toISOString(),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  };
  if (legacy) return { ...item, status: 'queued' };
  return { ...item, submitted: false, aborted: true };
}

function projectLegacyPromptItem(outcome: SubmissionOutcome, status: PromptStatus): PromptItem {
  return {
    prompt_id: outcome.promptId,
    user_message_id: outcome.userMessageId,
    status,
    content: outcome.content,
    created_at: outcome.createdAt,
    ...(outcome.metadata !== undefined ? { metadata: outcome.metadata } : {}),
  };
}

function snapshotPromptStatus(loop: IAgentLoopService, promptId: string): PromptStatus | undefined {
  const snap = loop.promptSnapshot(promptId);
  if (snap === undefined) return undefined;
  if (snap.state === 'running' || snap.state === 'steered') return 'running';
  if (snap.state === 'blocked') return 'blocked';
  if (snap.state === 'failed') return 'failed';
  if (snap.state === 'cancelled') return 'queued';
  if (snap.state === 'completed') return 'running';
  return undefined;
}

function promptEventId(event: { readonly type: string }): string | undefined {
  const promptId = (event as { readonly promptId?: unknown }).promptId;
  return typeof promptId === 'string' ? promptId : undefined;
}

function steeredPromptIds(event: { readonly type: string }): readonly unknown[] {
  const promptIds = (event as { readonly promptIds?: unknown }).promptIds;
  return Array.isArray(promptIds) ? promptIds : [];
}

function turnCarriesPrompt(
  event: Extract<LoopEmitted, { type: 'turn.started' | 'turn.resumed' | 'turn.ended' }>,
  promptId: string,
): boolean {
  return event.promptId === promptId || event.promptIds.includes(promptId);
}

function legacyEndStatus(outcome: Extract<LoopEmitted, { type: 'turn.ended' }>['outcome']): PromptStatus {
  if (outcome.type === 'blocked') return outcome.cause.reason === 'blocked' ? 'blocked' : 'failed';
  return outcome.type === 'failed' ? 'failed' : 'running';
}

export function waitForLegacyPromptStatus(
  loop: IAgentLoopService,
  events: IEventBus,
  promptId: string,
  acceptedAs: 'turn' | 'steer' | 'queue',
): Promise<PromptStatus> {
  if (acceptedAs === 'queue') return Promise.resolve('queued');

  return new Promise<PromptStatus>((resolve) => {
    let active = true;
    let boundTurnId: number | undefined;

    const finish = (status: PromptStatus): void => {
      if (!active) return;
      active = false;
      subscription.dispose();
      resolve(status);
    };

    const onCoreEvent = (event: LoopEmitted): void => {
      if (event.type === 'turn.started' || event.type === 'turn.resumed') {
        if (turnCarriesPrompt(event, promptId)) boundTurnId = event.turnId;
        return;
      }
      if (event.type === 'message.appended') {
        if (event.message !== undefined && event.promptId === promptId) finish('running');
        return;
      }
      if (event.type === 'step.started') {
        if (boundTurnId !== undefined && event.turnId === boundTurnId) finish('running');
        return;
      }
      if (event.type === 'turn.ended') {
        if (event.turnId === boundTurnId || turnCarriesPrompt(event, promptId)) finish(legacyEndStatus(event.outcome));
        return;
      }
      if (event.type === 'prompt.canceled' && event.canceled && event.promptId === promptId) finish('queued');
    };

    const subscription = events.subscribe((event) => {
      if (event instanceof CoreLoopEvent) {
        onCoreEvent(event.event);
        return;
      }
      if (event.type === 'prompt.aborted' && promptEventId(event) === promptId) {
        finish('queued');
        return;
      }
      if (event.type === 'prompt.steered' && steeredPromptIds(event).includes(promptId)) finish('running');
    });
    const status = snapshotPromptStatus(loop, promptId);
    if (status !== undefined) finish(status);
  });
}

export interface PromptSubmissionControl {
  readonly signal?: AbortSignal;
  enqueued(): void;
}

const UNTRACKED_SUBMISSION: PromptSubmissionControl = { enqueued: () => {} };

export async function runPromptSubmission(
  core: Scope,
  session_id: string,
  submission: PromptSubmission,
  promptId: string,
  directSteer: boolean,
  control: PromptSubmissionControl = UNTRACKED_SUBMISSION,
  clientKind?: ClientKind,
): Promise<PromptSubmitResult> {
  const outcome = await performPromptSubmission(core, session_id, submission, promptId, directSteer, control, clientKind);
  return projectSubmissionAck(outcome);
}

function acceptedBeforeRestart(
  resolved: { readonly prompt: IAgentLoopService; readonly events: IEventBus },
  promptId: string,
  body: PromptSubmission,
): SubmissionOutcome | undefined {
  const { prompt, events } = resolved;
  const waiting = prompt.promptSnapshot(promptId);
  const isQueued = waiting?.state === 'pending';
  if (!isQueued && !prompt.hasRestoredPrompt(promptId)) return undefined;
  const message = isQueued ? waiting.message : prompt.history().find((entry) => entry.id === promptId);
  const sent = body.content.flatMap((part) => (part.type === 'text' ? [part.text.trim()] : []));
  if (message !== undefined) {
    const text = message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    if (!sent.every((part) => text.includes(part))) {
      throw new Error2(ErrorCodes.PROMPT_ID_CONFLICT, `prompt_id '${promptId}' is already used by a different request`);
    }
  }
  return {
    promptId,
    userMessageId: waiting?.userMessageId ?? promptId,
    content: message === undefined ? projectPromptContentParts(contentToCoreParts(body.content)) : projectUserContent(message),
    createdAt: waiting?.createdAt ?? new Date().toISOString(),
    ...(body.metadata === undefined ? {} : { metadata: body.metadata }),
    acceptedAs: isQueued ? 'queue' : 'turn',
    wasAcceptedEarlier: true,
    prompt,
    events,
  };
}

async function performPromptSubmission(
  core: Scope,
  session_id: string,
  submission: PromptSubmission,
  promptId: string,
  directSteer: boolean,
  control: PromptSubmissionControl,
  clientKind?: ClientKind,
): Promise<SubmissionOutcome> {
  const skills = await skillsForCheckout(core, session_id, submission.skills);
  const body: PromptSubmission = skills === undefined ? submission : { ...submission, skills };
  const clientMetadata = body.metadata === undefined ? undefined : [structuredClone(body.metadata)];
  const checkpoint = (): void => {
    control.signal?.throwIfAborted();
  };
  const submitOnce = async (): Promise<SubmissionOutcome> => {
    const session = await resolveSession(core, session_id);
    try {
      session.accessor.get(ISessionMessagingService).resetBounceCounter();
    } catch {
    }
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
    let resolvedSessionMedia: Awaited<ReturnType<typeof resolvePromptSessionMediaRefs>>;
    try {
      await assertPromptFileRefs(body.content, core.accessor.get(IFileService));
      await assertPromptPathRefs(body.content);
      if (body.skills !== undefined) {
        await assertActivatableSkills(
          session.accessor.get(ISessionSkillCatalog),
          body.skills,
        );
      }
      resolvedSessionMedia = await resolvePromptSessionMediaRefs(
        body.content,
        session.accessor.get(ISessionMediaStore),
        core.accessor.get(IFileService),
      );
    } catch (error) {
      const agents = (await session.accessor.get(ISessionMetadata).read()).agents;
      if (agents?.[body.agent_id ?? MAIN_AGENT_ID] !== undefined) {
        resolved ??= await resolvePromptFromSession(session, body.agent_id).catch(() => undefined);
      }
      const earlier = resolved === undefined ? undefined : acceptedBeforeRestart(resolved, promptId, body);
      if (earlier !== undefined) return earlier;
      throw error;
    }
    resolved ??= await resolvePromptFromSession(session, body.agent_id);
    const earlier = acceptedBeforeRestart(resolved, promptId, body);
    if (earlier !== undefined) return earlier;
    let preparedMedia: PromptMediaPreparation | undefined;
    let enqueued = false;
    try {
      checkpoint();
      const environmentMedia = environmentMediaTargets(resolved.binding.current, resolved.environment);
      try {
        preparedMedia = await resolvePromptMediaFiles(
          resolvedSessionMedia,
          core.accessor.get(IFileService),
          core.accessor.get(IBootstrapService).cacheDir,
          {
            providerType: resolved.profile.getModelProviderType(body.model),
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
      checkpoint();
      if (body.model !== undefined) await resolved.prompt.setModel(body.model);
      checkpoint();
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
      checkpoint();
      await preparedMedia.materializeToSession(session.accessor.get(ISessionMediaStore));
      checkpoint();
      await resolved.prompt.ready();
      checkpoint();
      const parts = contentToCoreParts(preparedMedia.content);
      const promptAttachments = preparedMedia.attachments.length > 0 ? preparedMedia.attachments : undefined;
      const staging = preparedMedia;
      if (body.skills !== undefined) {
        const settlement = watchPromptSettlements(resolved.events);
        let result: PromptWithSkillsResult;
        try {
          result = await resolved.skill.promptWithSkills({
            input: parts,
            promptId: promptId,
            clientMetadata,
            skills: body.skills,
            attachments: promptAttachments,
            steerIfActive: directSteer || body.delivery === 'steer' || undefined,
          }, { signal: control.signal });
        } catch (error) {
          settlement.dispose();
          throw error;
        }
        control.enqueued();
        enqueued = true;
        settlement.settle(result.prompt_id, () => staging.discard());
        return {
          promptId: result.prompt_id,
          userMessageId: result.prompt_id,
          content: projectPromptContentParts(parts),
          createdAt: result.created_at.length > 0 ? result.created_at : new Date().toISOString(),
          ...(clientMetadata?.[0] !== undefined ? { metadata: clientMetadata[0] } : {}),
          acceptedAs: result.steered ? 'steer' : result.state === 'queued' ? 'queue' : 'turn',
          prompt: resolved.prompt,
          events: resolved.events,
        };
      }
      if (body.agent_id === undefined || body.agent_id === MAIN_AGENT_ID) {
        void recordPromptVisibility({
          metadata: session.accessor.get(ISessionMetadata),
          eventService: core.accessor.get(IEventService),
          sessionId: session_id,
          clientKind: visibilityClientKind(clientKind ?? core.accessor.get(IBootstrapService).clientKind),
        });
      }
      const entry = {
        role: 'user' as const,
        content: parts,
        attributes: {
          promptId: promptId,
          origin: { kind: 'user', attachments: promptAttachments, clientMetadata } as PromptOrigin,
        },
      };
      const settlement = watchPromptSettlements(resolved.events);
      const steer = (directSteer || body.delivery === 'steer') && resolved.prompt.loop.state.status === 'running';
      let submitted: { readonly id: string; readonly acceptedAs: 'turn' | 'steer' | 'queue' };
      try {
        submitted = steer ? resolved.prompt.sendNow(entry) : resolved.prompt.submit(entry);
      } catch (error) {
        settlement.dispose();
        throw error;
      }
      control.enqueued();
      enqueued = true;
      settlement.settle(submitted.id, () => staging.discard());
      const snap = resolved.prompt.promptSnapshot(submitted.id);
      const projected = snap === undefined ? undefined : projectPromptSnapshot(snap);
      return {
        promptId: submitted.id,
        userMessageId: snap?.userMessageId ?? promptId,
        content: projected?.content ?? projectPromptContentParts(parts),
        createdAt: snap?.createdAt ?? new Date().toISOString(),
        ...(projected?.metadata !== undefined ? { metadata: projected.metadata } : clientMetadata?.[0] !== undefined ? { metadata: clientMetadata[0] } : {}),
        acceptedAs: submitted.acceptedAs,
        prompt: resolved.prompt,
        events: resolved.events,
      };
    } catch (error) {
      if (!enqueued) await preparedMedia?.discardStaged();
      throw error;
    }
  };
  return reloadOnStale(core.accessor, session_id, submitOnce);
}

export interface PromptAttempt {
  readonly id: string;
  readonly earlier?: Promise<unknown>;
  enqueued(): void;
  succeed(response: unknown): void;
  fail(error: unknown): void;
}

interface PromptAttemptRecord {
  readonly fingerprint: string;
  readonly response: Promise<unknown>;
  settled: boolean;
}

const PROMPT_ATTEMPTS_PER_SESSION = 256;
const promptAttempts = new Map<string, Map<string, PromptAttemptRecord>>();

const UNTRACKED_ATTEMPT = { enqueued: () => {}, succeed: () => {}, fail: () => {} };

export function beginPromptAttempt(
  sessionId: string,
  promptId: string | undefined,
  request: unknown,
): PromptAttempt {
  if (promptId === undefined) return { id: newMessageId(), ...UNTRACKED_ATTEMPT };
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
    return { id: promptId, earlier: earlier.response, ...UNTRACKED_ATTEMPT };
  }
  let resolve!: (response: unknown) => void;
  let reject!: (error: unknown) => void;
  const response = new Promise<unknown>((settleOk, settleError) => {
    resolve = settleOk;
    reject = settleError;
  });
  const record: PromptAttemptRecord = { fingerprint, response, settled: false };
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
  const turnOf = new Map<string, number>();
  const endedTurnIds = new Set<number>();
  const parentOf = new Map<string, string>();
  let armed: { id: string; discard: () => void | Promise<void> } | undefined;
  const isSettled = (promptId: string): boolean => {
    if (settledIds.has(promptId)) return true;
    const turnId = turnOf.get(promptId);
    if (turnId !== undefined && endedTurnIds.has(turnId)) return true;
    const parentId = parentOf.get(promptId);
    return parentId !== undefined && parentId !== promptId && isSettled(parentId);
  };
  const release = (): void => {
    if (armed === undefined || !isSettled(armed.id)) return;
    const { discard } = armed;
    armed = undefined;
    subscription.dispose();
    void discard();
  };
  const onCoreEvent = (event: LoopEmitted): void => {
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      for (const id of event.promptIds) turnOf.set(id, event.turnId);
      if (event.promptId !== undefined) turnOf.set(event.promptId, event.turnId);
      return;
    }
    if (event.type === 'message.appended') {
      if (event.promptId !== undefined) turnOf.set(event.promptId, event.turnId);
      return;
    }
    if (event.type === 'turn.ended') {
      endedTurnIds.add(event.turnId);
      for (const id of event.promptIds) settledIds.add(id);
      release();
      return;
    }
    if (event.type !== 'prompt.canceled' || !event.canceled) return;
    settledIds.add(event.promptId);
    release();
  };
  const subscription = events.subscribe((event) => {
    if (event instanceof CoreLoopEvent) {
      onCoreEvent(event.event);
      return;
    }
    if (event.type === 'prompt.steered') {
      const activePromptId = (event as { readonly activePromptId?: unknown }).activePromptId;
      if (typeof activePromptId !== 'string') return;
      for (const childId of steeredPromptIds(event)) {
        if (typeof childId === 'string') parentOf.set(childId, activePromptId);
      }
      return;
    }
    if (event.type !== 'prompt.aborted') return;
    const id = promptEventId(event);
    if (id === undefined) return;
    settledIds.add(id);
    release();
  });
  return {
    settle(promptId: string, discard: () => void | Promise<void>): void {
      armed = { id: promptId, discard };
      release();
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
