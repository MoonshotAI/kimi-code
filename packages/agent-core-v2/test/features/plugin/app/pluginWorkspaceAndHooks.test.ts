import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, test as base, vi } from 'vitest';

import { GitService } from '#/app/git/gitService';
import {
  ErrorCodes,
  getPluginWorkspaceGitStatus,
  IAgentLoopService,
  IBootstrapService,
  IEnvironmentService,
  IExternalHooksRunnerService,
  IHostFileSystem,
  IPluginService,
  IPluginUiGovernanceService,
  isError2,
  listPluginWorkspaceFiles,
  PluginWorkspaceSecurityError,
  readPluginWorkspaceText,
  resolveAuthorizedPluginWorkspaceRoot,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import {
  appService,
  createCommandRunner,
  execEnvServices,
  openTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';

const execFileAsync = promisify(execFile);
const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function createTempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(tmpdir(), prefix)));
}

async function writeUiPluginDir(
  parentDir: string,
  pluginId: string,
  scopes: readonly string[],
): Promise<string> {
  const dir = path.join(parentDir, pluginId);
  await mkdir(path.join(dir, 'dist'), { recursive: true });
  await writeFile(path.join(dir, 'dist', 'index.js'), 'export async function activate() {}\n', 'utf8');
  await writeFile(
    path.join(dir, 'kimi.plugin.json'),
    JSON.stringify(
      {
        id: pluginId,
        name: pluginId,
        version: '0.1.0',
        apiVersion: 1,
        main: './dist/index.js',
        permissions: { scopes },
      },
      null,
      2,
    ),
    'utf8',
  );
  return realpath(dir);
}

describe('plugin workspace:files & workspace:git guards and PostToolUse / PostToolBatch runtime hooks', () => {
  const cleanups: string[] = [];

  afterEach(async () => {
    for (const dir of cleanups.splice(0)) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('lists and reads workspace text files while blocking ../outside, external symlinks, .env / private keys, and user deny rules', async () => {
    const outer = await createTempDir('kimi-plugin-ws-files-');
    cleanups.push(outer);
    const workspaceRoot = path.join(outer, 'workspace');
    const outsideDir = path.join(outer, 'outside');
    await mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
    await mkdir(path.join(workspaceRoot, 'docs'), { recursive: true });
    await mkdir(path.join(workspaceRoot, '.git'), { recursive: true });
    await mkdir(path.join(workspaceRoot, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(workspaceRoot, '.hidden'), { recursive: true });
    await mkdir(path.join(workspaceRoot, 'private'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    await writeFile(path.join(workspaceRoot, 'src', 'index.ts'), 'export const answer = 42;\n', 'utf8');
    await writeFile(path.join(workspaceRoot, 'docs', 'guide.md'), '# Guide\n', 'utf8');
    await writeFile(path.join(workspaceRoot, '.env.example'), 'PORT=3000\n', 'utf8');
    await writeFile(path.join(workspaceRoot, '.env'), 'SECRET_KEY=do-not-leak\n', 'utf8');
    await writeFile(path.join(workspaceRoot, '.env.local'), 'LOCAL_TOKEN=do-not-leak\n', 'utf8');
    await writeFile(path.join(workspaceRoot, 'id_rsa'), 'PRIVATE_SSH_KEY\n', 'utf8');
    await writeFile(path.join(workspaceRoot, '.git', 'config'), '[core]\n', 'utf8');
    await writeFile(path.join(workspaceRoot, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n', 'utf8');
    await writeFile(path.join(workspaceRoot, '.hidden', 'note.txt'), 'hidden note\n', 'utf8');
    await writeFile(path.join(workspaceRoot, 'private', 'vault.txt'), 'denied vault\n', 'utf8');
    await writeFile(path.join(outsideDir, 'secret.txt'), 'outside secret\n', 'utf8');

    await symlink(path.join(outsideDir, 'secret.txt'), path.join(workspaceRoot, 'escape-link.txt'));
    await symlink(path.join(outsideDir), path.join(workspaceRoot, 'escape-dir'));
    await symlink(path.join(workspaceRoot, '.env'), path.join(workspaceRoot, 'env-link.txt'));
    await symlink(path.join(workspaceRoot, 'docs', 'guide.md'), path.join(workspaceRoot, 'guide-link.md'));

    const denyRules = [
      { decision: 'deny' as const, scope: 'user' as const, pattern: 'Read(private/**)' },
      { decision: 'deny' as const, scope: 'user' as const, pattern: 'Glob(private/**)' },
    ];

    const listedDefault = await listPluginWorkspaceFiles({
      rootDir: workspaceRoot,
      rules: denyRules,
    });
    expect(listedDefault.files).toEqual(['docs/guide.md', 'guide-link.md', 'src/index.ts']);
    expect(listedDefault.truncated).toBe(false);

    const listedHidden = await listPluginWorkspaceFiles({
      rootDir: workspaceRoot,
      includeHidden: true,
      rules: denyRules,
    });
    expect(listedHidden.files).toEqual([
      '.env.example',
      '.hidden/note.txt',
      'docs/guide.md',
      'guide-link.md',
      'src/index.ts',
    ]);

    const listedFiltered = await listPluginWorkspaceFiles({
      rootDir: workspaceRoot,
      subPath: 'src',
      glob: '*.ts',
      maxEntries: 1,
      rules: denyRules,
    });
    expect(listedFiltered.files).toEqual(['src/index.ts']);

    const readOk = await readPluginWorkspaceText({
      rootDir: workspaceRoot,
      relativePath: 'src/index.ts',
      rules: denyRules,
    });
    expect(readOk).toEqual({
      path: 'src/index.ts',
      content: 'export const answer = 42;\n',
      sizeBytes: Buffer.byteLength('export const answer = 42;\n'),
    });

    const readEnvExample = await readPluginWorkspaceText({
      rootDir: workspaceRoot,
      relativePath: '.env.example',
      rules: denyRules,
    });
    expect(readEnvExample.content).toBe('PORT=3000\n');

    for (const blockedPath of [
      '../outside/secret.txt',
      path.join(outsideDir, 'secret.txt'),
      'escape-link.txt',
      'escape-dir/secret.txt',
      '.env',
      '.env.local',
      'id_rsa',
      'env-link.txt',
      '.git/config',
      'private/vault.txt',
    ]) {
      await expect(
        readPluginWorkspaceText({
          rootDir: workspaceRoot,
          relativePath: blockedPath,
          rules: denyRules,
        }),
      ).rejects.toMatchObject({
        name: 'PluginWorkspaceSecurityError',
        code: 'PERMISSION_DENIED',
      });
    }

    await expect(
      listPluginWorkspaceFiles({
        rootDir: workspaceRoot,
        subPath: '../outside',
        rules: denyRules,
      }),
    ).rejects.toBeInstanceOf(PluginWorkspaceSecurityError);

    await expect(
      listPluginWorkspaceFiles({
        rootDir: workspaceRoot,
        subPath: 'escape-dir',
        rules: denyRules,
      }),
    ).rejects.toBeInstanceOf(PluginWorkspaceSecurityError);

    await writeFile(path.join(workspaceRoot, 'large.txt'), 'X'.repeat(2048), 'utf8');
    await expect(
      readPluginWorkspaceText({
        rootDir: workspaceRoot,
        relativePath: 'large.txt',
        maxBytes: 512,
      }),
    ).rejects.toSatisfy((err: unknown) => isError2(err) && err.code === ErrorCodes.FS_TOO_LARGE);
  });

  engineTest(
    'queries structured Git status via workspace:git and rejects out-of-workspace cwd',
    async ({ model }) => {
      const outer = await createTempDir('kimi-plugin-ws-git-');
      cleanups.push(outer);
      const repoDir = path.join(outer, 'repo');
      const outsideDir = path.join(outer, 'outside-repo');
      await mkdir(path.join(repoDir, 'src'), { recursive: true });
      await mkdir(outsideDir, { recursive: true });

      await execFileAsync('git', ['init', '-b', 'feat/workspace-git'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Developer'], { cwd: repoDir });
      await writeFile(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });
      const headOut = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoDir });
      const expectedSha = headOut.stdout.trim();

      await writeFile(path.join(repoDir, 'README.md'), 'hello updated\n', 'utf8');
      await writeFile(path.join(repoDir, 'src', 'added.ts'), 'export const x = 1;\n', 'utf8');
      await execFileAsync('git', ['add', 'src/added.ts'], { cwd: repoDir });
      await writeFile(path.join(repoDir, 'untracked.txt'), 'draft\n', 'utf8');

      const agent = await openTestAgent({ model }, [], { cwd: repoDir });
      try {
        const gitService = new GitService(
          agent.get(IEnvironmentService),
          agent.get(IHostFileSystem),
        );
        const authorizedCwd = await resolveAuthorizedPluginWorkspaceRoot({
          primaryRoot: repoDir,
          allowedRoots: [repoDir],
        });
        const status = await getPluginWorkspaceGitStatus({
          rootDir: authorizedCwd,
          git: gitService,
        });

        expect(status.branch).toBe('feat/workspace-git');
        expect(status.headSha).toBe(expectedSha.slice(0, 7));
        expect(status.clean).toBe(false);
        expect(status.entries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: 'README.md', status: 'modified', staged: false }),
            expect.objectContaining({ path: 'src/added.ts', status: 'added', staged: true }),
            expect.objectContaining({ path: 'untracked.txt', status: 'untracked', staged: false }),
          ]),
        );

        await expect(
          resolveAuthorizedPluginWorkspaceRoot({
            primaryRoot: repoDir,
            allowedRoots: [repoDir],
            requestedCwd: outsideDir,
          }),
        ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      } finally {
        await agent.dispose();
      }
    },
  );

  engineTest(
    'preserves >5,000-char tool output when two PostToolUse plugins return appendToolOutput and awaits PostToolBatch before the next LLM request',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const tempRoot = await createTempDir('kimi-plugin-hooks-long-');
      cleanups.push(tempRoot);
      const kimiHome = path.join(tempRoot, 'home');
      const workDir = path.join(tempRoot, 'project');
      await mkdir(workDir, { recursive: true });

      const lintDir = await writeUiPluginDir(tempRoot, 'lint-checker', ['hooks:register']);
      const lspDir = await writeUiPluginDir(tempRoot, 'lsp-diagnostics', ['hooks:register']);

      const rawLongOutput = `${'A'.repeat(2400)}__MIDDLE_MARKER__${'B'.repeat(3200)}__TAIL_END__`;
      expect(rawLongOutput.length).toBeGreaterThan(5000);

      const agent = await openTestAgent(
        [
          execEnvServices({
            processRunner: createCommandRunner(rawLongOutput),
          }),
          appService(IBootstrapService, stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' })),
        ],
        { cwd: workDir },
        { model },
      );

      try {
        await agent.rpc.setPermission({ mode: 'auto' });
        const pluginService = agent.get(IPluginService);
        await pluginService.installPlugin({ source: lintDir, grantPermissions: true });
        await pluginService.installPlugin({ source: lspDir, grantPermissions: true });

        const hooksRunner = agent.get(IExternalHooksRunnerService);
        const governance = agent.get(IPluginUiGovernanceService);
        const seenPreviews: Array<{ pluginId: string; previewLength: number }> = [];
        const batchEntered = deferred();
        const batchRelease = deferred();

        const d1 = await hooksRunner.registerRuntimeHook!({
          id: 'conn1:hook-lint',
          pluginId: 'lint-checker',
          connectionId: 'conn1',
          event: 'PostToolUse',
          matcher: 'Bash',
          invoke: async (payload) => {
            const preview = typeof payload['tool_output'] === 'string' ? payload['tool_output'] : '';
            seenPreviews.push({ pluginId: 'lint-checker', previewLength: preview.length });
            return { appendToolOutput: '[lint-checker] 0 lint warnings' };
          },
        });

        const d2 = await hooksRunner.registerRuntimeHook!({
          id: 'conn1:hook-lsp',
          pluginId: 'lsp-diagnostics',
          connectionId: 'conn1',
          event: 'PostToolUse',
          matcher: 'Bash',
          invoke: async (payload) => {
            const preview = typeof payload['tool_output'] === 'string' ? payload['tool_output'] : '';
            seenPreviews.push({ pluginId: 'lsp-diagnostics', previewLength: preview.length });
            return {
              hookSpecificOutput: {
                appendToolOutput: '[lsp-diagnostics] TS2322 at src/index.ts:12',
              },
            };
          },
        });

        const dBatch = await hooksRunner.registerRuntimeHook!({
          id: 'conn1:hook-batch',
          pluginId: 'lsp-diagnostics',
          connectionId: 'conn1',
          event: 'PostToolBatch',
          invoke: async () => {
            batchEntered.resolve();
            await batchRelease.promise;
            return {
              additionalContext: 'Typecheck batch summary: fix TS2322 in src/index.ts before finishing.',
            };
          },
        });

        model.script(bash('pnpm check'), say('Fixed the type error.'));
        const promptPromise = agent.rpc.prompt({
          input: [{ type: 'text', text: 'Run check and inspect diagnostics.' }],
        });

        await batchEntered.promise;
        expect(model.requests('main')).toHaveLength(1);

        batchRelease.resolve();
        await promptPromise;
        await agent.get(IAgentLoopService).settled();

        expect(seenPreviews).toEqual([
          { pluginId: 'lint-checker', previewLength: 2000 },
          { pluginId: 'lsp-diagnostics', previewLength: 2000 },
        ]);

        const requests = model.requests('main');
        expect(requests).toHaveLength(2);
        const secondReq = requests[1]!;
        const toolResults = secondReq.texts('tool');
        expect(toolResults).toHaveLength(1);
        const fullDeliveredToolOutput = toolResults[0]!;
        expect(fullDeliveredToolOutput).toContain(rawLongOutput);
        expect(fullDeliveredToolOutput.endsWith(
          `${rawLongOutput}\n[lint-checker] 0 lint warnings\n[lsp-diagnostics] TS2322 at src/index.ts:12`,
        )).toBe(true);

        const remindersInSecondStep = secondReq.remindersSinceReply.join('\n');
        expect(remindersInSecondStep).toContain(
          'PostToolBatch hook additional context:\nTypecheck batch summary: fix TS2322 in src/index.ts before finishing.',
        );

        d1.dispose();
        d2.dispose();
        dBatch.dispose();

        const dSlowBatch = await hooksRunner.registerRuntimeHook!({
          id: 'conn1:hook-batch-timeout',
          pluginId: 'lsp-diagnostics',
          connectionId: 'conn1',
          event: 'PostToolBatch',
          timeoutMs: 60,
          invoke: () => new Promise(() => {}),
        });

        model.script(bash('pnpm check'), say('Completed despite slow hook.'));
        await agent.rpc.prompt({
          input: [{ type: 'text', text: 'Run check again.' }],
        });
        await agent.get(IAgentLoopService).settled();
        dSlowBatch.dispose();

        await governance.flush();
        const diag = await governance.readDiagnostics('lsp-diagnostics', 20);
        expect(diag.lines.some((line) => line.includes('[timeout]') && line.includes('PostToolBatch'))).toBe(
          true,
        );
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );

  engineTest(
    'runs final-step PostToolBatch and reports exact final step in Stop when toolDedupe repeat_breaker stops the turn',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      vi.stubEnv('KIMI_CODE_REPEAT_BREAKER', '1');
      const homeDir = await createTempDir('kimi-plugin-repeat-breaker-home-');
      const workDir = await createTempDir('kimi-plugin-repeat-breaker-work-');
      cleanups.push(homeDir, workDir);
      const pluginDir = await writeUiPluginDir(workDir, 'batch-tracker', ['hooks:register']);

      const agent = await openTestAgent(
        [
          execEnvServices({
            processRunner: createCommandRunner('same-out'),
          }),
          appService(
            IBootstrapService,
            stubBootstrap(homeDir, { [UI_PLUGINS_FLAG_ENV]: '1', KIMI_CODE_REPEAT_BREAKER: '1' }),
          ),
        ],
        { cwd: workDir },
        { model },
      );

      try {
        await agent.rpc.setPermission({ mode: 'auto' });
        const plugins = agent.get(IPluginService);
        const hooksRunner = agent.get(IExternalHooksRunnerService);
        await plugins.installPlugin({ source: pluginDir, grantPermissions: true });

        const batchSteps: number[] = [];
        const stopDone = deferred<number>();

        const dBatch = await hooksRunner.registerRuntimeHook!({
          id: 'conn-rb:batch',
          pluginId: 'batch-tracker',
          connectionId: 'conn-rb',
          event: 'PostToolBatch',
          invoke: async (input) => {
            batchSteps.push(Number(input['step']));
            return {};
          },
        });
        const dStop = await hooksRunner.registerRuntimeHook!({
          id: 'conn-rb:stop',
          pluginId: 'batch-tracker',
          connectionId: 'conn-rb',
          event: 'Stop',
          invoke: async (input) => {
            stopDone.resolve(Number(input['step']));
            return {};
          },
        });

        const repeatedCalls = Array.from({ length: 13 }, () => bash('echo loop'));
        model.script(...repeatedCalls);

        await agent.rpc.prompt({
          input: [{ type: 'text', text: 'Run repeated command.' }],
        });
        await agent.get(IAgentLoopService).settled();
        const stopStep = await stopDone.promise;

        expect(batchSteps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
        expect(stopStep).toBe(13);

        dBatch.dispose();
        dStop.dispose();
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );
});
