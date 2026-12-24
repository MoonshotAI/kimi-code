import { stubManagedPolicyService } from '../../../../app/managedPolicy/stubs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IManagedPolicyService, type ManagedMcpPolicy } from '#/app/managedPolicy/managedPolicy';
import { IMcpConfigEditor, McpConfigEditor, type McpConfigProject } from '#/features/mcp/app/mcpConfig/configEditor';
import { IMcpConfigStore, McpConfigStore } from '#/features/mcp/app/mcpConfig/configStore';
import { IMcpManagementService, type McpServerProbeResult } from '#/features/mcp/app/mcpManagement/mcpManagement';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ErrorCodes } from '#/errors';
import type { McpServerConfigEntry } from '#/mcpCore/config-override';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let root: string;
let disposables: DisposableStore;
let storage: InMemoryStorageService;
let trusted: Set<string>;
let registered: McpConfigProject[];
let probe: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<McpServerProbeResult>>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kimi-mcp-editor-'));
  disposables = new DisposableStore();
  storage = new InMemoryStorageService();
  trusted = new Set();
  registered = [];
  probe = vi.fn(async () => ({ status: 'connected', toolCount: 2 }) as McpServerProbeResult);
});

afterEach(async () => {
  disposables.dispose();
  await rm(root, { recursive: true, force: true });
});

function createEditor(
  options: {
    mcpPolicy?: ManagedMcpPolicy;
    managedServers?: Record<string, McpServerConfigEntry>;
    fs?: IHostFileSystem;
  } = {},
): IMcpConfigEditor {
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      reg.defineInstance(IFileSystemStorageService, storage);
      reg.definePartialInstance(IBootstrapService, { homeDir: join(root, 'home') });
      reg.define(IMcpConfigStore, McpConfigStore);
      reg.defineInstance(IHostFileSystem, options.fs ?? new HostFileSystem());
      reg.definePartialInstance(IMcpManagementService, { probeServer: probe as never });
      reg.definePartialInstance(IPluginService, {
        listPlugins: async () => [{ id: 'acme', displayName: 'Acme Tools' }] as never,
        mcpServerEntries: async () => [
          {
            name: 'acme-db',
            serverName: 'db',
            pluginId: 'acme',
            config: { transport: 'stdio', command: 'acme-db' },
          },
        ],
      });
      reg.definePartialInstance(IProjectService, {
        list: async () => registered as never,
        get: async (id: string) => registered.find((project) => project.id === id) as never,
      });
      reg.definePartialInstance(IProjectTrustStore, {
        forProject: (project) => ({ get: async () => trusted.has(project.root) }) as never,
      });
      if (options.mcpPolicy === undefined && options.managedServers === undefined) {
        reg.defineInstance(IManagedPolicyService, stubManagedPolicyService());
      } else {
        reg.definePartialInstance(IManagedPolicyService, {
          policy: { mcp: options.mcpPolicy } as never,
          mcpServers: options.managedServers ?? {},
        });
      }
      reg.define(IMcpConfigEditor, McpConfigEditor);
    },
  });
  return ix.get(IMcpConfigEditor);
}

async function seedGlobal(text: string): Promise<void> {
  await storage.write('', 'mcp.json', textEncoder.encode(text));
}

async function readGlobal(): Promise<string> {
  return textDecoder.decode((await storage.read('', 'mcp.json')) ?? new Uint8Array());
}

async function makeProject(id: string, options: { trusted?: boolean } = {}): Promise<McpConfigProject> {
  const projectRoot = join(root, id);
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  const project = { id, root: projectRoot, additionalDirs: [] };
  if (options.trusted !== false) trusted.add(projectRoot);
  registered.push(project);
  return project;
}

async function writeText(path: string, text: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
}

function failWritesContaining(fragment: string): IHostFileSystem {
  return new (class extends HostFileSystem {
    override async writeBytes(path: string, data: Uint8Array | AsyncIterable<Uint8Array>): Promise<void> {
      if (path.includes(fragment)) throw new Error(`EACCES: permission denied, open '${path}'`);
      return super.writeBytes(path, data);
    }
  })();
}

describe('McpConfigEditor.parse', () => {
  it.each([
    ['an mcpServers object', '{ "mcpServers": { "linear": { "type": "http", "url": "https://example.com/mcp" } } }'],
    ['a map of servers', '{ "linear": { "type": "http", "url": "https://example.com/mcp" } }'],
    ['a single named fragment', '"linear": { "type": "http", "url": "https://example.com/mcp" },'],
  ])('accepts %s', (_label, text) => {
    expect(createEditor().parse(text)).toEqual({
      servers: [
        { name: 'linear', transport: 'http', entry: { type: 'http', url: 'https://example.com/mcp' } },
      ],
      errors: [],
    });
  });

  it.each([
    [{ type: 'streamable-http', url: 'https://example.com/mcp' }, 'http'],
    [{ type: 'stdio', command: 'npx' }, 'stdio'],
    [{ transport: 'sse', url: 'https://example.com/sse' }, 'sse'],
    [{ url: 'https://example.com/mcp' }, 'http'],
  ])('reads %j as %s, the transport the runtime infers', (entry, transport) => {
    expect(createEditor().parse(JSON.stringify({ x: entry })).servers).toEqual([{ name: 'x', transport, entry }]);
  });

  it.each([
    ['   ', { code: 'empty' }],
    ['{ "linear": ', { code: 'invalid-json' }],
    ['{ "command": "npx" }', { code: 'missing-name' }],
    ['{ "linear": { "type": "websocket", "url": "https://example.com" } }', { code: 'unknown-type', field: 'type', server: 'linear' }],
    ['{ "linear": { "type": "sse", "url": "https://example.com/sse" } }', { code: 'unsupported-type', field: 'type', server: 'linear' }],
    ['{ "linear": { "type": "http" } }', { code: 'missing-field', field: 'url', server: 'linear' }],
    ['{ "linear": { "type": "http", "command": "npx" } }', { code: 'invalid-value', field: 'type', server: 'linear' }],
    ['{ "linear": { "args": ["-y"] } }', { code: 'missing-field', field: 'command', server: 'linear' }],
    ['{ "linear": { "url": "not a url" } }', { code: 'invalid-value', field: 'url', server: 'linear' }],
    ['["linear"]', { code: 'invalid-json', message: 'Expected a JSON object of MCP servers' }],
    ['{ "mcpServers": {} }', { code: 'empty', message: 'No MCP servers were found' }],
    ['"linear": { "command": ', { code: 'invalid-json' }],
    ['{ " ": { "command": "npx" } }', { code: 'missing-name', message: 'An MCP server has an empty name' }],
    ['{ "linear": "npx linear" }', { code: 'invalid-value', server: 'linear', message: 'MCP server "linear" must be a JSON object' }],
    ['{ "linear": { "transport": "websocket", "url": "https://example.com" } }', { code: 'unknown-type', field: 'transport', server: 'linear' }],
  ])('reports %j as %j', (text, expected) => {
    const result = createEditor().parse(text);
    expect(result.servers).toEqual([]);
    expect(result.errors).toEqual([expect.objectContaining(expected)]);
  });

  it('reports duplicate names while preserving the last JSON value', () => {
    const result = createEditor().parse(
      '{"mcpServers":{"docs":{"url":"https://first.example.com/mcp"},"docs":{"url":"https://last.example.com/mcp"}}}',
    );
    expect(result.duplicates).toEqual(['docs']);
    expect(result.servers).toEqual([
      { name: 'docs', transport: 'http', entry: { url: 'https://last.example.com/mcp' } },
    ]);
    expect(result.errors).toEqual([]);
  });

  it('keeps valid servers next to invalid ones', () => {
    const result = createEditor().parse(
      '{ "ok": { "command": "npx" }, "bad": { "type": "http" } }',
    );
    expect(result.servers.map((server) => server.name)).toEqual(['ok']);
    expect(result.errors).toEqual([expect.objectContaining({ server: 'bad', code: 'missing-field' })]);
  });
});

describe('McpConfigEditor.list', () => {
  it('lists global, project, and plugin servers with source and scope, without merging across scopes', async () => {
    await seedGlobal(JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
    const project = await makeProject('repo');
    await writeText(
      join(project.root, '.mcp.json'),
      JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', '@example/gh'] }, pg: { command: 'pg-mcp' } } }),
    );
    await writeText(
      join(project.root, '.kimi-code', 'mcp.json'),
      JSON.stringify({ mcpServers: { github: { url: 'https://example.com/mcp?token=abc123&team=core' }, pg: { enabled: false } } }),
    );

    const entries = await createEditor().list();

    expect(entries).toEqual([
      expect.objectContaining({ name: 'github', source: 'custom', scope: 'global', summary: 'gh-mcp', editable: true }),
      expect.objectContaining({
        name: 'github',
        source: 'custom',
        scope: 'project',
        projectId: 'repo',
        projectDir: project.root,
        configPath: join(project.root, '.kimi-code', 'mcp.json'),
        transport: 'http',
        summary: 'https://example.com/mcp?token=***&team=core',
      }),
      expect.objectContaining({
        name: 'pg',
        source: 'custom',
        scope: 'project',
        configPath: join(project.root, '.mcp.json'),
        enabled: false,
      }),
      expect.objectContaining({
        name: 'acme-db',
        source: 'plugin',
        scope: 'global',
        plugin: { id: 'acme', name: 'Acme Tools' },
        editable: false,
      }),
    ]);
  });

  it('filters by source and scope, and narrows project entries by project id', async () => {
    await seedGlobal(JSON.stringify({ mcpServers: { gh: { command: 'gh' } } }));
    const first = await makeProject('first');
    const second = await makeProject('second');
    await writeText(join(first.root, '.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } } }));
    await writeText(join(second.root, '.mcp.json'), JSON.stringify({ mcpServers: { b: { command: 'b' } } }));
    const editor = createEditor();
    const names = async (query: Parameters<IMcpConfigEditor['list']>[0]) =>
      (await editor.list(query)).map((entry) => entry.name);

    expect(await names({ sources: ['custom'], scopes: ['global'] })).toEqual(['gh']);
    expect(await names({ sources: ['custom'], scopes: ['project'], projectId: 'first' })).toEqual(['a']);
    expect(await names({ sources: ['custom'], scopes: ['project'] })).toEqual(['a', 'b']);
    expect(await names({ projectId: 'first' })).toEqual(['gh', 'a', 'acme-db']);
    expect(await names({ sources: ['plugin', 'managed'] })).toEqual(['acme-db']);
    await expect(editor.list({ projectId: 'missing' })).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_NOT_FOUND,
    });
  });

  it('skips untrusted projects and fails on an invalid project file', async () => {
    const untrusted = await makeProject('untrusted', { trusted: false });
    await writeText(join(untrusted.root, '.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } } }));
    const editor = createEditor();
    expect((await editor.list({ projectId: 'untrusted' })).some((entry) => entry.scope === 'project')).toBe(false);

    const broken = await makeProject('broken');
    await writeText(join(broken.root, '.mcp.json'), '{ not json');
    await expect(editor.list({ projectId: 'broken' })).rejects.toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
  });
});

describe('McpConfigEditor.list overrides', () => {
  it('marks custom servers shadowed by a same-named managed server even when managed entries are filtered out', async () => {
    await seedGlobal('{"mcpServers":{"pg":{"command":"global-pg"},"linear":{"url":"https://example.com/mcp"}}}');
    const project = await makeProject('repo');
    await writeText(
      join(project.root, '.mcp.json'),
      JSON.stringify({ mcpServers: { pg: { command: 'project-pg' }, 'proj-only': { command: 'proj' } } }),
    );
    const editor = createEditor({ managedServers: { pg: { transport: 'stdio', command: 'managed-pg' } } });

    const globalCustom = await editor.list({ sources: ['custom'], scopes: ['global'] });
    expect(globalCustom.map((entry) => [entry.name, entry.overriddenBy])).toEqual([
      ['pg', { source: 'managed' }],
      ['linear', undefined],
    ]);

    const projectCustom = await editor.list({ sources: ['custom'], scopes: ['project'], projectId: 'repo' });
    expect(projectCustom.map((entry) => [entry.name, entry.overriddenBy])).toEqual([
      ['pg', { source: 'managed' }],
      ['proj-only', undefined],
    ]);

    const all = await editor.list({ projectId: 'repo' });
    expect(all.find((entry) => entry.source === 'managed')?.overriddenBy).toBeUndefined();
    expect(all.find((entry) => entry.source === 'plugin')?.overriddenBy).toBeUndefined();
  });
});

describe('McpConfigEditor.save', () => {
  it('creates several global servers as written and keeps the file formatting', async () => {
    await seedGlobal('{\r\n    "theme": "dark",\r\n    "mcpServers": {\r\n        "old": {\r\n            "command": "old"\r\n        }\r\n    }\r\n}\r\n');

    const saved = await createEditor().save({ scope: 'global' }, 'create', [
      { name: 'linear', entry: { type: 'http', url: 'https://example.com/mcp' } },
      { name: 'local', entry: { command: 'npx', args: ['-y', 'local-mcp'] } },
    ]);

    expect(saved.map((entry) => [entry.name, entry.source, entry.scope, entry.transport])).toEqual([
      ['linear', 'custom', 'global', 'http'],
      ['local', 'custom', 'global', 'stdio'],
    ]);
    expect(await readGlobal()).toBe(
      '{\r\n    "theme": "dark",\r\n    "mcpServers": {\r\n        "old": {\r\n            "command": "old"\r\n        },\r\n' +
        '        "linear": {\r\n            "type": "http",\r\n            "url": "https://example.com/mcp"\r\n        },\r\n' +
        '        "local": {\r\n            "command": "npx",\r\n            "args": [\r\n                "-y",\r\n                "local-mcp"\r\n            ]\r\n        }\r\n    }\r\n}\r\n',
    );
  });

  it('rejects a create whose name already exists in the global file and writes nothing', async () => {
    await seedGlobal('{\n  "mcpServers": {\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n');

    const failure = createEditor().save({ scope: 'global' }, 'create', [
      { name: 'fresh', entry: { command: 'fresh' } },
      { name: 'pg', entry: { command: 'pg2' } },
    ]);

    await expect(failure).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_CONFLICT,
      details: {
        conflicts: [{ name: 'pg', source: 'custom', scope: 'global' }],
      },
    });
    expect(await readGlobal()).toBe('{\n  "mcpServers": {\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n');
  });

  it('allows a global create whose name matches a project or plugin server', async () => {
    await seedGlobal('{\n  "mcpServers": {}\n}\n');
    const project = await makeProject('repo');
    await writeText(join(project.root, '.mcp.json'), JSON.stringify({ mcpServers: { pg: { command: 'pg' } } }));

    const saved = await createEditor().save({ scope: 'global' }, 'create', [
      { name: 'pg', entry: { command: 'global-pg' } },
      { name: 'acme-db', entry: { command: 'global-acme-db' } },
      { name: 'db', entry: { command: 'global-db' } },
    ]);

    expect(saved.map((entry) => [entry.name, entry.source, entry.scope])).toEqual([
      ['pg', 'custom', 'global'],
      ['acme-db', 'custom', 'global'],
      ['db', 'custom', 'global'],
    ]);
    expect(await readFile(join(project.root, '.mcp.json'), 'utf8')).toBe(JSON.stringify({ mcpServers: { pg: { command: 'pg' } } }));
  });

  it('overwrites an existing global entry in place when overwrite is true and keeps siblings', async () => {
    await seedGlobal('{\n  "mcpServers": {\n    "old": {\n      "command": "old"\n    },\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n');

    const saved = await createEditor().save(
      { scope: 'global' },
      'create',
      [
        { name: 'pg', entry: { type: 'http', url: 'https://example.com/mcp' } },
        { name: 'fresh', entry: { command: 'fresh' } },
      ],
      { overwrite: true },
    );

    expect(saved.map((entry) => [entry.name, entry.transport])).toEqual([
      ['pg', 'http'],
      ['fresh', 'stdio'],
    ]);
    expect(await readGlobal()).toBe(
      '{\n  "mcpServers": {\n    "old": {\n      "command": "old"\n    },\n    "pg": {\n      "type": "http",\n      "url": "https://example.com/mcp"\n    },\n    "fresh": {\n      "command": "fresh"\n    }\n  }\n}\n',
    );
  });

  it('overwrites a project entry in the file that defines it when overwrite is true', async () => {
    const project = await makeProject('repo');
    const rootFile = join(project.root, '.mcp.json');
    await writeText(rootFile, JSON.stringify({ mcpServers: { pg: { command: 'pg' } } }));
    const editor = createEditor();

    await expect(
      editor.save({ scope: 'project', project }, 'create', [{ name: 'pg', entry: { command: 'pg2' } }]),
    ).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_CONFLICT,
      details: {
        conflicts: [{ name: 'pg', source: 'custom', scope: 'project', configPath: rootFile, projectId: 'repo' }],
      },
    });

    await editor.save({ scope: 'project', project }, 'create', [{ name: 'pg', entry: { command: 'pg2' } }], {
      overwrite: true,
    });
    expect(JSON.parse(await readFile(rootFile, 'utf8'))).toEqual({ mcpServers: { pg: { command: 'pg2' } } });
  });

  it('rolls back an overwritten .mcp.json entry when creating .kimi-code/mcp.json fails', async () => {
    const project = await makeProject('repo');
    const rootFile = join(project.root, '.mcp.json');
    const rootOriginal = '{\n  "mcpServers": {\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n';
    await writeText(rootFile, rootOriginal);

    await expect(
      createEditor({ fs: failWritesContaining('.kimi-code') }).save(
        { scope: 'project', project },
        'create',
        [
          { name: 'pg', entry: { command: 'pg2' } },
          { name: 'fresh', entry: { command: 'fresh' } },
        ],
        { overwrite: true },
      ),
    ).rejects.toThrow('EACCES');

    expect(await readFile(rootFile, 'utf8')).toBe(rootOriginal);
    await expect(readFile(join(project.root, '.kimi-code', 'mcp.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps an existing .kimi-code/mcp.json untouched and rolls back .mcp.json when writing to it fails', async () => {
    const project = await makeProject('repo');
    const rootFile = join(project.root, '.mcp.json');
    const localFile = join(project.root, '.kimi-code', 'mcp.json');
    const rootOriginal = '{\n  "mcpServers": {\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n';
    const localOriginal = '{\n  "mcpServers": {\n    "keep": {\n      "command": "keep"\n    }\n  }\n}\n';
    await writeText(rootFile, rootOriginal);
    await writeText(localFile, localOriginal);

    await expect(
      createEditor({ fs: failWritesContaining('.kimi-code') }).save(
        { scope: 'project', project },
        'create',
        [
          { name: 'pg', entry: { command: 'pg2' } },
          { name: 'fresh', entry: { command: 'fresh' } },
        ],
        { overwrite: true },
      ),
    ).rejects.toThrow('EACCES');

    expect(await readFile(rootFile, 'utf8')).toBe(rootOriginal);
    expect(await readFile(localFile, 'utf8')).toBe(localOriginal);
  });

  it('updates one project server in the file that defines it and leaves the rest of the file alone', async () => {
    const project = await makeProject('repo');
    const original = '{\n  "mcpServers": {\n    "pg": {\n      "type": "stdio",\n      "command": "pg"\n    },\n    "other": {\n      "command": "other"\n    }\n  },\n  "extra": true\n}\n';
    await writeText(join(project.root, '.mcp.json'), original);

    await createEditor().save({ scope: 'project', project }, 'update', [
      { name: 'pg', entry: { type: 'stdio', command: 'pg', args: ['--readonly'] } },
    ]);

    expect(await readFile(join(project.root, '.mcp.json'), 'utf8')).toBe(
      original.replace('"command": "pg"\n', '"command": "pg",\n      "args": [\n        "--readonly"\n      ]\n'),
    );
  });

  it('refuses untrusted projects and invalid target files without touching them', async () => {
    const untrusted = await makeProject('untrusted', { trusted: false });
    await writeText(join(untrusted.root, '.mcp.json'), '{"mcpServers":{"pg":{"command":"pg"}}}');
    const editor = createEditor();
    await expect(
      editor.save({ scope: 'project', project: untrusted }, 'update', [{ name: 'pg', entry: { command: 'x' } }]),
    ).rejects.toMatchObject({ code: ErrorCodes.MCP_PROJECT_UNTRUSTED });
    expect(await readFile(join(untrusted.root, '.mcp.json'), 'utf8')).toBe('{"mcpServers":{"pg":{"command":"pg"}}}');

    await seedGlobal('{ broken');
    await expect(
      editor.save({ scope: 'global' }, 'create', [{ name: 'x', entry: { command: 'x' } }]),
    ).rejects.toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
    expect(await readGlobal()).toBe('{ broken');
  });

  it('rejects invalid entries before writing', async () => {
    await expect(
      createEditor().save({ scope: 'global' }, 'create', [{ name: 'bad', entry: { type: 'http' } }]),
    ).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
    expect(await storage.read('', 'mcp.json')).toBeUndefined();
  });

  it('refuses to create, update or toggle servers the managed policy blocks and writes nothing', async () => {
    const original = '{\n  "mcpServers": {\n    "github": {\n      "command": "gh"\n    }\n  }\n}\n';
    await seedGlobal(original);
    const editor = createEditor({ mcpPolicy: { deniedServers: ['git*'] } });

    await expect(
      editor.save({ scope: 'global' }, 'create', [
        { name: 'linear', entry: { command: 'linear' } },
        { name: 'gitlab', entry: { command: 'gitlab' } },
        { name: 'gitea', entry: { command: 'gitea' } },
      ]),
    ).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
      message: 'Blocked by managed policy: MCP server "gitlab", "gitea" cannot be modified',
    });
    const blockedGithub = {
      code: ErrorCodes.REQUEST_INVALID,
      message: 'Blocked by managed policy: MCP server "github" cannot be modified',
    };
    await expect(
      editor.save({ scope: 'global' }, 'update', [{ name: 'github', entry: { command: 'gh2' } }]),
    ).rejects.toMatchObject(blockedGithub);
    await expect(editor.setEnabled({ scope: 'global' }, 'github', false)).rejects.toMatchObject(blockedGithub);
    expect(await readGlobal()).toBe(original);
  });
});

describe('McpConfigEditor.setEnabled', () => {
  it('only toggles the enabled key of a project server and clears a local disable on enable', async () => {
    const project = await makeProject('repo');
    const rootFile = join(project.root, '.mcp.json');
    const localFile = join(project.root, '.kimi-code', 'mcp.json');
    const original = '{\n  "mcpServers": {\n    "pg": {\n      "command": "pg"\n    }\n  }\n}\n';
    await writeText(rootFile, original);
    const editor = createEditor();

    const disabled = await editor.setEnabled({ scope: 'project', project }, 'pg', false);
    expect(disabled).toMatchObject({ name: 'pg', source: 'custom', scope: 'project', enabled: false });
    expect(await readFile(rootFile, 'utf8')).toBe(
      '{\n  "mcpServers": {\n    "pg": {\n      "command": "pg",\n      "enabled": false\n    }\n  }\n}\n',
    );

    await writeText(localFile, '{\n  "mcpServers": {\n    "pg": {\n      "enabled": false\n    }\n  }\n}\n');
    const enabled = await editor.setEnabled({ scope: 'project', project }, 'pg', true);
    expect(enabled.enabled).toBe(true);
    expect(await readFile(rootFile, 'utf8')).toBe(original);
    expect(await readFile(localFile, 'utf8')).toBe('{\n  "mcpServers": {}\n}\n');
  });

  it('toggles global servers and refuses plugin servers', async () => {
    await seedGlobal('{\n  "mcpServers": {\n    "gh": {\n      "command": "gh"\n    }\n  }\n}\n');
    const editor = createEditor();

    expect((await editor.setEnabled({ scope: 'global' }, 'gh', false)).enabled).toBe(false);
    expect(await readGlobal()).toContain('"enabled": false');
    await expect(editor.setEnabled({ scope: 'global' }, 'acme-db', false)).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_READ_ONLY,
    });
    await expect(editor.setEnabled({ scope: 'global' }, 'missing', false)).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_NOT_FOUND,
    });
  });
});

describe('McpConfigEditor.read and test', () => {
  it('reads the raw entry of the defining file', async () => {
    const project = await makeProject('repo');
    await writeText(
      join(project.root, '.mcp.json'),
      JSON.stringify({ mcpServers: { pg: { type: 'stdio', command: 'pg', env: { PGPASSWORD: 'example-secret' } } } }),
    );

    expect(await createEditor().read({ scope: 'project', project }, 'pg')).toEqual({
      name: 'pg',
      scope: 'project',
      configPath: join(project.root, '.mcp.json'),
      entry: { type: 'stdio', command: 'pg', env: { PGPASSWORD: 'example-secret' } },
    });
  });

  it('reports needs-auth, forwards the cancel signal, and redacts secrets from failures', async () => {
    const editor = createEditor();
    const controller = new AbortController();
    probe.mockResolvedValueOnce({ status: 'needs-auth' });

    expect(
      await editor.test(
        { name: 'linear', entry: { transport: 'sse', url: 'https://example.com/sse' }, cwd: root },
        { signal: controller.signal },
      ),
    ).toMatchObject({ status: 'needs-auth' });
    expect(probe).toHaveBeenLastCalledWith(
      { name: 'linear', transport: 'sse', url: 'https://example.com/sse' },
      { cwd: root, signal: controller.signal },
    );

    probe.mockResolvedValueOnce({
      status: 'failed',
      error: 'spawn failed with PGPASSWORD=example-secret and Authorization: Bearer abc.def',
    });
    const failed = await editor.test({
      name: 'pg',
      entry: { command: 'pg', env: { PGPASSWORD: 'example-secret' } },
    });
    expect(failed.status).toBe('failed');
    expect(failed.message).not.toContain('example-secret');
    expect(failed.message).not.toContain('abc.def');
  });

  it('reads a global server as written and tells a missing name from one a plugin provides', async () => {
    await seedGlobal(JSON.stringify({ mcpServers: { pg: { command: 'pg', custom: 'kept' } } }));
    const editor = createEditor();

    await expect(editor.read({ scope: 'global' }, 'pg')).resolves.toMatchObject({
      name: 'pg',
      scope: 'global',
      entry: { command: 'pg', custom: 'kept' },
    });
    await expect(editor.read({ scope: 'global' }, 'gone')).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_NOT_FOUND,
      message: 'MCP server "gone" was not found',
    });
    await expect(editor.read({ scope: 'global' }, 'acme-db')).rejects.toMatchObject({
      code: ErrorCodes.MCP_SERVER_READ_ONLY,
    });
  });

  it.each([
    [1, 'Connected to MCP server "linear" with 1 tool'],
    [2, 'Connected to MCP server "linear" with 2 tools'],
    [undefined, 'Connected to MCP server "linear" with 0 tools'],
  ])('says how many tools a working server offers when it reports %s', async (toolCount, message) => {
    probe.mockResolvedValueOnce({ status: 'connected', toolCount } as McpServerProbeResult);

    await expect(
      createEditor().test({ name: 'linear', entry: { url: 'https://example.com/mcp' } }),
    ).resolves.toEqual({ status: 'connected', message, toolCount: toolCount ?? 0 });
  });

  it('hides credentials written in the server address when the connection fails', async () => {
    probe.mockResolvedValueOnce({
      status: 'failed',
      error: 'GET https://user:example-pass@example.com/mcp?api_key=example-key&team=core refused',
    });

    await expect(
      createEditor().test({
        name: 'linear',
        entry: { url: 'https://user:example-pass@example.com/mcp?api_key=example-key&team=core' },
      }),
    ).resolves.toEqual({
      status: 'failed',
      message: 'GET https://user:***@example.com/mcp?api_key=***&team=core refused',
    });
  });
});

describe('McpConfigEditor refuses a save it cannot carry out', () => {
  it.each([
    { label: 'no servers', mode: 'create', names: [], message: 'At least one MCP server is required' },
    { label: 'two servers in one update', mode: 'update', names: ['pg', 'fresh'], message: 'Update one MCP server at a time' },
    { label: 'the same name twice', mode: 'create', names: ['fresh', ' fresh '], message: 'MCP server "fresh" is listed more than once' },
  ] as const)('writes nothing for $label', async ({ mode, names, message }) => {
    const original = '{"mcpServers":{"pg":{"command":"pg"}}}';
    await seedGlobal(original);

    await expect(
      createEditor().save({ scope: 'global' }, mode, names.map((name) => ({ name, entry: { command: 'other' } }))),
    ).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID, message });
    expect(await readGlobal()).toBe(original);
  });

  it('adds several servers to one project file in a single save', async () => {
    const project = await makeProject('repo');

    const saved = await createEditor().save({ scope: 'project', project }, 'create', [
      { name: 'one', entry: { command: 'one' } },
      { name: 'two', entry: { url: 'https://example.com/mcp' } },
    ]);

    expect(saved.map((entry) => [entry.name, entry.transport])).toEqual([['one', 'stdio'], ['two', 'http']]);
    expect(JSON.parse(await readFile(join(project.root, '.kimi-code', 'mcp.json'), 'utf8'))).toEqual({
      mcpServers: { one: { command: 'one' }, two: { url: 'https://example.com/mcp' } },
    });
  });

  it('keeps the previous project file and leaves no temporary file when replacing it fails', async () => {
    const project = await makeProject('repo');
    const localFile = join(project.root, '.kimi-code', 'mcp.json');
    const original = '{"mcpServers":{"pg":{"command":"pg"}}}';
    await writeText(localFile, original);
    const fs = new (class extends HostFileSystem {
      override async rename(): Promise<void> {
        throw new Error('EPERM: operation not permitted');
      }
    })();

    await expect(
      createEditor({ fs }).save({ scope: 'project', project }, 'update', [{ name: 'pg', entry: { command: 'pg2' } }]),
    ).rejects.toThrow('EPERM');

    expect(await readFile(localFile, 'utf8')).toBe(original);
    expect(await readdir(join(project.root, '.kimi-code'))).toEqual(['mcp.json']);
  });

  describe('when the second of two project files cannot be written', () => {
    const rootOriginal = '{"mcpServers":{"pg":{"command":"pg"}}}';
    const localOriginal = '{"mcpServers":{"keep":{"command":"keep"}}}';
    let project: McpConfigProject;
    let localFile: string;

    beforeEach(async () => {
      project = await makeProject('repo');
      localFile = join(project.root, '.kimi-code', 'mcp.json');
      await writeText(join(project.root, '.mcp.json'), rootOriginal);
    });

    const save = (localWritesAllowed: number) => {
      let localWrites = 0;
      const fs = new (class extends HostFileSystem {
        override async writeBytes(path: string, data: Uint8Array | AsyncIterable<Uint8Array>): Promise<void> {
          if (!path.includes('.kimi-code')) throw new Error('disk full');
          localWrites += 1;
          if (localWrites > localWritesAllowed) throw new Error('disk still full');
          return super.writeBytes(path, data);
        }
      })();
      return createEditor({ fs }).save(
        { scope: 'project', project },
        'create',
        [
          { name: 'pg', entry: { command: 'pg2' } },
          { name: 'fresh', entry: { command: 'fresh' } },
        ],
        { overwrite: true },
      );
    };

    it('removes the project file this save had just created', async () => {
      await expect(save(1)).rejects.toThrow(/^disk full$/);

      expect(await readdir(join(project.root, '.kimi-code'))).toEqual([]);
      expect(await readFile(join(project.root, '.mcp.json'), 'utf8')).toBe(rootOriginal);
    });

    it('puts back the project file this save had already changed', async () => {
      await writeText(localFile, localOriginal);

      await expect(save(2)).rejects.toThrow(/^disk full$/);

      expect(await readFile(localFile, 'utf8')).toBe(localOriginal);
      expect(await readFile(join(project.root, '.mcp.json'), 'utf8')).toBe(rootOriginal);
    });

    it('names the file it could not put back', async () => {
      await writeText(localFile, localOriginal);

      await expect(save(1)).rejects.toMatchObject({
        code: ErrorCodes.CONFIG_INVALID,
        message: `Failed to save MCP servers (disk full) and failed to roll back ${localFile}: disk still full`,
      });
    });
  });
});
