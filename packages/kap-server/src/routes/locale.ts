import { okEnvelope } from '../envelope';
import { getLocale, setLocale } from '../i18n';
import { defineRoute } from '../middleware/defineRoute';
import { detailsSchema } from '../protocol/common';
import { ErrorCode } from '../protocol/error-codes';
import { localeResponseSchema, setLocaleRequestSchema } from '../protocol/rest-locale';

interface LocaleRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

export function registerLocaleRoutes(app: LocaleRouteHost): void {
  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/locale',
      success: { data: localeResponseSchema },
      description: 'Get the locale the engine translates its own strings with',
      tags: ['config'],
      operationId: 'getLocale',
    },
    (req, reply) => {
      reply.send(okEnvelope({ locale: getLocale() }, req.id));
    },
  );
  app.get(
    getRoute.path,
    getRoute.options,
    getRoute.handler as Parameters<LocaleRouteHost['get']>[2],
  );

  const setRoute = defineRoute(
    {
      method: 'POST',
      path: '/locale',
      body: setLocaleRequestSchema,
      success: { data: localeResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: { detailsSchema } },
      description: 'Set the locale the engine translates its own strings with',
      tags: ['config'],
      operationId: 'setLocale',
    },
    (req, reply) => {
      setLocale(req.body.locale);
      reply.send(okEnvelope({ locale: getLocale() }, req.id));
    },
  );
  app.post(
    setRoute.path,
    setRoute.options,
    setRoute.handler as Parameters<LocaleRouteHost['post']>[2],
  );
}
