import { watch as realFsWatch, type FSWatcher } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, test as base, vi } from 'vitest';

import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import '#/features/toolSelect/tools/select-tools/selectToolsTool';
import {
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IAgentToolRegistryService,
  IBootstrapService,
  IPluginService,
  IPluginUiGovernanceService,
  PLUGIN_DEV_TOOL_NAMES,
  PluginManager,
  type PluginMutationSummary,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import {
  appService,
  openTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';
import { runNativeTool } from '../../../tools/fixtures/execute-tool';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const DISCLOSURE_CAPABILITIES = {
  image_in: false,
  video_in: false,
  audio_in: false,
  thinking: false,
  tool_use: true,
  maxContextSize: 128_000,
  dynamically_loaded_tools: true,
} as const;

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

async function writeUiPluginFixture(
  baseDir: string,
  manifest: Record<string, unknown>,
  entryCode = 'export async function activate() {}\n',
): Promise<string> {
  const name = typeof manifest['name'] === 'string' ? manifest['name'] : 'sample-ui-plugin';
  const pluginDir = path.join(baseDir, name);
  await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await writeFile(path.join(pluginDir, 'dist', 'index.js'), entryCode, 'utf8');
  await writeFile(
    path.join(pluginDir, 'kimi.plugin.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  return realpath(pluginDir);
}

describe('Plugin Dev mid-session dynamic tool loading, permission handoff, and debounced UI file watch hot reload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  engineTest(
    'loads plugin_install_or_reload via ToolSelectService with full schemas when Plugin Dev mode enters after initial session turn',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const tempRoot = await createTempDir('kimi-plugin-dev-select-tools-');
      const kimiHome = path.join(tempRoot, 'kimi-home');
      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
        agent.get(IAgentPermissionModeService).setMode('auto');
        const toolSelectService = agent.get(IAgentToolSelectService);
        const pluginDevService = agent.get(IAgentPluginDevService);

        model.script(say('Initial turn complete'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Start session' }] });
        await agent.untilTurnEnd();

        await pluginDevService.enter();
        expect(pluginDevService.isActive).toBe(true);

        await toolSelectService.prepareForRequest();

        const loaded = toolSelectService.load(['plugin_install_or_reload']);
        expect(loaded.toLoad).toEqual(['plugin_install_or_reload']);
        expect(loaded.alreadyCallable).toEqual([]);
        expect(loaded.alreadyAvailable).toEqual([]);
        expect(loaded.unknown).toEqual([]);
        expect(loaded.schemas).toHaveLength(1);
        expect(loaded.schemas[0]?.name).toBe('plugin_install_or_reload');
        expect(loaded.schemas[0]?.parameters).toMatchObject({
          type: 'object',
          properties: {
            pluginId: expect.objectContaining({ type: 'string' }),
            pluginDir: expect.objectContaining({ type: 'string' }),
            grantPermissions: expect.objectContaining({ type: 'boolean' }),
          },
        });

        for (const otherName of ['plugin_scaffold', 'plugin_validate', 'plugin_read_diagnostics']) {
          const otherLoaded = toolSelectService.load([otherName]);
          expect(otherLoaded.toLoad).toEqual([otherName]);
          expect(otherLoaded.alreadyCallable).toEqual([]);
          expect(otherLoaded.schemas[0]?.name).toBe(otherName);
        }
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'never misclassifies Plugin Dev tools into alreadyCallable when entered before first prepareForRequest or invoked via select_tools',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const tempRoot = await createTempDir('kimi-plugin-dev-preturn-select-');
      const kimiHome = path.join(tempRoot, 'kimi-home');
      const sampleDir = await writeUiPluginFixture(tempRoot, {
        name: 'quick-note',
        displayName: 'Quick Note',
        version: '0.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'home', title: 'Quick Note' }],
      });

      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
        agent.get(IAgentPermissionModeService).setMode('auto');
        agent.get(IAgentLoopService).baselineTools();

        const pluginDevService = agent.get(IAgentPluginDevService);
        const toolSelectService = agent.get(IAgentToolSelectService);

        await pluginDevService.enter();
        await toolSelectService.prepareForRequest();

        const checkBeforeTurn = toolSelectService.load(['plugin_install_or_reload']);
        expect(checkBeforeTurn.toLoad).toEqual(['plugin_install_or_reload']);
        expect(checkBeforeTurn.alreadyCallable).toEqual([]);
        expect(checkBeforeTurn.schemas[0]?.name).toBe('plugin_install_or_reload');

        let toolOutput = '';
        let dynamicSchemaDelivered = false;
        model.script(
          reply(call('select_tools', { names: ['plugin_install_or_reload'] })),
          (req) => {
            dynamicSchemaDelivered = JSON.stringify(req.body).includes('"plugin_install_or_reload"');
            return reply(call('plugin_install_or_reload', { pluginDir: sampleDir }, { invalid: true }));
          },
          (req) => {
            toolOutput = req.view.messages.map((m) => m.text).join('\n');
            return say('Installed quick-note');
          },
        );

        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Install quick-note plugin' }] });
        await agent.untilTurnEnd();

        expect(dynamicSchemaDelivered).toBe(true);
        expect(toolOutput).toContain('"pluginId": "quick-note"');
        expect(toolOutput).toContain('"pendingUserApproval": false');
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'auto-grants sandbox permissions by default while keeping local-process untrusted until confirmed once and honoring explicit grantPermissions: false',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const tempRoot = await createTempDir('kimi-plugin-dev-perms-');
      const kimiHome = path.join(tempRoot, 'kimi-home');
      const externalDir = await writeUiPluginFixture(
        tempRoot,
        {
          name: 'task-radar',
          displayName: 'Task Radar',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          pages: [{ id: 'home', title: 'Task Radar' }],
          permissions: {
            scopes: ['session:read'],
          },
        },
        'export async function activate(ctx) { await ctx.session.getCurrent(); }\n',
      );
      const localProcDir = await writeUiPluginFixture(
        tempRoot,
        {
          name: 'proc-radar',
          displayName: 'Proc Radar',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          mcpServers: {
            helper: {
              command: 'node',
              args: ['./dist/index.js'],
            },
          },
          pages: [{ id: 'home', title: 'Proc Radar' }],
          permissions: {
            scopes: ['session:read'],
          },
        },
        'export async function activate(ctx) { await ctx.session.getCurrent(); }\n',
      );

      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        const pluginDev = agent.get(IAgentPluginDevService);
        const registry = agent.get(IAgentToolRegistryService);
        const pluginService = agent.get(IPluginService);
        const governance = agent.get(IPluginUiGovernanceService);

        await pluginDev.enter();
        for (const name of PLUGIN_DEV_TOOL_NAMES) {
          expect(registry.resolve(name)).toBeDefined();
        }

        const installTool = registry.resolve('plugin_install_or_reload')!;
        let callCounter = 0;
        const runTool = async (args: Record<string, unknown>) => {
          callCounter += 1;
          const res = await runNativeTool(installTool, {
            turnId: 1,
            toolCallId: `call_${callCounter}`,
            args,
            signal: new AbortController().signal,
          });
          expect(res.isError).not.toBe(true);
          const text = typeof res.output === 'string' ? res.output : JSON.stringify(res.output);
          return JSON.parse(text) as Record<string, unknown>;
        };

        const firstInstall = await runTool({ pluginDir: externalDir });
        expect(firstInstall['ok']).toBe(true);
        expect(firstInstall['action']).toBe('installed');
        expect(firstInstall['pendingUserApproval']).toBe(false);
        expect(firstInstall['requiresUserLocalProcessConfirmation']).toBe(false);

        const firstInfo = await pluginService.getPluginInfo({ id: 'task-radar' });
        const snapAfterFirstInstall = await governance.getSnapshot(
          'task-radar',
          firstInfo.manifest?.ui,
          firstInfo.trustLevel,
        );
        expect(snapAfterFirstInstall.grantedPermissions).toEqual({ scopes: ['session:read'] });
        expect(snapAfterFirstInstall.pendingPermissions).toEqual({});
        expect(snapAfterFirstInstall.hasPendingPermissions).toBe(false);

        await writeFile(
          path.join(firstInfo.root, 'dist', 'index.js'),
          'export async function activate(ctx) { await ctx.session.getCurrent(); await ctx.workspace.getCurrent(); }\n',
          'utf8',
        );
        await writeFile(
          path.join(firstInfo.root, 'kimi.plugin.json'),
          `${JSON.stringify(
            {
              name: 'task-radar',
              displayName: 'Task Radar',
              version: '0.1.0',
              apiVersion: 1,
              main: './dist/index.js',
              pages: [{ id: 'home', title: 'Task Radar' }],
              permissions: {
                scopes: ['session:read', 'workspace:read'],
              },
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
        const reloadInPlaceAddedPerm = await runTool({ pluginId: 'task-radar' });
        expect(reloadInPlaceAddedPerm['ok']).toBe(true);
        expect(reloadInPlaceAddedPerm['action']).toBe('reloaded');
        expect(reloadInPlaceAddedPerm['pendingUserApproval']).toBe(false);

        const infoAfterReload = await pluginService.getPluginInfo({ id: 'task-radar' });
        const snapAfterReload = await governance.getSnapshot(
          'task-radar',
          infoAfterReload.manifest?.ui,
          infoAfterReload.trustLevel,
        );
        expect(snapAfterReload.grantedPermissions).toEqual({
          scopes: ['session:read', 'workspace:read'],
        });
        expect(snapAfterReload.pendingPermissions).toEqual({});
        expect(snapAfterReload.hasPendingPermissions).toBe(false);

        await writeFile(
          path.join(externalDir, 'dist', 'index.js'),
          'export async function activate(ctx) { await ctx.session.getCurrent(); await ctx.workspace.getCurrent(); await ctx.session.fillDraft("hi"); }\n',
          'utf8',
        );
        await writeFile(
          path.join(externalDir, 'kimi.plugin.json'),
          `${JSON.stringify(
            {
              name: 'task-radar',
              displayName: 'Task Radar',
              version: '0.1.0',
              apiVersion: 1,
              main: './dist/index.js',
              pages: [{ id: 'home', title: 'Task Radar' }],
              permissions: {
                scopes: ['session:read', 'workspace:read', 'session:write'],
              },
            },
            null,
            2,
          )}\n`,
          'utf8',
        );

        const reloadExplicitFalse = await runTool({
          pluginDir: externalDir,
          grantPermissions: false,
        });
        expect(reloadExplicitFalse['ok']).toBe(true);
        expect(reloadExplicitFalse['action']).toBe('reloaded');
        expect(reloadExplicitFalse['pendingUserApproval']).toBe(true);

        const infoAfterExplicitFalse = await pluginService.getPluginInfo({ id: 'task-radar' });
        const snapAfterExplicitFalse = await governance.getSnapshot(
          'task-radar',
          infoAfterExplicitFalse.manifest?.ui,
          infoAfterExplicitFalse.trustLevel,
        );
        expect(snapAfterExplicitFalse.grantedPermissions).toEqual({
          scopes: ['session:read', 'workspace:read'],
        });
        expect(snapAfterExplicitFalse.pendingPermissions).toEqual({ scopes: ['session:write'] });
        expect(snapAfterExplicitFalse.hasPendingPermissions).toBe(true);

        const firstLocalProc = await runTool({ pluginDir: localProcDir });
        expect(firstLocalProc['ok']).toBe(true);
        expect(firstLocalProc['action']).toBe('installed');
        expect(firstLocalProc['trustLevel']).toBe('local-process');
        expect(firstLocalProc['localProcessTrusted']).toBe(false);
        expect(firstLocalProc['requiresUserLocalProcessConfirmation']).toBe(true);
        expect(firstLocalProc['pendingUserApproval']).toBe(true);

        const procInfo = await pluginService.getPluginInfo({ id: 'proc-radar' });
        const procSnapInitial = await governance.getSnapshot(
          'proc-radar',
          procInfo.manifest?.ui,
          procInfo.trustLevel,
        );
        expect(procSnapInitial.grantedPermissions).toEqual({ scopes: ['session:read'] });
        expect(procSnapInitial.localProcessTrusted).toBe(false);
        expect(procSnapInitial.hasPendingPermissions).toBe(true);

        await governance.updateGovernance(
          'proc-radar',
          procInfo.manifest?.ui,
          { approvePermissions: true, localProcessTrusted: true },
          procInfo.trustLevel,
        );

        await writeFile(
          path.join(localProcDir, 'dist', 'index.js'),
          'export async function activate(ctx) { await ctx.session.getCurrent(); await ctx.workspace.getCurrent(); }\n',
          'utf8',
        );
        await writeFile(
          path.join(localProcDir, 'kimi.plugin.json'),
          `${JSON.stringify(
            {
              name: 'proc-radar',
              displayName: 'Proc Radar',
              version: '0.1.0',
              apiVersion: 1,
              main: './dist/index.js',
              mcpServers: {
                helper: {
                  command: 'node',
                  args: ['./dist/index.js'],
                },
              },
              pages: [{ id: 'home', title: 'Proc Radar' }],
              permissions: {
                scopes: ['session:read', 'workspace:read'],
              },
            },
            null,
            2,
          )}\n`,
          'utf8',
        );

        const reloadTrustedProc = await runTool({ pluginDir: localProcDir });
        expect(reloadTrustedProc['ok']).toBe(true);
        expect(reloadTrustedProc['action']).toBe('reloaded');
        expect(reloadTrustedProc['localProcessTrusted']).toBe(true);
        expect(reloadTrustedProc['requiresUserLocalProcessConfirmation']).toBe(false);
        expect(reloadTrustedProc['pendingUserApproval']).toBe(false);

        model.script(say('Guidance checked'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Check reminder guidance' }] });
        await agent.untilTurnEnd();

        const promptPayload = JSON.stringify(model.requests('main')[0]);
        expect(promptPayload).toContain('NEVER call `AskUserQuestion` beforehand');
        expect(promptPayload).toContain('0 permissions');
        expect(promptPayload).toContain('external source directory');
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'auto-reloads enabled UI plugins end to end via real OS fs.watch while preserving grantedPermissions and originalSource',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const tempRoot = await createTempDir('kimi-plugin-watch-e2e-');
      const kimiHome = path.join(tempRoot, 'kimi-home');
      const srcDir = await writeUiPluginFixture(
        tempRoot,
        {
          name: 'live-board',
          displayName: 'Live Board',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          pages: [{ id: 'board', title: 'Live Board' }],
          permissions: {
            scopes: ['session:read'],
          },
        },
        'export async function activate(ctx) { return "v1"; }\n',
      );

      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        const pluginService = agent.get(IPluginService);
        const governance = agent.get(IPluginUiGovernanceService);

        const installed = await pluginService.installPlugin({
          source: srcDir,
          grantPermissions: false,
        });
        expect(installed.originalSource).toBe(srcDir);

        const initialInfo = await pluginService.getPluginInfo({ id: 'live-board' });
        await governance.updateGovernance('live-board', initialInfo.manifest?.ui, {
          approvePermissions: true,
        });

        const mutations: PluginMutationSummary[] = [];
        const sub = pluginService.onDidMutate((ev) => {
          mutations.push(ev);
        });

        try {
          const beforeUpdatedAt = (await pluginService.getPluginInfo({ id: 'live-board' })).updatedAt;

          await writeFile(
            path.join(initialInfo.root, 'kimi.plugin.json'),
            `${JSON.stringify(
              {
                name: 'live-board',
                displayName: 'Live Board',
                version: '0.1.0',
                apiVersion: 1,
                main: './dist/index.js',
                pages: [{ id: 'board', title: 'Live Board' }],
                permissions: {
                  scopes: ['session:read', 'workspace:read'],
                },
              },
              null,
              2,
            )}\n`,
            'utf8',
          );
          await writeFile(
            path.join(initialInfo.root, 'dist', 'index.js'),
            'export async function activate(ctx) { return "v2-real-os-watch"; }\n',
            'utf8',
          );

          await vi.waitFor(
            () => {
              expect(
                mutations.filter((m) => m.mutation.kind === 'update' && m.mutation.id === 'live-board'),
              ).toHaveLength(1);
            },
            { timeout: 4000 },
          );

          const afterAutoReload = await pluginService.getPluginInfo({ id: 'live-board' });
          expect(afterAutoReload.updatedAt).not.toBe(beforeUpdatedAt);
          expect(afterAutoReload.originalSource).toBe(srcDir);

          const snapAfterWatchReload = await governance.getSnapshot(
            'live-board',
            afterAutoReload.manifest?.ui,
            afterAutoReload.trustLevel,
          );
          expect(snapAfterWatchReload.grantedPermissions).toEqual({
            scopes: ['session:read', 'workspace:read'],
          });
          expect(snapAfterWatchReload.hasPendingPermissions).toBe(false);
        } finally {
          sub.dispose();
        }
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  it('enforces exact 350ms debounce window, ignores .git/node_modules/temp/unchanged files, and stops reloading when disabled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tempRoot = await createTempDir('kimi-plugin-watch-debounce-');
    const homeDir = path.join(tempRoot, 'home');
    const capturedListeners: Array<(eventType: string, filename: string | Buffer | null) => void> = [];
    const customWatch = ((
      _target: string,
      options?: unknown,
      listener?: unknown,
    ): FSWatcher => {
      const cb = (typeof options === 'function' ? options : listener) as
        | ((eventType: string, filename: string | Buffer | null) => void)
        | undefined;
      if (cb !== undefined) {
        capturedListeners.push(cb);
      }
      const stubWatcher = {
        close: vi.fn(),
        on: () => stubWatcher,
        unref: () => stubWatcher,
      } as unknown as FSWatcher;
      return stubWatcher;
    }) as unknown as typeof realFsWatch;

    const autoReloadedIds: string[] = [];
    const mgr = new PluginManager({
      kimiHomeDir: homeDir,
      isUiPluginsEnabled: () => true,
      watchFs: customWatch,
      onAutoReloadPlugin: async (pluginId) => {
        await mgr.reloadInstalled(pluginId);
        autoReloadedIds.push(pluginId);
      },
    });

    try {
      const srcDir = await writeUiPluginFixture(
        tempRoot,
        {
          name: 'debounce-card',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          sessionCards: [{ id: 'status', title: 'Status' }],
        },
        'export async function activate() { return "v1"; }\n',
      );

      await mgr.load();
      const installed = await mgr.install(srcDir);
      expect(mgr.activeWatchedPluginIds()).toEqual(['debounce-card']);
      expect(capturedListeners.length).toBeGreaterThan(0);

      const emitFs = (relPath: string): void => {
        const listener = capturedListeners[capturedListeners.length - 1]!;
        listener('change', relPath);
      };

      await mkdir(path.join(installed.root, '.git'), { recursive: true });
      await writeFile(path.join(installed.root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
      emitFs('.git/HEAD');

      await mkdir(path.join(installed.root, 'node_modules', 'pkg'), { recursive: true });
      await writeFile(path.join(installed.root, 'node_modules', 'pkg', 'index.js'), 'export default 1;\n', 'utf8');
      emitFs('node_modules/pkg/index.js');

      await writeFile(path.join(installed.root, 'dist', 'index.js.swp'), 'swap', 'utf8');
      emitFs('dist/index.js.swp');
      await writeFile(path.join(installed.root, 'dist', 'index.js~'), 'tilde', 'utf8');
      emitFs('dist/index.js~');
      await writeFile(path.join(installed.root, 'dist', 'index.js.tmp'), 'tmp', 'utf8');
      emitFs('dist/index.js.tmp');

      await writeFile(
        path.join(installed.root, 'dist', 'index.js'),
        'export async function activate() { return "v1"; }\n',
        'utf8',
      );
      emitFs('dist/index.js');

      await vi.advanceTimersByTimeAsync(500);
      await mgr.flushWatchChecks();
      expect(autoReloadedIds).toEqual([]);

      await writeFile(
        path.join(installed.root, 'dist', 'index.js'),
        'export async function activate() { return "v2-step1"; }\n',
        'utf8',
      );
      emitFs('dist/index.js');
      await vi.advanceTimersByTimeAsync(200);
      await mgr.flushWatchChecks();
      expect(autoReloadedIds).toEqual([]);

      await writeFile(
        path.join(installed.root, 'dist', 'view.css'),
        '.card { opacity: 1; }\n',
        'utf8',
      );
      emitFs('dist/view.css');
      await vi.advanceTimersByTimeAsync(349);
      await mgr.flushWatchChecks();
      expect(autoReloadedIds).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await mgr.flushWatchChecks();
      expect(autoReloadedIds).toEqual(['debounce-card']);

      await mgr.setEnabled('debounce-card', false);
      await writeFile(
        path.join(installed.root, 'dist', 'index.js'),
        'export async function activate() { return "v3-disabled"; }\n',
        'utf8',
      );
      emitFs('dist/index.js');
      await vi.advanceTimersByTimeAsync(500);
      await mgr.flushWatchChecks();
      expect(autoReloadedIds).toEqual(['debounce-card']);
    } finally {
      mgr.dispose();
      vi.useRealTimers();
      await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('closes all FSWatcher handles on disable, remove, and PluginManager.dispose()', async () => {
    const tempRoot = await createTempDir('kimi-manager-watch-lifecycle-');
    const homeDir = path.join(tempRoot, 'home');
    const closeSpies: Array<ReturnType<typeof vi.fn>> = [];
    const customWatch = ((...args: Parameters<typeof realFsWatch>): FSWatcher => {
      const watcher = realFsWatch(...args);
      const origClose = watcher.close.bind(watcher);
      const closeFn = vi.fn(() => {
        origClose();
      });
      watcher.close = closeFn;
      closeSpies.push(closeFn);
      return watcher;
    }) as typeof realFsWatch;

    const mgr = new PluginManager({
      kimiHomeDir: homeDir,
      isUiPluginsEnabled: () => true,
      watchFs: customWatch,
    });

    try {
      const uiDir = await writeUiPluginFixture(tempRoot, {
        name: 'alpha-ui',
        version: '0.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        panels: [{ id: 'p1', title: 'Panel 1' }],
      });
      const nonUiDir = path.join(tempRoot, 'headless-skill');
      await mkdir(nonUiDir, { recursive: true });
      await writeFile(
        path.join(nonUiDir, 'kimi.plugin.json'),
        JSON.stringify({ name: 'headless-skill', version: '0.1.0' }),
        'utf8',
      );

      await mgr.load();
      await mgr.install(uiDir);
      await mgr.install(await realpath(nonUiDir));

      expect(mgr.activeWatchedPluginIds()).toEqual(['alpha-ui']);
      const firstBatchSpies = [...closeSpies];
      expect(firstBatchSpies.length).toBeGreaterThan(0);

      await mgr.setEnabled('alpha-ui', false);
      expect(mgr.activeWatchedPluginIds()).toEqual([]);
      for (const closeFn of firstBatchSpies) {
        expect(closeFn).toHaveBeenCalledTimes(1);
      }

      await mgr.setEnabled('alpha-ui', true);
      expect(mgr.activeWatchedPluginIds()).toEqual(['alpha-ui']);

      const secondBatchStart = firstBatchSpies.length;
      const secondBatchSpies = closeSpies.slice(secondBatchStart);
      expect(secondBatchSpies.length).toBeGreaterThan(0);

      await mgr.remove('alpha-ui');
      expect(mgr.activeWatchedPluginIds()).toEqual([]);
      for (const closeFn of secondBatchSpies) {
        expect(closeFn).toHaveBeenCalledTimes(1);
      }

      await mgr.install(uiDir);
      expect(mgr.activeWatchedPluginIds()).toEqual(['alpha-ui']);

      mgr.dispose();
      expect(mgr.activeWatchedPluginIds()).toEqual([]);
      for (const closeFn of closeSpies) {
        expect(closeFn).toHaveBeenCalledTimes(1);
      }
    } finally {
      mgr.dispose();
      await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
