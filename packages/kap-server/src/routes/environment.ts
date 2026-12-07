import {
  Error2,
  ErrorCodes,
  IAgentEnvironmentBindingService,
  IAgentFullCompactionService,
  IAgentLoopService,
  IEnvironmentDeclarationService,
  ISessionContext,
  IEnvironmentService,
  environmentEntryInfo,
  resumeSessionById,
  EnvironmentError,
  isError2,
  type IAgentScopeHandle,
  type RemoteEnvironmentEntry,
  type EnvironmentBinding,
  type EnvironmentGenerationSnapshot,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { HandshakeError } from '@moonshot-ai/agent-core-v2/remote';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  environmentBindingResponseSchema,
  runtimeBindingResponseSchema,
  sessionEnvironmentParamsSchema,
  sessionEnvironmentsResponseSchema,
  sessionRuntimeParamsSchema,
  switchRuntimeRequestSchema,
  type EnvironmentBindingResponse,
  type RuntimeBindingResponse,
  type SessionEnvironmentEntry,
  type SessionEnvironmentsResponse,
} from '../protocol/rest-environment';
import { ensureMainAgent } from '../transport/mainAgent';

interface EnvironmentRouteHost {
  get(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): void },
    ) => Promise<void> | void,
  ): unknown;
}

export function registerEnvironmentRoutes(app: EnvironmentRouteHost, core: Scope): void {
  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/environment',
      params: sessionEnvironmentParamsSchema,
      success: { data: environmentBindingResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Get the main agent environment binding',
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const agent = await resolveEnvironmentAgent(core, req.params.session_id);
        reply.send(okEnvelope(toResponse(agent.accessor.get(IAgentEnvironmentBindingService).current, agent.accessor.get(ISessionContext).workspaceId), req.id));
      } catch (error) {
        sendEnvironmentRouteError(reply, req.id, error);
      }
    },
  );
  app.get(getRoute.path, getRoute.options, getRoute.handler as Parameters<EnvironmentRouteHost['get']>[2]);

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/environments',
      params: sessionEnvironmentParamsSchema,
      success: { data: sessionEnvironmentsResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'List the environments available to the session',
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${req.params.session_id} does not exist`);
        }
        const declarations = await resolveDeclarations(core);
        const payload: SessionEnvironmentsResponse = {
          environments: core.accessor.get(IEnvironmentService).snapshot().environments.map((environment) =>
            toEntry(environment, declarations.get(environment.environmentId)),
          ),
        };
        reply.send(okEnvelope(payload, req.id));
      } catch (error) {
        sendEnvironmentRouteError(reply, req.id, error);
      }
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<EnvironmentRouteHost['get']>[2]);

  const readRuntimeRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/runtime',
      params: sessionRuntimeParamsSchema,
      success: { data: runtimeBindingResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: "Read the main agent's runtime binding",
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const agent = await resolveEnvironmentAgent(core, req.params.session_id);
        reply.send(
          okEnvelope(
            toRuntimeResponse(
              agent.accessor.get(IAgentEnvironmentBindingService).current,
              agent.accessor.get(ISessionContext).workspaceId,
            ),
            req.id,
          ),
        );
      } catch (error) {
        sendEnvironmentRouteError(reply, req.id, error);
      }
    },
  );
  app.get(readRuntimeRoute.path, readRuntimeRoute.options, readRuntimeRoute.handler as Parameters<EnvironmentRouteHost['get']>[2]);

  const switchRuntimeRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/runtime',
      params: sessionRuntimeParamsSchema,
      body: switchRuntimeRequestSchema,
      success: { data: runtimeBindingResponseSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.SESSION_BUSY]: {},
        [ErrorCode.ENVIRONMENT_NOT_FOUND]: {},
        [ErrorCode.ENVIRONMENT_UNAVAILABLE]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: "Switch the main agent's runtime binding",
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const agent = await resolveEnvironmentAgent(core, req.params.session_id);
        assertRuntimeSwitchIdle(agent, req.params.session_id);
        const binding = agent.accessor.get(IAgentEnvironmentBindingService).bind(req.body.runtime_id);
        reply.send(
          okEnvelope(
            toRuntimeResponse(binding, agent.accessor.get(ISessionContext).workspaceId),
            req.id,
          ),
        );
      } catch (error) {
        sendEnvironmentRouteError(reply, req.id, error);
      }
    },
  );
  app.post(switchRuntimeRoute.path, switchRuntimeRoute.options, switchRuntimeRoute.handler as Parameters<EnvironmentRouteHost['post']>[2]);
}

async function resolveEnvironmentAgent(core: Scope, sessionId: string): Promise<IAgentScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return ensureMainAgent(session);
}

function assertRuntimeSwitchIdle(agent: IAgentScopeHandle, sessionId: string): void {
  const snapshot = agent.accessor.get(IAgentLoopService).snapshot();
  const compacting = agent.accessor.get(IAgentFullCompactionService).compacting !== null;
  if (snapshot.state === 'running' || snapshot.paused || snapshot.hasPendingRequests || compacting) {
    throw new Error2(ErrorCodes.SESSION_BUSY, `session ${sessionId} is currently busy`);
  }
}

async function resolveDeclarations(core: Scope): Promise<ReadonlyMap<string, RemoteEnvironmentEntry>> {
  const declarations = await core.accessor.get(IEnvironmentDeclarationService).declarations();
  return new Map((declarations?.entries ?? []).map((declaration) => [declaration.id, declaration.entry]));
}

function toEntry(environment: EnvironmentGenerationSnapshot, entry: RemoteEnvironmentEntry | undefined): SessionEnvironmentEntry {
  const info = environmentEntryInfo(environment, entry);
  return {
    environment_id: info.environmentId,
    type: info.type,
    status: info.status,
    connect_error: info.connectError,
  };
}

function toResponse(binding: EnvironmentBinding, workspaceId: string): EnvironmentBindingResponse {
  return {
    workspace_id: workspaceId,
    environment_id: binding.environmentId,
    environment_cwd: binding.cwd,
    cwd: binding.cwd,
  };
}

function toRuntimeResponse(binding: EnvironmentBinding, workspaceId: string): RuntimeBindingResponse {
  return {
    workspace_id: workspaceId,
    runtime_id: binding.environmentId,
  };
}

function sendEnvironmentRouteError(
  reply: { send(payload: unknown): void },
  requestId: string,
  error: unknown,
): void {
  if (sendEnvironmentError(reply, requestId, error)) return;
  if (isError2(error)) {
    switch (error.code) {
      case ErrorCodes.SESSION_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, error.message, requestId));
        return;
      case ErrorCodes.SESSION_BUSY:
        reply.send(errEnvelope(ErrorCode.SESSION_BUSY, error.message, requestId));
        return;
      case ErrorCodes.WORKSPACE_NOT_FOUND:
        reply.send(errEnvelope(ErrorCode.WORKSPACE_NOT_FOUND, error.message, requestId));
        return;
      case ErrorCodes.CONFIG_INVALID:
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, requestId));
        return;
    }
  }
  throw error;
}

export function sendEnvironmentError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  error: unknown,
): boolean {
  if (error instanceof EnvironmentError) {
    reply.send(errEnvelope(environmentErrorCode(error.code), error.message, requestId));
    return true;
  }
  if (error instanceof HandshakeError) {
    reply.send(errEnvelope(ErrorCode.ENVIRONMENT_UNAVAILABLE, error.message, requestId));
    return true;
  }
  return false;
}

function environmentErrorCode(code: EnvironmentError['code']): ErrorCode {
  switch (code) {
    case 'environment.not_found':
      return ErrorCode.ENVIRONMENT_NOT_FOUND;
    case 'environment.invalid_cwd':
      return ErrorCode.VALIDATION_FAILED;
    case 'environment.conflict':
      return ErrorCode.SESSION_BUSY;
    case 'environment.unavailable':
    case 'environment.capability_unavailable':
      return ErrorCode.ENVIRONMENT_UNAVAILABLE;
  }
}
