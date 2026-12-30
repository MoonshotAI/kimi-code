import { inlineSchemaRefs } from '@moonshot-ai/testkit/contract';
import { describe, expect, it } from 'vitest';

import { sharedAuthHeaders, sharedServer } from './helpers/sharedServer';

describe('server-v2 OpenAPI', () => {
  async function fetchOpenApi(): Promise<Record<string, unknown>> {
    return inlineSchemaRefs(await fetchPublishedOpenApi());
  }

  async function fetchPublishedOpenApi(): Promise<Record<string, unknown>> {
    const res = await fetch(`${sharedServer().base}/openapi.json`, {
      headers: sharedAuthHeaders(),
    } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    return (await res.json()) as Record<string, unknown>;
  }

  it('returns a valid OpenAPI 3 document', async () => {
    const doc = await fetchOpenApi();

    expect(doc['openapi']).toMatch(/^3\.\d+\.\d+$/);
    const info = asRecord(doc['info']);
    expect(info['title']).toBe('Kimi Code Server API');
    expect(typeof info['version']).toBe('string');
  });

  it('publishes each shared schema once and references it from every use', async () => {
    const doc = await fetchPublishedOpenApi();
    const schemas = asRecord(asRecord(doc['components'])['schemas']);
    const references = new Set<string>();
    const collect = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(collect);
      else if (typeof value === 'object' && value !== null) {
        const reference = (value as Record<string, unknown>)['$ref'];
        if (typeof reference === 'string') references.add(reference);
        Object.values(value).forEach(collect);
      }
    };
    collect(doc);

    expect([...references].filter((reference) => schemas[reference.replace('#/components/schemas/', '')] === undefined)).toEqual([]);
    expect(Object.keys(schemas).filter((name) => !references.has(`#/components/schemas/${name}`))).toEqual([]);
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(['Session', 'MessageContent', 'ErrorSessionNotFound']));
    expect(asRecord(schemas['Session'])['properties']).toMatchObject({ worktree: { $ref: '#/components/schemas/SessionWorktree' } });
  });

  it('covers the core /api/v1 routes v2 registers', async () => {
    const doc = await fetchOpenApi();
    const paths = asRecord(doc['paths']);

    expect(paths['/api/v1/healthz']).toBeDefined();
    expect(paths['/api/v1/meta']).toBeDefined();
    expect(paths['/api/v1/sessions']).toBeDefined();
    expect(paths['/api/v1/files']).toBeDefined();
    expect(paths['/api/v1/sessions/{session_id}/fs/{*}']).toBeDefined();
  });

  it('projects every session action onto its own path', async () => {
    const doc = await fetchOpenApi();
    const paths = asRecord(doc['paths']);

    expect(paths['/api/v1/sessions/{tail}']).toBeUndefined();
    const operationIds = {
      fork: 'runSessionForkAction',
      compact: 'runSessionCompactAction',
      undo: 'runSessionUndoAction',
      cancel: 'runSessionCancelAction',
      wait: 'runSessionWaitAction',
      continue: 'runSessionContinueAction',
      btw: 'runSessionBtwAction',
      restore: 'runSessionRestoreAction',
      archive: 'runSessionArchiveAction',
      delete: 'runSessionDeleteAction',
      reload: 'runSessionReloadAction',
      takeover: 'runSessionTakeoverAction',
    };
    for (const [action, operationId] of Object.entries(operationIds)) {
      const op = operation(doc, `/api/v1/sessions/{session_id}:${action}`, 'post');
      expect(op['operationId']).toBe(operationId);
      const params = op['parameters'] as Array<Record<string, unknown>>;
      expect(params.some((p) => p['in'] === 'path' && p['name'] === 'session_id')).toBe(true);
      expect(params.some((p) => p['name'] === 'tail')).toBe(false);
    }
  });

  it('marks legacy POST prompts as deprecated alongside PUT prompts/{prompt_id}', async () => {
    const doc = await fetchOpenApi();
    const legacy = operation(doc, '/api/v1/sessions/{session_id}/prompts', 'post');
    const put = operation(doc, '/api/v1/sessions/{session_id}/prompts/{prompt_id}', 'put');

    expect(legacy['deprecated']).toBe(true);
    expect(legacy['operationId']).toBe('submitPrompt');
    expect(put['deprecated']).toBeUndefined();
    expect(put['operationId']).toBe('putPrompt');
  });

  it('keeps the experimental session actions out of the document', async () => {
    const paths = asRecord((await fetchOpenApi())['paths']);

    expect(paths['/api/v1/sessions/{session_id}:predict-prompt']).toBeUndefined();
    expect(paths['/api/v1/sessions/{session_id}:cancel-prompt-prediction']).toBeUndefined();
  });

  it('documents the request body each session action accepts', async () => {
    const doc = await fetchOpenApi();
    const requestBody = (action: string) =>
      operation(doc, `/api/v1/sessions/{session_id}:${action}`, 'post')['requestBody'];
    const bodySchema = (action: string) =>
      asRecord(asRecord(asRecord(asRecord(requestBody(action))['content'])['application/json'])['schema']);

    expect(requestBody('undo')).toMatchObject({ required: true });
    for (const action of ['fork', 'compact', 'cancel', 'wait', 'delete', 'takeover']) {
      expect(requestBody(action)).toMatchObject({ required: false });
    }
    for (const action of ['continue', 'btw', 'restore', 'archive', 'reload']) {
      expect(requestBody(action)).toBeUndefined();
    }

    expect(bodySchema('undo')['required']).toEqual(['turn_id']);
    expect(asRecord(bodySchema('compact')['properties'])['instruction']).toMatchObject({ type: 'string' });
    const cancelProps = asRecord(bodySchema('cancel')['properties']);
    expect(cancelProps['agent_id']).toMatchObject({ type: 'string' });
    expect(cancelProps['include_background']).toMatchObject({ type: 'boolean' });
    expect(asRecord(bodySchema('delete')['properties'])['remove_worktree']).toMatchObject({ type: 'boolean' });
    const takeoverSchema = bodySchema('takeover');
    expect(takeoverSchema['required']).toBeUndefined();
    const takeoverProps = asRecord(takeoverSchema['properties']);
    expect(takeoverProps['mode']).toMatchObject({ type: 'string', enum: ['graceful', 'kill_background', 'inspect', 'cancel'] });
    expect(takeoverProps['request_id']).toMatchObject({ type: 'string', minLength: 1 });
  });

  it('documents the data :undo returns when the requested turns cannot be undone', async () => {
    const doc = await fetchOpenApi();
    const errorData = (action: string, code: number) => {
      const op = operation(doc, `/api/v1/sessions/{session_id}:${action}`, 'post');
      const content = asRecord(asRecord(asRecord(op['responses'])['200'])['content']);
      const variants = asRecord(asRecord(content['application/json'])['schema'])['oneOf'] as Array<{
        properties: { code: { enum: number[] }; data: unknown };
      }>;
      return variants.find((variant) => variant.properties.code.enum.includes(code))?.properties.data;
    };

    expect(errorData('undo', 40911)).toMatchObject({
      type: 'object',
      nullable: true,
      required: ['reason', 'requested_count', 'undoable_count', 'requestedCount', 'undoableCount'],
      properties: {
        reason: { enum: ['empty', 'compaction_boundary', 'insufficient'] },
        requestedCount: { deprecated: true },
        undoableCount: { deprecated: true },
      },
    });
    expect(errorData('fork', 40911)).toMatchObject({ enum: [null] });
  });

  it('describes the file upload as multipart/form-data', async () => {
    const doc = await fetchOpenApi();
    const uploadOp = operation(doc, '/api/v1/files', 'post');
    const requestBody = asRecord(uploadOp['requestBody']);
    const content = asRecord(requestBody['content']);
    expect(content['multipart/form-data']).toBeDefined();
  });

  it('describes session export as a ZIP with JSON errors under their HTTP statuses', async () => {
    const doc = await fetchOpenApi();
    const exportOp = operation(doc, '/api/v1/sessions/{session_id}/export', 'post');
    const responses = asRecord(exportOp['responses']);
    const response = asRecord(responses['200']);
    const content = asRecord(response['content']);
    const headers = asRecord(response['headers']);
    const zipSchema = asRecord(asRecord(content['application/zip'])['schema']);

    expect(zipSchema).toMatchObject({ type: 'string', format: 'binary' });
    expect(content['application/json']).toBeUndefined();
    expect(headers['content-disposition']).toBeDefined();
    expect(headers['content-length']).toBeDefined();
    expect(headers['cache-control']).toBeDefined();

    for (const [status, code] of [['400', 40001], ['404', 40401], ['500', 50001]] as const) {
      const errorContent = asRecord(asRecord(responses[status])['content']);
      const errorSchema = asRecord(asRecord(errorContent['application/json'])['schema']);
      expect(errorSchema, `HTTP ${status}`).toMatchObject({
        properties: { code: { enum: [code] }, data: { nullable: true } },
      });
    }
  });

  it('documents raw download failures with HTTP error statuses', async () => {
    const doc = await fetchOpenApi();
    for (const [path, method] of [
      ['/api/v1/sessions/{session_id}/fs/{*}', 'get'],
      ['/api/v1/fs:content', 'get'],
    ] as const) {
      const responses = asRecord(operation(doc, path, method)['responses']);
      for (const status of ['400', '403', '404', '409', '413', '500']) {
        const content = asRecord(asRecord(responses[status])['content']);
        expect(asRecord(content['application/json'])).toBeDefined();
      }
    }
  });

  it('documents file-write errors under the HTTP statuses sent by the route', async () => {
    const doc = await fetchOpenApi();
    const responses = asRecord(operation(doc, '/api/v1/fs:content', 'put')['responses']);
    const schemaAt = (status: string) => asRecord(asRecord(asRecord(asRecord(responses[status])['content'])['application/json'])['schema']);
    expect(schemaAt('403')).toMatchObject({ oneOf: [
      { properties: { code: { enum: [40301] } } },
      { properties: { code: { enum: [40302] } } },
    ] });
    for (const [status, code] of [['400', 40001], ['412', 41201], ['413', 41302]] as const) {
      expect(responses[status], `HTTP ${status}`).toBeDefined();
      expect(schemaAt(status)).toMatchObject({ properties: { code: { enum: [code] }, data: { nullable: true } } });
    }
    const okVariants = schemaAt('200')['oneOf'] as Array<{ properties: { code: { enum: number[] } } }>;
    expect(okVariants.flatMap(variant => variant.properties.code.enum)).toEqual([0, 40001, 50001]);
  });

  it('represents the fs-action dispatcher as a oneOf union', async () => {
    const doc = await fetchOpenApi();
    const fsActionOp = operation(doc, '/api/v1/sessions/{session_id}/{tail}', 'post');
    const requestBody = asRecord(fsActionOp['requestBody']);
    const content = asRecord(requestBody['content']);
    const json = asRecord(content['application/json']);
    const schema = asRecord(json['schema']);
    expect(Array.isArray(schema['oneOf'])).toBe(true);
  });

  it('documents MCP OAuth failures for auth completion under /api/v1/mcp', async () => {
    const doc = await fetchOpenApi();
    const paths = Object.keys(asRecord(doc['paths']));
    expect(paths.some((path) => path.startsWith('/api/v2/'))).toBe(false);
    const authCompleteOp = operation(doc, '/api/v1/mcp/auth:complete', 'post');
    const responses = asRecord(authCompleteOp['responses']);
    const response = asRecord(responses['200']);
    const content = asRecord(response['content']);
    const schema = asRecord(asRecord(content['application/json'])['schema']);
    const variants = schema['oneOf'];

    expect(Array.isArray(variants)).toBe(true);
    expect(
      (variants as unknown[]).some((variant) => {
        const properties = asRecord(asRecord(variant)['properties']);
        const values = asRecord(properties['code'])['enum'];
        return Array.isArray(values) && values.includes(40929);
      }),
    ).toBe(true);
  });

  it('documents the Tower mode failure on the profile route', async () => {
    const doc = await fetchOpenApi();
    const op = operation(doc, '/api/v1/sessions/{session_id}/profile', 'post');
    const content = asRecord(asRecord(asRecord(op['responses'])['200'])['content']);
    const variants = asRecord(asRecord(content['application/json'])['schema'])['oneOf'];
    expect(
      (variants as unknown[]).some((variant) => {
        const values = asRecord(asRecord(asRecord(variant)['properties'])['code'])['enum'];
        return Array.isArray(values) && values.includes(40935);
      }),
    ).toBe(true);
  });

  it('documents session conflicts for session mutation routes', async () => {
    const doc = await fetchOpenApi();
    const docPaths = asRecord(doc['paths']);
    expect(docPaths['/api/v1/client-configs/{name}']).toBeUndefined();
    expect(docPaths['/api/v1/client_configs']).toBeUndefined();
    const paths = [
      '/api/v1/sessions/{session_id}/profile',
      '/api/v1/sessions/{session_id}/title/generate',
      '/api/v1/sessions/{session_id}:cancel',
      '/api/v1/sessions/{session_id}/skills/{tail}',
    ];
    for (const path of paths) {
      const op = operation(doc, path, 'post');
      const responses = asRecord(op['responses']);
      const content = asRecord(asRecord(responses['200'])['content']);
      const schema = asRecord(asRecord(content['application/json'])['schema']);
      const variants = schema['oneOf'];
      expect(Array.isArray(variants)).toBe(true);
      for (const code of [40931, 40932]) {
        expect(
          (variants as unknown[]).some((variant) => {
            const properties = asRecord(asRecord(variant)['properties']);
            const values = asRecord(properties['code'])['enum'];
            return Array.isArray(values) && values.includes(code);
          }),
        ).toBe(true);
      }
    }
  });

  it('keeps experimental ui_plugins routes and WebSocket frames out of published contracts while retaining base plugin routes', async () => {
    const doc = await fetchPublishedOpenApi();
    const paths = asRecord(doc['paths']);

    expect(paths['/api/v1/plugins']).toBeDefined();
    expect(paths['/api/v1/plugins/marketplace']).toBeDefined();
    expect(paths['/api/v1/plugins/preview']).toBeDefined();
    expect(paths['/api/v1/plugins/{tail}']).toBeDefined();
    expect(paths['/api/v1/plugins{reload}']).toBeDefined();

    for (const hiddenPath of [
      '/api/v1/plugins/custom-marketplaces',
      '/api/v1/plugins/{plugin_id}/governance',
      '/api/v1/plugins/{plugin_id}/settings',
      '/api/v1/plugins/{plugin_id}/settings:resolve',
      '/api/v1/plugins/{plugin_id}/kv',
      '/api/v1/plugins/{plugin_id}/kv/{key}',
      '/api/v1/plugins/{plugin_id}/fs:read',
      '/api/v1/plugins/{plugin_id}/fs:write',
      '/api/v1/plugins/{plugin_id}/fs:list',
      '/api/v1/plugins/{plugin_id}/fs:delete',
      '/api/v1/plugins/{plugin_id}/worktrees:check-merged',
      '/api/v1/plugins/{plugin_id}/workspace:git-status',
      '/api/v1/plugins/{plugin_id}/workspace:list-files',
      '/api/v1/plugins/{plugin_id}/workspace:read-text',
      '/api/v1/plugins/{plugin_id}/diagnostics',
      '/api/v1/plugins/{plugin_id}/mcp/{server_name}/tools/{tool_name}:call',
      '/api/v1/plugins/{plugin_id}/mcp/{server_name}/tools/{tail}',
      '/api/v1/plugins/{plugin_id}/backend:call',
      '/api/v1/plugins/{plugin_id}/providers',
      '/api/v1/plugins/{plugin_id}/providers/{provider_id}',
      '/api/v1/plugins/{plugin_id}/net:fetch',
      '/api/v1/plugins/{plugin_id}/package',
    ]) {
      expect(paths[hiddenPath], hiddenPath).toBeUndefined();
    }
    expect(Object.keys(paths).filter((path) => path.startsWith('/api/v1/plugin-assets/'))).toEqual([]);

    const asyncRes = await fetch(`${sharedServer().base}/asyncapi.json`, {
      headers: sharedAuthHeaders(),
    } as never);
    expect(asyncRes.status).toBe(200);
    const asyncDoc = (await asyncRes.json()) as Record<string, unknown>;
    const componentMessages = asRecord(asRecord(asyncDoc['components'])['messages']);
    const channelMessages = asRecord(asRecord(asRecord(asyncDoc['channels'])['kimiCodeWebSocket'])['messages']);

    expect(componentMessages['subscribe']).toBeDefined();
    expect(componentMessages['turns']).toBeDefined();
    expect(Object.keys(componentMessages).filter((key) => key.startsWith('plugin_'))).toEqual([]);
    expect(Object.keys(channelMessages).filter((key) => key.startsWith('plugin_'))).toEqual([]);
  });
});

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('expected object');
  }
  return value as Record<string, unknown>;
}

function operation(
  doc: Record<string, unknown>,
  path: string,
  method: string,
): Record<string, unknown> {
  const paths = asRecord(doc['paths']);
  const pathItem = asRecord(paths[path]);
  return asRecord(pathItem[method]);
}
