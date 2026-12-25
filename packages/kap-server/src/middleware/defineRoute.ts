import { z } from 'zod';

import { jsonSchema, openApiDocumentJsonSchema } from './schema';
import { validateBody, validateParams, validateQuery } from './validate';

const documentSchemaSource = Symbol('documentSchemaSource');

export function documentRouteSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const source = (schema as { [documentSchemaSource]?: () => Record<string, unknown> })[documentSchemaSource];
  return source === undefined ? schema : source();
}

function toFastifyPath(openApiPath: string): string {
  return openApiPath.replaceAll(/\{([^}]+)\}/g, ':$1');
}

export function buildErrorEnvelopeSchema(
  code: number,
  dataSchema: z.ZodTypeAny = z.null(),
  detailsSchema?: z.ZodTypeAny,
): z.ZodTypeAny {
  const base = z.object({
    code: z.literal(code),
    msg: z.string(),
    data: dataSchema,
    request_id: z.string(),
  });

  if (detailsSchema) {
    return base.extend({
      details: detailsSchema.nullable().optional(),
    });
  }

  return base.extend({
    details: z.unknown().optional(),
  });
}

export function buildSuccessEnvelopeSchema(successDataSchema: z.ZodTypeAny): z.ZodTypeAny {
  return z.object({
    code: z.literal(0),
    msg: z.string(),
    data: successDataSchema,
    request_id: z.string(),
    details: z.unknown().optional(),
  });
}

function buildUnifiedResponseSchema(
  successDataSchema: z.ZodTypeAny,
  errors: Record<number, { dataSchema?: z.ZodTypeAny; detailsSchema?: z.ZodTypeAny }>,
): Record<string, unknown> {
  const errorEntries = Object.entries(errors)
    .map(([code, cfg]) => [Number(code), cfg] as const)
    .toSorted((a, b) => a[0] - b[0]);

  if (errorEntries.length === 0) {
    return openApiDocumentJsonSchema(
      buildSuccessEnvelopeSchema(successDataSchema),
      'output',
    );
  }

  const variants: Record<string, unknown>[] = [];

  variants.push(
    openApiDocumentJsonSchema(
      buildSuccessEnvelopeSchema(successDataSchema),
      'output',
    ),
  );

  for (const [code, cfg] of errorEntries) {
    variants.push(
      openApiDocumentJsonSchema(
        buildErrorEnvelopeSchema(code, cfg.dataSchema, cfg.detailsSchema),
        'output',
      ),
    );
  }

  return { oneOf: variants };
}

export function httpErrorSchema(code: number): Record<string, unknown> {
  return openApiDocumentJsonSchema(buildErrorEnvelopeSchema(code), 'output');
}

type InferZod<T extends z.ZodTypeAny | undefined> = T extends z.ZodTypeAny
  ? z.infer<T>
  : unknown;

export interface DefineRouteOptions<
  TBody extends z.ZodTypeAny | undefined,
  TParams extends z.ZodTypeAny | undefined,
  TQuery extends z.ZodTypeAny | undefined,
  TSuccessData extends z.ZodTypeAny | undefined,
> {
  method: string;
  path: string;
  body?: TBody;
  params?: TParams;
  querystring?: TQuery;
  success?: { data: TSuccessData };
  errors?: Record<number, { dataSchema?: z.ZodTypeAny; detailsSchema?: z.ZodTypeAny }>;
  rawResponse?: Record<number, Record<string, unknown>>;
  rawErrorStatus?: boolean;
  description?: string;
  summary?: string;
  tags?: string[];
  operationId?: string;
  consumes?: string[];
  hide?: boolean;
  deprecated?: boolean;
}

export interface RouteDefinition<
  TBody extends z.ZodTypeAny | undefined,
  TParams extends z.ZodTypeAny | undefined,
  TQuery extends z.ZodTypeAny | undefined,
> {
  method: string;
  path: string;
  options: {
    preHandler: unknown[];
    schema: Record<string, unknown>;
  };
  handler: (
    req: {
      id: string;
      body: InferZod<TBody>;
      params: InferZod<TParams>;
      headers: Record<string, unknown>;
    } & (TQuery extends z.ZodTypeAny ? { query: InferZod<TQuery> } : {}),
    reply: { send(payload: unknown): unknown },
  ) => Promise<void> | void;
}

type RouteMethod<Req> = (
  path: string,
  options: { preHandler: unknown[]; schema?: Record<string, unknown>; bodyLimit?: number } | undefined,
  handler: (req: Req, reply: { send(payload: unknown): unknown }) => Promise<void> | void,
) => unknown;

export interface GetRouteHost {
  get: RouteMethod<{ id: string; query: unknown; params: unknown }>;
}

export interface PostRouteHost {
  post: RouteMethod<{ id: string; body: unknown; params: unknown; headers: Record<string, unknown> }>;
}

export interface PutRouteHost {
  put: RouteMethod<{ id: string; body: unknown; params: unknown; headers: Record<string, unknown> }>;
}

export interface PatchRouteHost {
  patch: RouteMethod<{ id: string; body: unknown; params: unknown }>;
}

export interface DeleteRouteHost {
  delete: RouteMethod<{ id: string; params: unknown }>;
}

function generateDocumentSchema(
  options: DefineRouteOptions<
    z.ZodTypeAny | undefined,
    z.ZodTypeAny | undefined,
    z.ZodTypeAny | undefined,
    z.ZodTypeAny | undefined
  >,
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const document = { ...schema };
  if (options.body) document['body'] = jsonSchema(options.body);
  if (options.params) document['params'] = jsonSchema(options.params);
  if (options.querystring) document['querystring'] = jsonSchema(options.querystring);
  if ((options.success || options.errors) && options.rawResponse?.[200] === undefined) {
    document['response'] = {
      ...(schema['response'] as Record<string, unknown> | undefined),
      '200': buildUnifiedResponseSchema(options.success?.data ?? z.null(), options.errors ?? {}),
    };
  }
  return document;
}

export function defineRoute<
  TBody extends z.ZodTypeAny | undefined,
  TParams extends z.ZodTypeAny | undefined,
  TQuery extends z.ZodTypeAny | undefined,
  TSuccessData extends z.ZodTypeAny | undefined,
>(
  options: DefineRouteOptions<TBody, TParams, TQuery, TSuccessData>,
  handler: RouteDefinition<TBody, TParams, TQuery>['handler'],
): RouteDefinition<TBody, TParams, TQuery> {
  const preHandler: unknown[] = [];

  if (options.params) {
    preHandler.push(validateParams(options.params, options.rawErrorStatus === true));
  }
  if (options.body) {
    preHandler.push(validateBody(options.body, options.rawErrorStatus === true));
  }
  if (options.querystring) {
    preHandler.push(validateQuery(options.querystring, options.rawErrorStatus === true));
  }

  const schema: Record<string, unknown> = {};

  if (options.body) {
    schema['body'] = {};
  }
  if (options.params) {
    schema['params'] = {};
  }
  if (options.querystring) {
    schema['querystring'] = {};
  }

  const hasResponse =
    options.success !== undefined ||
    (options.errors !== undefined && Object.keys(options.errors).length > 0) ||
    options.rawResponse !== undefined;

  if (hasResponse) {
    const responses: Record<string, unknown> = {};

    if (options.success || options.errors) {
      responses['200'] = {};
    }

    if (options.rawResponse) {
      for (const [code, rawSchema] of Object.entries(options.rawResponse)) {
        responses[String(code)] = rawSchema;
      }
    }

    schema['response'] = responses;
  }

  if (options.description) {
    schema['description'] = options.description;
  }
  if (options.summary) {
    schema['summary'] = options.summary;
  }
  if (options.tags) {
    schema['tags'] = options.tags;
  }
  if (options.operationId) {
    schema['operationId'] = options.operationId;
  }
  if (options.consumes) {
    schema['consumes'] = options.consumes;
  }
  if (options.hide === true) {
    schema['hide'] = true;
  }
  if (options.deprecated === true) {
    schema['deprecated'] = true;
  }

  Object.assign(schema, { [documentSchemaSource]: () => generateDocumentSchema(options, schema) });

  return {
    method: options.method,
    path: toFastifyPath(options.path),
    options: { preHandler, schema },
    handler,
  };
}
