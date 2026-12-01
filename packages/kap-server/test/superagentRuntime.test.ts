import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bootstrap,
  describeSuperAgentError,
  IConfigService,
  IProjectService,
  ISuperAgentService,
  logSeed,
  resolveConfigPath,
  resolveLoggingConfig,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { removeTempHome } from './helpers/tempHome';

const CLIENT_IDENTITY = {
  productName: 'test-product',
  version: '0.0.0-test',
  platform: 'test_platform',
};

const homes: string[] = [];
const dirs: string[] = [];
const apps: Scope[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'superagent-runtime-home-'));
  homes.push(home);
  return home;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superagent-runtime-project-'));
  dirs.push(dir);
  return dir;
}

function superAgentEnv(): NodeJS.ProcessEnv {
  return { ...process.env, KIMI_CODE_EXPERIMENTAL_SUPERAGENT: '1' };
}

async function boot(home: string, cwd: string): Promise<Scope> {
  const env = superAgentEnv();
  const { app } = bootstrap(
    {
      homeDir: home,
      configPath: resolveConfigPath({ homeDir: home }),
      cwd,
      env,
      clientIdentity: CLIENT_IDENTITY,
    },
    logSeed(resolveLoggingConfig({ homeDir: home, env })),
  );
  apps.push(app);
  return app;
}

async function disposeApp(app: Scope): Promise<void> {
  const index = apps.indexOf(app);
  if (index >= 0) apps.splice(index, 1);
  app.dispose();
  await app.instantiation.disposeAsync();
}

async function writeConfig(home: string, lines: readonly string[]): Promise<void> {
  await writeFile(join(home, 'config.toml'), `${lines.join('\n')}\n`, 'utf8');
}

afterEach(async () => {
  for (const app of apps.splice(0)) await disposeApp(app);
  for (const home of homes.splice(0)) await removeTempHome(home);
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20 })),
  );
});

describe('superagent runtime startup', () => {
  it('starts from the cwd project without a pre-existing project instance', async () => {
    const home = await tempHome();
    const projectDir = await tempDir();
    const app = await boot(home, projectDir);
    const service = app.accessor.get(ISuperAgentService);

    await service.start();

    const status = service.status();
    expect(status.started).toBe(true);
    expect(status.sources).toBe(1);
    expect(service.workspace.root).toBe(projectDir);
    expect(status.workspaceId).toBe(service.workspace.workspaceId);

    await service.stop();
    expect(service.status().started).toBe(false);
  });

  it('starts when the configured project is materialized after boot', async () => {
    const projectDir = await tempDir();
    const probe = await boot(await tempHome(), projectDir);
    const projectId = (await probe.accessor.get(IProjectService).resolveImplicit(projectDir)).id;
    await disposeApp(probe);

    const home = await tempHome();
    const otherDir = await tempDir();
    await writeConfig(home, [
      '[superagent]',
      `workspace_id = "${projectId}"`,
      'accept_mode = "observe"',
    ]);
    const app = await boot(home, otherDir);
    const service = app.accessor.get(ISuperAgentService);

    const firstError = await service.start().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(firstError).toBeInstanceOf(Error);
    expect(describeSuperAgentError(firstError)).toContain('superagent.no_workspace');
    expect(service.status().started).toBe(false);

    await app.accessor.get(IProjectService).resolveImplicit(projectDir);
    await service.ensureStarted();

    expect(service.status().started).toBe(true);
    expect(service.status().workspaceId).toBe(projectId);

    await service.stop();
  });

  it('applies a changed allowed list and accept mode on the next start', async () => {
    const home = await tempHome();
    const projectDir = await tempDir();
    await writeConfig(home, [
      '[superagent]',
      'accept_mode = "observe"',
      'allowed = ["alice"]',
    ]);
    const app = await boot(home, projectDir);
    const service = app.accessor.get(ISuperAgentService);
    const config = app.accessor.get(IConfigService);

    await service.start();
    expect(service.policy().acceptMode).toBe('observe');
    expect(service.policy().sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['alice']);

    await writeConfig(home, ['[superagent]', 'accept_mode = "auto"', 'allowed = ["bob"]']);
    await config.reload();
    await service.stop();
    await service.start();

    expect(service.policy().acceptMode).toBe('auto');
    expect(service.policy().sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['bob']);

    await service.stop();
  });

  it('resets a patched policy back to the configured one', async () => {
    const home = await tempHome();
    const projectDir = await tempDir();
    await writeConfig(home, ['[superagent]', 'accept_mode = "observe"', 'allowed = ["alice"]']);
    const app = await boot(home, projectDir);
    const service = app.accessor.get(ISuperAgentService);
    const config = app.accessor.get(IConfigService);
    await service.start();

    const api = await service.updatePolicy({
      ...service.policy(),
      acceptMode: 'auto',
      sources: {},
    });
    expect(api.version.startsWith('api@')).toBe(true);
    expect(service.policy().acceptMode).toBe('auto');
    expect(service.policy().sources['inbox']).toBeUndefined();

    const reset = await service.resetPolicy();
    expect(reset.version.startsWith('config@')).toBe(true);
    expect(service.policy().acceptMode).toBe('observe');
    expect(service.policy().sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['alice']);

    const again = await service.resetPolicy();
    expect(again.version).toBe(reset.version);

    await writeConfig(home, ['[superagent]', 'accept_mode = "auto"', 'allowed = ["bob"]']);
    await config.reload();
    await service.resetPolicy();
    expect(service.policy().acceptMode).toBe('auto');
    expect(service.policy().sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['bob']);

    await service.stop();
  });

  it('passes the configured timings to the engine settings', async () => {
    const home = await tempHome();
    const projectDir = await tempDir();
    await writeConfig(home, [
      '[superagent]',
      'attention_ttl_ms = 1500',
      'worker_inactive_ms = 2500',
      'source_stale_ms = 3500',
    ]);
    const app = await boot(home, projectDir);
    const service = app.accessor.get(ISuperAgentService);

    await service.start();
    const settings = service.runtime.engine.settingsSnapshot();
    expect(settings.attentionTtlMs).toBe(1500);
    expect(settings.workerInactiveMs).toBe(2500);
    expect(settings.sourceStaleMs).toBe(3500);

    await service.stop();
  });
});
