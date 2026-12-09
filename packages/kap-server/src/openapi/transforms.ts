import {
  fsDiffRequestSchema,
  fsDiffResponseSchema,
  fsGitStatusRequestSchema,
  fsGitStatusResponseSchema,
} from '@moonshot-ai/agent-core-v2/app/git/git';
import {
  fsGrepRequestSchema,
  fsGrepResponseSchema,
  fsListManyRequestSchema,
  fsListManyResponseSchema,
  fsListRequestSchema,
  fsListResponseSchema,
  fsMkdirRequestSchema,
  fsMkdirResponseSchema,
  fsReadRequestSchema,
  fsReadResponseSchema,
  fsSearchRequestSchema,
  fsSearchResponseSchema,
  fsStatManyRequestSchema,
  fsStatManyResponseSchema,
  fsStatRequestSchema,
  fsStatResponseSchema,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { t } from '../i18n';
import { buildErrorEnvelopeSchema, buildSuccessEnvelopeSchema } from '../middleware/defineRoute';
import { openApiDocumentEnvelopeJsonSchema, openApiDocumentJsonSchema } from '../middleware/schema';
import { ErrorCode } from '../protocol/error-codes';
import {
  fsOpenInRequestSchema,
  fsOpenInResponseSchema,
  fsOpenRequestSchema,
  fsOpenResponseSchema,
  fsRevealRequestSchema,
  fsRevealResponseSchema,
} from '../protocol/rest-fs';
import {
  archiveSessionResponseSchema,
  cancelSessionBodySchema,
  clearPlanSessionResponseSchema,
  compactSessionBodySchema,
  compactSessionResponseSchema,
  deleteSessionResponseSchema,
  forkSessionRequestSchema,
  forkSessionResponseSchema,
  getSessionResponseSchema,
  initSessionResponseSchema,
  moveSessionRequestSchema,
  restoreSessionResponseSchema,
  sessionCancelResponseSchema,
  sessionContinueResponseSchema,
  startBtwSessionResponseSchema,
  takeoverSessionResponseSchema,
  undoSessionRequestSchema,
  undoSessionResponseSchema,
  undoUnavailableDataSchema,
  waitSessionBodySchema,
  waitSessionResponseSchema,
  type SessionAction,
} from '../protocol/rest-session';
import { shareSchemas } from './sharedSchemas';

const binarySchema = {
  type: 'string',
  format: 'binary',
} as const;

const fileUploadMultipartSchema = {
  type: 'object',
  properties: {
    file: binarySchema,
    name: { type: 'string' },
    expires_in_sec: { type: 'number', minimum: 0 },
  },
  required: ['file'],
} as const;

const errorEnvelopeSchema = openApiDocumentEnvelopeJsonSchema(z.null());

const fsActionRequestSchema = {
  oneOf: [
    openApiDocumentJsonSchema(fsListRequestSchema),
    openApiDocumentJsonSchema(fsReadRequestSchema),
    openApiDocumentJsonSchema(fsListManyRequestSchema),
    openApiDocumentJsonSchema(fsStatRequestSchema),
    openApiDocumentJsonSchema(fsStatManyRequestSchema),
    openApiDocumentJsonSchema(fsMkdirRequestSchema),
    openApiDocumentJsonSchema(fsSearchRequestSchema),
    openApiDocumentJsonSchema(fsGrepRequestSchema),
    openApiDocumentJsonSchema(fsGitStatusRequestSchema),
    openApiDocumentJsonSchema(fsDiffRequestSchema),
    openApiDocumentJsonSchema(fsOpenRequestSchema),
    openApiDocumentJsonSchema(fsOpenInRequestSchema),
    openApiDocumentJsonSchema(fsRevealRequestSchema),
  ],
} as const;

const fsActionResponseSchema = {
  oneOf: [
    openApiDocumentEnvelopeJsonSchema(fsListResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsReadResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsListManyResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsStatResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsStatManyResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsMkdirResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsSearchResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsGrepResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsGitStatusResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsDiffResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsOpenResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsOpenInResponseSchema),
    openApiDocumentEnvelopeJsonSchema(fsRevealResponseSchema),
  ],
} as const;

interface SessionActionDoc {
  readonly response: z.ZodType;
  readonly body?: z.ZodType;
  readonly bodyRequired?: boolean;
  readonly errorData?: Readonly<Record<number, z.ZodType>>;
}

type ExperimentalSessionAction = 'predict-prompt' | 'cancel-prompt-prediction';

const sessionActionDocs: Readonly<
  Record<Exclude<SessionAction, ExperimentalSessionAction>, SessionActionDoc>
> = {
  fork: { response: forkSessionResponseSchema, body: forkSessionRequestSchema },
  compact: { response: compactSessionResponseSchema, body: compactSessionBodySchema },
  undo: {
    response: undoSessionResponseSchema,
    body: undoSessionRequestSchema,
    bodyRequired: true,
    errorData: { [ErrorCode.SESSION_UNDO_UNAVAILABLE]: undoUnavailableDataSchema.nullable() },
  },
  cancel: { response: sessionCancelResponseSchema, body: cancelSessionBodySchema },
  wait: { response: waitSessionResponseSchema, body: waitSessionBodySchema },
  continue: { response: sessionContinueResponseSchema },
  btw: { response: startBtwSessionResponseSchema },
  'clear-plan': { response: clearPlanSessionResponseSchema },
  init: { response: initSessionResponseSchema },
  restore: { response: restoreSessionResponseSchema },
  archive: { response: archiveSessionResponseSchema },
  delete: { response: deleteSessionResponseSchema },
  reload: { response: getSessionResponseSchema },
  move: { response: getSessionResponseSchema, body: moveSessionRequestSchema, bodyRequired: true },
  takeover: { response: takeoverSessionResponseSchema },
};

export function transformOpenApiDocument(
  document: Record<string, unknown>,
): Record<string, unknown> {
  const paths = asRecord(document['paths']);
  if (paths === undefined) return document;

  for (const path of Object.keys(paths)) {
    if (path === '/api/v1/client_configs') delete paths[path];
  }
  const authComplete = paths['/api/v1/mcp/auth{complete}'];
  if (authComplete !== undefined) {
    paths['/api/v1/mcp/auth:complete'] = authComplete;
    delete paths['/api/v1/mcp/auth{complete}'];
  }

  patchFileUpload(paths);
  patchFileDownload(paths);
  patchSessionExport(paths);
  patchSessionAction(paths);
  patchAgentAction(paths);
  patchCapabilityAction(paths);
  patchGoalQueueMoveAction(paths);
  patchFsAction(paths);
  patchFsDownload(paths);
  patchWorkspaceFsContent(paths);
  shareSchemas(document);

  return document;
}

function patchSessionExport(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/sessions/{session_id}/export', 'post');
  if (operation === undefined) return;

  setResponse(operation, '200', {
    description: 'Session export archive or JSON error envelope',
    headers: {
      'content-disposition': headerString(),
      'content-length': headerInteger(),
      'cache-control': headerString(),
    },
    content: {
      'application/zip': {
        schema: binarySchema,
      },
      ...jsonContent(errorEnvelopeSchema),
    },
  });
}

function patchFileUpload(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/files', 'post');
  if (operation === undefined) return;

  operation['requestBody'] = {
    required: true,
    content: {
      'multipart/form-data': {
        schema: fileUploadMultipartSchema,
      },
    },
  };
}

function patchFileDownload(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/files/{file_id}', 'get');
  if (operation === undefined) return;

  setResponse(operation, '200', {
    description: 'Binary file download',
    headers: {
      'content-disposition': headerString(),
      'content-length': headerInteger(),
      etag: headerString(),
    },
    content: {
      'application/octet-stream': {
        schema: binarySchema,
      },
    },
  });
  setResponse(operation, '404', {
    description: t('v2Errors.fileNotFound'),
    content: jsonContent(errorEnvelopeSchema),
  });
}

function patchSessionAction(paths: Record<string, unknown>): void {
  const internalPath = '/api/v1/sessions/{tail}';
  const pathItem = asRecord(paths[internalPath]);
  const operation = asRecord(pathItem?.['post']);
  if (pathItem === undefined || operation === undefined) return;

  for (const [action, doc] of Object.entries(sessionActionDocs)) {
    projectSessionAction(paths, pathItem, action, doc);
  }
  delete paths[internalPath];
}

function projectSessionAction(
  paths: Record<string, unknown>,
  pathItem: Record<string, unknown>,
  action: string,
  doc: SessionActionDoc,
): void {
  const cloned = cloneRecord(pathItem);
  replacePathParamName(cloned, 'tail', 'session_id');
  const clonedOperation = asRecord(cloned['post']);
  if (clonedOperation !== undefined) {
    clonedOperation['operationId'] = `runSession${action.charAt(0).toUpperCase()}${action.slice(1)}Action`;
    if (doc.body !== undefined) {
      clonedOperation['requestBody'] = {
        required: doc.bodyRequired ?? false,
        content: jsonContent(openApiDocumentJsonSchema(doc.body)),
      };
    } else {
      delete clonedOperation['requestBody'];
    }
    const existingResponses = asRecord(clonedOperation['responses']);
    const existing200 = asRecord(existingResponses?.['200']);
    const existingContent = asRecord(existing200?.['content']);
    const existingSchema = asRecord(asRecord(existingContent?.['application/json'])?.['schema']);
    const existingOneOf = existingSchema?.['oneOf'];
    const okVariant = openApiDocumentJsonSchema(
      buildSuccessEnvelopeSchema(doc.response),
      'output',
    );
    const mergedSchema = Array.isArray(existingOneOf) && existingOneOf.length > 1
      ? { oneOf: [okVariant, ...existingOneOf.slice(1).map((variant) => withErrorData(variant, doc.errorData))] }
      : okVariant;
    setResponse(clonedOperation, '200', {
      description: `Session ${action} response`,
      content: jsonContent(mergedSchema),
    });
  }
  paths[`/api/v1/sessions/{session_id}:${action}`] = cloned;
}

function withErrorData(variant: unknown, errorData: SessionActionDoc['errorData']): unknown {
  const codeEnum = asRecord(asRecord(asRecord(variant)?.['properties'])?.['code'])?.['enum'];
  const code: unknown = Array.isArray(codeEnum) ? codeEnum[0] : undefined;
  if (typeof code !== 'number') return variant;
  const dataSchema = errorData?.[code];
  if (dataSchema === undefined) return variant;
  return openApiDocumentJsonSchema(buildErrorEnvelopeSchema(code, dataSchema), 'output');
}

function patchAgentAction(paths: Record<string, unknown>): void {
  const internalPath = '/api/v1/sessions/{session_id}/agents/{tail}';
  const pathItem = asRecord(paths[internalPath]);
  const operation = asRecord(pathItem?.['post']);
  if (pathItem === undefined || operation === undefined) return;

  const cloned = cloneRecord(pathItem);
  replacePathParamName(cloned, 'tail', 'agent_id');
  const clonedOperation = asRecord(cloned['post']);
  if (clonedOperation !== undefined) {
    clonedOperation['operationId'] = 'runAgentCloseAction';
  }
  paths['/api/v1/sessions/{session_id}/agents/{agent_id}:close'] = cloned;
  delete paths[internalPath];
}

function patchGoalQueueMoveAction(paths: Record<string, unknown>): void {
  const internalPath = '/api/v1/sessions/{session_id}/goal-queue/{tail}';
  const pathItem = asRecord(paths[internalPath]);
  const operation = asRecord(pathItem?.['post']);
  if (pathItem === undefined || operation === undefined) return;

  const cloned = cloneRecord(pathItem);
  replacePathParamName(cloned, 'tail', 'goal_id');
  const clonedOperation = asRecord(cloned['post']);
  if (clonedOperation !== undefined) {
    clonedOperation['operationId'] = 'moveGoalQueueItem';
  }
  paths['/api/v1/sessions/{session_id}/goal-queue/{goal_id}:move'] = cloned;
  delete paths[internalPath];
}

function patchCapabilityAction(paths: Record<string, unknown>): void {
  const internalPath = '/api/v1/capabilities/{tail}';
  const pathItem = asRecord(paths[internalPath]);
  const operation = asRecord(pathItem?.['post']);
  if (pathItem === undefined || operation === undefined) return;

  const install = cloneRecord(pathItem);
  replacePathParamName(install, 'tail', 'capability_id');
  const installOperation = asRecord(install['post']);
  if (installOperation !== undefined) {
    installOperation['operationId'] = 'installCapability';
    installOperation['description'] = 'Start an idempotent capability install (poll GET for progress)';
  }
  paths['/api/v1/capabilities/{capability_id}:install'] = install;

  const requestPermissions = cloneRecord(pathItem);
  replacePathParamName(requestPermissions, 'tail', 'capability_id');
  const permissionsOperation = asRecord(requestPermissions['post']);
  if (permissionsOperation !== undefined) {
    permissionsOperation['operationId'] = 'requestCapabilityPermissions';
    permissionsOperation['description'] = 'Request system permissions for an installed capability and return its refreshed status';
    delete permissionsOperation['requestBody'];
  }
  paths['/api/v1/capabilities/{capability_id}:request-permissions'] = requestPermissions;
  delete paths[internalPath];
}

function patchFsAction(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/sessions/{session_id}/{tail}', 'post');
  if (operation === undefined) return;

  operation['description'] = appendDescription(
    operation['description'],
    'The request and response schemas depend on the `fs:<action>` path tail and are represented as OpenAPI `oneOf` unions.',
  );
  operation['requestBody'] = {
    required: true,
    content: jsonContent(fsActionRequestSchema),
  };
  setResponse(operation, '200', {
    description: 'Filesystem action response',
    content: jsonContent(fsActionResponseSchema),
  });
}

function patchFsDownload(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/sessions/{session_id}/fs/{*}', 'get');
  if (operation === undefined) return;

  setResponse(operation, '200', {
    description: 'Binary workspace file download',
    headers: {
      'content-disposition': headerString(),
      'content-length': headerInteger(),
      etag: headerString(),
      'last-modified': headerString(),
    },
    content: {
      'application/octet-stream': {
        schema: binarySchema,
      },
    },
  });
  setResponse(operation, '206', {
    description: 'Partial binary workspace file download',
    headers: {
      'content-disposition': headerString(),
      'content-length': headerInteger(),
      'content-range': headerString(),
      etag: headerString(),
      'last-modified': headerString(),
    },
    content: {
      'application/octet-stream': {
        schema: binarySchema,
      },
    },
  });
  setResponse(operation, '304', {
    description: 'Not modified',
    headers: {
      etag: headerString(),
    },
  });
  setRawDownloadErrorResponses(operation);
}

function patchWorkspaceFsContent(paths: Record<string, unknown>): void {
  const operation = getOperation(paths, '/api/v1/fs:content', 'get');
  if (operation === undefined) return;
  setRawDownloadErrorResponses(operation);
}

function setRawDownloadErrorResponses(operation: Record<string, unknown>): void {
  for (const status of ['400', '403', '404', '409', '413', '500']) {
    setResponse(operation, status, {
      description: 'File download failed',
      content: jsonContent(errorEnvelopeSchema),
    });
  }
}

function getOperation(
  paths: Record<string, unknown>,
  path: string,
  method: string,
): Record<string, unknown> | undefined {
  const pathItem = asRecord(paths[path]);
  if (pathItem === undefined) return undefined;
  return asRecord(pathItem[method]);
}

function setResponse(
  operation: Record<string, unknown>,
  statusCode: string,
  response: Record<string, unknown>,
): void {
  const responses = asRecord(operation['responses']) ?? {};
  responses[statusCode] = response;
  operation['responses'] = responses;
}

function jsonContent(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    'application/json': {
      schema,
    },
  };
}

function headerString(): Record<string, unknown> {
  return {
    schema: {
      type: 'string',
    },
  };
}

function headerInteger(): Record<string, unknown> {
  return {
    schema: {
      type: 'integer',
    },
  };
}

function appendDescription(existing: unknown, extra: string): string {
  if (typeof existing !== 'string' || existing.length === 0) return extra;
  return `${existing} ${extra}`;
}

function replacePathParamName(container: Record<string, unknown>, from: string, to: string): void {
  const params = container['parameters'];
  if (Array.isArray(params)) {
    for (const param of params) {
      const record = asRecord(param);
      if (record?.['in'] === 'path' && record['name'] === from) {
        record['name'] = to;
      }
    }
  }

  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const operation = asRecord(container[method]);
    if (operation !== undefined) {
      replacePathParamName(operation, from, to);
    }
  }
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  return value as Record<string, unknown>;
}
