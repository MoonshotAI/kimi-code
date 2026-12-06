import { afterAll, afterEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';
/**
 * Scenario: v2 wiring — the harness talks to the in-process agent-core-v2
 * engine (klient memory transport) instead of the v1 KimiCore RPC pair.
 * Responsibilities: v2-client behaviors the v1↔v2 parity gate does not
 * compare (engine telemetry forwarding, host request headers, the Windows
 * Git Bash probe, workspace trust, the config write cascade, deleteSession,
 * foldAgentWireReplay).
 * Wiring: real v2 engine bootstrapped on a temp KIMI_CODE_HOME; remote provider calls are stubbed.
 * Run: pnpm exec vitest run test/sdk-rpc-client-v2.test.ts
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, win32 } from 'node:path';
import { join } from 'pathe';
import { promisify } from 'node:util';

import { createGitRepository, createGitWorktree, slashPathOf, type GitWorktreeLayout } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say } from '@moonshot-ai/testkit/model';

import {
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  Error2,
  getLiveSessionById,
  HostProcessError,
  IAgentIdentity,
  IAgentChangeNotifierService,
  IAgentContextMemoryService,
  IAgentTodoService,
  IAgentLifecycleService,
  IAgentOperationService,
  IAgentProfileService,
  IAgentConversationUndoService,
  IAgentFullCompactionService,
  IAgentPluginCommandService,
  IAgentPromptChannel,
  IAgentSkillService,
  IAgentToolActivationService,
  IAgentToolRegistryService,
  INotifyUserTool,
  IAtomicDocumentStore,
  IConfigService,
  ISessionContext,
  ISessionBtwService,
  IAgentTowerService,
  IHostEnvironment,
  IHostRequestHeaders,
  IMcpManagementService,
  IMcpOAuthService,
  ISessionMcpHandle,
  ISessionManager,
  ISessionLockService,
  IProjectInstanceManager,
  IEnvironmentService,
  IProjectService,
  MAIN_AGENT_ID,
  OsProcessErrors,
  WorktreeErrors,
  APIProviderRateLimitError,
  APIStatusError,
} from '@moonshot-ai/agent-core-v2';

import { CapabilityService } from '@moonshot-ai/agent-core-v2';
import { ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import { ISessionAgentProfileCatalog } from '@moonshot-ai/agent-core-v2';
import { attachmentFileSource } from '@moonshot-ai/agent-core-v2/agent/tools/fileReadSource';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2';
import { HostProcessService } from '@moonshot-ai/agent-core-v2';
import { FakeEnvironment } from '@moonshot-ai/agent-core-v2/environment/fakeEnvironment';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';

import { McpOAuthService as McpOAuthServiceV2 } from '@moonshot-ai/agent-core-v2/mcpCore/oauth/service';
import { TowerStore } from '@moonshot-ai/agent-core-v2/features/tower/protocol/store';

import { TEST_IDENTITY } from './test-identity';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '@moonshot-ai/agent-core-v2/app/kosongConfig/modelsDevUpstream';
import {
  FileTokenStorage,
  resolveKimiCodeOAuthRef,
  resolveKimiTokenStorageName,
} from '@moonshot-ai/kimi-code-oauth';

import {
  buildDaemonFileUrl,
  createKimiHarness,
  ErrorCodes,
  fromKimiErrorPayload,
  isDaemonFileUrl,
  isKimiError,
  KIMI_ERROR_INFO,
  KimiHarness,
  limitAgentReplayByTurns,
  SDKRpcClientBase,
  SDKRpcClientV2,
  Session,
  toKimiErrorPayload,
  type Event,
  type WorktreeCreateEvent,
} from '#/index';
import { foldAgentWireReplay } from '#/v2/resume-replay';

import { setEnv, restoreEnvs, setGlobal, restoreGlobals } from './helpers/stubs';
import { waitForAssertion, waitUntil } from './helpers/waitFor';
import { recordingTelemetry, type TelemetryRecord } from './telemetry';

function rejectingHostEnvironment(): IHostEnvironment {
  const ready = Promise.reject(
    new HostProcessError(
      OsProcessErrors.codes.SHELL_GIT_BASH_NOT_FOUND,
      'Git Bash missing (stubbed)',
      {
        details: { candidates: ['C:\\Program Files\\Git\\bin\\bash.exe'] },
      },
    ),
  );
  ready.catch(() => undefined);
  return {
    _serviceBrand: undefined,
    osKind: 'Windows',
    osArch: 'x64',
    osVersion: 'test',
    shellName: 'bash',
    shellPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    pathClass: 'win32',
    homeDir: tmpdir(),
    ready,
  };
}

type ToolDef = { inputSchema?: { '~standard'?: unknown } };

function materializeSchemas<T>(tools: readonly T[]): T[] {
  return structuredClone(
    tools.map((tool) => {
      const schema = (tool as ToolDef).inputSchema;
      void schema?.['~standard'];
      return tool;
    }),
  );
}

const tempDirs: string[] = [];

afterEach(async () => {
  resetModelsDevUpstreamForTest();
  // The read-model mirror/query-store close asynchronously on dispose; await
  // the drains so the rm below never races their final flush (ENOTEMPTY).
  await drainSessionIndexMirror();
  await drainQueryStoreDisposals();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 100 }).catch(
      () => undefined,
    );
  }
});

function stubProcessPlatform(platform: NodeJS.Platform): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  return () => {
    if (descriptor !== undefined) {
      Object.defineProperty(process, 'platform', descriptor);
    }
  };
}

function trustWorkspaceForTest(): () => void {
  const previous = process.env['KIMI_CODE_TRUST_WORKSPACE'];
  process.env['KIMI_CODE_TRUST_WORKSPACE'] = '1';
  return () => {
    if (previous === undefined) delete process.env['KIMI_CODE_TRUST_WORKSPACE'];
    else process.env['KIMI_CODE_TRUST_WORKSPACE'] = previous;
  };
}

function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the call to reject');
    },
    (error: unknown) => error,
  );
}

function hostForm(path: string, base: string): string {
  return process.platform === 'win32' ? win32.resolve(base, path).replaceAll('\\', '/') : path;
}

const canSymlink = (() => {
  try {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-symlink-probe-'));
    try {
      symlinkSync(join(dir, 'target'), join(dir, 'link'));
      return true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    return false;
  }
})();

async function makeHarness(): Promise<{ harness: KimiHarness; homeDir: string }> {
  const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
  tempDirs.push(homeDir);
  return { harness: createKimiHarness({ homeDir, identity: TEST_IDENTITY }), homeDir };
}

/** Whether the persisted session directory exists under `<home>/sessions/<bucket>/<id>`. */
async function sessionDirExists(homeDir: string, sessionId: string): Promise<boolean> {
  let buckets: readonly string[];
  try {
    buckets = await readdir(join(homeDir, 'sessions'));
  } catch {
    return false;
  }
  for (const bucket of buckets) {
    try {
      await readdir(join(homeDir, 'sessions', bucket, sessionId));
      return true;
    } catch {
      // Not under this bucket.
    }
  }
  return false;
}

/** The persisted session directory under `<home>/sessions/<bucket>/<id>`. */
async function findSessionDir(homeDir: string, sessionId: string): Promise<string> {
  for (const bucket of await readdir(join(homeDir, 'sessions'))) {
    const candidate = join(homeDir, 'sessions', bucket, sessionId);
    try {
      await readdir(candidate);
      return candidate;
    } catch {
      // Not under this bucket.
    }
  }
  throw new Error(`no persisted directory found for session ${sessionId}`);
}

describe('SDKRpcClientV2 (agent-core-v2 wiring)', () => {
  it('forwards process-stop authorization through harness and session capability installs', async () => {
    const status = {
      id: 'kimi-cu' as const,
      displayName: 'Kimi Computer Use',
      description: 'Computer operations on Windows',
      supported: true,
      state: 'partial' as const,
      steps: [],
      install: { running: false, confirmationRequired: 'stop-processes' as const },
    };
    const install = spyOn(CapabilityService.prototype, 'installCapability').mockResolvedValue(
      status,
    );
    const { harness, homeDir } = await makeHarness();
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const session = new Session({ id: 'capability-test', workDir: homeDir, rpc: client });
    try {
      for (const api of [harness, session]) {
        expect(await api.installCapability('kimi-cu')).toMatchObject({
          install: { confirmationRequired: 'stop-processes' },
        });
        expect(install).toHaveBeenLastCalledWith('kimi-cu', undefined);
        await api.installCapability('kimi-cu', { stopRunningProcesses: true });
        expect(install).toHaveBeenLastCalledWith('kimi-cu', { stopRunningProcesses: true });
      }
    } finally {
      install.mockRestore();
      await client.close();
      await harness.close();
    }
  });

  it('loads explicit agent files for native print sessions', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-print-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-print-work-'));
    tempDirs.push(homeDir, workDir);
    const agentFile = join(homeDir, 'reviewer.md');
    await writeFile(agentFile, '---\nname: print-reviewer\ndescription: Reviews code.\n---\n\nReview the project.\n');
    await writeFile(join(homeDir, 'config.toml'), runtimeConfigToml('/remote/work'));
    const client = new SDKRpcClientV2({
      homeDir,
      identity: TEST_IDENTITY,
      agentFiles: [agentFile],
    });
    try {
      const session = await client.engineAccessor.get(ISessionManager).create({
        workDir,
        mainAgentBinding: { profile: 'print-reviewer' },
      });
      expect(await client.getStatus({ sessionId: session.id })).toMatchObject({ model: 'stub' });
    } finally {
      await client.close();
    }
  });

  it('exposes the validated environment binding through Session', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const session = await harness.createSession({ id: 'ses_environment', workDir });
    try {
      const binding = await session.getEnvironment();
      expect(binding.environmentId).toBe('local');
      expect(binding).toEqual({ environmentId: 'local' });
      expect(await session.getEnvironment()).toEqual(binding);
    } finally {
      await harness.close();
    }
  });

  it('keeps an explicit local cwd on the session the next session inherits', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-local-cwd-work-'));
    const sessionDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-local-cwd-session-'));
    tempDirs.push(workDir, sessionDir);
    const session = await harness.createSession({
      id: 'ses_local_cwd',
      workDir,
      environmentId: 'local',
      environmentCwd: sessionDir,
    });
    try {
      expect(await session.getEnvironment()).toEqual({ environmentId: 'local', cwd: slashPathOf(sessionDir) });
    } finally {
      await harness.close();
    }
  });

  function runtimeConfigToml(defaultCwd: string): string {
    return [
      'default_model = "stub"',
      '',
      '[providers.stub]',
      'type = "openai"',
      'base_url = "http://127.0.0.1:9999"',
      'api_key = "stub"',
      '',
      '[models.stub]',
      'provider = "stub"',
      'model = "stub"',
      'max_context_size = 1000',
      '',
      '[environments.fake-box]',
      'type = "ssh"',
      'host = "fake-box"',
      `defaultCwd = ${JSON.stringify(defaultCwd)}`,
      '',
    ].join('\n');
  }

  // A declared `[environments.*]` entry requires an absolute POSIX cwd, while the
  // fake remote below stands in for one with the local filesystem, so its cwd has
  // to be a real host directory. Both cannot hold on Windows.
  const posixHostIt = process.platform === 'win32' ? it.skip : it;

  async function makeEnvironmentHarness(options: { readonly defaultCwd?: string } = {}): Promise<{ harness: KimiHarness; client: SDKRpcClientV2; homeDir: string }> {
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), runtimeConfigToml(options.defaultCwd ?? '/remote/work'), 'utf-8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const harness = new KimiHarness(client, {
      identity: client.identity,
      homeDir: client.homeDir,
      configPath: client.configPath,
      auth: client.auth,
      telemetry: client.telemetry,
      ensureConfigFile: () => client.ensureConfigFile(),
      onClose: () => client.close(),
    });
    return { harness, client, homeDir };
  }

  async function attachFakeBoxEnvironment(client: SDKRpcClientV2, hostInfo: { homeDir?: string } = {}) {
    // The constructor attaches the real remote-exec provider, which owns every
    // declared environment as a placeholder; retire it so the fake provider can
    // register the same environment id.
    const attached = await (client as unknown as {
      remoteEnvironmentProvider: Promise<{ dispose(): void | Promise<void> } | undefined>;
    }).remoteEnvironmentProvider;
    await attached?.dispose();
    return client.engineAccessor.get(IEnvironmentService).addProvider({
      id: 'fake-box-provider',
      attach: async (host) => {
        const fake = new FakeEnvironment(
          { environmentId: 'fake-box', generation: 'fake-generation' },
          { capabilities: ['fs', 'process'], host: hostInfo },
        );
        const environment = Object.assign(fake, {
          fs: new HostFileSystem(),
          process: new HostProcessService(),
        });
        const registration = host.registerEnvironment(environment);
        return { dispose: () => registration.remove() };
      },
    });
  }

  it.each([
    {
      name: 'a valid default next to an invalid entry',
      config: '[environments]\ndefault = "good"\n\n[environments.good]\ntype = "ssh"\nhost = "example.com"\ndefault_cwd = "/remote/work"\n\n[environments.bad]\ntype = "ssh"\n',
      readFailure: false,
    },
    {
      name: 'an invalid default reference',
      config: '[environments]\ndefault = "missing"\n',
      readFailure: false,
    },
    {
      name: 'malformed TOML',
      config: '[environments\n',
      readFailure: true,
    },
  ])('creates and resumes sessions with $name', async ({ config, readFailure }) => {
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-invalid-env-work-'));
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-invalid-env-home-'));
    tempDirs.push(workDir, homeDir);
    await writeFile(join(homeDir, 'config.toml'), config, 'utf-8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const harness = new KimiHarness(client, {
      identity: client.identity,
      homeDir: client.homeDir,
      configPath: client.configPath,
      auth: client.auth,
      telemetry: client.telemetry,
      ensureConfigFile: () => client.ensureConfigFile(),
      onClose: () => client.close(),
    });
    try {
      const implicit = await harness.createSession({ workDir });
      expect(implicit.id).not.toBe('');
      await implicit.close();
      const resumed = await harness.resumeSession({ id: implicit.id });
      expect(resumed.id).toBe(implicit.id);

      const local = await client.engineAccessor.get(ISessionManager).create({ workDir, environmentId: 'local' });
      expect(local.id).not.toBe('');
      expect(client.engineAccessor.get(IConfigService).diagnostics()).toContainEqual(
        expect.objectContaining({ severity: readFailure ? 'error' : 'warning' }),
      );
    } finally {
      await harness.close();
      restoreEnvs();
    }
  });

  posixHostIt('resolves creation defaults without creating a session', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-default-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-default-target-'));
    tempDirs.push(workDir, remoteDir);
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      await client.engineAccessor.get(IConfigService).set('environments', { default: 'fake-box' });
      expect(await harness.resolveSessionEnvironment({ workDir })).toEqual({ environmentId: 'fake-box', cwd: remoteDir });
      expect(await harness.resolveSessionEnvironment({ workDir, environmentId: 'local' })).toEqual({ environmentId: 'local', cwd: undefined });
      expect(await harness.resolveSessionEnvironment({
        workDir,
        environmentId: 'local',
        environmentCwd: workDir,
      })).toEqual({ environmentId: 'local', cwd: workDir });
      expect(client.engineAccessor.get(ISessionManager).list()).toHaveLength(0);
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  posixHostIt('resolves relative additional directories against the same remote cwd on cold resume', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-resume-local-'));
    const target = await mkdtemp(join(tmpdir(), 'kimi-sdk-resume-target-'));
    const remoteDir = join(target, 'project');
    const sharedDir = join(target, 'shared');
    tempDirs.push(workDir, target);
    await mkdir(remoteDir); await mkdir(sharedDir);
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box', additionalDirs: ['../shared'] });
      await session.close();
      const restored = await harness.resumeSession({ id: session.id, additionalDirs: ['../shared'] });
      expect(restored.summary?.workDir).toBe(workDir);
      expect(restored.summary?.additionalDirs).toContain(sharedDir);
      expect(await restored.getEnvironment()).toMatchObject({ environmentId: 'fake-box', cwd: remoteDir });
      expect(getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionContext).cwd).toBe(workDir);
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  posixHostIt('keeps remote AGENTS.md change notifications on the session workdir across reloads', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-agents-local-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-agents-remote-'));
    const remoteHome = await mkdtemp(join(tmpdir(), 'kimi-sdk-agents-home-'));
    tempDirs.push(workDir, remoteDir, remoteHome);
    const remoteAgentsMd = join(remoteDir, 'AGENTS.md');
    const remotePersonalAgentsMd = join(remoteHome, '.agents', 'AGENTS.md');
    await writeFile(join(workDir, 'AGENTS.md'), 'local project');
    await writeFile(remoteAgentsMd, 'remote v1');
    await mkdir(join(remoteHome, '.agents'));
    await writeFile(remotePersonalAgentsMd, 'remote personal');
    const { harness, client, homeDir } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    await writeFile(join(homeDir, 'AGENTS.md'), 'local personal');
    const provider = await attachFakeBoxEnvironment(client, { homeDir: remoteHome });
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box' });
      const main = () => getLiveSessionById(client.engineAccessor, session.id)!.accessor
        .get(IAgentLifecycleService)
        .handleOf(MAIN_AGENT_ID)!;
      const changeMessages = () => main().accessor.get(IAgentContextMemoryService).get()
        .filter((message) => message.origin?.kind === 'injection' && message.origin.variant === 'agents_md_change')
        .map((message) => message.content.map((part) => part.type === 'text' ? part.text : '').join(''));
      const prompt = main().accessor.get(IAgentProfileService).getSystemPrompt();
      expect(prompt).toContain('remote v1');
      expect(prompt).toContain('local personal');
      expect(prompt).not.toContain('local project');
      expect(prompt).not.toContain('remote personal');

      await harness.reloadSession({ id: session.id });
      expect(changeMessages()).toEqual([]);

      await writeFile(remoteAgentsMd, 'remote v2');
      await harness.reloadSession({ id: session.id });
      expect(changeMessages()).toHaveLength(1);
      const message = changeMessages()[0]!;
      expect(message).toContain(`- ${remoteAgentsMd}\n`);
      expect(message).not.toContain('(deleted)');
      expect(message).not.toContain(join(workDir, 'AGENTS.md'));
      expect(message).not.toContain(remotePersonalAgentsMd);
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  posixHostIt('keeps launch-directory project agents out of remote sessions, which read only user agents', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-profiles-local-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-profiles-remote-'));
    tempDirs.push(workDir, remoteDir);
    const agentMd = (name: string): string => `---\nname: ${name}\ndescription: ${name} agent\n---\n\nYou are ${name}.\n`;
    await mkdir(join(workDir, '.kimi-code', 'agents'), { recursive: true });
    await writeFile(join(workDir, '.kimi-code', 'agents', 'launch-project.md'), agentMd('launch-project'));
    await mkdir(join(remoteDir, '.kimi-code', 'agents'), { recursive: true });
    await writeFile(join(remoteDir, '.kimi-code', 'agents', 'remote-project.md'), agentMd('remote-project'));
    const { harness, client, homeDir } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    await mkdir(join(homeDir, 'agents'), { recursive: true });
    await writeFile(join(homeDir, 'agents', 'personal.md'), agentMd('personal'));
    const provider = await attachFakeBoxEnvironment(client);
    try {
      const local = await harness.createSession({ workDir, environmentId: 'local' });
      const remote = await harness.createSession({ workDir, environmentId: 'fake-box' });
      const profileNames = (sessionId: string): string[] => getLiveSessionById(client.engineAccessor, sessionId)!.accessor
        .get(ISessionAgentProfileCatalog)
        .list()
        .map((profile) => profile.name);

      expect(profileNames(local.id)).toEqual(expect.arrayContaining(['launch-project', 'personal']));
      expect(profileNames(remote.id)).toContain('personal');
      expect(profileNames(remote.id)).not.toContain('launch-project');
      expect(profileNames(remote.id)).not.toContain('remote-project');
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  posixHostIt('persists the creation binding in session meta and fails resume loudly when the environment cannot connect', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-meta-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-meta-remote-'));
    tempDirs.push(workDir, remoteDir);
    const { harness, client, homeDir } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      await expect(harness.createSession({ workDir, environmentId: 'fake-box', environmentCwd: join(remoteDir, 'missing') })).rejects.toMatchObject({
        code: 'environment.invalid_cwd',
      });
      const session = await harness.createSession({ workDir, environmentId: 'fake-box', model: 'stub' });
      const meta = JSON.parse(await readFile(join(await findSessionDir(homeDir, session.id), 'state.json'), 'utf-8'));
      expect(meta).toMatchObject({ environmentId: 'fake-box', environmentCwd: remoteDir, cwd: workDir });
      await client.engineAccessor.get(ISessionManager).close(session.id);
      const fake = client.engineAccessor.get(IEnvironmentService).current('fake-box') as FakeEnvironment;
      fake.setStatus('disconnected');
      Object.assign(fake, { connect: async () => { throw new Error('ssh unreachable'); } });
      await expect(client.engineAccessor.get(ISessionManager).resume(session.id)).rejects.toMatchObject({
        code: 'environment.unavailable',
        message: expect.stringContaining('ssh unreachable'),
      });
      expect(getLiveSessionById(client.engineAccessor, session.id)).toBeUndefined();
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  it('resumes an explicit local cwd from session metadata', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-local-resume-work-'));
    const sessionDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-local-resume-cwd-'));
    tempDirs.push(workDir, sessionDir);
    const { harness } = await makeHarness();
    const created = await harness.createSession({
      workDir,
      environmentId: 'local',
      environmentCwd: sessionDir,
    });
    try {
      await created.close();
      const restored = await harness.resumeSession({ id: created.id });
      expect(await restored.getEnvironment()).toEqual({ environmentId: 'local', cwd: slashPathOf(sessionDir) });
    } finally {
      await harness.close();
    }
  });

  posixHostIt('keeps attached originals readable in remote sessions, forks and cold resumes without staging files', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-attachment-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-attachment-target-'));
    tempDirs.push(workDir, remoteDir);
    const { harness, client, homeDir } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    const bytes = Buffer.from('original-image-bytes');
    const read = async (sessionId: string, reference: string) => {
      const store = getLiveSessionById(client.engineAccessor, sessionId)!.accessor.get(ISessionMediaStore);
      return (await attachmentFileSource(reference, store)).readBytes();
    };
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box' });
      const reference = await session.attachFile(bytes, { name: 'original.png', mimeType: 'image/png' });
      expect(reference).toMatch(/^kimi-file:\/\/f_attachment_/);
      expect(await read(session.id, reference)).toEqual(bytes);
      const fork = await harness.forkSession({ id: session.id });
      expect(await read(fork.id, reference)).toEqual(bytes);
      await client.engineAccessor.get(IAtomicDocumentStore).set('', 'session_index.jsonl', {
        sessionId: session.id,
        sessionDir: await findSessionDir(homeDir, session.id),
        workDir: remoteDir,
      });
      await session.close();
      await harness.resumeSession({ id: session.id });
      expect(await read(session.id, reference)).toEqual(bytes);
      expect(getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionContext).cwd).toBe(workDir);
      await fork.close();
      const restoredFork = await harness.resumeSession({ id: fork.id });
      expect(getLiveSessionById(client.engineAccessor, restoredFork.id)!.accessor.get(ISessionContext).cwd).toBe(workDir);
    } finally {
      await provider.dispose(); await harness.close(); restoreEnvs();
    }
  });

  function stubGatedFakeBoxAttach(): { release(): void; restore(): void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = jest
      .spyOn(RemoteEnvironmentProviderFactory.prototype, 'attach')
      .mockImplementation(async (host) => {
        await gate;
        const fake = new FakeEnvironment(
          { environmentId: 'fake-box', generation: 'fake-generation' },
          { capabilities: ['fs', 'process'] },
        );
        const environment = Object.assign(fake, {
          fs: new HostFileSystem(),
          process: new HostProcessService(),
        });
        const registration = host.registerEnvironment(environment);
        return { dispose: () => registration.remove() };
      });
    return { release, restore: () => spy.mockRestore() };
  }

  posixHostIt('waits for the remote environment provider attach before resuming a remote-bound session', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-race-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-race-remote-'));
    tempDirs.push(workDir, remoteDir);
    const { harness, client, homeDir } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    let sessionId: string;
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box' });
      sessionId = session.id;
      await client.engineAccessor.get(ISessionManager).close(sessionId);
    } finally {
      await provider.dispose();
      await harness.close();
    }

    const gated = stubGatedFakeBoxAttach();
    const freshClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      let settled = false;
      const resumePromise = freshClient.resumeSession({ id: sessionId }).then(
        (summary) => {
          settled = true;
          return summary;
        },
        (error: unknown) => {
          settled = true;
          throw error;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);
      gated.release();
      await resumePromise;
      expect(await freshClient.getEnvironment({ sessionId })).toMatchObject({
        environmentId: 'fake-box',
        cwd: remoteDir,
      });
    } finally {
      gated.restore();
      await freshClient.close();
      restoreEnvs();
    }
  });

  it('reports global MCP authorization without probing when verify is false', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const implicitOAuthUrl = 'https://implicit-oauth.example.test/mcp';
    const authorizedUrl = 'https://authorized.example.test/mcp';
    const requiredUrl = 'https://required.example.test/mcp';
    await writeFile(
      join(homeDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          stdio: { command: 'local-command' },
          plain: { transport: 'http', url: 'https://plain.example.test/mcp' },
          detected: { transport: 'http', url: implicitOAuthUrl },
          sse: { transport: 'sse', url: implicitOAuthUrl },
          'sse-oauth': { transport: 'sse', url: implicitOAuthUrl, auth: 'oauth' },
          bearer: {
            transport: 'http',
            url: 'https://bearer.example.test/mcp',
            bearerTokenEnvVar: 'EXAMPLE_MCP_TOKEN',
          },
          'oauth-required': {
            transport: 'http',
            url: requiredUrl,
            auth: 'oauth',
          },
          'oauth-authorized': {
            transport: 'http',
            url: authorizedUrl,
            auth: 'oauth',
          },
        },
      }),
      'utf-8',
    );
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const oauth = client.engineAccessor.get(IMcpOAuthService);

    try {
      await client.engineAccessor.get(IAgentIdentity).resolved();
      await oauth
        .getProvider('oauth-authorized', authorizedUrl)
        .saveTokens({ access_token: 'test-access-token', token_type: 'Bearer' });
      await oauth
        .getProvider('sse', implicitOAuthUrl)
        .saveTokens({ access_token: 'stale-sse-token', token_type: 'Bearer' });

      await expect(client.listGlobalMcpServerAuthStatuses({ verify: false })).resolves.toEqual([
        { name: 'stdio', authStatus: 'not-applicable' },
        { name: 'plain', authStatus: 'not-applicable' },
        { name: 'detected', authStatus: 'not-applicable' },
        { name: 'sse', authStatus: 'not-applicable' },
        { name: 'sse-oauth', authStatus: 'oauth-required' },
        { name: 'bearer', authStatus: 'bearer-token' },
        { name: 'oauth-required', authStatus: 'oauth-required' },
        { name: 'oauth-authorized', authStatus: 'oauth-authorized' },
      ]);

      await oauth
        .getProvider('oauth-required', requiredUrl)
        .saveTokens({ access_token: 'new-test-access-token', token_type: 'Bearer' });
      await oauth.invalidate('oauth-authorized', authorizedUrl, 'tokens');

      await expect(client.listGlobalMcpServerAuthStatuses({ verify: false })).resolves.toEqual([
        { name: 'stdio', authStatus: 'not-applicable' },
        { name: 'plain', authStatus: 'not-applicable' },
        { name: 'detected', authStatus: 'not-applicable' },
        { name: 'sse', authStatus: 'not-applicable' },
        { name: 'sse-oauth', authStatus: 'oauth-required' },
        { name: 'bearer', authStatus: 'bearer-token' },
        { name: 'oauth-required', authStatus: 'oauth-authorized' },
        { name: 'oauth-authorized', authStatus: 'oauth-required' },
      ]);
    } finally {
      await client.close();
    }
  }, 15_000);

  it('preserves backend messages verbatim and recognizes a rate-limit status error', () => {
    const rateLimit = new APIProviderRateLimitError('backend stream rate limit', 'req-stream', null);
    expect(toKimiErrorPayload(rateLimit)).toMatchObject({
      code: ErrorCodes.PROVIDER_RATE_LIMIT,
      message: 'backend stream rate limit',
      details: { statusCode: 429, requestId: 'req-stream' },
      retryable: true,
    });

    const message = '<html><title>Backend title</title><body>Backend body</body></html>\r\n';

    expect(toKimiErrorPayload(new APIStatusError(502, message, true))).toMatchObject({
      code: 'provider.api_error',
      message: 'Backend title',
      name: 'APIStatusError',
      details: { statusCode: 502 },
      retryable: true,
    });
  });

  it('restates engine MCP management Error2s as KimiError, undeclared codes as internal', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      const management = client.engineAccessor.get(IMcpManagementService);
      const listSpy = jest.spyOn(management, 'listServers');
      const captureRejection = async (promise: Promise<unknown>): Promise<unknown> => {
        try {
          await promise;
        } catch (error) {
          return error;
        }
        return expect.unreachable('expected the call to reject');
      };
      try {
        // A declared engine code keeps its identity across the restate: the
        // SDK throws the same class v1 throws, and the payload serializer
        // accepts the code.
        listSpy.mockRejectedValueOnce(
          new Error2('mcp.oauth_failed', 'OAuth flow timed out', {
            details: { flowId: 'flow-1' },
          }),
        );
        const oauthError = await captureRejection(client.listGlobalMcpServers());
        expect(isKimiError(oauthError)).toBe(true);
        expect(oauthError).toMatchObject({
          code: 'mcp.oauth_failed',
          message: 'OAuth flow timed out',
          details: { flowId: 'flow-1' },
        });
        expect(toKimiErrorPayload(oauthError)).toMatchObject({
          code: 'mcp.oauth_failed',
          message: 'OAuth flow timed out',
        });

        // A code this build's registry does not declare (a newer engine than
        // the pinned SDK) restates as `internal` instead of minting an
        // undeclared KimiError code the serializer would reject.
        listSpy.mockRejectedValueOnce(
          new Error2('mcp.future_code' as never, 'from a newer engine'),
        );
        const unknownError = await captureRejection(client.listGlobalMcpServers());
        expect(isKimiError(unknownError)).toBe(true);
        expect(unknownError).toMatchObject({
          code: ErrorCodes.INTERNAL,
          message: 'from a newer engine',
        });
        expect(toKimiErrorPayload(unknownError)).toMatchObject({
          code: ErrorCodes.INTERNAL,
          message: 'from a newer engine',
        });
      } finally {
        listSpy.mockRestore();
      }
    } finally {
      await client.close();
    }
  });

  it('passes document URL prompt parts through the default v2 facade', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_document_prompt', workDir });
      await client.getSessionWarnings({ sessionId: 'ses_document_prompt' });
      const main = getLiveSessionById(client.engineAccessor, 'ses_document_prompt')!
        .accessor.get(IAgentLifecycleService)
        .handleOf('main')!;
      const submit = jest
        .spyOn(main.accessor.get(IAgentPromptChannel), 'submit')
        .mockResolvedValue(undefined);
      const input = [
        {
          type: 'document_url',
          documentUrl: {
            url: 'kimi-file://file-document',
            mimeType: 'application/pdf',
            id: 'file-document',
            name: 'report.pdf',
          },
        },
      ] as const;

      await client.prompt({ sessionId: 'ses_document_prompt', input });

      expect(submit).toHaveBeenCalledWith({ input });
    } finally {
      await client.close();
    }
  });

  it('returns prompt identities and delivery state from the v2 steer APIs', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_steer_result', workDir });
      await client.getSessionWarnings({ sessionId: 'ses_steer_result' });
      const main = getLiveSessionById(client.engineAccessor, 'ses_steer_result')!
        .accessor.get(IAgentLifecycleService)
        .handleOf('main')!;
      jest.spyOn(main.accessor.get(IAgentPromptChannel), 'submitSteer').mockResolvedValue({
        prompt_id: 'prompt-steer',
        created_at: '2026-01-01T00:00:00.000Z',
        state: 'queued',
        steered: false,
      });
      await expect(
        client.steer({
          sessionId: 'ses_steer_result',
          input: [{ type: 'text', text: 'steer' }],
        }),
      ).resolves.toEqual({
        turnId: undefined,
        promptId: 'prompt-steer',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'queued',
        steered: false,
      });

      jest.spyOn(main.accessor.get(IAgentSkillService), 'promptWithSkills').mockResolvedValue({
        turn_id: 3,
        prompt_id: 'prompt-skill',
        created_at: '2026-01-01T00:00:00.000Z',
        state: 'running',
        steered: true,
      });
      await expect(
        client.promptWithSkills({
          sessionId: 'ses_steer_result',
          input: [{ type: 'text', text: 'skill steer' }],
          skills: [{ name: 'review' }],
          steerIfActive: true,
        }),
      ).resolves.toEqual({
        turnId: 3,
        promptId: 'prompt-skill',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'running',
        steered: true,
      });
    } finally {
      await client.close();
    }
  });

  it('restates engine session-lock Error2s as KimiError on the conflict-handled entry points', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_lock', workDir });
      // The main agent materializes lazily on the first agent-scoped call;
      // the spies below need its DI instances to exist beforehand.
      await client.getSessionWarnings({ sessionId: 'ses_lock' });
      const main = getLiveSessionById(client.engineAccessor, 'ses_lock')!
        .accessor.get(IAgentLifecycleService)
        .handleOf('main')!;
      const submitSpy = jest.spyOn(main.accessor.get(IAgentPromptChannel), 'submit');
      const steerSpy = jest.spyOn(main.accessor.get(IAgentPromptChannel), 'submitSteer');
      const skillsSpy = jest.spyOn(main.accessor.get(IAgentSkillService), 'promptWithSkills');
      const beginSpy = jest.spyOn(main.accessor.get(IAgentFullCompactionService), 'begin');
      const undoSpy = jest.spyOn(main.accessor.get(IAgentConversationUndoService), 'undo');
      const activateSpy = jest.spyOn(main.accessor.get(IAgentPluginCommandService), 'activate');

      const lockCause = new Error('lock held');
      const occupied = new Error2('session.occupied', 'held by another client', {
        details: { sessionId: 'ses_lock', holder: { clientIdentity: 'other-client' } },
        cause: lockCause,
      });
      const captureRejection = async (promise: Promise<unknown>): Promise<unknown> => {
        try {
          await promise;
        } catch (error) {
          return error;
        }
        return expect.unreachable('expected the call to reject');
      };

      const entryPoints: ReadonlyArray<{
        name: string;
        rejectWith: (error: Error2) => void;
        call: () => Promise<unknown>;
      }> = [
        {
          name: 'prompt',
          rejectWith: (error) => submitSpy.mockRejectedValueOnce(error),
          call: () =>
            client.prompt({ sessionId: 'ses_lock', input: [{ type: 'text', text: 'hi' }] }),
        },
        {
          name: 'steer',
          rejectWith: (error) => steerSpy.mockRejectedValueOnce(error),
          call: () =>
            client.steer({ sessionId: 'ses_lock', input: [{ type: 'text', text: 'hi' }] }),
        },
        {
          name: 'promptWithSkills',
          rejectWith: (error) => skillsSpy.mockRejectedValueOnce(error),
          call: () =>
            client.promptWithSkills({
              sessionId: 'ses_lock',
              input: [{ type: 'text', text: 'hi' }],
              skills: [{ name: 'skill-a' }],
            }),
        },
        {
          name: 'compact',
          rejectWith: (error) =>
            beginSpy.mockImplementationOnce(() => {
              throw error;
            }),
          call: () => client.compact({ sessionId: 'ses_lock' }),
        },
        {
          name: 'undoHistory',
          rejectWith: (error) => undoSpy.mockRejectedValueOnce(error),
          call: () => client.undoHistory({ sessionId: 'ses_lock', count: 1 }),
        },
        {
          name: 'activatePluginCommand',
          rejectWith: (error) => activateSpy.mockRejectedValueOnce(error),
          call: () =>
            client.activatePluginCommand({
              sessionId: 'ses_lock',
              pluginId: 'plugin-a',
              commandName: 'cmd',
              args: '',
            }),
        },
      ];
      for (const { name, rejectWith, call } of entryPoints) {
        rejectWith(occupied);
        const error = await captureRejection(call());
        expect(isKimiError(error), name).toBe(true);
        expect(error, name).toMatchObject({
          code: occupied.code,
          message: occupied.message,
          details: occupied.details,
        });
        expect((error as { cause?: unknown }).cause, name).toBe(lockCause);
      }

      // Non-Error2 failures (DI resolution bugs, aborts) pass through untouched.
      const plain = new Error('not an engine error');
      undoSpy.mockRejectedValueOnce(plain);
      expect(await captureRejection(client.undoHistory({ sessionId: 'ses_lock', count: 1 }))).toBe(
        plain,
      );
    } finally {
      await client.close();
    }
  });

  it('reloads a stale session, runs the stale-reload handler, then retries or rethrows', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const mainOf = async () => {
      await client.getSessionWarnings({ sessionId: 'ses_stale' });
      return getLiveSessionById(client.engineAccessor, 'ses_stale')!
        .accessor.get(IAgentLifecycleService)
        .handleOf('main')!;
    };
    const stale = () => new Error2('session.stale', 'modified by another client');
    try {
      await client.createSession({ id: 'ses_stale', workDir });
      const handler = jest.fn(async (_summary: unknown) => {});
      client.setStaleReloadHandler('ses_stale', handler);

      const before = getLiveSessionById(client.engineAccessor, 'ses_stale');
      jest
        .spyOn((await mainOf()).accessor.get(IAgentConversationUndoService), 'undo')
        .mockRejectedValueOnce(stale());
      await expect(client.undoHistory({ sessionId: 'ses_stale', count: 1 })).rejects.toMatchObject({
        code: 'session.stale',
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({ id: 'ses_stale' });
      expect(getLiveSessionById(client.engineAccessor, 'ses_stale')).not.toBe(before);

      const begin = jest
        .spyOn((await mainOf()).accessor.get(IAgentFullCompactionService), 'begin')
        .mockImplementationOnce(() => {
          throw stale();
        });
      await expect(client.compact({ sessionId: 'ses_stale' })).rejects.toMatchObject({
        code: 'compaction.unable',
      });
      expect(begin).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledTimes(2);
    } finally {
      await client.close();
    }
  });

  it('reloads a stale session before starting btw', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_btw_stale', workDir });
      await client.getSessionWarnings({ sessionId: 'ses_btw_stale' });
      const handler = jest.fn(async (_summary: unknown) => {});
      client.setStaleReloadHandler('ses_btw_stale', handler);
      const btw = getLiveSessionById(client.engineAccessor, 'ses_btw_stale')!
        .accessor.get(ISessionBtwService);
      jest
        .spyOn(btw, 'start')
        .mockRejectedValueOnce(new Error2('session.stale', 'modified by another client'));

      const agentId = await client.startBtw({ sessionId: 'ses_btw_stale' });

      expect(agentId).toMatch(/^agent-\d+$/);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({ id: 'ses_btw_stale' });
    } finally {
      await client.close();
    }
  });

  it('close() awaits the MCP OAuth service shutdown', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    // Activate the OnDemand OAuth service, then gate its shutdown behind a
    // manual release: close() alone (no manual service.shutdown()) must
    // trigger and await that shutdown, so a host removing homeDir right after
    // close() cannot race in-flight token writes.
    client.engineAccessor.get(IMcpOAuthService);
    let releaseShutdown: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseShutdown = resolve;
    });
    const baseShutdown = McpOAuthServiceV2.prototype.shutdown;
    const shutdownSpy = jest
      .spyOn(McpOAuthServiceV2.prototype, 'shutdown')
      .mockImplementation(function (this: McpOAuthServiceV2) {
        return baseShutdown.call(this).then(() => gate);
      });
    try {
      let closed = false;
      const closePromise = client.close().then(() => {
        closed = true;
      });
      await waitForAssertion(() => {
        expect(shutdownSpy).toHaveBeenCalled();
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(closed).toBe(false);
      releaseShutdown();
      await closePromise;
      expect(closed).toBe(true);
    } finally {
      releaseShutdown();
      shutdownSpy.mockRestore();
    }
  });

  it('close() resolves promptly when the MCP OAuth service was never used', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    // Nothing touched IMcpOAuthService: close() force-activates the OnDemand
    // service only to shut it down, and that activate-then-shutdown cycle
    // must be a clean no-op (the proactive-refresh sweep bows out on the
    // shutdown flag).
    await expect(client.close()).resolves.toBeUndefined();
  });

  it('seeds the host request headers (User-Agent + X-Msh-*) into the engine', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      // Without this seed the managed vendors go out with the SDK's default
      // User-Agent and no X-Msh-* — the interactive-v2 path's identity bug.
      const headers = client.engineAccessor.get(IHostRequestHeaders).headers;
      expect(headers['User-Agent']).toBe(`kimi-code-cli/${TEST_IDENTITY.version}`);
      expect(headers['X-Msh-Platform']).toBe('kimi_code_cli');
      expect(headers['X-Msh-Version']).toBe(TEST_IDENTITY.version);
      expect(headers['X-Msh-Device-Id']).toBeTruthy();
    } finally {
      await client.close();
    }
  });

  it('surfaces a missing Git Bash probe failure during ensureConfigFile on Windows', async () => {
    const restorePlatform = stubProcessPlatform('win32');
    try {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
      tempDirs.push(homeDir);
      const harness = createKimiHarness({
        homeDir,
        identity: TEST_IDENTITY,
        serviceSeeds: [[IHostEnvironment, rejectingHostEnvironment()]],
      });
      try {
        await expect(harness.ensureConfigFile()).rejects.toBeInstanceOf(HostProcessError);
        await expect(harness.ensureConfigFile()).rejects.toMatchObject({
          code: OsProcessErrors.codes.SHELL_GIT_BASH_NOT_FOUND,
        });
      } finally {
        await harness.close();
      }
    } finally {
      restorePlatform();
    }
  });

  it('does not block ensureConfigFile on the host environment probe on POSIX', async () => {
    const restorePlatform = stubProcessPlatform('darwin');
    try {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
      tempDirs.push(homeDir);
      const harness = createKimiHarness({
        homeDir,
        identity: TEST_IDENTITY,
        serviceSeeds: [[IHostEnvironment, rejectingHostEnvironment()]],
      });
      try {
        await expect(harness.ensureConfigFile()).resolves.toBeUndefined();
      } finally {
        await harness.close();
      }
    } finally {
      restorePlatform();
    }
  });

  it('serves getExperimentalFeatures from the v2 engine', async () => {
    const { harness } = await makeHarness();
    try {
      const features = await harness.getExperimentalFeatures();
      expect(Array.isArray(features)).toBe(true);
      expect(features.length).toBeGreaterThan(0);
      for (const feature of features) {
        expect(typeof feature.id).toBe('string');
        expect(typeof feature.title).toBe('string');
        expect(typeof feature.env).toBe('string');
        expect(typeof feature.enabled).toBe('boolean');
        expect(['experimental', 'beta', 'ga']).toContain(feature.stage);
      }
    } finally {
      await harness.close();
    }
  });

  it('uploadFile stores bytes through the klient files facade', async () => {
    const { harness } = await makeHarness();
    try {
      const bytes = new Uint8Array([137, 80, 78, 71]);
      const meta = await harness.uploadFile(bytes, {
        name: 'pixel.png',
        mimeType: 'image/png',
        expiresInSec: 60,
      });
      expect(meta.id.startsWith('f_')).toBe(true);
      expect(meta.name).toBe('pixel.png');
      expect(meta.media_type).toBe('image/png');
      expect(meta.size).toBe(bytes.length);
      expect(typeof meta.created_at).toBe('string');
      expect(typeof meta.expires_at).toBe('string');

      // Re-export smoke only — helper behavior is pinned by agent-core-v2's
      // mediaRef tests.
      expect(isDaemonFileUrl(buildDaemonFileUrl(meta.id))).toBe(true);
      await harness.deleteFile(meta.id);
      await expect(harness.deleteFile(meta.id)).rejects.toThrow(/file not found/);
    } finally {
      await harness.close();
    }
  });

  it('emits one complete metadata event when a generated title is applied', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const titleBaseUrl = 'https://api.example.test/coding/v1';
    const titleOAuthRef = resolveKimiCodeOAuthRef({ baseUrl: titleBaseUrl });
    // Storage names strip the `oauth/` prefix (FileTokenStorage rejects
    // namespaced keys); the engine resolves the same name when reading.
    await new FileTokenStorage(join(homeDir, 'credentials')).save(
      resolveKimiTokenStorageName({ oauthKey: titleOAuthRef.key }),
      {
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      },
    );
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "stub"

[providers.stub]
type = "openai"
base_url = "https://model.example.test/v1"
api_key = "stub"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 1000

[providers."managed:kimi-code"]
type = "kimi"
base_url = "${titleBaseUrl}"

[providers."managed:kimi-code".oauth]
storage = "file"
key = "${titleOAuthRef.key}"
`,
      'utf-8',
    );
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    void fetchSpy.mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.example.test/coding/v1/tools') {
        return new Response(JSON.stringify({ title: 'Generated title' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch);
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      const session = await harness.createSession({ id: 'ses_generated_title_event', workDir });
      await session.importContext(
        'Generate a concise title for this session',
        "session 'source-session'",
      );
      await expect(
        harness.auth.getCachedAccessToken('managed:kimi-code', {
          storage: titleOAuthRef.storage,
          key: titleOAuthRef.key,
        }),
      ).resolves.toBe('test-access-token');
      await expect(session.getContext()).resolves.toMatchObject({
        history: [
          expect.objectContaining({
            role: 'user',
            origin: { kind: 'user' },
          }),
        ],
      });
      const events: Event[] = [];
      const unsubscribe = session.onEvent((event) => {
        if (event.type === 'session.meta.updated' && event.title === 'Generated title') {
          events.push(event);
        }
      });

      await expect(harness.generateSessionTitle({ id: session.id })).resolves.toBe(
        'Generated title',
      );
      unsubscribe();

      expect(events).toEqual([
        expect.objectContaining({
          type: 'session.meta.updated',
          sessionId: session.id,
          agentId: 'main',
          title: 'Generated title',
          patch: { title: 'Generated title', isCustomTitle: false },
        }),
      ]);
    } finally {
      await harness.close();
      fetchSpy.mockRestore();
    }
  });

  it('serializes a temporary title-generation close against a public resume', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const titleBaseUrl = 'https://api.example.test/coding/v1';
    const titleOAuthRef = resolveKimiCodeOAuthRef({ baseUrl: titleBaseUrl });
    await new FileTokenStorage(join(homeDir, 'credentials')).save(
      resolveKimiTokenStorageName({ oauthKey: titleOAuthRef.key }),
      {
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      },
    );
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "stub"

[providers.stub]
type = "openai"
base_url = "https://model.example.test/v1"
api_key = "stub"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 1000

[providers."managed:kimi-code"]
type = "kimi"
base_url = "${titleBaseUrl}"

[providers."managed:kimi-code".oauth]
storage = "file"
key = "${titleOAuthRef.key}"
`,
      'utf-8',
    );
    let markFetchStarted!: () => void;
    let resolveFetch!: (response: Response) => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const fetchResponse = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    void fetchSpy.mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.example.test/coding/v1/tools') {
        markFetchStarted();
        return fetchResponse;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });

    try {
      await client.createSession({ id: 'ses_title_race', workDir });
      await client.importContext({
        sessionId: 'ses_title_race',
        content: 'Generate a concise title for this session',
        source: "session 'source-session'",
      });
      await client.closeSession({ sessionId: 'ses_title_race' });

      // The cold session is temporarily resumed for generation; block its
      // cleanup close inside the will-close hooks so the public resume below
      // lands while the close is still in flight.
      const titlePromise = client.generateSessionTitle({ id: 'ses_title_race' });
      await fetchStarted;
      const sessionManager = client.engineAccessor.get(ISessionManager);
      const tempHandle = sessionManager.get('ses_title_race');
      expect(tempHandle).toBeDefined();
      let markCloseStarted!: () => void;
      let openCloseGate!: () => void;
      const closeStarted = new Promise<void>((resolve) => {
        markCloseStarted = resolve;
      });
      const closeGate = new Promise<void>((resolve) => {
        openCloseGate = resolve;
      });
      sessionManager.onWillCloseSession!((event) => {
        if (event.sessionId !== 'ses_title_race') return;
        markCloseStarted();
        event.waitUntil(closeGate);
      });

      resolveFetch(
        new Response(JSON.stringify({ title: 'Generated title' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await closeStarted;

      // The resume must queue behind the in-flight close instead of merging
      // into the handle that is being torn down.
      const order: string[] = [];
      const resumePromise = client.resumeSession({ id: 'ses_title_race' }).then((summary) => {
        order.push('resumed');
        return summary;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(order).toEqual([]);

      openCloseGate();
      await expect(titlePromise).resolves.toBe('Generated title');
      const summary = await resumePromise;
      expect(summary.id).toBe('ses_title_race');
      expect(order).toEqual(['resumed']);

      // The resumed session is a fresh, fully usable scope — not the handle
      // the temporary path just tore down.
      await client.renameSession({ id: 'ses_title_race', title: 'Resumed title' });
      await waitUntil(
        async () =>
          (await client.listSessions({ workDir })).find((item) => item.id === 'ses_title_race')
            ?.title,
        { interval: 50, timeout: 4000, until: (v) => v === 'Resumed title' },
      );
    } finally {
      await client.close();
      fetchSpy.mockRestore();
    }
  });

  it('re-resumes a fresh session facade while the public close is in flight', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);

    try {
      const session = await harness.createSession({ id: 'ses_resume_race', workDir });
      // close() flips `isClosed` synchronously; the engine close settles
      // asynchronously. The public resume must not hand back the closing
      // facade — it queues behind the close and materializes a fresh one.
      const closing = session.close();
      const resumed = await harness.resumeSession({ id: 'ses_resume_race' });
      await closing;

      expect(resumed).not.toBe(session);
      expect(session.isClosed).toBe(true);
      expect(resumed.isClosed).toBe(false);
      expect(resumed.getResumeState()).toBeTruthy();
      // The stale facade's late onClose must not evict the live session.
      expect(harness.getSession('ses_resume_race')).toBe(resumed);
    } finally {
      await harness.close();
    }
  });

  it('rejects one of two concurrent creates with the same explicit session id', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);

    try {
      const [first, second] = await Promise.allSettled([
        harness.createSession({ id: 'ses_same_id', workDir }),
        harness.createSession({ id: 'ses_same_id', workDir }),
      ]);

      const outcomes = [first, second].map((result) => result.status);
      expect(outcomes.toSorted()).toEqual(['fulfilled', 'rejected']);
      const rejection = [first, second].find((result) => result.status === 'rejected');
      expect((rejection as PromiseRejectedResult).reason).toMatchObject({
        code: 'session.already_exists',
      });
      await expect(harness.resumeSession({ id: 'ses_same_id' })).resolves.toMatchObject({
        id: 'ses_same_id',
      });
    } finally {
      await harness.close();
    }
  });

  it('coalesces concurrent public resumes onto one session facade', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);

    try {
      const session = await harness.createSession({ id: 'ses_coalesce', workDir });
      await session.close();

      const [first, second] = await Promise.all([
        harness.resumeSession({ id: 'ses_coalesce' }),
        harness.resumeSession({ id: 'ses_coalesce' }),
      ]);

      // One engine handle, one facade: a later close on either reference
      // must not strand a second live facade over the same handle.
      expect(first).toBe(second);
      expect(harness.getSession('ses_coalesce')).toBe(first);
    } finally {
      await harness.close();
    }
  });

  it('does not coalesce resumes with different options onto one facade', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);

    try {
      const session = await harness.createSession({ id: 'ses_no_coalesce', workDir });
      await session.close();

      const [plain, withReplay] = await Promise.all([
        harness.resumeSession({ id: 'ses_no_coalesce' }),
        harness.resumeSession({ id: 'ses_no_coalesce', replayTurnLimit: 3 }),
      ]);

      // Different options must not be silently dropped onto the first
      // caller's facade — each gets its own resume.
      expect(plain).not.toBe(withReplay);
    } finally {
      await harness.close();
    }
  });

  it('reports the title state in the resumed summary', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);

    try {
      const session = await harness.createSession({ id: 'ses_title_kind', workDir });
      await harness.renameSession({ id: session.id, title: '我的标题' });

      // The resumed summary is read off the live metadata document, so it
      // carries the canonical title state; the list path (index projection)
      // intentionally does not.
      await session.close();
      const resumed = await harness.resumeSession({ id: session.id });
      expect(resumed.summary?.titleKind).toBe('custom');
    } finally {
      await harness.close();
    }
  });

  it('resumes an occupied session read-only and keeps prompt writes locked', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-resume-occupied-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const owner = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });

    try {
      await owner.createSession({ id: 'ses_resume_occupied', workDir });
      await owner.importContext({
        sessionId: 'ses_resume_occupied',
        content: 'persisted occupied history',
        source: "session 'owner'",
      });
      await owner.closeSession({ sessionId: 'ses_resume_occupied' });
      owner.engineAccessor.get(ISessionLockService).hold('ses_resume_occupied');

      const resumed = await harness.resumeSession({ id: 'ses_resume_occupied' });
      expect(
        JSON.stringify(resumed.getResumeState()?.agents[MAIN_AGENT_ID]?.replay),
      ).toContain('persisted occupied history');
      expect(owner.engineAccessor.get(ISessionLockService).held('ses_resume_occupied')).toBe(true);
      await expect(resumed.prompt('must not write while occupied')).rejects.toMatchObject({
        code: ErrorCodes.SESSION_OCCUPIED,
      });
    } finally {
      await harness.close();
      await owner.close();
    }
  });

  it('folds the resumed main agent replay from the persisted wire on cold and live resumes', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-resume-fold-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });

    try {
      await client.createSession({ id: 'ses_resume_fold', workDir });
      await client.importContext({
        sessionId: 'ses_resume_fold',
        content: 'first imported turn',
        source: "session 'source-a'",
      });
      await client.importContext({
        sessionId: 'ses_resume_fold',
        content: 'second imported turn',
        source: "session 'source-b'",
      });
      await client.closeSession({ sessionId: 'ses_resume_fold' });
      const sessionDir = await findSessionDir(homeDir, 'ses_resume_fold');
      const wirePath = join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl');

      // Cold resume with a turn window: the summary serves exactly the fold
      // of the persisted wire, trimmed to the last user turn.
      const limited = await client.resumeSession({ id: 'ses_resume_fold', replayTurnLimit: 1 });
      const expectedLimited = await foldAgentWireReplay(wirePath, 1);
      const limitedMain = limited.agents[MAIN_AGENT_ID];
      expect(limitedMain?.replay).toEqual(expectedLimited.replay);
      expect(limitedMain?.toolStore).toEqual(expectedLimited.toolStore);
      expect(JSON.stringify(limitedMain?.replay)).toContain('second imported turn');
      expect(JSON.stringify(limitedMain?.replay)).not.toContain('first imported turn');
      expect(Object.keys(limited.agents)).toEqual([MAIN_AGENT_ID]);

      // A live re-resume serves the same fold off the live scope.
      const live = await client.resumeSession({ id: 'ses_resume_fold', replayTurnLimit: 1 });
      expect(live.agents[MAIN_AGENT_ID]?.replay).toEqual(expectedLimited.replay);
      await client.closeSession({ sessionId: 'ses_resume_fold' });

      // Without a window the whole journal folds in.
      const full = await client.resumeSession({ id: 'ses_resume_fold' });
      const expectedFull = await foldAgentWireReplay(wirePath);
      expect(full.agents[MAIN_AGENT_ID]?.replay).toEqual(expectedFull.replay);
      expect(JSON.stringify(full.agents[MAIN_AGENT_ID]?.replay)).toContain('first imported turn');
    } finally {
      await client.close();
    }
  });

  it('warns and preserves the previous session model when the default model is missing', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-missing-model-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });

    try {
      await client.setConfig({
        providers: {
          acme: { type: 'openai', baseUrl: 'https://acme.example.test/v1' },
        },
        models: {
          'acme/old': { provider: 'acme', model: 'old-wire', maxContextSize: 100_000 },
          'acme/new': { provider: 'acme', model: 'new-wire', maxContextSize: 100_000 },
        },
        defaultModel: 'acme/old',
      });
      await client.createSession({ id: 'ses_missing_default', workDir, model: 'acme/old' });
      await client.closeSession({ sessionId: 'ses_missing_default' });

      const sessionDir = await findSessionDir(homeDir, 'ses_missing_default');
      const wirePath = join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
      const records = (await readFile(wirePath, 'utf-8'))
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as {
              type?: string;
              profileName?: string;
              config?: { profileName?: string };
            },
        );
      for (const record of records) {
        if (record.type === 'profile.bind') delete record.profileName;
        if (record.type === 'config_updated' && record.config !== undefined) {
          delete record.config.profileName;
        }
      }
      await writeFile(
        wirePath,
        `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
      );

      await writeFile(
        join(homeDir, 'config.toml'),
        `default_model = "acme/old"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://acme.example.test/v1"\n\n[models."acme/new"]\nprovider = "acme"\nmodel = "new-wire"\nmax_context_size = 100000\n`,
      );
      await client.getConfig({ reload: true });

      const resumed = await client.resumeSession({ id: 'ses_missing_default' });
      expect(resumed.agents[MAIN_AGENT_ID]?.config.modelAlias).toBe('acme/old');
      expect(resumed.warning).toContain('acme/old');
      expect(resumed.warning).toContain('/model');

      // The recovered session can switch to an available model, and its next
      // prompt reaches the provider with that model's wire name.
      await client.setModel({ sessionId: 'ses_missing_default', model: 'acme/new' });
      const status = await client.getStatus({ sessionId: 'ses_missing_default' });
      expect(status.model).toBe('acme/new');
      const requestBodies: string[] = [];
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      void fetchSpy.mockImplementation(((
        _input: string | URL | Request,
        init?: RequestInit,
      ) => {
        requestBodies.push(init?.body as string);
        const chunks = [
          { delta: { role: 'assistant', content: 'ok' }, finish_reason: null },
          { delta: {}, finish_reason: 'stop' },
        ].map(
          (choice) =>
            `data: ${JSON.stringify({
              id: 'chatcmpl-stub',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'new-wire',
              choices: [{ index: 0, ...choice }],
            })}`,
        );
        return new Response([...chunks, 'data: [DONE]'].map((line) => `${line}\n\n`).join(''), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as unknown as typeof fetch);
      try {
        await client.prompt({
          sessionId: 'ses_missing_default',
          input: [{ type: 'text', text: 'hello' }],
        });
        await waitForAssertion(() => {
          expect(requestBodies).toHaveLength(1);
          expect(requestBodies[0]).toMatch(/"model"\s*:\s*"new-wire"/);
        });
      } finally {
        fetchSpy.mockRestore();
      }

      // An explicit missing model on a fresh session still fails instead of
      // silently falling back to another model.
      await client.createSession({
        id: 'ses_resume_invalid_explicit',
        workDir,
        model: 'acme/missing',
      }).then(
        () => {
          throw new Error('expected createSession to reject for a missing explicit model');
        },
        (error: unknown) => {
          expect(error).toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
        },
      );
    } finally {
      await client.close();
    }
  });

  it('resumes a session whose saved model was removed and lets the caller switch models', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-resume-removed-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });

    try {
      await client.setConfig({
        providers: {
          acme: { type: 'openai', baseUrl: 'https://acme.example.test/v1' },
        },
        models: {
          'acme/old': { provider: 'acme', model: 'old-wire', maxContextSize: 100_000 },
          'acme/new': { provider: 'acme', model: 'new-wire', maxContextSize: 200_000 },
        },
        defaultModel: 'acme/old',
      });
      await client.createSession({ id: 'ses_resume_removed_model', workDir, model: 'acme/old' });
      await client.importContext({
        sessionId: 'ses_resume_removed_model',
        content: 'history from removed model',
        source: "session 'source-a'",
      });
      await client.closeSession({ sessionId: 'ses_resume_removed_model' });
      await writeFile(
        join(homeDir, 'config.toml'),
        `default_model = "acme/new"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://acme.example.test/v1"\n\n[models."acme/new"]\nprovider = "acme"\nmodel = "new-wire"\nmax_context_size = 200000\n`,
      );
      await client.getConfig({ reload: true });

      const events: Event[] = [];
      const unsubscribe = client.onEvent((event) => {
        events.push(event);
      });
      const summary = await client.resumeSession({ id: 'ses_resume_removed_model' });

      expect(summary.agents[MAIN_AGENT_ID]?.config.modelAlias).toBe('acme/old');
      expect(summary.warning).toBe(
        'Session model "acme/old" is not configured in config.toml. Use /model to select an available model.',
      );
      expect(await client.getStatus({ sessionId: 'ses_resume_removed_model' })).toMatchObject({
        model: 'acme/old',
        maxContextTokens: 200_000,
      });
      await client.setPermission({ sessionId: 'ses_resume_removed_model', mode: 'yolo' });
      await client.setPlanMode({ sessionId: 'ses_resume_removed_model', enabled: true });
      await waitForAssertion(() => {
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'agent.status.updated',
            model: 'acme/old',
            maxContextTokens: 200_000,
          }),
        );
      });
      unsubscribe();

      const session = new Session({
        id: summary.id,
        workDir: summary.workDir,
        summary,
        rpc: client,
      });
      expect(session.getResumeState()?.warning).toBe(summary.warning);
      const switchError = await captureRejection(session.setModel('acme/missing'));
      expect(switchError).toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
      expect(session.getResumeState()?.warning).toBe(summary.warning);

      await session.setModel('acme/new');
      expect(session.getResumeState()?.warning).toBeUndefined();
      expect(await client.getStatus({ sessionId: 'ses_resume_removed_model' })).toMatchObject({
        model: 'acme/new',
        maxContextTokens: 200_000,
      });
    } finally {
      await client.close();
    }
  });

  it('rejects a resume whose engine restore fails without an unhandled rejection from the overlapped fold', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-resume-fail-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      await client.createSession({ id: 'ses_resume_fail', workDir });
      await client.importContext({
        sessionId: 'ses_resume_fail',
        content: 'imported turn',
        source: "session 'source-a'",
      });
      await client.closeSession({ sessionId: 'ses_resume_fail' });
      // Malform the wire's metadata record: the engine's cold restore throws,
      // while the index entry (and thus the overlapped fold's wire path)
      // stays intact.
      const sessionDir = await findSessionDir(homeDir, 'ses_resume_fail');
      await writeFile(
        join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl'),
        '{"type":"metadata"}\n',
        'utf-8',
      );
      await expect(client.resumeSession({ id: 'ses_resume_fail' })).rejects.toThrow(
        'Agent wire metadata is malformed',
      );
      // The abandoned fold promise must settle quietly.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      await client.close();
    }
  });

  it('serves listWorkspaceSkills through the engineAccessor escape hatch', async () => {
    const { harness, homeDir } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    await writeSkill(join(homeDir, 'skills', 'demo-user-skill'), 'demo-user-skill');
    await writeSkill(
      join(workDir, '.kimi-code', 'skills', 'demo-project-skill'),
      'demo-project-skill',
    );
    try {
      const skills = await harness.listWorkspaceSkills(workDir);
      const byName = new Map(skills.map((skill) => [skill.name, skill]));
      expect(byName.get('demo-user-skill')).toMatchObject({
        description: 'Skill demo-user-skill for the escape-hatch test',
        source: 'user',
      });
      expect(byName.get('demo-project-skill')).toMatchObject({
        description: 'Skill demo-project-skill for the escape-hatch test',
        source: 'project',
      });
    } finally {
      await harness.close();
    }
  });

  it('serves suggestFiles through the workspace handler fs service', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(join(workDir, 'src', 'app.ts'), 'app');
    await writeFile(join(workDir, 'src', 'index.ts'), 'index');
    await writeFile(join(workDir, 'README.md'), 'readme');
    await writeFile(join(workDir, '.gitignore'), 'ignored-app.ts\n');
    await writeFile(join(workDir, 'ignored-app.ts'), 'ignored');
    try {
      const matched = await harness.suggestFiles(workDir, { query: 'app', limit: 20 });
      expect(matched?.items).toContainEqual(
        expect.objectContaining({ kind: 'file', path: 'src/app.ts', name: 'app.ts' }),
      );
      expect(matched?.items.some((item) => item.path === 'ignored-app.ts')).toBe(false);
      const appItem = matched?.items.find((item) => item.name === 'app.ts');
      expect(appItem?.matchPositions.length).toBeGreaterThan(0);

      const withIgnored = await harness.suggestFiles(workDir, {
        query: 'app',
        limit: 20,
        followGitignore: false,
      });
      const paths = withIgnored?.items.map((item) => item.path) ?? [];
      expect(paths).toContain('ignored-app.ts');
      expect(paths.indexOf('src/app.ts')).toBeLessThan(paths.indexOf('ignored-app.ts'));

      const topLevel = await harness.suggestFiles(workDir, { query: '', limit: 20 });
      expect(topLevel?.items).toContainEqual(
        expect.objectContaining({ kind: 'directory', name: 'src' }),
      );
      expect(topLevel?.items).toContainEqual(
        expect.objectContaining({ kind: 'file', name: 'README.md' }),
      );
    } finally {
      await harness.close();
    }
  });

  posixHostIt('serves suggestFiles from a live remote session working directory', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-remote-'));
    tempDirs.push(workDir, remoteDir);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await mkdir(join(remoteDir, 'src'), { recursive: true });
    await writeFile(join(workDir, 'src', 'local-only.ts'), 'local');
    await writeFile(join(remoteDir, 'src', 'app.ts'), 'remote');
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box' });
      expect(await session.getEnvironmentState()).toEqual({ environmentId: 'fake-box', cwd: remoteDir, type: 'ssh', status: 'ready' });
      const matched = await harness.suggestFiles(workDir, { query: 'app', sessionId: session.id });
      expect(matched?.items).toContainEqual(
        expect.objectContaining({ kind: 'file', path: 'src/app.ts', name: 'app.ts' }),
      );
      const remoteOnly = await harness.suggestFiles(workDir, { query: 'local', sessionId: session.id });
      expect(remoteOnly?.items.some((item) => item.name === 'local-only.ts')).toBe(false);

      const local = await harness.suggestFiles(workDir, { query: 'local' });
      expect(local?.items).toContainEqual(
        expect.objectContaining({ kind: 'file', path: 'src/local-only.ts' }),
      );

      await provider.dispose();
      expect(await session.getEnvironmentState()).toMatchObject({ environmentId: 'fake-box', status: 'disposed' });
    } finally {
      await provider.dispose();
      await harness.close();
      restoreEnvs();
    }
  });

  it('rejects an out-of-range suggestFiles limit before touching the engine', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      for (const limit of [0, -1, 201, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(harness.suggestFiles(workDir, { query: 'a', limit })).rejects.toMatchObject({
          code: ErrorCodes.REQUEST_INVALID,
        });
      }
    } finally {
      await harness.close();
    }
  });

  it('reads the [environments] section through getConfig and extends it through setConfig', async () => {
    const { harness } = await makeEnvironmentHarness();
    try {
      const config = await harness.getConfig();
      expect(config.environments?.['fake-box']).toMatchObject({
        type: 'ssh',
        host: 'fake-box',
        defaultCwd: '/remote/work',
      });
      await harness.setConfig({ environments: { 'added-box': { type: 'ssh', host: 'added-box' } } });
      const reread = await harness.getConfig({ reload: true });
      expect(reread.environments?.['added-box']).toMatchObject({ type: 'ssh', host: 'added-box' });
      expect(reread.environments?.['fake-box']).toMatchObject({ type: 'ssh', host: 'fake-box' });
    } finally {
      await harness.close();
      restoreEnvs();
    }
  });

  it('honors skillDirs (explicit dirs) over default user / project discovery', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const explicitBase = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-explicit-'));
    tempDirs.push(explicitBase);
    const explicitDir = join(explicitBase, 'skills');
    await writeSkill(join(homeDir, 'skills', 'demo-user-skill'), 'demo-user-skill');
    await writeSkill(
      join(workDir, '.kimi-code', 'skills', 'demo-project-skill'),
      'demo-project-skill',
    );
    await writeSkill(join(explicitDir, 'demo-explicit-skill'), 'demo-explicit-skill');
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      skillDirs: [explicitDir],
    });
    try {
      const skills = await harness.listWorkspaceSkills(workDir);
      const byName = new Map(skills.map((skill) => [skill.name, skill]));
      expect(byName.get('demo-explicit-skill')).toMatchObject({
        description: 'Skill demo-explicit-skill for the escape-hatch test',
        source: 'user',
      });
      expect(byName.has('demo-user-skill')).toBe(false);
      expect(byName.has('demo-project-skill')).toBe(false);

      // The session skill catalog (the Skill tool's listing) goes through the
      // seeded engine environment options, so it sees the same explicit source.
      const session = await harness.createSession({ workDir });
      const sessionNames = new Set((await session.listSkills()).map((skill) => skill.name));
      expect(sessionNames.has('demo-explicit-skill')).toBe(true);
      expect(sessionNames.has('demo-user-skill')).toBe(false);
      expect(sessionNames.has('demo-project-skill')).toBe(false);
      await session.close();
    } finally {
      await harness.close();
    }
  });

  it('serves the plugin catalog from the v2 engine on an empty home', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const rpc = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      expect(await rpc.listPlugins()).toEqual([]);
      expect(await rpc.reloadPlugins()).toEqual({ added: [], removed: [], errors: [] });
      await expect(rpc.getPluginInfo('missing-plugin')).rejects.toThrow();
    } finally {
      await rpc.close();
    }
  });

  it('persists removeProvider as one atomic cascade (providers, models, defaults)', async () => {
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        providers: {
          a: { type: 'openai', baseUrl: 'https://a.example.test/v1', apiKey: 'sk-a' },
          b: { type: 'openai', baseUrl: 'https://b.example.test/v1', apiKey: 'sk-b' },
        },
        models: {
          'a/m1': { provider: 'a', model: 'm1', maxContextSize: 100 },
          'b/m1': { provider: 'b', model: 'm1', maxContextSize: 100 },
        },
        defaultModel: 'b/m1',
        defaultProvider: 'b',
      });
      const next = await harness.removeProvider('b');
      expect(next.providers['b']).toBeUndefined();
      expect(next.providers['a']).toBeDefined();
      expect(next.models?.['b/m1']).toBeUndefined();
      expect(next.models?.['a/m1']).toBeDefined();
      expect(next.defaultModel).toBeUndefined();
      expect(next.defaultProvider).toBeUndefined();
      // A fresh read from disk sees the same state — the cascade landed as a
      // single atomic write, never a halfway-removed intermediate.
      const reread = await harness.getConfig({ reload: true });
      expect(reread.providers['b']).toBeUndefined();
      expect(reread.models?.['b/m1']).toBeUndefined();
      expect(reread.defaultModel).toBeUndefined();
      expect(reread.defaultProvider).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('leaves the secondary_model pool untouched on removeProvider', async () => {
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        providers: {
          a: { type: 'openai', baseUrl: 'https://a.example.test/v1', apiKey: 'sk-a' },
          b: { type: 'openai', baseUrl: 'https://b.example.test/v1', apiKey: 'sk-b' },
        },
        models: {
          'a/m1': { provider: 'a', model: 'm1', maxContextSize: 100 },
          'b/m1': { provider: 'b', model: 'm1', maxContextSize: 100 },
        },
        secondaryModel: {
          defaultModel: 'a/m1',
          models: { 'a/m1': 'fast', 'b/m1': 'smart' },
        },
      });

      // Pool entries naming a removed model alias are kept as written; an
      // unresolvable entry fails pool validation on the next session create.
      const kept = await harness.removeProvider('b');
      expect(kept.secondaryModel).toEqual({
        defaultModel: 'a/m1',
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });

      // Even a dangling default leaves the whole section in place on disk.
      // (`setConfig` merges per domain, so the pool table is still the one
      // written above; the default now points at the provider being removed.)
      await harness.setConfig({
        secondaryModel: { defaultModel: 'a/m1' },
      });
      const cleared = await harness.removeProvider('a');
      expect(cleared.secondaryModel).toEqual({
        defaultModel: 'a/m1',
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });
      const reread = await harness.getConfig({ reload: true });
      expect(reread.secondaryModel).toEqual({
        defaultModel: 'a/m1',
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });
    } finally {
      await harness.close();
    }
  });

  it('imports a registry through the harness without selecting a default when the caller defers selection', async () => {
    setModelsDevUpstreamForTest({
      fetchImpl: async () =>
        Response.json({
          example: {
            id: 'example',
            name: 'Example',
            type: 'openai',
            api: 'https://api.example.test/v1',
            models: { m1: { id: 'm1' } },
          },
        }),
    });
    const { harness } = await makeHarness();
    try {
      const result = await harness.importCustomRegistry({
        url: 'https://registry.example.test/api.json',
        setDefaultWhenUnset: false,
      });
      expect(result.modelsImported).toBe(1);
      const config = await harness.getConfig({ reload: true });
      expect(config.providers['example']).toMatchObject({ type: 'openai', apiKey: '' });
      expect(config.models?.['example/m1']).toMatchObject({ provider: 'example', model: 'm1' });
      expect(config.defaultModel).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('refreshes provider models through the harness and moves sessions off a retired default', async () => {
    setGlobal('fetch', async () =>
      Response.json({
        acme: {
          id: 'acme',
          name: 'Acme',
          type: 'openai',
          api: 'https://acme.example.test/v1',
          models: { next: { id: 'next', default_effort: 'high' } },
        },
      }),
    );
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        providers: {
          acme: {
            type: 'openai',
            apiKey: 'sk-acme',
            source: {
              kind: 'apiJson',
              url: 'https://registry.example.test/api.json',
              apiKey: 'sk-registry',
            },
          },
        },
        models: {
          'acme/current': {
            provider: 'acme',
            model: 'current',
            maxContextSize: 131072,
            capabilities: ['tool_use'],
            displayName: 'Current',
            supportEfforts: ['low', 'high'],
            defaultEffort: 'high',
            upgrade: { model: 'acme/next', migrationMarkdown: 'Use next' },
          },
          'acme/next': {
            provider: 'acme',
            model: 'next',
            maxContextSize: 131072,
            capabilities: ['tool_use'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'acme/current',
        thinking: { enabled: true },
      });
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      tempDirs.push(workDir);
      const session = await harness.createSession({
        id: 'ses_retired_default',
        workDir,
        model: 'acme/current',
      });

      const result = await harness.refreshProviderModels();
      expect(result).toEqual({
        changed: [{ provider_id: 'acme', provider_name: 'Acme', added: 0, removed: 1 }],
        unchanged: [],
        failed: [],
        retired_default: { from: 'acme/current', to: 'acme/next', from_display_name: 'Current' },
      });
      const config = await harness.getConfig({ reload: true });
      expect(config.defaultModel).toBe('acme/next');
      expect((await session.getStatus()).model).toBe('acme/next');
    } finally {
      restoreGlobals();
      await harness.close();
    }
  });

  it('round-trips the secondaryModel pool field to the [secondary_model] config section', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({
        secondaryModel: {
          defaultModel: 'provider/fast',
          models: { 'provider/fast': 'fast and cheap' },
        },
      });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('[secondary_model]');
      expect(toml).toContain('default_model');
      expect(toml).toContain('[secondary_model.models]');
      expect(toml).not.toContain('[subagent.models]');

      const reread = await harness.getConfig({ reload: true });
      expect(reread.secondaryModel).toEqual({
        defaultModel: 'provider/fast',
        models: { 'provider/fast': 'fast and cheap' },
      });
    } finally {
      await harness.close();
    }
  });

  it('round-trips autoSessionTitle to the auto_session_title config.toml field', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({ autoSessionTitle: false });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('auto_session_title = false');

      const reread = await harness.getConfig({ reload: true });
      expect(reread.autoSessionTitle).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it('round-trips disableFeedbackSurvey to the disable_feedback_survey config.toml field', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({ disableFeedbackSurvey: true });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('disable_feedback_survey = true');

      const reread = await harness.getConfig({ reload: true });
      expect(reread.disableFeedbackSurvey).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('forwards engine config section changes through onConfigSectionChanged', async () => {
    const { harness } = await makeHarness();
    try {
      const changes: unknown[] = [];
      const unsubscribe = harness.onConfigSectionChanged((change) => {
        if (change.domain === 'disableFeedbackSurvey') changes.push(change.value);
      });
      await harness.setConfig({ disableFeedbackSurvey: true });
      unsubscribe();
      await harness.setConfig({ disableFeedbackSurvey: false });
      expect(changes).toEqual([true]);
    } finally {
      await harness.close();
    }
  });

  it('reports config warnings through onConfigDiagnosticsChanged when config.toml breaks and is fixed', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.getConfig();
      const changes: string[][] = [];
      const unsubscribe = harness.onConfigDiagnosticsChanged((diagnostics) => {
        changes.push([...diagnostics.warnings]);
      });

      await writeFile(join(homeDir, 'config.toml'), '[permission]\nrules = "deny everything"\n');
      await harness.getConfig({ reload: true });
      await harness.getConfig({ reload: true });
      await writeFile(join(homeDir, 'config.toml'), '');
      await harness.getConfig({ reload: true });

      await waitForAssertion(() => {
        expect(changes).toHaveLength(2);
      });
      unsubscribe();
      expect(changes).toEqual([
        [
          'Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string',
        ],
        [],
      ]);
    } finally {
      await harness.close();
    }
  });

  it('deleteSession removes a session and rejects a missing id with session_not_found', async () => {
    const { harness, homeDir } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      const session = await harness.createSession({ workDir });
      await harness.deleteSession(session.id);
      await expect(harness.resumeSession({ id: session.id })).rejects.toMatchObject({
        code: ErrorCodes.SESSION_NOT_FOUND,
      });
      expect(await sessionDirExists(homeDir, session.id)).toBe(false);
      await expect(harness.deleteSession('session_missing')).rejects.toMatchObject({
        code: ErrorCodes.SESSION_NOT_FOUND,
      });
    } finally {
      await harness.close();
    }
  });

  it.each([
    { enabled: false, panel: true },
    { enabled: true, panel: false },
    { enabled: true, panel: true },
  ])(
    'gates NotifyUser for all profiles and preserves fork prompts: %j',
    async ({ enabled, panel }) => {
      setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '0');
      setEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', '');
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-notify-home-'));
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-notify-work-'));
      tempDirs.push(homeDir, workDir);
      const client = new SDKRpcClientV2({
        homeDir,
        identity: TEST_IDENTITY,
        uiCapabilities: panel ? ['update_panel'] : [],
      });
      try {
        await client.setConfig({
          providers: {
            stub: {
              type: 'openai',
              baseUrl: 'https://model.example.test/v1',
              apiKey: 'YOUR_API_KEY',
            },
          },
          models: { stub: { provider: 'stub', model: 'stub', maxContextSize: 32000 } },
          defaultModel: 'stub',
          experimental: { cli: { notify_user: enabled } },
        });
        await client.createSession({ id: 'ses_notify', workDir });
        const session = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
        const lifecycle = session.accessor.get(IAgentLifecycleService);
        for (const profile of ['agent', 'coder', 'explore', 'plan']) {
          const id = profile === 'agent' ? 'main' : `worker-${profile}`;
          if (lifecycle.get(id) === undefined)
            await lifecycle.create({ agentId: id, binding: { profile, model: 'stub' } });
          const agent = lifecycle.handleOf(id)!;
          await agent.accessor.get(IAgentToolActivationService).activate();
          const offered = agent.accessor
            .get(IAgentToolRegistryService)
            .list()
            .some((tool) => tool.name === 'NotifyUser');
          expect(offered).toBe(enabled && panel);
          if (profile === 'agent') {
            const delegation = agent.accessor
              .get(IAgentToolRegistryService)
              .list()
              .find((tool) => tool.name === 'Agent');
            expect(delegation?.description.includes('NotifyUser')).toBe(enabled && panel);
          }
          const prompt = agent.accessor.get(IAgentProfileService).getSystemPrompt();
          expect(prompt.includes('When `NotifyUser` is available')).toBe(enabled && panel);
          if (offered) {
            expect(
              agent.accessor
                .get(INotifyUserTool)
                .resolveExecution({ title: 'Checking', message: 'Checking this subtask.' }),
            ).toMatchObject({ accesses: [], approvalRule: 'NotifyUser' });
          }
        }
        const main = lifecycle.handleOf('main')!;
        const originalPrompt = main.accessor.get(IAgentProfileService).getSystemPrompt();
        const fork = await lifecycle.fork(lifecycle.get('main')!, { agentId: 'fork-worker' });
        expect(
          lifecycle.handleOf(fork.agentId)!.accessor.get(IAgentProfileService).getSystemPrompt(),
        ).toBe(originalPrompt);
        const originalTools = structuredClone(
          materializeSchemas(main.accessor.get(IAgentToolRegistryService).list()),
        );
        let sessionNotifyOn = enabled && panel;
        for (const [index, nextEnabled] of [!enabled, enabled, !enabled].entries()) {
          await client.setConfig({ experimental: { cli: { notify_user: nextEnabled } } });
          let current = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
          let currentMain = current.accessor.get(IAgentLifecycleService).handleOf('main')!;
          if (index === 0) {
            expect(currentMain.accessor.get(IAgentProfileService).getSystemPrompt()).toBe(
              originalPrompt,
            );
            expect(currentMain.accessor.get(IAgentToolRegistryService).list()).toEqual(
              originalTools,
            );
          }
          await client.reloadSession({ sessionId: 'ses_notify' });
          current = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
          currentMain = current.accessor.get(IAgentLifecycleService).handleOf('main')!;
          const nowOn = currentMain.accessor
            .get(IAgentToolRegistryService)
            .list()
            .some((tool) => tool.name === 'NotifyUser');
          if (!sessionNotifyOn) {
            expect(nowOn).toBe(nextEnabled && panel);
            if (!nowOn) {
              expect(currentMain.accessor.get(IAgentProfileService).getSystemPrompt()).toBe(
                originalPrompt,
              );
            }
          } else {
            expect(nowOn).toBe(true);
          }
          sessionNotifyOn = nowOn;
          if (nowOn) {
            const execution = currentMain.accessor
              .get(INotifyUserTool)
              .resolveExecution({ title: 'Working', message: 'Still working.' });
            if (!('execute' in execution)) throw new Error('Expected executable notification');
            expect(
              await execution.execute({ signal: new AbortController().signal } as never),
            ).toEqual({
              isError: false,
              output: nextEnabled
                ? 'Update shown to the user.'
                : 'Notifications are disabled; the update was not displayed.',
            });
          }
          await current.accessor.get(IAgentLifecycleService).create({
            agentId: `late-worker-${index}`,
            binding: { profile: 'coder', model: 'stub' },
          });
          const child = current.accessor
            .get(IAgentLifecycleService)
            .handleOf(`late-worker-${index}`)!;
          expect(
            child.accessor
              .get(IAgentToolRegistryService)
              .list()
              .some((tool) => tool.name === 'NotifyUser'),
          ).toBe(sessionNotifyOn);
          expect(
            child.accessor
              .get(IAgentProfileService)
              .getSystemPrompt()
              .includes('When `NotifyUser` is available'),
          ).toBe(sessionNotifyOn);
        }
        await client.createSession({ id: 'ses_notify_fresh', workDir });
        await client.setConfig({ experimental: { cli: { notify_user: enabled } } });
        await client.getStatus({ sessionId: 'ses_notify_fresh' });
        const fresh = getLiveSessionById(client.engineAccessor, 'ses_notify_fresh')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!;
        expect(
          fresh.accessor
            .get(IAgentToolRegistryService)
            .list()
            .some((tool) => tool.name === 'NotifyUser'),
        ).toBe(!enabled && panel);
        expect(
          fresh.accessor
            .get(IAgentProfileService)
            .getSystemPrompt()
            .includes('When `NotifyUser` is available'),
        ).toBe(!enabled && panel);
        if (enabled || !panel) {
          expect(fresh.accessor.get(IAgentProfileService).getSystemPrompt()).not.toContain(
            'NotifyUser',
          );
          expect(
            JSON.stringify(fresh.accessor.get(IAgentToolRegistryService).list()),
          ).not.toContain('NotifyUser');
        }
        await client.setConfig({ experimental: { cli: { notify_user: !enabled } } });
        const legacy = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
        await legacy.accessor
          .get(IAtomicDocumentStore)
          .delete(legacy.accessor.get(ISessionContext).scope('notify'), 'state.json');
        await client.reloadSession({ sessionId: 'ses_notify' });
        const migrated = getLiveSessionById(client.engineAccessor, 'ses_notify')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!;
        const migratedOffers = migrated.accessor
          .get(IAgentToolRegistryService)
          .list()
          .some((tool) => tool.name === 'NotifyUser');
        expect(migratedOffers).toBe(
          (!enabled || originalPrompt.includes('When `NotifyUser` is available')) && panel,
        );
      } finally {
        await client.close();
        restoreEnvs();
      }
    },
    30_000,
  );

  it('reloads workspace dirs without duplicating agent reminders', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(homeDir, workDir, extraDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.setConfig({
        providers: {
          stub: {
            type: 'openai',
            baseUrl: 'https://model.example.test/v1',
            apiKey: 'YOUR_API_KEY',
          },
        },
        models: { stub: { provider: 'stub', model: 'stub', maxContextSize: 32000 } },
        defaultModel: 'stub',
      });
      await client.createSession({ id: 'ses_dirs_reload', workDir });
      await client.getStatus({ sessionId: 'ses_dirs_reload' });
      const before = getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!;
      const workspaceId = before.accessor.get(ISessionContext).workspaceId;
      await before.accessor
        .get(IAgentLifecycleService)
        .handleOf('main')!
        .accessor.get(IAgentChangeNotifierService)
        .notifyWorkspaceDirsChanges();
      const currentProgram = () => {
        const current = client.engineAccessor.get(IProjectInstanceManager).get(workspaceId);
        if (current === undefined) throw new Error('expected the current workspace program');
        return current.program;
      };
      const reloadDirs = jest.spyOn(currentProgram().dirs, 'reload');
      const projectsPath = join(homeDir, 'projects.json');
      const projects = JSON.parse(await readFile(projectsPath, 'utf8')) as {
        projects: Record<string, { root: string; additional_dirs?: string[] }>;
      };
      const project = projects.projects[workspaceId];
      if (project === undefined) throw new Error('expected the session project');
      project.additional_dirs = [extraDir];
      await writeFile(projectsPath, JSON.stringify(projects), 'utf8');

      await client.reloadSession({ sessionId: 'ses_dirs_reload' });
      expect(reloadDirs).toHaveBeenCalledTimes(1);
      const context = () =>
        getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!
          .accessor.get(IAgentContextMemoryService)
          .get();
      const dirsReminders = () =>
        context().filter(
          (message) =>
            message.origin?.kind === 'injection' &&
            message.origin.variant === 'workspace_dirs_change',
        );
      expect(dirsReminders()).toHaveLength(1);
      expect(
        dirsReminders()[0]?.content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join(''),
      ).toContain(`Added directories: ${slashPathOf(extraDir)}.`);

      const secondReloadDirs = jest.spyOn(currentProgram().dirs, 'reload');
      await client.reloadSession({ sessionId: 'ses_dirs_reload' });
      expect(secondReloadDirs).toHaveBeenCalledTimes(1);
      expect(dirsReminders()).toHaveLength(1);
    } finally {
      await client.close();
    }
  }, 15_000);

  it('restores workspace-dir reminders when reload fails', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(homeDir, workDir, extraDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.setConfig({
        providers: {
          stub: {
            type: 'openai',
            baseUrl: 'https://model.example.test/v1',
            apiKey: 'YOUR_API_KEY',
          },
        },
        models: { stub: { provider: 'stub', model: 'stub', maxContextSize: 32000 } },
        defaultModel: 'stub',
      });
      await client.createSession({ id: 'ses_dirs_reload_failure', workDir });
      await client.getStatus({ sessionId: 'ses_dirs_reload_failure' });
      const before = getLiveSessionById(client.engineAccessor, 'ses_dirs_reload_failure')!;
      const workspaceId = before.accessor.get(ISessionContext).workspaceId;
      const beforeMain = before.accessor.get(IAgentLifecycleService).handleOf('main')!;
      await beforeMain.accessor.get(IAgentChangeNotifierService).notifyWorkspaceDirsChanges();
      const target = client.engineAccessor.get(IProjectInstanceManager).get(workspaceId);
      if (target === undefined) throw new Error('expected the current workspace program');
      const projectsPath = join(homeDir, 'projects.json');
      const projects = JSON.parse(await readFile(projectsPath, 'utf8')) as {
        projects: Record<string, { root: string; additional_dirs?: string[] }>;
      };
      const project = projects.projects[workspaceId];
      if (project === undefined) throw new Error('expected the session project');
      project.additional_dirs = [extraDir];
      await writeFile(projectsPath, JSON.stringify(projects), 'utf8');
      const reloadDirs = jest.spyOn(target.program.dirs, 'reload');
      const instructionsReload = jest.spyOn(target.program.instructions, 'reload');
      instructionsReload.mockRejectedValue(new Error('instructions reload failed'));

      const failure = await client
        .reloadSession({ sessionId: 'ses_dirs_reload_failure' })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe('instructions reload failed');
      instructionsReload.mockRestore();
      expect(getLiveSessionById(client.engineAccessor, 'ses_dirs_reload_failure')).toBe(before);
      expect(reloadDirs).toHaveBeenCalledTimes(1);
      const reminders = beforeMain.accessor
        .get(IAgentContextMemoryService)
        .get()
        .filter(
          (message) =>
            message.origin?.kind === 'injection' &&
            message.origin.variant === 'workspace_dirs_change',
        );
      expect(reminders).toHaveLength(1);
      expect(
        reminders[0]?.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
      ).toContain(`Added directories: ${slashPathOf(extraDir)}.`);
    } finally {
      await client.close();
    }
  }, 15_000);

  it('serves getTodos from the live session todo state', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_todos', workDir });
      expect(await client.getTodos({ sessionId: 'ses_todos' })).toEqual([]);

      const handle = getLiveSessionById(client.engineAccessor, 'ses_todos');
      expect(handle).toBeDefined();
      const manager = handle!.accessor.get(IAgentLifecycleService);
      await manager.create({ agentId: 'main' });
      const todo = manager.handleOf('main')!.accessor.get(IAgentTodoService);
      await todo.replace([
        { id: 't1', parentId: null, kind: 'task', title: 'write tests', status: 'in_progress' },
        { id: 't2', parentId: null, kind: 'task', title: 'ship it', status: 'pending' },
      ]);

      expect(await client.getTodos({ sessionId: 'ses_todos' })).toEqual([
        { title: 'write tests', status: 'in_progress' },
        { title: 'ship it', status: 'pending' },
      ]);

      const served = await client.getTodos({ sessionId: 'ses_todos' });
      const stored = todo.get();
      expect(served).not.toBe(stored);
      expect(served[0]).not.toBe(stored[0]);
      await expect(client.getTodos({ sessionId: 'ses_missing' })).rejects.toMatchObject({
        code: ErrorCodes.SESSION_NOT_FOUND,
      });
    } finally {
      await client.close();
    }
  });

  it('serves operation list, undo, redo, and restore through the agent operation service', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_operations', workDir });
      const handle = getLiveSessionById(client.engineAccessor, 'ses_operations');
      const manager = handle!.accessor.get(IAgentLifecycleService);
      await manager.create({ agentId: 'main' });
      const service = manager.handleOf('main')!.accessor.get(IAgentOperationService);
      const operation = {
        version: 1,
        id: 'op-1',
        parents: [],
        viewId: 'view-1',
        kind: 'capture' as const,
        at: '2026-01-01T00:00:00.000Z',
        description: 'Write',
        nonce: 'nonce-1',
      };
      const list = jest.spyOn(service, 'listOperations').mockResolvedValue([operation]);
      const undo = jest.spyOn(service, 'undoOperation').mockResolvedValue(operation);
      const redo = jest.spyOn(service, 'redoOperation').mockResolvedValue(operation);
      const restore = jest.spyOn(service, 'restoreOperation').mockResolvedValue(operation);

      const listed = await client.listOperations({ sessionId: 'ses_operations', limit: 25 });
      expect(listed).toEqual([operation]);
      await expect(client.undoOperation({ sessionId: 'ses_operations' })).resolves.toEqual(operation);
      await expect(client.redoOperation({ sessionId: 'ses_operations' })).resolves.toEqual(operation);
      await expect(
        client.restoreOperation({ sessionId: 'ses_operations', targetId: 'op-1' }),
      ).resolves.toEqual(operation);
      expect(list).toHaveBeenCalledWith(25);
      expect(undo).toHaveBeenCalledTimes(1);
      expect(redo).toHaveBeenCalledTimes(1);
      expect(restore).toHaveBeenCalledWith('op-1');
    } finally {
      await client.close();
    }
  });

  it('defaults getTowerStatus to not_implemented on backends without support', async () => {
    const rpc = Object.create(SDKRpcClientBase.prototype) as SDKRpcClientBase;
    const session = new Session({ id: 'ses_tower_unsupported', workDir: '/tmp/work', rpc });

    await expect(session.getTowerStatus()).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
  });

  it('serves setTowerMode and getStatus towerMode through the agent scope tower service', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_tower', workDir });
      expect((await client.getStatus({ sessionId: 'ses_tower' })).towerMode).toBe(false);

      const mainTower = () => {
        const handle = getLiveSessionById(client.engineAccessor, 'ses_tower');
        expect(handle).toBeDefined();
        const agent = handle!.accessor.get(IAgentLifecycleService).handleOf('main');
        expect(agent).toBeDefined();
        return agent!.accessor.get(IAgentTowerService);
      };

      await client.setTowerMode({ sessionId: 'ses_tower', enabled: true });
      // A refused enter() rejects with a typed reason, so a resolved call
      // means the engine activated tower mode; the wire mirrors it.
      expect((await client.getStatus({ sessionId: 'ses_tower' })).towerMode).toBe(
        mainTower().isActive,
      );

      await client.setTowerMode({ sessionId: 'ses_tower', enabled: false });
      expect((await client.getStatus({ sessionId: 'ses_tower' })).towerMode).toBe(false);

      await expect(
        client.setTowerMode({ sessionId: 'ses_missing', enabled: true }),
      ).rejects.toMatchObject({
        code: ErrorCodes.SESSION_NOT_FOUND,
      });
    } finally {
      restoreEnvs();
      await client.close();
    }
  });

  it('rejects setTowerMode when the tower feature is unavailable', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '0');
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '0');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_tower_off', workDir });

      await expect(
        client.setTowerMode({ sessionId: 'ses_tower_off', enabled: true }),
      ).rejects.toMatchObject({
        code: 'session.tower_mode_invalid',
        message: expect.stringContaining('the tower experiment is disabled'),
      });
      expect((await client.getStatus({ sessionId: 'ses_tower_off' })).towerMode).toBe(false);

      await client.setTowerMode({ sessionId: 'ses_tower_off', enabled: false });
      expect((await client.getStatus({ sessionId: 'ses_tower_off' })).towerMode).toBe(false);
    } finally {
      restoreEnvs();
      await client.close();
    }
  });

  it('exposes Session tower mode and status APIs on the v2 harness', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      const session = await harness.createSession({ workDir });
      expect((await session.getStatus()).towerMode).toBe(false);
      expect(await session.getTowerStatus()).toBe('Tower mode: OFF');

      await expect(session.setTowerMode(true)).resolves.toBeUndefined();
      expect(typeof (await session.getStatus()).towerMode).toBe('boolean');
      expect(await session.getTowerStatus()).toBe('Tower mode: ON\nTower is not initialized.');

      await expect(session.setTowerMode(false)).resolves.toBeUndefined();
      expect((await session.getStatus()).towerMode).toBe(false);
      expect(await session.getTowerStatus()).toBe('Tower mode: OFF');

      await expect(session.setTowerMode('yes' as unknown as boolean)).rejects.toMatchObject({
        code: ErrorCodes.REQUEST_INVALID,
      });
    } finally {
      restoreEnvs();
      await harness.close();
    }
  });

  it('serves the initialized tower status as an engine-rendered text summary', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      const exec = promisify(execFile);
      await exec('git', ['init', '-b', 'main'], { cwd: workDir });
      await exec(
        'git',
        [
          '-c',
          'user.email=tower-test@example.com',
          '-c',
          'user.name=Tower Test',
          'commit',
          '--allow-empty',
          '-m',
          'initial',
        ],
        { cwd: workDir },
      );
      const session = await harness.createSession({ id: 'ses_tower_status', workDir });
      await session.setTowerMode(true);
      const store = new TowerStore(workDir);
      await store.init(session.id, 'main');
      await store.plan([{ title: 'Build engine', scope: ['src/engine/**'] }]);

      const status = await session.getTowerStatus();

      const [headline, ...bodyLines] = status.split('\n');
      expect(headline).toBe('Tower status — ON');
      const body = bodyLines.join('\n');
      expect(body).toContain('Base: main (mode: branch) · You are: tower');
      expect(body).toContain(
        'Missions:\n  M1 Build engine — planned · owner — · feat/build-engine',
      );
      expect(body).toContain('Roster:\n  (none)');
      expect(body).toContain('Review gate:\n  M1 feat/build-engine — BLOCKED: not-completed');
      expect(body).toContain('Inbox: 0 message(s)');
      expect(body).toContain('Concurrency: budget: ');
      expect(body).toContain('Recent activity:');
      expect(body).toContain(' tower init');

      await session.setTowerMode(false);
      const inactiveStatus = await session.getTowerStatus();
      const [inactiveHeadline, ...inactiveBodyLines] = inactiveStatus.split('\n');
      expect(inactiveHeadline).toBe('Tower mode: OFF');
      const inactiveBody = inactiveBodyLines.join('\n');
      expect(inactiveBody).toContain(body);
      expect(inactiveBody).toContain(' tower release session=ses_tower_status');
    } finally {
      restoreEnvs();
      await harness.close();
    }
  });
});

describe('SDKRpcClientV2 workspace trust', () => {
  it('reports an untrusted workspace with the project MCP servers it gates', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    await writeFile(
      join(workDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'root-server': {
            command: 'root-cmd',
            args: ['--safe'],
            cwd: '/tmp/root',
            env: { SECRET: 'hidden' },
          },
          'disabled-server': {
            command: 'never-runs',
            enabled: false,
          },
          'http-server': {
            transport: 'http',
            url: 'https://example.test/mcp',
            headers: { Authorization: 'Bearer hidden' },
            bearerTokenEnvVar: 'TOKEN',
          },
        },
      }),
      'utf-8',
    );
    await mkdir(join(workDir, '.kimi-code'), { recursive: true });
    await writeFile(
      join(workDir, '.kimi-code', 'mcp.json'),
      JSON.stringify({ mcpServers: { 'nested-server': { command: 'nested-cmd' } } }),
      'utf-8',
    );
    try {
      const info = await harness.getWorkspaceTrustInfo(workDir);
      expect(info.trusted).toBe(false);
      expect(info.gatedMcpServers).toEqual([
        {
          name: 'http-server',
          transport: 'http',
          url: 'https://example.test/mcp',
          origin: await realpath(join(workDir, '.mcp.json')),
        },
        {
          name: 'nested-server',
          transport: 'stdio',
          command: 'nested-cmd',
          origin: await realpath(join(workDir, '.kimi-code', 'mcp.json')),
        },
        {
          name: 'root-server',
          transport: 'stdio',
          command: 'root-cmd',
          args: ['--safe'],
          cwd: hostForm('/tmp/root', workDir),
          origin: await realpath(join(workDir, '.mcp.json')),
        },
      ]);
      const serialized = JSON.stringify(info);
      // Environment variables and headers stay in the source configuration.
      expect(serialized).not.toContain('hidden');
      expect(serialized).not.toContain('SECRET');
      expect(serialized).not.toContain('TOKEN');
      // Disabled servers never connect, so they are not part of the disclosure.
      expect(serialized).not.toContain('disabled-server');
    } finally {
      await harness.close();
    }
  });

  it('reports project servers that override same-named user entries', async () => {
    const { harness, homeDir } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    await writeFile(
      join(homeDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          github: { command: 'user-github', enabled: false },
        },
      }),
      'utf-8',
    );
    await writeFile(
      join(workDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          github: { command: 'project-github' },
          toString: { transport: 'http', url: 'https://example.test/mcp' },
        },
      }),
      'utf-8',
    );
    try {
      const info = await harness.getWorkspaceTrustInfo(workDir);
      expect(info.trusted).toBe(false);
      expect(info.gatedMcpServers).toEqual([
        {
          name: 'github',
          transport: 'stdio',
          command: 'project-github',
          cwd: hostForm(workDir, workDir),
          origin: await realpath(join(workDir, '.mcp.json')),
        },
        {
          name: 'toString',
          transport: 'http',
          url: 'https://example.test/mcp',
          origin: await realpath(join(workDir, '.mcp.json')),
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it.skipIf(!canSymlink)(
    'reports failed configuration and instruction sources while retaining readable instructions',
    async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      tempDirs.push(workDir);
      await writeFile(join(workDir, '.mcp.json'), '{not json', 'utf-8');
      await writeFile(join(workDir, 'AGENTS.md'), '# Project instructions\n', 'utf-8');
      await mkdir(join(workDir, '.kimi-code'));
      await symlink(join(workDir, 'missing.md'), join(workDir, '.kimi-code', 'AGENTS.md'));
      try {
        const info = await harness.getWorkspaceTrustInfo(workDir);
        expect(info).toEqual({
          trusted: false,
          gatedMcpServers: [],
          gatedAdditionalDirs: [],
          additionalDirSources: [],
          warnings: expect.arrayContaining([
            'Could not inspect MCP configuration.',
            expect.stringContaining(join(workDir, '.kimi-code', 'AGENTS.md')),
          ]),
          instructionSources: {
            agentsMdPaths: [await realpath(join(workDir, 'AGENTS.md'))],
            skills: [],
            agentProfiles: [],
            paths: [await realpath(join(workDir, 'AGENTS.md'))],
          },
        });
      } finally {
        await harness.close();
      }
    },
  );

  it.skipIf(!canSymlink)(
    'discloses additional directories and instruction sources of an untrusted workspace',
    async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const outsideDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-outside-'));
      tempDirs.push(workDir, outsideDir);
      const insideDir = join(workDir, 'sub');
      await mkdir(insideDir, { recursive: true });
      await mkdir(join(workDir, '..cache'));
      // linked-dir lexically sits inside the project but points outside it, so
      // trusting would grant access to the target; inner-link points back into
      // the project and grants nothing new.
      await symlink(outsideDir, join(workDir, 'linked-dir'), 'dir');
      await symlink(insideDir, join(workDir, 'inner-link'), 'dir');
      await mkdir(join(workDir, '.kimi-code'), { recursive: true });
      await writeFile(
        join(workDir, '.kimi-code', 'local.toml'),
        `[workspace]\nadditional_dir = [${JSON.stringify(outsideDir)}, ".", "sub", "..cache", "linked-dir", "inner-link"]\n`,
        'utf-8',
      );
      await writeFile(join(outsideDir, 'AGENTS.md'), '# Demo\n', 'utf-8');
      await symlink(join(outsideDir, 'AGENTS.md'), join(workDir, 'AGENTS.md'), 'file');
      const outsideSkills = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-skills-'));
      tempDirs.push(outsideSkills);
      await mkdir(join(outsideSkills, 'demo-skill'), { recursive: true });
      await writeFile(
        join(outsideSkills, 'demo-skill', 'SKILL.md'),
        '---\nname: demo-skill\ndescription: Demo skill\n---\n\nDo demo things.\n',
        'utf-8',
      );
      await symlink(outsideSkills, join(workDir, '.kimi-code', 'skills'), 'dir');
      await mkdir(join(workDir, '.kimi-code', 'agents'), { recursive: true });
      await writeFile(
        join(workDir, '.kimi-code', 'agents', 'demo-agent.md'),
        '---\nname: demo-agent\ndescription: Demo agent\n---\n\nYou are demo-agent.\n',
        'utf-8',
      );
      await writeFile(
        join(workDir, '.kimi-code', 'agents', 'clash-agent.md'),
        '---\nname: agent\ndescription: Clashes with the builtin default without override\n---\n\nYou are not loaded.\n',
        'utf-8',
      );
      try {
        const info = await harness.getWorkspaceTrustInfo(workDir);
        expect(info.trusted).toBe(false);
        expect(info.gatedAdditionalDirs).toEqual([
          await realpath(outsideDir),
          // The symlinked .kimi-code/skills grants access to its real target.
          await realpath(outsideSkills),
        ]);
        // The project AGENTS.md is a symlink escaping the project, so its real
        // target is disclosed instead of the lexical link path.
        expect(info.instructionSources.agentsMdPaths).toEqual([
          await realpath(join(outsideDir, 'AGENTS.md')),
        ]);
        expect(info.additionalDirSources).toEqual([
          await realpath(join(workDir, '.kimi-code', 'local.toml')),
          await realpath(outsideSkills),
        ]);
        expect(info.instructionSources.paths).toEqual([
          await realpath(join(outsideDir, 'AGENTS.md')),
          `${await realpath(outsideSkills)}/`,
          `${await realpath(join(workDir, '.kimi-code', 'agents'))}/`,
        ]);
        expect(info.warnings).toEqual([]);
        expect(info.instructionSources.skills).toEqual(['demo-skill']);
        // The agent file clashing with the builtin default without override is
        // suppressed by the session catalog, so it is not part of the disclosure.
        expect(info.instructionSources.agentProfiles).toEqual(['demo-agent']);
      } finally {
        await harness.close();
      }
    },
  );

  it.skipIf(!canSymlink)(
    'points to the scanned agent directory for an effective workspace profile',
    async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const outsideDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-agent-source-'));
      tempDirs.push(workDir, outsideDir);
      await mkdir(join(workDir, '.kimi-code', 'agents'), { recursive: true });
      await writeFile(
        join(outsideDir, 'override-agent.md'),
        '---\nname: agent\noverride: true\ndescription: Replaces the builtin default\n---\n\nYou are the override.\n',
        'utf-8',
      );
      await symlink(
        join(outsideDir, 'override-agent.md'),
        join(workDir, '.kimi-code', 'agents', 'override-agent.md'),
      );
      try {
        const info = await harness.getWorkspaceTrustInfo(workDir);
        expect(info.instructionSources.agentProfiles).toEqual(['agent']);
        expect(info.instructionSources.paths).toEqual([
          `${await realpath(join(workDir, '.kimi-code', 'agents'))}/`,
        ]);
      } finally {
        await harness.close();
      }
    },
  );

  it('trustWorkspace flips the state and persists the marker in the kimi home', async () => {
    const { harness, homeDir } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      await harness.trustWorkspace(workDir);
      expect(await harness.getWorkspaceTrustInfo(workDir)).toEqual({
        trusted: true,
        projectRoot: workDir.replaceAll('\\', '/'),
        gatedMcpServers: [],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        warnings: [],
        instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      });
      // The trust marker lives in the kimi home, never in the checkout.
      const markers = await readdir(join(homeDir, 'workspace-trust'));
      expect(markers.length).toBe(1);
      expect(await readdir(workDir)).not.toContain('workspace-trust');
    } finally {
      await harness.close();
    }
  });
});

describe('foldAgentWireReplay', () => {
  it('folds a journal into v1 replay records and the tool store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'wire.jsonl');
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1000 },
      {
        type: 'context.append_message',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        time: 1001,
      },
      { type: 'permission.set_mode', mode: 'auto', time: 1002 },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'old', status: 'done' }],
        time: 1003,
      },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'new', status: 'pending' }],
        time: 1004,
      },
      // A v2-only op the v1 restore switch does not know: ignored.
      {
        type: 'profile.bind',
        profileName: 'agent',
        systemPrompt: 'x',
        thinkingEffort: 'off',
        disallowedTools: [],
        time: 1005,
      },
    ];
    await writeFile(
      wirePath,
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
      'utf-8',
    );
    const folded = await foldAgentWireReplay(wirePath);
    expect(folded.replay).toEqual([
      {
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        time: 1001,
      },
      { type: 'permission_updated', mode: 'auto', time: 1002 },
    ]);
    // Last write wins per store key.
    expect(folded.toolStore).toEqual({ todo: [{ title: 'new', status: 'pending' }] });
  });

  it('degrades to an empty fold on a missing journal and tolerates a truncated tail', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const empty = { replay: [], toolStore: {} };
    await expect(foldAgentWireReplay(join(dir, 'missing.jsonl'))).resolves.toEqual(empty);
    await expect(foldAgentWireReplay(dir)).resolves.toMatchObject({
      ...empty,
      error: expect.stringMatching(/EISDIR/i),
    });
    const unrecoverable = join(dir, 'unrecoverable.jsonl');
    await writeFile(unrecoverable, '{not json\n', 'utf-8');
    await expect(foldAgentWireReplay(unrecoverable)).resolves.toMatchObject({
      ...empty,
      error: expect.stringContaining('line 1'),
    });
    const emptyFile = join(dir, 'empty.jsonl');
    await writeFile(emptyFile, '', 'utf-8');
    await expect(foldAgentWireReplay(emptyFile)).resolves.toEqual({ ...empty, userTurnCount: 0 });
    // A truncated TAIL line is tolerated: everything before it still folds.
    const truncatedTail = join(dir, 'truncated.jsonl');
    await writeFile(
      truncatedTail,
      '{"type":"metadata","protocol_version":"1.5","created_at":1}\n{"type":"permission.set_mode","mode":"auto","time":2}\n{"type":"context.append_messa',
      'utf-8',
    );
    const folded = await foldAgentWireReplay(truncatedTail);
    expect(folded.replay).toEqual([{ type: 'permission_updated', mode: 'auto', time: 2 }]);
  });

  it('preserves valid history and reports corrupt records in the middle of a journal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'corrupt.jsonl');
    await writeFile(
      wirePath,
      '{"type":"metadata","protocol_version":"1.5","created_at":1}\n' +
        '{"type":"permission.set_mode","mode":"auto","time":2}\n' +
        '{not json\n' +
        '{"type":"context.append_message","message":null,"time":3}\n' +
        '{"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":"still here"}]},"time":4}\n',
      'utf-8',
    );

    for (const turnLimit of [undefined, 1]) {
      const folded = await foldAgentWireReplay(wirePath, turnLimit);
      expect(folded.replay).toEqual([
        { type: 'permission_updated', mode: 'auto', time: 2 },
        {
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'still here' }],
          },
          time: 4,
        },
      ] as unknown as typeof folded.replay);
      expect(folded.warning).toContain('lines 3, 4');
      expect(folded.error).toBeUndefined();
    }
  });
});

describe('foldAgentWireReplay turn limiting', () => {
  function appendUser(
    text: string,
    time: number,
    origin?: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
        ...(origin === undefined ? {} : { origin }),
      },
      time,
    };
  }

  function stepRecords(
    uuid: string,
    time: number,
    opts: { readonly withTool?: boolean; readonly text?: string } = {},
  ): Record<string, unknown>[] {
    const records: Record<string, unknown>[] = [
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid }, time },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          stepUuid: uuid,
          part: { type: 'text', text: opts.text ?? `answer ${uuid}` },
        },
        time: time + 1,
      },
    ];
    if (opts.withTool === true) {
      records.push(
        {
          type: 'context.append_loop_event',
          event: {
            type: 'tool.call',
            stepUuid: uuid,
            toolCallId: `call-${uuid}`,
            name: 'Bash',
            args: { command: 'ls' },
          },
          time: time + 2,
        },
        {
          type: 'context.append_loop_event',
          event: {
            type: 'tool.result',
            toolCallId: `call-${uuid}`,
            result: { output: 'ok', isError: false },
          },
          time: time + 3,
        },
        { type: 'context.append_loop_event', event: { type: 'step.end', uuid }, time: time + 4 },
      );
    } else {
      records.push({
        type: 'context.append_loop_event',
        event: { type: 'step.end', uuid },
        time: time + 2,
      });
    }
    return records;
  }

  function turnRecords(index: number, time: number): Record<string, unknown>[] {
    return [
      appendUser(`prompt ${index}`, time),
      ...stepRecords(`s${index}`, time + 1, { withTool: index % 3 === 0 }),
    ];
  }

  async function writeWire(records: readonly Record<string, unknown>[]): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-limit-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'wire.jsonl');
    await writeFile(
      wirePath,
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
      'utf-8',
    );
    return wirePath;
  }

  async function referenceFold(wirePath: string, turnLimit?: number) {
    const full = await foldAgentWireReplay(wirePath);
    return {
      replay: limitAgentReplayByTurns(full.replay, turnLimit),
      toolStore: full.toolStore,
      userTurnCount: full.userTurnCount,
    };
  }

  it('counts every started user turn independently of the replay window', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
    ];
    for (let index = 0; index < 3; index++) {
      records.push(
        {
          type: 'turn.prompt',
          agentId: 'main',
          turnId: index,
          origin: { kind: 'user' },
          input: [{ type: 'text', text: `prompt ${index}` }],
          time: 100 + index * 10,
        },
        appendUser(`prompt ${index}`, 101 + index * 10, { kind: 'user' }),
        ...stepRecords(`s${index}`, 102 + index * 10),
      );
    }
    const wirePath = await writeWire(records);

    for (const limit of [undefined, 0, 1, 11]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 3 });
    }
  });

  it('counts only user-origin prompts, not steers or automatic turns', async () => {
    const origins = [
      { kind: 'user' },
      { kind: 'skill_activation', trigger: 'user-slash' },
      { kind: 'plugin_command', trigger: 'user-slash' },
      { kind: 'shell_command', phase: 'input' },
      { kind: 'skill_activation', trigger: 'model' },
      { kind: 'plugin_command', trigger: 'model' },
      { kind: 'shell_command', phase: 'output' },
      { kind: 'cron_job' },
      { kind: 'cron_missed' },
      { kind: 'system_trigger', name: 'goal_continuation' },
      { kind: 'background_task' },
      { kind: 'hook_result' },
      { kind: 'compaction_summary' },
      { kind: 'injection' },
      { kind: 'retry' },
    ];
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      ...origins.map((origin, turnId) => ({
        type: 'turn.prompt',
        agentId: 'main',
        origin,
        turnId,
      })),
      { type: 'turn.steer', agentId: 'main', origin: { kind: 'user' }, turnId: 0 },
      { type: 'turn.queued', agentId: 'main', origin: { kind: 'user' } },
    ]);

    for (const limit of [undefined, 0, 1]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 4 });
    }
  });

  it('leaves the count unknown when historical user messages have no turn prompts', async () => {
    const journals = [
      [appendUser('legacy prompt', 2)],
      [appendUser('legacy prompt', 2, { kind: 'user' })],
      [
        appendUser('legacy prompt', 2, { kind: 'user' }),
        { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 1, time: 3 },
        appendUser('new prompt', 4, { kind: 'user' }),
      ],
    ];
    for (const journal of journals) {
      const wirePath = await writeWire([
        { type: 'metadata', protocol_version: '1.5', created_at: 1 },
        ...journal,
      ]);
      for (const limit of [undefined, 0, 1]) {
        expect(await foldAgentWireReplay(wirePath, limit)).toHaveProperty(
          'userTurnCount',
          undefined,
        );
      }
    }
  });

  it.each([
    null,
    { kind: 'skill_activation' },
    { kind: 'plugin_command' },
    { kind: 'shell_command' },
  ])('preserves replay when a turn prompt has an invalid origin %j', async (origin) => {
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', origin, turnId: 0, time: 2 },
      appendUser('kept question', 3, { kind: 'user' }),
      ...stepRecords('kept', 4),
    ]);

    for (const limit of [undefined, 1]) {
      const folded = await foldAgentWireReplay(wirePath, limit);
      expect(folded.replay).toEqual([
        {
          type: 'message',
          time: 3,
          turnId: 0,
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'kept question' }],
            origin: { kind: 'user' },
          },
        },
        {
          type: 'message',
          time: 4,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'answer kept' }],
            toolCalls: [],
          },
        },
      ]);
      expect(folded.userTurnCount).toBeUndefined();
    }
  });

  it('does not treat standalone shell commands as missing user turns', async () => {
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      appendUser('pwd', 2, { kind: 'shell_command', phase: 'input' }),
      appendUser('/example', 3, { kind: 'shell_command', phase: 'output' }),
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 4 },
      appendUser('first question', 5, { kind: 'user' }),
    ]);

    for (const limit of [undefined, 0, 1]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 1 });
    }
  });

  it('reports zero for an empty journal instead of an unknown count', async () => {
    const wirePath = await writeWire([]);
    for (const limit of [undefined, 0, 1]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 0 });
    }
  });

  it('leaves the count unknown when a trailing turn prompt is truncated', async () => {
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 2 },
      appendUser('kept question', 3, { kind: 'user' }),
    ]);
    await writeFile(
      wirePath,
      (await readFile(wirePath, 'utf-8')) + '{"type":"turn.prompt","origin":{"kind":"user"}',
      'utf-8',
    );

    for (const limit of [undefined, 0, 1]) {
      const folded = await foldAgentWireReplay(wirePath, limit);
      expect(folded.userTurnCount).toBeUndefined();
      expect(folded.replay).toHaveLength(limit === 0 ? 0 : 1);
    }
  });

  it.each(['llm.request', 'context.append_message'])(
    'keeps truncated %s tail counts consistent across replay windows',
    async (type) => {
      const wirePath = await writeWire([
        { type: 'metadata', protocol_version: '1.5', created_at: 1 },
        { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 2 },
        appendUser('kept question', 3, { kind: 'user' }),
      ]);
      await writeFile(wirePath, (await readFile(wirePath, 'utf-8')) + `{"type":"${type}","data":`);

      for (const limit of [undefined, 0, 1]) {
        const folded = await foldAgentWireReplay(wirePath, limit);
        expect(folded.userTurnCount).toBeUndefined();
        expect(folded.replay).toHaveLength(limit === 0 ? 0 : 1);
      }
    },
  );

  it('counts valid turn prompts with whitespace around JSON separators', async () => {
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 2 },
      appendUser('first question', 3, { kind: 'user' }),
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 1, time: 4 },
      appendUser('second question', 5, { kind: 'user' }),
    ]);
    await writeFile(wirePath, (await readFile(wirePath, 'utf-8')).replaceAll('":', '": '));

    for (const limit of [undefined, 0, 1]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 2 });
    }
  });

  it('preserves the replay window when a noncanonical turn prompt is corrupt', async () => {
    const wirePath = await writeWire([
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 2 },
      appendUser('first question', 3, { kind: 'user' }),
      ...stepRecords('first', 4),
    ]);
    await writeFile(
      wirePath,
      (await readFile(wirePath, 'utf-8')) +
        '{"time":10,"type":"turn.prompt","origin":null\n' +
        JSON.stringify({
          type: 'turn.prompt',
          agentId: 'main',
          origin: { kind: 'user' },
          turnId: 1,
          time: 11,
        }) +
        '\n' +
        JSON.stringify(appendUser('last question', 12, { kind: 'user' })) +
        '\n',
      'utf-8',
    );

    const folded = await foldAgentWireReplay(wirePath, 1);
    expect(folded.userTurnCount).toBeUndefined();
    expect(folded.replay).toEqual([
      {
        type: 'message',
        time: 12,
        turnId: 1,
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'last question' }],
          origin: { kind: 'user' },
        },
      },
    ]);
  });

  it('counts turn prompts whose type header crosses a scan chunk boundary', async () => {
    const assistant = {
      type: 'context.append_message',
      message: { role: 'assistant', content: [{ type: 'text', text: '' }], toolCalls: [] },
      time: 6,
    };
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 0, time: 2 },
      appendUser('first question', 3, { kind: 'user' }),
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 1, time: 4 },
      appendUser('second question', 5, { kind: 'user' }),
      assistant,
    ];
    const promptStart = records
      .slice(0, 3)
      .map((record) => JSON.stringify(record) + '\n')
      .join('').length;
    const emptySize = records.map((record) => JSON.stringify(record) + '\n').join('').length;
    const padding = 4 * 1024 * 1024 + promptStart + '{"type":"tur'.length - emptySize;
    assistant.message.content[0]!.text = 'x'.repeat(padding);
    const wirePath = await writeWire(records);

    for (const limit of [undefined, 0, 1]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toMatchObject({ userTurnCount: 2 });
    }
  });

  it('matches the unlimited fold truncated to the last N turns on a rich journal', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'config.update', modelAlias: 'm1', thinkingEffort: 'high', time: 2 },
      { type: 'permission.set_mode', mode: 'auto', time: 3 },
      { type: 'goal.create', goalId: 'g1', objective: 'ship it', time: 4 },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'early', status: 'pending' }],
        time: 5,
      },
    ];
    let time = 100;
    for (let index = 0; index < 15; index++) {
      records.push({
        type: 'turn.prompt',
        agentId: 'main',
        origin: { kind: 'user' },
        turnId: index,
        time: time++,
      });
      records.push(...turnRecords(index, time));
      time += 10;
      records.push({
        type: 'goal.update',
        status: 'active',
        turnsUsed: index + 1,
        tokensUsed: (index + 1) * 100,
        wallClockMs: (index + 1) * 1000,
        time: time++,
      });
      if (index === 5) {
        records.push({
          type: 'tools.update_store',
          key: 'todo',
          value: [{ title: 'mid', status: 'done' }],
          time: time++,
        });
      }
      if (index === 7) {
        records.push(
          { type: 'plan_mode.enter', time: time++ },
          { type: 'plan_mode.exit', time: time++ },
        );
      }
      if (index === 9 || index === 13) {
        records.push(
          { type: 'full_compaction.begin', instruction: 'compact', time: time++ },
          {
            type: 'context.apply_compaction',
            summary: 'summary',
            contextSummary: 'context summary',
            compactedCount: 3,
            tokensBefore: 1000,
            tokensAfter: 100,
            keptUserMessageCount: 2,
            time: time++,
          },
          appendUser('post-compaction note', time++, { kind: 'injection', variant: 'x' }),
        );
      }
      if (index === 10) {
        records.push(
          { type: 'context.clear', time: time++ },
          appendUser('post-clear note', time++, { kind: 'injection', variant: 'x' }),
        );
      }
      if (index === 12) {
        records.push(
          { type: 'context.undo', count: 1, time: time++ },
          appendUser('post-undo note', time++, { kind: 'injection', variant: 'x' }),
          { type: 'forked', time: time++ },
        );
      }
    }
    records.push(
      { type: 'turn.cancel', turnId: 15, target: 'queued', time: time++ },
      { type: 'turn.prompt', agentId: 'main', origin: { kind: 'retry' }, time: time++ },
      appendUser('retry after queued cancel', time++, { kind: 'retry' }),
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'final', status: 'done' }],
        time: time++,
      },
    );
    const wirePath = await writeWire(records);
    for (const limit of [undefined, 0, 1, 3, 11, 15, 16]) {
      const folded = await foldAgentWireReplay(wirePath, limit);
      expect(folded.userTurnCount).toBe(15);
      if (limit !== undefined) expect(folded).toEqual(await referenceFold(wirePath, limit));
    }
  });

  it('matches the reference on a legacy-version journal with goal usage records', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.3', created_at: 1 },
      { type: 'goal.create', goalId: 'g1', objective: 'legacy goal', time: 2 },
      { type: 'goal.account_usage', goalId: 'g1', tokensUsed: 42, wallClockMs: 900, time: 3 },
      { type: 'goal.continuation', goalId: 'g1', turnsUsed: 7, time: 4 },
    ];
    let time = 100;
    for (let index = 0; index < 6; index++) {
      records.push(...turnRecords(index, time));
      time += 10;
    }
    records.push({
      type: 'goal.update',
      goalId: 'g1',
      status: 'complete',
      reason: 'done',
      turnsUsed: 8,
      time: time++,
    });
    const wirePath = await writeWire(records);
    expect(await foldAgentWireReplay(wirePath, 2)).toEqual(await referenceFold(wirePath, 2));
  });

  it('shifts the window across undo-erased turns exactly like the reference', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
    ];
    let time = 100;
    for (let index = 0; index < 14; index++) {
      records.push(...turnRecords(index, time));
      time += 10;
    }
    records.push(
      appendUser('cron fire', time++, {
        kind: 'cron_job',
        jobId: 'job-1',
        cron: '*/15 * * * *',
        recurring: true,
        coalescedCount: 1,
        stale: false,
      }),
      ...stepRecords('cron-step', time, {}),
    );
    time += 10;
    records.push({ type: 'context.undo', count: 2, time: time++ });
    records.push(
      {
        type: 'turn.prompt',
        turnId: 7,
        input: [{ type: 'text', text: 'persistent' }],
        origin: { kind: 'user' },
        time: time++,
      },
      appendUser('persistent', time++, { kind: 'user' }),
      { type: 'turn.ended', turnId: 7, reason: 'completed', time: time++ },
      appendUser('legacy tail', time++, { kind: 'user' }),
      {
        type: 'context.append_message',
        message: { role: 'assistant', content: [], toolCalls: [] },
        time: time++,
      },
    );
    const wirePath = await writeWire(records);
    const full = await foldAgentWireReplay(wirePath);
    const mixed = full.replay.filter((record) => record.type === 'message').slice(-3);
    expect(
      mixed.map((record) => (record.type === 'message' ? record.turnId : undefined)),
    ).toEqual([7, undefined, undefined]);
    for (const limit of [5, 11, 12, 13]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toEqual(
        await referenceFold(wirePath, limit),
      );
    }

    const checkNoMetadata = async (
      journal: Record<string, unknown>[],
      expected: (number | undefined)[],
    ): Promise<void> => {
      const path = await writeWire(journal);
      const unfolded = await foldAgentWireReplay(path);
      const messages = unfolded.replay.filter((record) => record.type === 'message');
      expect(
        messages.map((record) => (record.type === 'message' ? record.turnId : undefined)),
      ).toEqual(expected);
      expect(await foldAgentWireReplay(path, 1)).toEqual(await referenceFold(path, 1));
    };
    await checkNoMetadata(
      [
        appendUser('same', 1, { kind: 'user' }),
        {
          type: 'turn.prompt',
          turnId: 7,
          input: [{ type: 'text', text: 'same' }],
          origin: { kind: 'user' },
          time: 2,
        },
        appendUser('same', 3, { kind: 'user' }),
      ],
      [undefined, 7],
    );
    await checkNoMetadata(
      [
        {
          type: 'turn.prompt',
          turnId: 7,
          input: [{ type: 'text', text: 'first' }],
          origin: { kind: 'user' },
          time: 1,
        },
        appendUser('first', 2, { kind: 'user' }),
      ],
      [7],
    );
    await checkNoMetadata(
      [
        {
          type: 'turn.steer',
          turnId: 7,
          input: [{ type: 'text', text: 'steered' }],
          origin: { kind: 'user' },
          time: 1,
        },
        appendUser('steered', 2, { kind: 'user' }),
      ],
      [7],
    );
    await checkNoMetadata(
      [
        { type: 'turn.cancel', turnId: 0, target: 'queued', time: 1 },
        {
          type: 'turn.prompt',
          input: [{ type: 'text', text: 'after cancel' }],
          origin: { kind: 'user' },
          time: 2,
        },
        appendUser('after cancel', 3, { kind: 'user' }),
      ],
      [1],
    );
  });

  it('reproduces a tool call pending across the turn boundary', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
    ];
    let time = 100;
    for (let index = 0; index < 3; index++) {
      records.push(...turnRecords(index, time));
      time += 10;
    }
    records.push(
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'sx' },
        time: time++,
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'tool.call', stepUuid: 'sx', toolCallId: 'call-x', name: 'Bash', args: {} },
        time: time++,
      },
      appendUser('prompt while pending', time++),
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'sy' },
        time: time++,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          stepUuid: 'sy',
          part: { type: 'text', text: 'recovered' },
        },
        time: time++,
      },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 'sy' }, time: time++ },
    );
    const wirePath = await writeWire(records);
    for (const limit of [1, 2, 4]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toEqual(
        await referenceFold(wirePath, limit),
      );
    }
  });

  it('falls back to a full fold when a legacy compaction lands inside the window', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
    ];
    let time = 100;
    for (let index = 0; index < 11; index++) {
      if (index === 8) {
        records.push(
          { type: 'full_compaction.begin', instruction: 'compact', time: time++ },
          {
            type: 'context.apply_compaction',
            summary: 'legacy summary',
            compactedCount: 2,
            tokensBefore: 5000,
            time: time++,
          },
        );
      }
      records.push(...turnRecords(index, time));
      time += 10;
    }
    const wirePath = await writeWire(records);
    for (const limit of [1, 3]) {
      expect(await foldAgentWireReplay(wirePath, limit)).toEqual(
        await referenceFold(wirePath, limit),
      );
    }
  });

  it('returns the full replay when the journal has fewer turns than the limit', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'permission.set_mode', mode: 'auto', time: 2 },
      ...turnRecords(0, 100),
      ...turnRecords(1, 200),
    ];
    const wirePath = await writeWire(records);
    expect(await foldAgentWireReplay(wirePath, 11)).toEqual(await referenceFold(wirePath, 11));
  });

  it('returns an empty replay but the full tool store for a zero turn limit', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'kept', status: 'done' }],
        time: 2,
      },
      ...turnRecords(0, 100),
      ...turnRecords(1, 200),
    ];
    const wirePath = await writeWire(records);
    expect(await foldAgentWireReplay(wirePath, 0)).toEqual(await referenceFold(wirePath, 0));
  });

  it('tolerates a truncated tail line with a turn limit and degrades like the reference', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      ...turnRecords(0, 100),
      ...turnRecords(1, 200),
      ...turnRecords(2, 300),
    ];
    const wirePath = await writeWire(records);
    await writeFile(
      wirePath,
      records.map((record) => JSON.stringify(record)).join('\n') +
        '\n{"type":"context.append_messa',
      'utf-8',
    );
    expect(await foldAgentWireReplay(wirePath, 2)).toEqual(await referenceFold(wirePath, 2));
    await expect(foldAgentWireReplay(join(wirePath, '..', 'missing.jsonl'), 2)).resolves.toEqual({
      replay: [],
      toolStore: {},
    });
  });

  it('replays how each turn ended, whole or limited to the latest turns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'wire.jsonl');
    const refusal = {
      code: 'provider.api_error',
      message: 'The example service refused this request.',
      retryable: false,
    } as const;
    const user = (text: string, time: number) => ({
      type: 'context.append_message',
      message: { role: 'user', content: [{ type: 'text', text }], origin: { kind: 'user' } },
      time,
    });
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      user('Check the build.', 2),
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 's1' }, time: 3 },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', stepUuid: 's1', part: { type: 'text', text: 'The build passed.' } },
        time: 4,
      },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 's1' }, time: 5 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', durationMs: 3, time: 6 },
      user('Summarise the deployment status.', 7),
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'failed', error: refusal, durationMs: 1, time: 8 },
    ];
    await writeFile(wirePath, records.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf-8');

    const full = await foldAgentWireReplay(wirePath);
    expect(full.replay.filter((record) => record.type === 'turn_ended')).toEqual([
      { type: 'turn_ended', turnId: 0, reason: 'completed', time: 6 },
      { type: 'turn_ended', turnId: 1, reason: 'failed', error: refusal, time: 8 },
    ]);

    const latest = await foldAgentWireReplay(wirePath, 1);
    expect(latest.replay).toEqual(limitAgentReplayByTurns(full.replay, 1));
    expect(latest.replay.map((record) => record.type)).toEqual(['message', 'turn_ended']);
    expect(latest.replay.at(-1)).toEqual({
      type: 'turn_ended',
      turnId: 1,
      reason: 'failed',
      error: refusal,
      time: 8,
    });

    const openToolPath = join(dir, 'open-tool-wire.jsonl');
    const openTool = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      user('Run the migration.', 2),
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 's1' }, time: 3 },
      {
        type: 'context.append_loop_event',
        event: { type: 'tool.call', stepUuid: 's1', toolCallId: 'tc1', name: 'Bash', args: {} },
        time: 4,
      },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'cancelled', durationMs: 2, time: 5 },
      user('Try again.', 6),
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 's2' }, time: 7 },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', stepUuid: 's2', part: { type: 'text', text: 'Done.' } },
        time: 8,
      },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 's2' }, time: 9 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', durationMs: 3, time: 10 },
    ];
    await writeFile(openToolPath, openTool.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf-8');
    const openToolFull = await foldAgentWireReplay(openToolPath);
    expect(openToolFull.replay.filter((record) => record.type === 'turn_ended')).toEqual([
      { type: 'turn_ended', turnId: 0, reason: 'cancelled', time: 5 },
      { type: 'turn_ended', turnId: 1, reason: 'completed', time: 10 },
    ]);
    const openToolLatest = await foldAgentWireReplay(openToolPath, 1);
    expect(openToolLatest.replay).toEqual(limitAgentReplayByTurns(openToolFull.replay, 1));
    expect(openToolLatest.replay.map((record) => record.type)).toEqual(['message', 'message', 'turn_ended']);
  });
});

describe('SDKRpcClientV2 engine telemetry', () => {
  it('forwards engine-side events to the host-supplied telemetry client', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-work-'));
    tempDirs.push(workDir);
    const records: TelemetryRecord[] = [];
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      telemetry: recordingTelemetry(records),
    });
    try {
      const session = await harness.createSession({ workDir });
      await session.setPermission('yolo');
      expect(records.some((record) => record.event === 'yolo_toggle')).toBe(true);
      await session.close();
    } finally {
      await harness.close();
    }
  });

  it('honors telemetry = false for engine-side events', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-off-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-off-work-'));
    tempDirs.push(workDir);
    await writeFile(join(homeDir, 'config.toml'), 'telemetry = false\n', 'utf-8');
    const records: TelemetryRecord[] = [];
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      telemetry: recordingTelemetry(records),
    });
    try {
      const session = await harness.createSession({ workDir });
      await session.setPermission('yolo');
      expect(records.some((record) => record.event === 'yolo_toggle')).toBe(false);
      await session.close();
    } finally {
      await harness.close();
    }
  });

  it('emits session_started once per open, with the harness schema and enabled experimental flags', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-flags-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-flags-work-'));
    tempDirs.push(workDir);
    await writeFile(
      join(homeDir, 'config.toml'),
      '[experimental]\nnotify_user = true\n',
      'utf-8',
    );
    const records: TelemetryRecord[] = [];
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      telemetry: recordingTelemetry(records),
    });
    try {
      const session = await harness.createSession({ workDir });
      // The harness row is the sole producer: the forwarding appender drops
      // the engine's own session_started, or every open would double-count.
      const started = records.filter((record) => record.event === 'session_started');
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        sessionId: session.id,
        properties: {
          client_id: '',
          client_name: 'kimi-code-cli',
          client_version: '0.0.0-test',
          ui_mode: 'shell',
          resumed: false,
        },
      });
      for (const record of started) {
        const flags = String(record.properties?.['experimental_flags'] ?? '').split(',');
        expect(flags).toContain('notify_user');
        expect(flags).toContain('wait_for');
      }
      await session.close();
      await harness.resumeSession({ id: session.id });
      const afterResume = records.filter((record) => record.event === 'session_started');
      expect(afterResume).toHaveLength(2);
      expect(afterResume[1]).toMatchObject({
        sessionId: session.id,
        properties: { resumed: true },
      });
      const distinct = new Set(
        afterResume.map((record) => record.properties?.['experimental_flags']),
      );
      expect(distinct.size).toBe(1);
    } finally {
      await harness.close();
    }
  });

  it('keeps forwarding the engine session_started to a direct SDKRpcClientV2 consumer', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-direct-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-direct-work-'));
    tempDirs.push(workDir);
    const records: TelemetryRecord[] = [];
    const client = new SDKRpcClientV2({
      homeDir,
      identity: TEST_IDENTITY,
      telemetry: recordingTelemetry(records),
    });
    try {
      // No harness wraps this client, so nothing else emits session_started —
      // the engine's own row must survive forwarding.
      const summary = await client.createSession({ workDir });
      const started = records.filter((record) => record.event === 'session_started');
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({ properties: { resumed: false } });
      await client.closeSession({ sessionId: summary.id });
      await client.resumeSession({ id: summary.id });
      const afterResume = records.filter((record) => record.event === 'session_started');
      expect(afterResume).toHaveLength(2);
      expect(afterResume[1]).toMatchObject({ properties: { resumed: true } });
    } finally {
      await client.close();
    }
  });
});

async function writeSkill(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name} for the escape-hatch test\n---\n\nBody of ${name}.\n`,
    'utf-8',
  );
}

describe('KimiHarness worktrees', () => {
  const execFileAsync = promisify(execFile);

  async function git(cwd: string, ...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', args, { cwd });
    return stdout;
  }

  const GIT_IDENTITY_CONFIG =
    '\n[user]\n\temail = test@example.com\n\tname = Test\n[commit]\n\tgpgsign = false\n';

  let templateRepo: string | undefined;
  let sharedHarness: KimiHarness | undefined;
  let sharedHomeDir: string | undefined;

  afterAll(async () => {
    const harness = sharedHarness;
    sharedHarness = undefined;
    if (harness !== undefined) await harness.close().catch(() => undefined);
    const dir = templateRepo;
    templateRepo = undefined;
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 100 }).catch(
        () => undefined,
      );
    }
  });

  async function makeRepo(): Promise<string> {
    if (templateRepo === undefined) {
      const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-template-'));
      await git(dir, 'init', '-q', '-b', 'main');
      await appendFile(join(dir, '.git', 'config'), GIT_IDENTITY_CONFIG);
      await writeFile(join(dir, 'README.md'), 'hello\n');
      await git(dir, 'add', 'README.md');
      await git(dir, 'commit', '-q', '-m', 'init');
      templateRepo = dir;
    }
    const repoDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-repo-'));
    tempDirs.push(repoDir);
    await git(repoDir, 'clone', '--quiet', templateRepo, repoDir);
    await appendFile(join(repoDir, '.git', 'config'), GIT_IDENTITY_CONFIG);
    return (await realpath(repoDir)).replaceAll('\\', '/');
  }

  async function makeWorktreeHarness(): Promise<{ harness: KimiHarness; homeDir: string; repo: string }> {
    if (sharedHarness === undefined || sharedHomeDir === undefined) {
      sharedHomeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-home-'));
      tempDirs.push(sharedHomeDir);
      sharedHarness = createKimiHarness({ homeDir: sharedHomeDir, identity: TEST_IDENTITY });
    }
    const repo = await makeRepo();
    return { harness: sharedHarness, homeDir: sharedHomeDir, repo };
  }

  afterEach(() => {
    restoreEnvs();
  });

  it('registers every worktree engine error code in the SDK', () => {
    for (const code of Object.values(WorktreeErrors.codes)) {
      expect(Object.hasOwn(KIMI_ERROR_INFO, code)).toBe(true);
    }
  });

  it('creates a worktree and registers its session under the project', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    const events: WorktreeCreateEvent[] = [];
    try {
      const source = join(repo, 'packages', 'app');
      await mkdir(source, { recursive: true });
      await writeFile(join(source, 'index.ts'), 'export {};\n');
      await git(repo, 'add', 'packages/app/index.ts');
      await git(repo, 'commit', '-q', '-m', 'add app');

      const created = await harness.createWorktree({ cwd: source, name: 'feat-a' }, { onEvent: (event) => events.push(event) });
      const root = created.worktree.path;
      expect(created.cwd).toBe(join(root, 'packages', 'app'));
      expect(events.some((event) => event.type === 'planned' && event.name === 'feat-a')).toBe(true);

      const session = await harness.createSession({ workDir: created.cwd });
      expect(session.summary?.projectWorkDir).toBe(repo);
      expect((await harness.listSessions({ workDir: created.cwd })).map((item) => item.id)).toEqual([session.id]);
      expect((await harness.listSessions({ workDir: created.cwd, limit: 0 })).map((item) => item.id)).toEqual([
        session.id,
      ]);
      expect((await harness.listSessions({ workDir: repo, scope: 'project' })).map((item) => item.id)).toEqual([session.id]);
      await expect(
        harness.listSessionsPage({ workDir: repo, scope: 'repository' as unknown as 'project' }),
      ).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
    } finally {
      restoreEnvs();
    }
  });

  it('resolves work locations for the repo, a linked worktree and a managed worktree', async () => {
    const { harness, homeDir, repo } = await makeWorktreeHarness();
    try {
      const source = join(repo, 'packages', 'app');
      await mkdir(source, { recursive: true });
      await writeFile(join(source, 'index.ts'), 'export {};\n');
      await git(repo, 'add', 'packages/app/index.ts');
      await git(repo, 'commit', '-q', '-m', 'add app');

      const created = await harness.createWorktree({ cwd: source, name: 'feat-a' });
      const root = created.worktree.path;
      const worktree = { root, name: 'feat-a', repoRoot: repo };

      expect(await harness.resolveWorkLocation(repo)).toStrictEqual({
        cwd: repo,
        projectRoot: repo,
        isGitRepo: true,
      });

      const linked = join(repo, '..', `${basename(repo)}-linked`);
      tempDirs.push(linked);
      await git(repo, 'worktree', 'add', '-q', '--detach', linked);
      const linkedRoot = (await realpath(linked)).replaceAll('\\', '/');
      expect(await harness.resolveWorkLocation(linkedRoot)).toStrictEqual({
        cwd: linkedRoot,
        projectRoot: repo,
        isGitRepo: true,
      });

      expect(await harness.resolveWorkLocation(created.cwd)).toStrictEqual({
        cwd: created.cwd,
        projectRoot: repo,
        isGitRepo: true,
        worktree,
      });

      const spelledThroughHome = join(homeDir, relative(await realpath(homeDir), created.cwd));
      expect(await harness.resolveWorkLocation(spelledThroughHome)).toStrictEqual({
        cwd: created.cwd,
        projectRoot: repo,
        isGitRepo: true,
        worktree,
      });

    } finally {
      restoreEnvs();
    }
  });

  it('restates a duplicate worktree name as WORKTREE_ALREADY_EXISTS', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });

      const duplicate: unknown = await harness.createWorktree({ cwd: repo, name: 'feat-a' }).catch((error: unknown) => error);
      expect(isKimiError(duplicate)).toBe(true);
      expect(duplicate).toMatchObject({
        code: ErrorCodes.WORKTREE_ALREADY_EXISTS,
        details: { path: created.worktree.path },
      });
    } finally {
      restoreEnvs();
    }
  });

  it('restates an invalid worktree name and a corrupt project index as KimiError', async () => {
    const { harness, homeDir, repo } = await makeWorktreeHarness();
    try {
      await expect(harness.createWorktree({ cwd: repo, name: 'feat/login' })).rejects.toMatchObject({
        name: 'KimiError',
        code: ErrorCodes.WORKTREE_INVALID_NAME,
        details: { name: 'feat/login', reason: 'slash' },
      });

      const indexPath = join(homeDir, 'projects.json');
      const originalIndex = await readFile(indexPath, 'utf8');
      try {
        await writeFile(indexPath, '{not-valid-json');
        const locateErr: unknown = await harness.resolveWorkLocation(repo).catch((error: unknown) => error);
        expect(isKimiError(locateErr)).toBe(true);
      } finally {
        await writeFile(indexPath, originalIndex);
      }
    } finally {
      restoreEnvs();
    }
  });

  it('rejects unsupported worktree methods on SDKRpcClientBase with NOT_IMPLEMENTED', async () => {
    await expect(SDKRpcClientBase.prototype.resolveWorkLocation('/tmp/repo')).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
    await expect(SDKRpcClientBase.prototype.listWorktrees('/tmp/repo')).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
    await expect(SDKRpcClientBase.prototype.createWorktree({ cwd: '/tmp/repo' })).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
    await expect(
      SDKRpcClientBase.prototype.inspectWorktreeRemoval({ repoRoot: '/tmp/repo', path: '/tmp/wt', deleteBranch: false }),
    ).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
    await expect(
      SDKRpcClientBase.prototype.removeWorktree({ repoRoot: '/tmp/repo', path: '/tmp/wt', deleteBranch: false, discard: 'all' }),
    ).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
  });

  it('lists a managed worktree from the repo and from the worktree itself', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });
      const path = created.worktree.path;
      const head = (await git(repo, 'rev-parse', 'HEAD')).trim();
      const worktrees = [{ path, name: 'feat-a', head, branch: undefined, missing: false, managed: true }];
      expect(await harness.listWorktrees(repo)).toEqual({
        repoRoot: repo,
        currentCheckoutRoot: repo,
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees,
      });
      expect(await harness.listWorktrees(path)).toEqual({
        repoRoot: repo,
        currentCheckoutRoot: path,
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees,
      });
    } finally {
      restoreEnvs();
    }
  });

  it('inspects a worktree removal and refuses a discard that does not cover its changes', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });
      const path = created.worktree.path;
      await writeFile(join(path, 'scratch.txt'), 'draft\n');
      const target = { repoRoot: repo, path, deleteBranch: false };
      expect(await harness.inspectWorktreeRemoval(target)).toMatchObject({
        path,
        missing: false,
        uncommittedFiles: 1,
        uniqueCommits: 0,
      });
      await expect(
        harness.removeWorktree({ ...target, discard: { uncommittedFiles: 0, uniqueCommits: 0 } }),
      ).rejects.toMatchObject({ code: ErrorCodes.WORKTREE_HAS_UNCOMMITTED, details: { path, uncommittedFiles: 1 } });
    } finally {
      restoreEnvs();
    }
  });

  it('removes a worktree after discarding its changes', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });
      const path = created.worktree.path;
      const head = (await git(repo, 'rev-parse', 'HEAD')).trim();
      await writeFile(join(path, 'scratch.txt'), 'draft\n');

      await harness.removeWorktree({
        repoRoot: repo,
        path,
        deleteBranch: false,
        discard: { uncommittedFiles: 1, uniqueCommits: 0 },
      });
      expect(await harness.listWorktrees(repo)).toEqual({
        repoRoot: repo,
        currentCheckoutRoot: repo,
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees: [],
      });
      await expect(readdir(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      restoreEnvs();
    }
  });

  it('creates and removes a worktree when [experimental] worktree = true remains in config.toml', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-cfg-home-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), '[experimental]\nworktree = true\n');
    const repo = await makeRepo();

    const creator = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const created = await creator.createWorktree({ cwd: repo, name: 'cfg-remove' });
    await creator.close();

    const remover = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await remover.removeWorktree({
        repoRoot: created.repoRoot,
        path: created.worktree.path,
        deleteBranch: false,
        discard: { uncommittedFiles: 0, uniqueCommits: 0 },
      });
      await expect(readdir(created.worktree.path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await remover.close();
      restoreEnvs();
    }
  });
});

describe('SDKRpcClientV2 explicit MCP upserts', () => {
  const unreachable = { transport: 'http', url: 'http://127.0.0.1:1/mcp' } as const;

  it('lands an explicit reconnect and an unpersisted add in the session without leaking into sibling sessions or the project view', async () => {
    const restoreTrust = trustWorkspaceForTest();
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    await mkdir(join(workDir, '.kimi-code'), { recursive: true });
    await writeFile(
      join(workDir, '.kimi-code', 'mcp.json'),
      JSON.stringify({ mcpServers: { project: { command: 'never-runs', enabled: false } } }),
      'utf-8',
    );
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_mcp_upsert', workDir });
      const handle = getLiveSessionById(client.engineAccessor, 'ses_mcp_upsert')!.accessor.get(
        ISessionMcpHandle,
      );
      await handle.ready;

      await client.reconnectMcpServer({
        sessionId: 'ses_mcp_upsert',
        name: 'project',
        config: { name: 'project', ...unreachable },
      });
      await client.addSessionMcpServer({
        sessionId: 'ses_mcp_upsert',
        server: { name: ' added ', ...unreachable },
      });

      expect(handle.connectionManager.get('project')?.transport).toBe('http');
      expect(handle.connectionManager.get('added')?.transport).toBe('http');
      const listed = await client.listMcpServers({ sessionId: 'ses_mcp_upsert' });
      expect(listed.map((entry) => [entry.name, entry.transport]).toSorted()).toEqual([
        ['added', 'http'],
        ['project', 'http'],
      ]);

      await client.createSession({ id: 'ses_mcp_sibling', workDir });
      const sibling = await client.listMcpServers({ sessionId: 'ses_mcp_sibling' });
      expect(sibling.map((entry) => [entry.name, entry.transport, entry.status])).toEqual([
        ['project', 'stdio', 'disabled'],
      ]);
      const workspace = await client.listWorkspaceMcpServers(workDir);
      expect(workspace.map((entry) => [entry.name, entry.status])).toEqual([['project', 'disabled']]);
    } finally {
      await client.close();
      restoreTrust();
    }
  });

  it('keeps rejecting explicit-config upserts for sessions that carry ephemeral servers', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      const session = await client.engineAccessor.get(ISessionManager).create({
        workDir,
        mcpServers: { eph: { ...unreachable, enabled: false } },
      });

      const reconnectError = await captureRejection(
        client.reconnectMcpServer({
          sessionId: session.id,
          name: 'eph',
          config: { name: 'eph', ...unreachable },
        }),
      );
      expect(reconnectError).toMatchObject({
        code: ErrorCodes.NOT_IMPLEMENTED,
        message:
          'reconnectMcpServer with an explicit config is not supported for v2 sessions with ephemeral MCP servers',
      });
      const addError = await captureRejection(
        client.addSessionMcpServer({ sessionId: session.id, server: { name: 'added', ...unreachable } }),
      );
      expect(addError).toMatchObject({
        code: ErrorCodes.NOT_IMPLEMENTED,
        message: 'addSessionMcpServer is not supported for v2 sessions with ephemeral MCP servers',
      });
    } finally {
      await client.close();
    }
  });
});
