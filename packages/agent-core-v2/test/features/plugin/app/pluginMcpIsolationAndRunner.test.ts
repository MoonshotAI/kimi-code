import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import type { Scope, ScopeSeed } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import {
  ensureMainAgentHandle,
  extractText,
  IAgentMcpService,
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IAgentToolRegistryService,
  IBootstrapService,
  IMcpConfigEditor,
  IMcpRegistryService,
  IPluginMcpService,
  IPluginService,
  IPluginUiGovernanceService,
  ISessionContext,
  ISessionManager,
  parseManifest,
  PluginManager,
  runPluginMcpModuleServer,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubBootstrap, stubClientIdentity } from '../../../app/bootstrap/stubs';
import {
  appService,
  openTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function makeTempDir(prefix: string): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), prefix));
  return realpath(created);
}

async function writePluginPackage(
  parentDir: string,
  dirName: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  const pluginRoot = path.join(parentDir, dirName);
  await mkdir(pluginRoot, { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(pluginRoot, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, content, 'utf8');
  }
  await writeFile(
    path.join(pluginRoot, 'kimi.plugin.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  return realpath(pluginRoot);
}

async function bootRealEngineApp(homeDir: string): Promise<Scope> {
  await mkdir(homeDir, { recursive: true });
  await writeFile(
    path.join(homeDir, 'config.toml'),
    [
      'default_model = "stub"',
      '',
      '[experimental.cli]',
      'ui_plugins = true',
      '',
      '[experimental.desktop]',
      'ui_plugins = true',
      '',
      '[providers.stub]',
      'type = "openai"',
      'base_url = "https://api.example.com/v1"',
      'api_key = "stub"',
      '',
      '[models.stub]',
      'provider = "stub"',
      'model = "stub"',
      'max_context_size = 10000',
      '',
    ].join('\n'),
    'utf8',
  );
  const seeds: ScopeSeed = [
    ...logSeed({
      level: 'off',
      globalLogPath: path.join(homeDir, 'logs', 'kimi-code.log'),
      globalMaxBytes: 1024 * 1024,
      globalFiles: 1,
      sessionMaxBytes: 1024 * 1024,
      sessionFiles: 1,
    }),
  ];
  return bootstrap(
    {
      homeDir,
      clientIdentity: stubClientIdentity,
      env: { [UI_PLUGINS_FLAG_ENV]: '1' },
    },
    seeds,
  ).app;
}

async function disposeRealEngineApp(app: Scope | undefined): Promise<void> {
  if (app === undefined) return;
  app.dispose();
  await app.instantiation.disposeAsync();
  await drainAppendLogRetirements();
  await drainSessionIndexMirror();
  await drainQueryStoreDisposals();
  await drainSessionMetadataWrites();
  await drainLogCloses();
}

describe('plugin MCP manifest isolation (exposeToAgent) and managed JS module runner', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await makeTempDir('kimi-plugin-mcp-arch-');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('parses mcpServers.<name>.module and exposeToAgent while rejecting path traversal, symlinks outside root, and conflicting fields', async () => {
    const outsideDir = await makeTempDir('kimi-plugin-outside-');
    try {
      await writeFile(path.join(outsideDir, 'escaped.mjs'), 'export default { tools: {} };\n', 'utf8');

      const pluginRoot = await writePluginPackage(
        tempDir,
        'sample-notes',
        {
          id: 'sample-notes',
          name: 'Sample Notes',
          version: '1.0.0',
          mcpServers: {
            privateMod: {
              module: './server.mjs',
              exposeToAgent: false,
            },
            sharedMod: {
              module: './sub/shared.mjs',
            },
            barePath: {
              module: 'server.mjs',
            },
            dotDotInside: {
              module: './sub/../server.mjs',
            },
            dotDotOutside: {
              module: './../escaped.mjs',
            },
            symlinkEscape: {
              module: './linked.mjs',
            },
            missingFile: {
              module: './does-not-exist.mjs',
            },
            directoryTarget: {
              module: './sub',
            },
            ambiguousCommand: {
              module: './server.mjs',
              command: 'node',
            },
          },
        },
        {
          'server.mjs': 'export default { tools: {} };\n',
          'sub/shared.mjs': 'export default { tools: {} };\n',
        },
      );
      await symlink(path.join(outsideDir, 'escaped.mjs'), path.join(pluginRoot, 'linked.mjs'));

      const parsed = await parseManifest(pluginRoot);
      expect(parsed.manifest?.trustLevel).toBe('local-process');
      expect(Object.keys(parsed.manifest?.mcpServers ?? {}).toSorted()).toEqual([
        'privateMod',
        'sharedMod',
      ]);
      expect(parsed.manifest?.mcpServers?.['privateMod']).toMatchObject({
        transport: 'stdio',
        module: path.join(pluginRoot, 'server.mjs'),
        exposeToAgent: false,
      });
      expect(parsed.manifest?.mcpServers?.['sharedMod']).toMatchObject({
        transport: 'stdio',
        module: path.join(pluginRoot, 'sub', 'shared.mjs'),
      });
      expect(parsed.manifest?.mcpServers?.['sharedMod']?.exposeToAgent).toBeUndefined();

      const messages = parsed.diagnostics.map((d) => d.message);
      expect(messages).toContain(
        '"mcpServers.barePath.module" path must start with "./" (got "server.mjs")',
      );
      expect(messages).toContain(
        '"mcpServers.dotDotInside.module" path resolves outside the plugin (./sub/../server.mjs)',
      );
      expect(messages).toContain(
        '"mcpServers.dotDotOutside.module" path resolves outside the plugin (./../escaped.mjs)',
      );
      expect(messages).toContain(
        '"mcpServers.symlinkEscape.module" path resolves outside the plugin (./linked.mjs)',
      );
      expect(messages).toContain(
        '"mcpServers.missingFile.module" file does not exist (./does-not-exist.mjs)',
      );
      expect(messages).toContain(
        '"mcpServers.directoryTarget.module" is not a file (./sub)',
      );
      expect(
        messages.some((m) => m.startsWith('Invalid MCP server "ambiguousCommand":')),
      ).toBe(true);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('omits exposeToAgent: false servers from enabledMcpServers and enabledManagedMcpServers while retaining mcpServerEntries for UI callers', async () => {
    const homeDir = path.join(tempDir, 'home');
    const managedRoot = await writePluginPackage(
      tempDir,
      'managed-diagram-preview',
      {
        id: 'diagram-preview',
        name: 'Diagram Preview',
        version: '1.0.0',
        mcpServers: {
          uiOnly: { module: './ui.mjs', exposeToAgent: false },
          agentVisible: { module: './agent.mjs', exposeToAgent: true },
        },
      },
      {
        'ui.mjs': 'export default { tools: {} };\n',
        'agent.mjs': 'export default { tools: {} };\n',
      },
    );

    const userSource = await writePluginPackage(
      tempDir,
      'sample-notes-src',
      {
        id: 'sample-notes',
        name: 'Sample Notes',
        version: '1.0.0',
        mcpServers: {
          privateStore: { module: './private.mjs', exposeToAgent: false },
          publicSearch: { module: './public.mjs' },
        },
      },
      {
        'private.mjs': 'export default { tools: {} };\n',
        'public.mjs': 'export default { tools: {} };\n',
      },
    );

    const manager = new PluginManager({
      kimiHomeDir: homeDir,
      managedPlugins: () => [
        {
          id: 'diagram-preview',
          root: managedRoot,
          manifestPath: path.join(managedRoot, 'kimi.plugin.json'),
        },
      ],
    });
    await manager.load();
    await manager.install(userSource);

    expect(Object.keys(manager.enabledMcpServers())).toEqual(['plugin-sample-notes:publicSearch']);
    expect(Object.keys(manager.enabledManagedMcpServers())).toEqual([
      'plugin-diagram-preview:agentVisible',
    ]);

    const entries = manager.mcpServerEntries();
    expect(entries.map((entry) => [entry.name, entry.exposeToAgent])).toEqual(
      expect.arrayContaining([
        ['plugin-sample-notes:privateStore', false],
        ['plugin-sample-notes:publicSearch', undefined],
        ['plugin-diagram-preview:uiOnly', false],
        ['plugin-diagram-preview:agentVisible', true],
      ]),
    );
  });

  it('decodes split multi-byte UTF-8 chunks and preserves U+2028 and U+2029 without readline line-splitting', async () => {
    const modPath = path.join(tempDir, 'framing-module.mjs');
    await writeFile(
      modPath,
      [
        'export default {',
        '  name: "framing-test",',
        '  version: "1.0.0",',
        '  tools: {',
        '    echo_payload: {',
        '      description: "Echo payload and context",',
        '      inputSchema: { type: "object", properties: { text: { type: "string" }, mode: { type: "string" } } },',
        '      async handler(args, ctx) {',
        '        if (args.mode === "raw") {',
        '          return { content: [{ type: "text", text: String(args.text) }], isError: false };',
        '        }',
        '        if (args.mode === "string") {',
        '          return String(args.text);',
        '        }',
        '        return { echoed: args.text, length: String(args.text).length, ctx };',
        '      }',
        '    }',
        '  }',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );

    const stdinStream = new PassThrough();
    const stdoutStream = new PassThrough();
    const outputChunks: Buffer[] = [];
    stdoutStream.on('data', (chunk: Buffer | string) => {
      outputChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });

    const serverPromise = runPluginMcpModuleServer(modPath, {
      stdin: stdinStream,
      stdout: stdoutStream,
    });

    const trickyBlock = `alpha\u2028beta\u2029gamma\r\ndelta-笔记-🚀-${'x'.repeat(4096)}`;
    const largePayload = Array.from({ length: 64 }, (_, idx) => `[${idx}]${trickyBlock}`).join('|');

    const frames = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'echo_payload',
          arguments: { text: largePayload, mode: 'object' },
          _meta: {
            progressToken: 'p-1',
            kimi: { caller: 'ui', pluginId: 'sample-notes', sessionId: 'sess-1', cwd: '/workspace/app' },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'echo_payload',
          arguments: { text: largePayload, mode: 'raw' },
        },
      }),
    ];

    const wireBytes = Buffer.from(`${frames.join('\r\n')}\r\n`, 'utf8');
    for (let offset = 0; offset < wireBytes.length; offset += 137) {
      stdinStream.write(wireBytes.subarray(offset, Math.min(offset + 137, wireBytes.length)));
    }
    stdinStream.end();
    await serverPromise;

    const rawOut = Buffer.concat(outputChunks).toString('utf8');
    const lines = rawOut.split('\n').filter((line) => line.length > 0);
    expect(lines).toHaveLength(3);

    const initReply = JSON.parse(lines[0]!) as { id: number; result: { serverInfo: { name: string } } };
    expect(initReply.id).toBe(1);
    expect(initReply.result.serverInfo.name).toBe('framing-test');

    const callObjectReply = JSON.parse(lines[1]!) as {
      id: number;
      result: { content: Array<{ type: string; text: string }> };
    };
    expect(callObjectReply.id).toBe(2);
    const parsedInner = JSON.parse(callObjectReply.result.content[0]!.text) as {
      echoed: string;
      length: number;
      ctx: Record<string, unknown>;
    };
    expect(parsedInner.echoed).toBe(largePayload);
    expect(parsedInner.length).toBe(largePayload.length);
    expect(parsedInner.ctx).toEqual({
      caller: 'ui',
      pluginId: 'sample-notes',
      sessionId: 'sess-1',
      cwd: '/workspace/app',
    });

    const callRawReply = JSON.parse(lines[2]!) as {
      id: number;
      result: { content: Array<{ type: string; text: string }>; isError: boolean };
    };
    expect(callRawReply.id).toBe(3);
    expect(callRawReply.result.isError).toBe(false);
    expect(callRawReply.result.content[0]!.text).toBe(largePayload);
  });

  it('keeps exposeToAgent: false out of Agent tool pools while allowing UI callTool, and reuses 1 single child process with distinct _meta.kimi for exposeToAgent: true', async () => {
    vi.stubEnv('KIMI_CODE_WATCH', 'false');
    vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
    const homeDir = path.join(tempDir, 'home');
    const workDir = path.join(tempDir, 'workspace');
    const spawnLogPath = path.join(tempDir, 'shared-spawns.log');
    const privateSpawnLogPath = path.join(tempDir, 'private-spawns.log');
    await mkdir(workDir, { recursive: true });

    const pluginDir = await writePluginPackage(
      tempDir,
      'sample-notes',
      {
        id: 'sample-notes',
        name: 'Sample Notes',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'notes', title: 'Notes' }],
        mcpServers: {
          privateBackend: {
            module: './private-backend.mjs',
            exposeToAgent: false,
          },
          sharedBackend: {
            module: './shared-backend.mjs',
            deferred: false,
          },
        },
      },
      {
        'dist/index.js': 'export async function activate() {}\n',
        'private-backend.mjs': [
          'import { appendFileSync } from "node:fs";',
          `appendFileSync(${JSON.stringify(privateSpawnLogPath)}, String(process.pid) + "\\n");`,
          'export default {',
          '  tools: {',
          '    private_echo: {',
          '      description: "Private UI-only echo with U+2028 and U+2029",',
          '      inputSchema: { type: "object", properties: { payload: { type: "string" } } },',
          '      async handler(args, ctx) {',
          '        return { pid: process.pid, payload: args.payload, ctx };',
          '      }',
          '    }',
          '  }',
          '};',
          '',
        ].join('\n'),
        'shared-backend.mjs': [
          'import { appendFileSync } from "node:fs";',
          `appendFileSync(${JSON.stringify(spawnLogPath)}, String(process.pid) + "\\n");`,
          'let callCount = 0;',
          'export default {',
          '  tools: {',
          '    inspect_runtime: {',
          '      description: "Inspect shared PID and trusted _meta.kimi context",',
          '      inputSchema: { type: "object", properties: { tag: { type: "string" } } },',
          '      async handler(args, ctx, extra) {',
          '        callCount += 1;',
          '        return {',
          '          pid: process.pid,',
          '          callCount,',
          '          tag: args.tag ?? null,',
          '          ctx,',
          '          progressToken: extra?._meta?.progressToken ?? null',
          '        };',
          '      }',
          '    }',
          '  }',
          '};',
          '',
        ].join('\n'),
      },
    );

    const app = await bootRealEngineApp(homeDir);
    try {
      const plugins = app.accessor.get(IPluginService);
      const pluginMcp = app.accessor.get(IPluginMcpService);
      const governance = app.accessor.get(IPluginUiGovernanceService);
      const registry = app.accessor.get(IMcpRegistryService);
      const configEditor = app.accessor.get(IMcpConfigEditor);
      const sessions = app.accessor.get(ISessionManager);

      await plugins.installPlugin({
        source: pluginDir,
        grantPermissions: true,
        trustLocalProcess: false,
      });

      await expect(
        pluginMcp.callTool({
          pluginId: 'sample-notes',
          serverName: 'privateBackend',
          toolName: 'private_echo',
          args: { payload: 'blocked' },
        }),
      ).rejects.toThrow(/disabled/i);

      const info = await plugins.getPluginInfo({ id: 'sample-notes' });
      await governance.updateGovernance(
        'sample-notes',
        info.manifest?.ui,
        { localProcessTrusted: true },
        info.trustLevel,
      );
      await plugins.reloadPlugins();

      const session = await sessions.create({ workDir, sessionId: 'session-shared-mcp' });
      const mainAgent = (await ensureMainAgentHandle(session))!;
      const sessionCtx = session.accessor.get(ISessionContext);
      const agentMcp = mainAgent.accessor.get(IAgentMcpService);
      const toolRegistry = mainAgent.accessor.get(IAgentToolRegistryService);

      await agentMcp.waitForInitialLoad();

      const allRegisteredToolNames = toolRegistry.list().map((t) => t.name);
      expect(allRegisteredToolNames.some((name) => name.includes('privateBackend'))).toBe(false);
      expect(allRegisteredToolNames).toContain(
        'mcp__plugin-sample-notes_sharedBackend__inspect_runtime',
      );

      const registryNames = (await registry.list()).map((entry) => entry.name);
      expect(registryNames).toContain('plugin-sample-notes:sharedBackend');
      expect(registryNames).not.toContain('plugin-sample-notes:privateBackend');

      const editorNames = (await configEditor.list()).map((entry) => entry.name);
      expect(editorNames).toContain('plugin-sample-notes:sharedBackend');
      expect(editorNames).not.toContain('plugin-sample-notes:privateBackend');

      const unicodeLarge = `lineA\u2028lineB\u2029lineC-${'数据'.repeat(60_000)}`;
      const privateRes = await pluginMcp.callTool({
        pluginId: 'sample-notes',
        serverName: 'privateBackend',
        toolName: 'private_echo',
        args: { payload: unicodeLarge },
        sessionId: sessionCtx.sessionId,
      });
      expect(privateRes.isError).toBe(false);
      const privateParsed = JSON.parse(privateRes.content[0]?.text ?? '{}') as {
        pid: number;
        payload: string;
        ctx: Record<string, unknown>;
      };
      expect(privateParsed.payload).toBe(unicodeLarge);
      expect(privateParsed.ctx).toEqual({
        caller: 'ui',
        pluginId: 'sample-notes',
        sessionId: sessionCtx.sessionId,
        cwd: workDir,
        workspaceRoot: workDir,
      });

      const uiFirst = await pluginMcp.callTool({
        pluginId: 'sample-notes',
        serverName: 'sharedBackend',
        toolName: 'inspect_runtime',
        args: { tag: 'from-ui-with-session' },
        sessionId: sessionCtx.sessionId,
        meta: { progressToken: 'ui-prog-9' },
      });
      const uiFirstParsed = JSON.parse(uiFirst.content[0]?.text ?? '{}') as {
        pid: number;
        callCount: number;
        tag: string;
        ctx: Record<string, unknown>;
        progressToken: string | null;
      };
      expect(uiFirstParsed.tag).toBe('from-ui-with-session');
      expect(uiFirstParsed.progressToken).toBe('ui-prog-9');
      expect(uiFirstParsed.ctx).toEqual({
        caller: 'ui',
        pluginId: 'sample-notes',
        sessionId: sessionCtx.sessionId,
        cwd: workDir,
        workspaceRoot: workDir,
      });

      const agentTool = toolRegistry.resolve(
        'mcp__plugin-sample-notes_sharedBackend__inspect_runtime',
      )!;
      expect(agentTool.execute).toBeTypeOf('function');
      const agentOut = await agentTool.execute!(
        {
          args: { tag: 'from-agent' },
          signal: new AbortController().signal,
          toolCallId: 'call-agent-mcp-1',
          write: () => {},
          set: () => {},
        } as unknown as Parameters<NonNullable<typeof agentTool.execute>>[0],
      );
      const agentRawText = extractText(agentOut);
      const agentParsed = JSON.parse(agentRawText) as {
        pid: number;
        callCount: number;
        tag: string;
        ctx: Record<string, unknown>;
      };
      expect(agentParsed.pid).toBe(uiFirstParsed.pid);
      expect(agentParsed.callCount).toBe(uiFirstParsed.callCount + 1);
      expect(agentParsed.ctx).toEqual({
        caller: 'agent',
        pluginId: 'sample-notes',
        sessionId: sessionCtx.sessionId,
        agentId: 'main',
        cwd: workDir,
        workspaceRoot: workDir,
      });

      const uiNoSession = await pluginMcp.callTool({
        pluginId: 'sample-notes',
        serverName: 'sharedBackend',
        toolName: 'inspect_runtime',
        args: { tag: 'from-ui-no-session' },
      });
      const uiNoSessionParsed = JSON.parse(uiNoSession.content[0]?.text ?? '{}') as {
        pid: number;
        callCount: number;
        ctx: Record<string, unknown>;
      };
      expect(uiNoSessionParsed.pid).toBe(uiFirstParsed.pid);
      expect(uiNoSessionParsed.callCount).toBe(uiFirstParsed.callCount + 2);
      expect(uiNoSessionParsed.ctx).toEqual({
        caller: 'ui',
        pluginId: 'sample-notes',
      });

      const sharedSpawns = (await readFile(spawnLogPath, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(sharedSpawns).toEqual([String(uiFirstParsed.pid)]);

      await plugins.reloadPlugin?.({
        id: 'sample-notes',
        grantPermissions: true,
        trustLocalProcess: true,
      });
      const afterReload = await pluginMcp.callTool({
        pluginId: 'sample-notes',
        serverName: 'sharedBackend',
        toolName: 'inspect_runtime',
        args: { tag: 'after-reload' },
      });
      const afterReloadParsed = JSON.parse(afterReload.content[0]?.text ?? '{}') as {
        pid: number;
        callCount: number;
      };
      expect(afterReloadParsed.pid).not.toBe(uiFirstParsed.pid);
      expect(afterReloadParsed.callCount).toBe(1);
    } finally {
      await app.accessor.get(IPluginUiGovernanceService).flush();
      await disposeRealEngineApp(app);
    }
  });

  engineTest(
    'scaffolds zero-comment module backend with includeBackend: true and passes plugin_validate and live execution',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const homeDir = path.join(tempDir, 'home-scaffold');
      const workDir = path.join(tempDir, 'work-scaffold');
      const scaffoldTarget = path.join(workDir, 'diagram-preview');
      await mkdir(homeDir, { recursive: true });
      await mkdir(workDir, { recursive: true });

      const agent = await openTestAgent(
        { model, workDir },
        [
          appService(
            IBootstrapService,
            stubBootstrap(homeDir, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        agent.get(IAgentPermissionModeService).setMode('auto');
        const pluginDev = agent.get(IAgentPluginDevService);
        await pluginDev.setActive(true);
        expect(pluginDev.isActive).toBe(true);

        let validateOutput = '';
        model.script(
          reply(
            call(
              'plugin_scaffold',
              {
                pluginDir: scaffoldTarget,
                id: 'kimi-code-diagram-preview',
                name: 'Diagram Preview',
                includeBackend: true,
              },
              { invalid: true },
            ),
          ),
          reply(
            call(
              'plugin_validate',
              { pluginDir: scaffoldTarget },
              { invalid: true },
            ),
          ),
          (req) => {
            const toolMsgs = req.view.messages.filter((m) => m.role === 'tool');
            validateOutput = toolMsgs.at(-1)?.text ?? '';
            return say('scaffold validated');
          },
        );

        await agent.rpc.prompt({ input: [{ type: 'text', text: 'scaffold diagram preview' }] });
        await agent.untilTurnEnd();

        const validateRes = JSON.parse(validateOutput) as Record<string, unknown>;
        expect(validateRes).toMatchObject({
          valid: true,
          pluginId: 'kimi-code-diagram-preview',
          trustLevel: 'local-process',
          errors: [],
        });

        const plugins = agent.get(IPluginService);
        const pluginMcp = agent.get(IPluginMcpService);
        await plugins.installPlugin({
          source: scaffoldTarget,
          grantPermissions: true,
          trustLocalProcess: true,
        });

        const callRes = await pluginMcp.callTool({
          pluginId: 'kimi-code-diagram-preview',
          serverName: 'backend',
          toolName: 'read_state',
          args: { limit: 5 },
        });
        expect(callRes.isError).toBe(false);
        expect(JSON.parse(callRes.content[0]?.text ?? '{}')).toEqual({
          caller: 'ui',
          sessionId: null,
          cwd: null,
          workspaceRoot: null,
          limit: 5,
          items: [],
        });
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );
});
