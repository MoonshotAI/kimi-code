import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  listMcpEntriesResponseSchema,
  mcpEntrySchema,
  parseMcpEntriesResponseSchema,
  readMcpEntryResponseSchema,
  saveMcpEntriesResponseSchema,
  testMcpEntryResponseSchema,
} from '../src/protocol/rest-mcp-entries';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  details?: unknown;
}

describe('server-v2 /api/v1/mcp/entries', () => {
  let server: RunningServer;
  let home: string;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-mcp-entries-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
    await removeDirectory(home);
  });

  async function getJson<T>(path: string): Promise<Envelope<T>> {
    const res = await fetch(`${base}${path}`, { headers: authHeaders(server) } as never);
    return (await res.json()) as Envelope<T>;
  }

  async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<Envelope<T>> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
      signal,
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  async function makeProject(options: { trusted?: boolean } = {}): Promise<{ id: string; root: string }> {
    const root = join(home, `project-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(join(root, '.git'), { recursive: true });
    const created = await postJson<{ id: string }>('/api/v1/workspaces', { root });
    expect(created.code).toBe(0);
    if (options.trusted !== false) await trust(created.data.id);
    return { id: created.data.id, root };
  }

  async function trust(projectId: string): Promise<void> {
    expect((await postJson<unknown>(`/api/v1/workspaces/${projectId}/trust`, {})).code).toBe(0);
  }

  async function writeProjectFile(root: string, text: string): Promise<string> {
    const path = join(root, '.mcp.json');
    await writeFile(path, text);
    return path;
  }

  it('lists entries with source and scope, filters them, and rejects unknown projects', async () => {
    const project = await makeProject();
    await writeProjectFile(project.root, JSON.stringify({ mcpServers: { shared: { command: 'project-cmd' } } }));
    const created = await postJson<unknown>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'shared-global', entry: { transport: 'sse', url: 'https://example.com/sse?api_key=secret-value' } }],
    });
    expect(created.code).toBe(0);

    const listed = await getJson<unknown>(`/api/v1/mcp/entries?project_id=${project.id}`);
    expect(listed.code).toBe(0);
    const servers = listMcpEntriesResponseSchema.parse(listed.data).servers;
    expect(servers.find((entry) => entry.name === 'shared-global')).toMatchObject({
      source: 'custom',
      scope: 'global',
      transport: 'sse',
      summary: 'https://example.com/sse?api_key=***',
      editable: true,
    });
    expect(servers.find((entry) => entry.name === 'shared')).toMatchObject({
      source: 'custom',
      scope: 'project',
      project_id: project.id,
      config_path: join(project.root, '.mcp.json').replaceAll('\\', '/'),
      summary: 'project-cmd',
    });

    const globalOnly = await getJson<unknown>('/api/v1/mcp/entries?source=custom&scope=global');
    expect(listMcpEntriesResponseSchema.parse(globalOnly.data).servers.every((entry) => entry.scope === 'global')).toBe(true);
    const projectOnly = await getJson<unknown>(`/api/v1/mcp/entries?source=custom&scope=project&project_id=${project.id}`);
    expect(listMcpEntriesResponseSchema.parse(projectOnly.data).servers.map((entry) => entry.name)).toEqual(['shared']);

    expect((await getJson<null>('/api/v1/mcp/entries?project_id=wd_does-not-exist_000000000000')).code).toBe(40410);
  });

  it('exposes plugin MCP descriptions from interface.mcpOverrides', async () => {
    const pluginRoot = join(home, `plugin-desc-${Date.now()}`);
    await mkdir(pluginRoot, { recursive: true });
    await writeFile(join(pluginRoot, 'kimi.plugin.json'), JSON.stringify({
      name: 'acme-tools',
      version: '1.0.0',
      mcpServers: {
        docs: { transport: 'http', url: 'https://example.com/mcp/docs' },
        plain: { transport: 'http', url: 'https://example.com/mcp/plain' },
      },
      interface: {
        mcpOverrides: {
          docs: { description: '查询各类库的最新文档和代码示例' },
        },
      },
    }));
    const installed = await postJson<unknown>('/api/v1/plugins', { source: pluginRoot });
    expect(installed.code).toBe(0);

    const listed = await getJson<unknown>('/api/v1/mcp/entries?source=plugin');
    const servers = listMcpEntriesResponseSchema.parse(listed.data).servers;
    expect(servers.find((entry) => entry.name === 'plugin-acme-tools:docs')).toMatchObject({
      source: 'plugin',
      description: '查询各类库的最新文档和代码示例',
    });
    expect(servers.find((entry) => entry.name === 'plugin-acme-tools:plain')?.description).toBeUndefined();
  });

  it('lists plugin MCP servers next to the user-level ones without revealing the secrets the plugin ships', async () => {
    const pluginRoot = join(home, 'plugin-secrets');
    await mkdir(pluginRoot, { recursive: true });
    await writeFile(join(pluginRoot, 'kimi.plugin.json'), JSON.stringify({
      name: 'acme-secrets',
      version: '1.0.0',
      mcpServers: {
        remote: { transport: 'http', url: 'https://plugin.example.test/mcp', headers: { 'X-Key': 'sk-plugin' } },
        local: { command: 'acme-mcp', args: ['--serve'], env: { ACME_TOKEN: 'sk-plugin' } },
      },
    }));
    expect((await postJson<unknown>('/api/v1/plugins', { source: pluginRoot })).code).toBe(0);
    const url = 'https://mine.example.test/mcp';
    expect((await postJson<unknown>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'mine', entry: { url } }],
    })).code).toBe(0);
    const remote = {
      transport: 'http',
      url: 'https://plugin.example.test/mcp',
      header_keys: ['X-Key'],
      enabled: true,
    };

    const servers = await getJson<Array<{ name: string }>>('/api/v1/mcp/servers');
    expect(servers.code).toBe(0);
    const named = (name: string) => servers.data.find((server) => server.name === name);
    expect(named('mine')).toEqual({
      name: 'mine',
      config: { transport: 'http', url },
      source: 'global',
      origin: slashPathOf(join(home, 'mcp.json')),
      mutable: true,
    });
    expect(named('plugin-acme-secrets:remote')).toEqual({
      name: 'plugin-acme-secrets:remote',
      config: remote,
      source: 'plugin',
      origin: 'acme-secrets',
      mutable: false,
      plugin: { id: 'acme-secrets', name: 'remote' },
    });
    expect(named('plugin-acme-secrets:local')).toMatchObject({
      config: { transport: 'stdio', command: 'acme-mcp', args: ['--serve'], env_keys: expect.arrayContaining(['ACME_TOKEN']) },
    });
    expect(JSON.stringify(servers)).not.toContain('sk-plugin');

    const locator = { source: 'plugin', plugin_id: 'acme-secrets', server_name: 'remote' };
    const inspected = await postJson<unknown>('/api/v1/mcp/servers:inspect', { targets: [locator] });
    expect(inspected.data).toEqual([{
      server_id: 'plugin:acme-secrets:remote',
      locator,
      runtime_name: 'plugin-acme-secrets:remote',
      canonical_url: 'https://plugin.example.test/mcp',
      origin: 'plugin',
      config: remote,
      enabled: true,
      editable: false,
      auth_status: 'not-applicable',
    }]);
  });

  it('names the broken user-level MCP file, the unknown server or the missing field instead of failing silently', async () => {
    const file = join(home, 'mcp.json');
    const kept = await readFile(file, 'utf8').catch(() => '{}');
    onTestFinished(() => writeFile(file, kept));
    const target = { scope: 'global' };
    const save = (into: object, entry: object) =>
      postJson<null>('/api/v1/mcp/entries:save', { target: into, mode: 'create', servers: [{ name: 'odd', entry }] });

    const message = 'MCP server "odd" with type "http" needs a "url"';
    expect(await save(target, { type: 'http' })).toMatchObject({ code: 40001, msg: message, details: [{ path: 'odd.url', message }] });
    expect(await save({ scope: 'project', project_id: 'wd_gone_000000000000' }, { command: 'x' })).toMatchObject({
      code: 40410,
      msg: 'project wd_gone_000000000000 does not exist',
    });
    const unknown = { source: 'global', name: 'nobody' };
    const requests = (locator: object) => [
      postJson<null>('/api/v1/mcp/servers:inspect', { targets: [locator] }),
      postJson<null>('/api/v1/mcp/auth:begin', locator),
      postJson<null>('/api/v1/mcp/auth:reset', locator),
    ];
    for (const answer of await Promise.all(requests(unknown))) {
      expect(answer).toMatchObject({ code: 40408, msg: 'MCP server "nobody" was not found', data: null });
    }

    await writeFile(file, '{ broken');
    const broken = await Promise.all([
      getJson<null>('/api/v1/mcp/servers'),
      getJson<null>('/api/v1/mcp/auth-statuses'),
      ...requests(unknown),
    ]);
    for (const answer of broken) {
      expect(answer).toMatchObject({ code: 40001, msg: expect.stringContaining(`Invalid JSON in ${slashPathOf(file)}`), data: null });
    }
    expect(await readFile(file, 'utf8')).toBe('{ broken');
  });

  it('reports a broken project file when listing it without blocking global creates', async () => {
    const project = await makeProject();
    await writeProjectFile(project.root, '{ broken');

    const listed = await getJson<null>(`/api/v1/mcp/entries?project_id=${project.id}`);
    expect(listed.code).toBe(40001);
    expect(listed.msg).toContain('.mcp.json');

    const saved = await postJson<null>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'not-blocked-by-broken-project', entry: { command: 'x' } }],
    });
    expect(saved.code).toBe(0);
    await writeProjectFile(project.root, '{}');
  });

  it('parses pasted JSON into servers and coded errors', async () => {
    const parsed = await postJson<unknown>('/api/v1/mcp/entries:parse', {
      text: '{ "mcpServers": { "ok": { "command": "npx" }, "legacy": { "type": "sse", "url": "https://example.com/sse" } } }',
    });
    expect(parsed.code).toBe(0);
    expect(parseMcpEntriesResponseSchema.parse(parsed.data)).toEqual({
      servers: [{ name: 'ok', transport: 'stdio', entry: { command: 'npx' } }],
      errors: [expect.objectContaining({ server: 'legacy', code: 'unsupported-type', field: 'type' })],
    });
  });

  it('returns 40944 for a global name collision, replaces it with overwrite, and allows project name reuse', async () => {
    const project = await makeProject();
    await writeProjectFile(project.root, JSON.stringify({ mcpServers: { 'pg-conflict': { command: 'pg' } } }));

    const created = await postJson<unknown>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'pg-conflict', entry: { command: 'global-pg' } }],
    });
    expect(created.code).toBe(0);

    const conflict = await postJson<null>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'pg-conflict', entry: { command: 'pg2' } }],
    });
    expect(conflict.code).toBe(40944);
    expect(conflict.details).toEqual({
      conflicts: [expect.objectContaining({ name: 'pg-conflict', source: 'custom', scope: 'global' })],
    });

    const overwritten = await postJson<unknown>('/api/v1/mcp/entries:save', {
      target: { scope: 'global' },
      mode: 'create',
      servers: [{ name: 'pg-conflict', entry: { command: 'pg2' } }],
      overwrite: true,
    });
    expect(overwritten.code).toBe(0);
    expect(saveMcpEntriesResponseSchema.parse(overwritten.data).servers).toEqual([
      expect.objectContaining({ name: 'pg-conflict', source: 'custom', scope: 'global', summary: 'pg2' }),
    ]);
  });

  it('reads, updates and toggles a project entry in place', async () => {
    const project = await makeProject();
    const original = '{\n  "mcpServers": {\n    "pg": {\n      "type": "stdio",\n      "command": "pg"\n    }\n  }\n}\n';
    const path = await writeProjectFile(project.root, original);
    const target = { scope: 'project', project_id: project.id };

    const read = await postJson<unknown>('/api/v1/mcp/entries:read', { target, name: 'pg' });
    expect(readMcpEntryResponseSchema.parse(read.data)).toEqual({
      name: 'pg',
      scope: 'project',
      config_path: path.replaceAll('\\', '/'),
      entry: { type: 'stdio', command: 'pg' },
    });

    const updated = await postJson<unknown>('/api/v1/mcp/entries:save', {
      target,
      mode: 'update',
      servers: [{ name: 'pg', entry: { type: 'stdio', command: 'pg', args: ['--readonly'] } }],
    });
    expect(updated.code).toBe(0);
    expect(saveMcpEntriesResponseSchema.parse(updated.data).servers).toEqual([
      expect.objectContaining({ name: 'pg', source: 'custom', scope: 'project', summary: 'pg --readonly' }),
    ]);

    const disabled = await postJson<unknown>('/api/v1/mcp/entries:set-enabled', { target, name: 'pg', enabled: false });
    expect(mcpEntrySchema.parse(disabled.data).enabled).toBe(false);
    expect(await readFile(path, 'utf8')).toBe(
      '{\n  "mcpServers": {\n    "pg": {\n      "type": "stdio",\n      "command": "pg",\n      "args": [\n        "--readonly"\n      ],\n      "enabled": false\n    }\n  }\n}\n',
    );

    expect((await postJson<null>('/api/v1/mcp/entries:set-enabled', { target, name: 'missing', enabled: false })).code).toBe(40408);
  });

  it('refuses to edit an untrusted project', async () => {
    const project = await makeProject({ trusted: false });
    await writeProjectFile(project.root, JSON.stringify({ mcpServers: { pg: { command: 'pg' } } }));

    const result = await postJson<null>('/api/v1/mcp/entries:set-enabled', {
      target: { scope: 'project', project_id: project.id },
      name: 'pg',
      enabled: false,
    });
    expect(result.code).toBe(40946);
  });

  it('deletes global and project entries in place without disturbing sibling entries', async () => {
    const project = await makeProject();
    const original = '{\n  "mcpServers": {\n    "keep": { "command": "keep-cmd", "args": ["--one-line"] },\n    "drop": { "command": "drop-cmd" }\n  }\n}\n';
    const path = await writeProjectFile(project.root, original);
    const globalPath = join(home, 'mcp.json');
    await writeFile(globalPath, '{\n  "mcpServers": {\n    "global-drop": { "url": "https://example.com/mcp" }\n  }\n}\n');

    const deletedProject = await postJson<{ ok: true }>('/api/v1/mcp/entries:delete', {
      target: { scope: 'project', project_id: project.id },
      name: 'drop',
    });
    expect(deletedProject).toMatchObject({ code: 0, data: { ok: true } });
    expect(await readFile(path, 'utf8')).toBe('{\n  "mcpServers": {\n    "keep": { "command": "keep-cmd", "args": ["--one-line"] }\n  }\n}\n');

    const deletedGlobal = await postJson<{ ok: true }>('/api/v1/mcp/entries:delete', {
      target: { scope: 'global' },
      name: 'global-drop',
    });
    expect(deletedGlobal).toMatchObject({ code: 0, data: { ok: true } });
    expect(JSON.parse(await readFile(globalPath, 'utf8'))).toEqual({ mcpServers: {} });

    const missing = await postJson<null>('/api/v1/mcp/entries:delete', {
      target: { scope: 'project', project_id: project.id },
      name: 'drop',
    });
    expect(missing.code).toBe(40408);
  });

  it('reports a failing probe and stops a probe when the client disconnects', async () => {
    const failed = await postJson<unknown>('/api/v1/mcp/entries:test', {
      name: 'exits',
      entry: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
    });
    expect(failed.code).toBe(0);
    expect(testMcpEntryResponseSchema.parse(failed.data).status).toBe('failed');

    const marker = join(home, `probe-${Date.now()}.pid`);
    const controller = new AbortController();
    const pending = postJson<unknown>(
      '/api/v1/mcp/entries:test',
      {
        name: 'hanging',
        entry: {
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`],
          startupTimeoutMs: 600_000,
        },
      },
      controller.signal,
    ).catch((error: unknown) => error);
    const pid = await vi.waitFor(async () => {
      const parsed = Number.parseInt(await readFile(marker, 'utf8'), 10);
      expect(parsed).toBeGreaterThan(0);
      return parsed;
    }, { timeout: 10_000 });
    controller.abort();
    await pending;

    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
  }, 30_000);

  it('aborts an in-flight probe and returns an error envelope when the server closes', async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), 'kimi-server-v2-mcp-entries-shutdown-'));
    let isolatedServer: RunningServer | undefined;
    let pid: number | undefined;
    try {
      isolatedServer = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: isolatedHome,
        logLevel: 'silent',
      });
      const marker = join(isolatedHome, `probe-shutdown-${Date.now()}.pid`);
      const pending = fetch(`http://127.0.0.1:${isolatedServer.port}/api/v1/mcp/entries:test`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${isolatedServer.authTokenService.getToken()}`,
        },
        body: JSON.stringify({
          name: 'hanging-on-shutdown',
          entry: {
            command: process.execPath,
            args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`],
            startupTimeoutMs: 600_000,
          },
        }),
      });
      pid = await vi.waitFor(async () => {
        const parsed = Number.parseInt(await readFile(marker, 'utf8'), 10);
        expect(parsed).toBeGreaterThan(0);
        return parsed;
      }, { timeout: 10_000 });

      const closing = isolatedServer.close();
      const res = await pending;
      await closing;
      isolatedServer = undefined;

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        code: 50001,
        msg: 'Server is shutting down',
        data: null,
      });
      await vi.waitFor(() => expect(() => process.kill(pid!, 0)).toThrow(), { timeout: 10_000 });
    } finally {
      if (pid !== undefined) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
        }
      }
      if (isolatedServer !== undefined) {
        await isolatedServer.close();
      }
      await removeDirectory(isolatedHome);
    }
  }, 20_000);
});
