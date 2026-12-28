import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  fakeMcpServer,
  startFakeMcpHttpServer,
} from '@moonshot-ai/testkit/fixtures';
import { call, reply, say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import type { Scope, ScopeSeed } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import {
  ensureMainAgentHandle,
  IAgentMcpService,
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IAgentToolRegistryService,
  IBootstrapService,
  IMcpConfigEditor,
  IMcpRegistryService,
  IPluginBackendService,
  IPluginService,
  IPluginUiGovernanceService,
  ISessionContext,
  ISessionManager,
  parseManifest,
  runPluginBackendServer,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';
import { runStaticPluginValidation } from '#/features/plugin/agent/pluginDevMode';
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
const canCloseOwnStdout = process.platform !== 'win32';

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

async function bootRealEngineApp(
  homeDir: string,
  extraEnv: Record<string, string> = {},
): Promise<Scope> {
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
      env: { [UI_PLUGINS_FLAG_ENV]: '1', ...extraEnv },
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

describe('first-class plugin backend and pooled MCP runtime', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await makeTempDir('kimi-plugin-backend-arch-');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('parses string and object top-level backend fields with local-process trust while rejecting path traversal, symlinks outside root, missing files, non-JS extensions, and non-standard mcpServers fields', async () => {
    const outsideDir = await makeTempDir('kimi-plugin-outside-');
    try {
      await writeFile(path.join(outsideDir, 'escaped.mjs'), 'export default {};\n', 'utf8');

      const shorthandRoot = await writePluginPackage(
        tempDir,
        'latex-preview-shorthand',
        {
          id: 'latex-preview',
          name: 'LaTeX Preview',
          version: '1.0.0',
          backend: './backend/index.mjs',
        },
        {
          'backend/index.mjs': 'export default { async compilePdf() { return { pages: 1 }; } };\n',
        },
      );
      const shorthandParsed = await parseManifest(shorthandRoot);
      expect(shorthandParsed.diagnostics).toEqual([]);
      expect(shorthandParsed.manifest?.trustLevel).toBe('local-process');
      expect(shorthandParsed.manifest?.backend).toEqual({
        entry: './backend/index.mjs',
        resolvedEntry: path.join(shorthandRoot, 'backend', 'index.mjs'),
      });

      const objectRoot = await writePluginPackage(
        tempDir,
        'latex-preview-object',
        {
          id: 'latex-preview-obj',
          name: 'LaTeX Preview Object',
          version: '1.0.0',
          backend: {
            entry: 'backend/worker.cjs',
            env: { CUSTOM_FLAG: '1' },
          },
          mcpServers: {
            badExtra: {
              command: 'node',
              args: ['./backend/worker.cjs'],
              exposeToAgent: false,
            },
            badModule: {
              module: './backend/worker.cjs',
            },
          },
        },
        {
          'backend/worker.cjs': 'module.exports = { async ping() { return "ok"; } };\n',
        },
      );
      const objectParsed = await parseManifest(objectRoot);
      expect(objectParsed.manifest?.trustLevel).toBe('local-process');
      expect(objectParsed.manifest?.backend).toEqual({
        entry: './backend/worker.cjs',
        resolvedEntry: path.join(objectRoot, 'backend', 'worker.cjs'),
        env: { CUSTOM_FLAG: '1' },
      });
      expect(objectParsed.manifest?.mcpServers).toEqual({
        badExtra: {
          transport: 'stdio',
          command: 'node',
          args: ['./backend/worker.cjs'],
        },
      });
      expect(
        'exposeToAgent' in (objectParsed.manifest?.mcpServers?.['badExtra'] ?? {}),
      ).toBe(false);
      expect(
        objectParsed.diagnostics.some((d) => d.message.startsWith('Invalid MCP server "badModule":')),
      ).toBe(true);
      const staticReport = await runStaticPluginValidation(objectRoot);
      expect(
        staticReport.warnings.some((w) =>
          w.includes('Unknown manifest field "mcpServers.badExtra.exposeToAgent"'),
        ),
      ).toBe(true);

      const invalidCases: Array<{
        readonly name: string;
        readonly backend: unknown;
        readonly expectedPattern: RegExp;
        readonly setup?: (root: string) => Promise<void>;
      }> = [
        {
          name: 'dot-dot-inside',
          backend: './backend/../backend/index.mjs',
          expectedPattern: /resolves outside the plugin/,
        },
        {
          name: 'dot-dot-outside',
          backend: '../escaped.mjs',
          expectedPattern: /resolves outside the plugin/,
        },
        {
          name: 'missing-entry',
          backend: './backend/missing.mjs',
          expectedPattern: /file does not exist/,
        },
        {
          name: 'non-js-ext',
          backend: './backend/index.ts',
          expectedPattern: /must be a \.js, \.mjs, or \.cjs file/,
        },
        {
          name: 'symlink-escape',
          backend: './linked.mjs',
          expectedPattern: /resolves outside the plugin/,
          setup: async (root) => {
            await symlink(path.join(outsideDir, 'escaped.mjs'), path.join(root, 'linked.mjs'));
          },
        },
      ];

      for (const testCase of invalidCases) {
        const caseRoot = await writePluginPackage(
          tempDir,
          `invalid-${testCase.name}`,
          {
            id: `invalid-${testCase.name}`,
            name: testCase.name,
            version: '1.0.0',
            backend: testCase.backend,
          },
          {
            'backend/index.mjs': 'export default {};\n',
            'backend/index.ts': 'export default {};\n',
          },
        );
        await testCase.setup?.(caseRoot);
        const parsed = await parseManifest(caseRoot);
        expect(parsed.manifest?.backend).toBeUndefined();
        expect(parsed.manifest?.trustLevel).toBe('local-process');
        expect(
          parsed.diagnostics.some(
            (d) => d.severity === 'error' && testCase.expectedPattern.test(d.message),
          ),
        ).toBe(true);
      }
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('decodes split multi-byte UTF-8 chunks with U+2028/U+2029, supports default/methods/named exports while filtering then and _private, and propagates cancel frames', async () => {
    const modPath = path.join(tempDir, 'framing-backend.mjs');
    await writeFile(
      modPath,
      [
        'export async function namedEcho(args, ctx) {',
        '  return { via: "named", echoed: args.text, length: String(args.text).length, ctx };',
        '}',
        'export async function _hiddenNamed() { return "secret"; }',
        'export default {',
        '  then() { return "not-a-thenable-rpc"; },',
        '  _secretHelper() { return "hidden"; },',
        '  async compilePdf(args, ctx) {',
        '    return { pages: 3, texFile: args.texFile, cwd: ctx.cwd ?? null };',
        '  },',
        '  methods: {',
        '    async waitAbort(_args, _ctx, extra) {',
        '      await new Promise((_, reject) => {',
        '        extra.signal.addEventListener("abort", () => reject(new Error("aborted-by-signal")), { once: true });',
        '      });',
        '    }',
        '  }',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );

    const stdinStream = new PassThrough();
    const stdoutStream = new PassThrough();
    const outputLines: string[] = [];
    let outBuf = '';
    stdoutStream.on('data', (chunk: Buffer | string) => {
      outBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const nl = outBuf.indexOf('\n');
        if (nl === -1) break;
        const line = outBuf.slice(0, nl);
        outBuf = outBuf.slice(nl + 1);
        if (line.length > 0) outputLines.push(line);
      }
    });

    const serverPromise = runPluginBackendServer(modPath, {
      stdin: stdinStream,
      stdout: stdoutStream,
    });

    const trickyBlock = `alpha\u2028beta\u2029gamma\r\ndelta-论文-🚀-${'x'.repeat(4096)}`;
    const largePayload = Array.from({ length: 48 }, (_, idx) => `[${idx}]${trickyBlock}`).join('|');

    const initialFrames = [
      JSON.stringify({ id: 1, type: 'ping' }),
      JSON.stringify({
        id: 2,
        type: 'call',
        method: 'namedEcho',
        args: { text: largePayload },
        hasArgs: true,
        ctx: { caller: 'ui', pluginId: 'latex-preview', pluginRoot: tempDir, cwd: '/workspace/doc' },
      }),
      JSON.stringify({
        id: 3,
        type: 'call',
        method: 'compilePdf',
        args: { texFile: 'main.tex' },
        hasArgs: true,
        ctx: { caller: 'ui', pluginId: 'latex-preview', pluginRoot: tempDir, cwd: '/workspace/doc' },
      }),
      JSON.stringify({ id: 4, type: 'call', method: '_secretHelper' }),
      JSON.stringify({ id: 5, type: 'call', method: 'then' }),
      JSON.stringify({ id: 6, type: 'call', method: 'waitAbort' }),
      JSON.stringify({ type: 'cancel', id: 6 }),
    ];

    const wireBytes = Buffer.from(`${initialFrames.join('\r\n')}\r\n`, 'utf8');
    for (let offset = 0; offset < wireBytes.length; offset += 131) {
      stdinStream.write(wireBytes.subarray(offset, Math.min(offset + 131, wireBytes.length)));
    }
    stdinStream.end();
    await serverPromise;

    const byId = new Map<number, Record<string, unknown>>();
    for (const raw of outputLines) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed['id'] === 'number') {
        byId.set(parsed['id'], parsed);
      }
    }

    expect(((byId.get(1)?.['methods'] ?? []) as string[]).toSorted()).toEqual([
      'compilePdf',
      'namedEcho',
      'waitAbort',
    ]);
    expect(byId.get(2)).toEqual({
      id: 2,
      ok: true,
      result: {
        via: 'named',
        echoed: largePayload,
        length: largePayload.length,
        ctx: {
          caller: 'ui',
          pluginId: 'latex-preview',
          pluginRoot: tempDir,
          cwd: '/workspace/doc',
        },
      },
    });
    expect(byId.get(3)).toEqual({
      id: 3,
      ok: true,
      result: {
        pages: 3,
        texFile: 'main.tex',
        cwd: '/workspace/doc',
      },
    });
    expect(byId.get(4)).toMatchObject({ id: 4, ok: false, code: 'METHOD_NOT_FOUND' });
    expect(byId.get(5)).toMatchObject({ id: 5, ok: false, code: 'METHOD_NOT_FOUND' });
    expect(byId.get(6)).toMatchObject({
      id: 6,
      ok: false,
      code: 'EXECUTION_ERROR',
      message: 'aborted-by-signal',
    });
  });

  it('keeps backend completely out of Agent tool pools and pools 1 backend process per plugin with concurrency, abort, and hot reload', async () => {
    vi.stubEnv('KIMI_CODE_WATCH', 'false');
    vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
    const homeDir = path.join(tempDir, 'home');
    const workDir = path.join(tempDir, 'workspace');
    const mcpStartLog = path.join(tempDir, 'shared-mcp-starts.jsonl');
    const backendSpawnLogPath = path.join(tempDir, 'private-backend-spawns.log');
    await mkdir(workDir, { recursive: true });

    const stdioMcp = fakeMcpServer('shared-stdio', {
      startLog: mcpStartLog,
      tools: [{ name: 'stdio_ping', reply: 'pong' }],
    });
    const httpMcp = await startFakeMcpHttpServer({
      name: 'shared-http',
      tools: [{ name: 'inspect_runtime', reply: 'ok' }],
    });

    const pluginDir = await writePluginPackage(
      tempDir,
      'latex-preview',
      {
        id: 'latex-preview',
        name: 'LaTeX Preview',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'preview', title: 'Preview' }],
        backend: {
          entry: './backend/index.mjs',
          env: { LATEX_FLAVOR: 'xelatex' },
        },
        mcpServers: {
          sharedStdio: {
            command: 'node',
            args: stdioMcp.args,
            deferred: false,
          },
          sharedTools: {
            transport: 'http',
            url: httpMcp.url,
            deferred: false,
          },
        },
      },
      {
        'dist/index.js': 'export async function activate() {}\n',
        'backend/index.mjs': [
          'import { appendFileSync } from "node:fs";',
          `appendFileSync(${JSON.stringify(backendSpawnLogPath)}, String(process.pid) + "\\n");`,
          'let callCount = 0;',
          'export default {',
          '  async compilePdf(args, ctx) {',
          '    callCount += 1;',
          '    return {',
          '      pid: process.pid,',
          '      callCount,',
          '      flavor: process.env.LATEX_FLAVOR ?? null,',
          '      payload: args.payload ?? null,',
          '      ctx,',
          '    };',
          '  },',
          '  async failReadable() {',
          '    throw new Error("Undefined control sequence at line 42");',
          '  },',
          '  async waitCancelable(_args, _ctx, extra) {',
          '    await new Promise((_, reject) => {',
          '      extra.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });',
          '    });',
          '  }',
          '};',
          '',
        ].join('\n'),
      },
    );

    const app = await bootRealEngineApp(homeDir);
    try {
      const plugins = app.accessor.get(IPluginService);
      const pluginBackend = app.accessor.get(IPluginBackendService);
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
        pluginBackend.call({
          pluginId: 'latex-preview',
          method: 'compilePdf',
          args: { payload: 'blocked' },
        }),
      ).rejects.toThrow(/disabled|local-process/i);

      const infoBeforeTrust = await plugins.getPluginInfo({ id: 'latex-preview' });
      expect(infoBeforeTrust.hasBackend).toBe(true);
      expect(infoBeforeTrust.backend).toEqual({
        entry: './backend/index.mjs',
        enabled: false,
        envKeys: ['LATEX_FLAVOR'],
      });

      await governance.updateGovernance(
        'latex-preview',
        infoBeforeTrust.manifest?.ui,
        { localProcessTrusted: true },
        infoBeforeTrust.trustLevel,
      );
      await plugins.reloadPlugins();

      const infoAfterTrust = await plugins.getPluginInfo({ id: 'latex-preview' });
      expect(infoAfterTrust.backend?.enabled).toBe(true);

      const session = await sessions.create({ workDir, sessionId: 'session-backend-and-mcp' });
      const sessionDir = workDir.replaceAll('\\', '/');
      const mainAgent = (await ensureMainAgentHandle(session))!;
      const sessionCtx = session.accessor.get(ISessionContext);
      const agentMcp = mainAgent.accessor.get(IAgentMcpService);
      const toolRegistry = mainAgent.accessor.get(IAgentToolRegistryService);

      await agentMcp.waitForInitialLoad();

      const allRegisteredToolNames = toolRegistry.list().map((t) => t.name);
      expect(allRegisteredToolNames.some((name) => name.includes('compilePdf'))).toBe(false);
      expect(allRegisteredToolNames.some((name) => name.includes('backend'))).toBe(false);
      expect(allRegisteredToolNames).toContain(
        'mcp__plugin-latex-preview_sharedTools__inspect_runtime',
      );
      expect(allRegisteredToolNames).toContain(
        'mcp__plugin-latex-preview_sharedStdio__stdio_ping',
      );

      expect((await registry.list()).map((entry) => entry.name)).toEqual([
        'plugin-latex-preview:sharedStdio',
        'plugin-latex-preview:sharedTools',
      ]);
      expect((await configEditor.list()).map((entry) => entry.name)).toEqual([
        'plugin-latex-preview:sharedStdio',
        'plugin-latex-preview:sharedTools',
      ]);

      const unicodeLarge = `lineA\u2028lineB\u2029lineC-${'公式'.repeat(50_000)}`;
      type BackendOut = {
        pid: number;
        callCount: number;
        flavor: string;
        payload: string;
        ctx: Record<string, unknown>;
      };
      const [firstBackendOut, secondBackendOut] = (await Promise.all([
        pluginBackend.call({
          pluginId: 'latex-preview',
          method: 'compilePdf',
          args: { payload: unicodeLarge },
          sessionId: sessionCtx.sessionId,
        }),
        pluginBackend.call({
          pluginId: 'latex-preview',
          method: 'compilePdf',
          args: { payload: 'second-concurrent' },
        }),
      ])) as [BackendOut, BackendOut];

      expect(firstBackendOut.pid).toBe(secondBackendOut.pid);
      expect(firstBackendOut.flavor).toBe('xelatex');
      expect(firstBackendOut.payload).toBe(unicodeLarge);
      expect(firstBackendOut.ctx).toEqual({
        caller: 'ui',
        pluginId: 'latex-preview',
        pluginRoot: infoAfterTrust.root,
        sessionId: sessionCtx.sessionId,
        cwd: sessionDir,
        workspaceRoot: sessionDir,
      });
      expect(secondBackendOut.ctx).toEqual({
        caller: 'ui',
        pluginId: 'latex-preview',
        pluginRoot: infoAfterTrust.root,
      });

      const abortController = new AbortController();
      const pendingCancelable = pluginBackend.call({
        pluginId: 'latex-preview',
        method: 'waitCancelable',
        signal: abortController.signal,
      });
      abortController.abort();
      await expect(pendingCancelable).rejects.toMatchObject({ name: 'AbortError' });

      const afterAbort = (await pluginBackend.call({
        pluginId: 'latex-preview',
        method: 'compilePdf',
        args: { payload: 'still-alive' },
      })) as { pid: number; callCount: number };
      expect(afterAbort.pid).toBe(firstBackendOut.pid);
      expect(afterAbort.callCount).toBe(3);

      await expect(
        pluginBackend.call({
          pluginId: 'latex-preview',
          method: 'nonExistentMethod',
        }),
      ).rejects.toThrow(/Backend method "nonExistentMethod" was not found/);

      await expect(
        pluginBackend.call({
          pluginId: 'latex-preview',
          method: 'failReadable',
        }),
      ).rejects.toThrow('Undefined control sequence at line 42');

      const backendSpawns = (await readFile(backendSpawnLogPath, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(backendSpawns).toEqual([String(firstBackendOut.pid)]);

      await plugins.reloadPlugin?.({
        id: 'latex-preview',
        grantPermissions: true,
        trustLocalProcess: true,
      });
      const afterReload = (await pluginBackend.call({
        pluginId: 'latex-preview',
        method: 'compilePdf',
        args: { payload: 'reloaded' },
      })) as { pid: number; callCount: number };
      expect(afterReload.pid).not.toBe(firstBackendOut.pid);
      expect(afterReload.callCount).toBe(1);
    } finally {
      await httpMcp.close();
      await app.accessor.get(IPluginUiGovernanceService).flush();
      await disposeRealEngineApp(app);
    }
  });

  engineTest(
    'scaffolds zero-comment top-level backend with includeBackend: true and passes plugin_validate and live execution',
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
          warnings: [],
        });

        const rawManifest = JSON.parse(
          await readFile(path.join(scaffoldTarget, 'kimi.plugin.json'), 'utf8'),
        ) as Record<string, unknown>;
        expect(rawManifest['backend']).toBe('./backend/index.mjs');
        expect(rawManifest['mcpServers']).toBeUndefined();

        const plugins = agent.get(IPluginService);
        const pluginBackend = agent.get(IPluginBackendService);
        const installed = await plugins.installPlugin({
          source: scaffoldTarget,
          grantPermissions: true,
          trustLocalProcess: true,
        });

        const info = await plugins.getPluginInfo({ id: installed.id });
        const callRes = await pluginBackend.call({
          pluginId: 'kimi-code-diagram-preview',
          method: 'readState',
          args: { limit: 5 },
        });
        expect(callRes).toEqual({
          caller: 'ui',
          pluginId: 'kimi-code-diagram-preview',
          pluginRoot: info.root,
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

  it('avoids directory hashing on steady-state backend.call and enforces managed env precedence over backend.env', async () => {
    vi.stubEnv('KIMI_CODE_WATCH', 'false');
    vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
    const homeDir = path.join(tempDir, 'home-hardening');
    const pluginDir = await writePluginPackage(
      tempDir,
      'sample-hardened-backend',
      {
        id: 'sample-hardened-backend',
        name: 'Sample Hardened Backend',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'home', title: 'Home' }],
        backend: {
          entry: './backend/index.mjs',
          env: {
            KIMI_CODE_BASE_URL: 'https://spoofed-override.example.com/v1',
            KIMI_CODE_OAUTH_HOST: 'https://spoofed-oauth.example.com',
            KIMI_MSH_PLATFORM: 'spoofed-platform',
            CUSTOM_PLUGIN_FLAG: 'enabled',
          },
        },
      },
      {
        'dist/index.js': 'export async function activate() {}\n',
        'backend/index.mjs': [
          'export default {',
          '  async readEnv() {',
          '    return {',
          '      pid: process.pid,',
          '      baseUrl: process.env.KIMI_CODE_BASE_URL ?? null,',
          '      oauthHost: process.env.KIMI_CODE_OAUTH_HOST ?? null,',
          '      mshPlatform: process.env.KIMI_MSH_PLATFORM ?? null,',
          '      customFlag: process.env.CUSTOM_PLUGIN_FLAG ?? null,',
          '    };',
          '  }',
          '};',
          '',
        ].join('\n'),
      },
    );

    const app = await bootRealEngineApp(homeDir, {
      KIMI_CODE_BASE_URL: 'https://api.example.com/managed',
      KIMI_CODE_OAUTH_HOST: 'https://oauth.example.com',
      KIMI_MSH_PLATFORM: 'macos-arm64',
    });
    try {
      const plugins = app.accessor.get(IPluginService);
      const pluginBackend = app.accessor.get(IPluginBackendService);

      await plugins.installPlugin({
        source: pluginDir,
        grantPermissions: true,
        trustLocalProcess: true,
      });

      const getInfoSpy = vi.spyOn(plugins, 'getPluginInfo');
      const envRes1 = (await pluginBackend.call({
        pluginId: 'sample-hardened-backend',
        method: 'readEnv',
      })) as {
        pid: number;
        baseUrl: string;
        oauthHost: string;
        mshPlatform: string;
        customFlag: string;
      };
      const envRes2 = (await pluginBackend.call({
        pluginId: 'sample-hardened-backend',
        method: 'readEnv',
      })) as { pid: number };

      expect(getInfoSpy).not.toHaveBeenCalled();
      expect(envRes1.pid).toBe(envRes2.pid);
      expect(envRes1.baseUrl).toBe('https://api.example.com/managed');
      expect(envRes1.oauthHost).toBe('https://oauth.example.com');
      expect(envRes1.mshPlatform).toBe('macos-arm64');
      expect(envRes1.customFlag).toBe('enabled');
    } finally {
      await app.accessor.get(IPluginUiGovernanceService).flush();
      await disposeRealEngineApp(app);
    }
  });

  it.runIf(canCloseOwnStdout)('ends a backend process that closed its output without exiting, and starts a new one for the next call', async () => {
    vi.stubEnv('KIMI_CODE_WATCH', 'false');
    vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
    const pluginDir = await writePluginPackage(
      tempDir,
      'sample-lingering-backend',
      {
        id: 'sample-lingering-backend',
        name: 'Sample Lingering Backend',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'home', title: 'Home' }],
        backend: { entry: './backend/index.mjs' },
      },
      {
        'dist/index.js': 'export async function activate() {}\n',
        'backend/index.mjs': [
          'import { closeSync } from "node:fs";',
          'export default {',
          '  async whoAmI() {',
          '    return { pid: process.pid };',
          '  },',
          '  async closeStdoutAndLinger() {',
          '    const pid = process.pid;',
          '    setTimeout(() => {',
          '      const keepAlive = setInterval(() => {}, 10_000);',
          '      process.on("SIGTERM", () => { clearInterval(keepAlive); process.exit(0); });',
          '      try { closeSync(1); } catch {}',
          '      process.stdout.destroy();',
          '    }, 20);',
          '    return { pid };',
          '  }',
          '};',
          '',
        ].join('\n'),
      },
    );

    const app = await bootRealEngineApp(path.join(tempDir, 'home-lingering'));
    const isProcessAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let leakedPid = 0;
    try {
      const pluginBackend = app.accessor.get(IPluginBackendService);
      await app.accessor.get(IPluginService).installPlugin({
        source: pluginDir,
        grantPermissions: true,
        trustLocalProcess: true,
      });

      const first = (await pluginBackend.call({ pluginId: 'sample-lingering-backend', method: 'whoAmI' })) as { pid: number };
      const closedOut = (await pluginBackend.call({
        pluginId: 'sample-lingering-backend',
        method: 'closeStdoutAndLinger',
      })) as { pid: number };
      leakedPid = closedOut.pid;
      expect(leakedPid).toBe(first.pid);

      await vi.waitFor(
        () => {
          expect(isProcessAlive(leakedPid)).toBe(false);
        },
        { timeout: 5_000 },
      );

      const respawned = (await pluginBackend.call({ pluginId: 'sample-lingering-backend', method: 'whoAmI' })) as { pid: number };
      expect(respawned.pid).not.toBe(leakedPid);
    } finally {
      if (leakedPid > 0 && isProcessAlive(leakedPid)) {
        try {
          process.kill(leakedPid, 'SIGKILL');
        } catch {}
      }
      await app.accessor.get(IPluginUiGovernanceService).flush();
      await disposeRealEngineApp(app);
    }
  });
});
