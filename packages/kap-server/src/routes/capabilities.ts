import {
  CapabilityErrors,
  ICapabilityService,
  isError2,
  type CapabilityStatus,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  capabilityIdParamSchema,
  capabilityInstallOptionsSchema,
  capabilityStatusSchema,
  listCapabilitiesResponseSchema,
  type CapabilityStatusWire,
} from '../protocol/rest-capability';
import { parseActionSuffix } from './action-suffix';

interface CapabilitiesRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

const capabilityTailParamsSchema = z.object({
  tail: z.string().min(1),
});

function toCapabilityStatusWire(status: CapabilityStatus): CapabilityStatusWire {
  return {
    id: status.id,
    plugin_id: status.pluginId,
    display_name: status.displayName,
    description: status.description,
    supported: status.supported,
    state: status.state,
    version: status.version,
    steps: status.steps.map((step) => ({
      id: step.id,
      state: step.state,
      detail: step.detail,
      optional: step.optional,
    })),
    install: {
      running: status.install.running,
      step: status.install.step,
      percent: status.install.percent,
      error: status.install.error,
      note: status.install.note,
      confirmation_required: status.install.confirmationRequired,
    },
    ...(status.unsupportedReason === undefined
      ? {}
      : {
          unsupported_reason: 'minVersion' in status.unsupportedReason
            ? { code: status.unsupportedReason.code, min_version: status.unsupportedReason.minVersion }
            : { code: status.unsupportedReason.code },
        }),
  };
}

export function registerCapabilitiesRoutes(app: CapabilitiesRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/capabilities',
      success: { data: listCapabilitiesResponseSchema },
      errors: {},
      description: 'List built-in capabilities with layered readiness status',
      tags: ['capabilities'],
      operationId: 'listCapabilities',
    },
    async (req, reply) => {
      const capabilities = await core.accessor.get(ICapabilityService).listCapabilities();
      reply.send(okEnvelope({ capabilities: capabilities.map(toCapabilityStatusWire) }, req.id));
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<CapabilitiesRouteHost['get']>[2],
  );

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/capabilities/{capability_id}',
      params: capabilityIdParamSchema,
      success: { data: capabilityStatusSchema },
      errors: {
        [ErrorCode.CAPABILITY_NOT_FOUND]: {},
      },
      description: 'Get one capability readiness status',
      tags: ['capabilities'],
      operationId: 'getCapability',
    },
    async (req, reply) => {
      try {
        const capability = await core.accessor
          .get(ICapabilityService)
          .getCapability(req.params.capability_id);
        reply.send(okEnvelope(toCapabilityStatusWire(capability), req.id));
      } catch (error) {
        reply.send(mapCapabilityError(error, req.id));
      }
    },
  );
  app.get(
    getRoute.path,
    getRoute.options,
    getRoute.handler as Parameters<CapabilitiesRouteHost['get']>[2],
  );

  const installRoute = defineRoute(
    {
      method: 'POST',
      path: '/capabilities/{tail}',
      params: capabilityTailParamsSchema,
      body: capabilityInstallOptionsSchema.optional(),
      success: { data: capabilityStatusSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.CAPABILITY_NOT_FOUND]: {},
        [ErrorCode.CAPABILITY_UNSUPPORTED]: {},
        [ErrorCode.CAPABILITY_INSTALL_IN_PROGRESS]: {},
      },
      description: 'Run a capability action (:install or :request-permissions)',
      tags: ['capabilities'],
      operationId: 'runCapabilityAction',
    },
    async (req, reply) => {
      const parsed = parseActionSuffix({
        tail: req.params.tail,
        allowedActions: ['install', 'request-permissions'],
        resourceLabel: 'capability',
      });
      if (parsed.kind !== 'action') {
        const message = parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${req.params.tail}`;
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
        return;
      }
      try {
        const service = core.accessor.get(ICapabilityService);
        const capability = parsed.action === 'request-permissions'
          ? await service.requestCapabilityPermissions(parsed.id)
          : await service.installCapability(parsed.id, {
              stopRunningProcesses: req.body?.stop_running_processes,
            });
        reply.send(okEnvelope(toCapabilityStatusWire(capability), req.id));
      } catch (error) {
        reply.send(mapCapabilityError(error, req.id));
      }
    },
  );
  app.post(
    installRoute.path,
    installRoute.options,
    installRoute.handler as Parameters<CapabilitiesRouteHost['post']>[2],
  );
}

const CAPABILITY_ERROR_MAP: Readonly<Record<string, ErrorCode>> = {
  [CapabilityErrors.codes.CAPABILITY_NOT_FOUND]: ErrorCode.CAPABILITY_NOT_FOUND,
  [CapabilityErrors.codes.CAPABILITY_UNSUPPORTED]: ErrorCode.CAPABILITY_UNSUPPORTED,
  [CapabilityErrors.codes.CAPABILITY_INSTALL_IN_PROGRESS]: ErrorCode.CAPABILITY_INSTALL_IN_PROGRESS,
};

function mapCapabilityError(error: unknown, requestId: string) {
  const mapped = isError2(error) ? CAPABILITY_ERROR_MAP[error.code] : undefined;
  if (mapped !== undefined && isError2(error)) {
    return errEnvelope(mapped, error.message, requestId);
  }
  return errEnvelope(
    ErrorCode.INTERNAL_ERROR,
    error instanceof Error ? error.message : String(error),
    requestId,
  );
}
