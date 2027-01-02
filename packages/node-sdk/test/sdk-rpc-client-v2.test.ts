import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
  FileTokenStorage,
  resolveKimiCodeOAuthRef,
  resolveKimiTokenStorageName,
} from '@moonshot-ai/kimi-code-account';
import { createGitRepository, createGitWorktree, fakeMcpServer, normalize, removeDirectory, slashPathOf, type GitWorktreeLayout } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say } from '@moonshot-ai/testkit/model';
import { createKimiServices, createModelCatalog, startModelCatalog } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
  type ClientKind,
  type WorktreeCreateEvent,
} from '#/index';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import type { LoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import type { Message as LoopMessage } from '@moonshot-ai/core/llm/message';
import { foldAgentWireReplay } from '#/v2/resume-replay';
import {
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  Error2,
  getLiveSessionById,
  HostProcessError,
  IAgentIdentity,
  IAgentTodoService,
  IAgentLifecycleService,
  IAgentConversationUndoService,
  IAgentFullCompactionService,
  IAgentPluginCommandService,
  IAgentLoopService,
  IAgentSkillService,
  IAgentToolActivationService,
  INotifyUserTool,
  IAtomicDocumentStore,
  IConfigService,
  ISessionContext,
  ISessionWorkspaceContext,
  IAgentTowerService,
  IHostRequestHeaders,
  IMcpManagementService,
  IMcpOAuthService,
  ISessionIndex,
  ISessionManager,
  ISessionMcpHandle,
  ISessionLockService,
  IProjectInstanceManager,
  IEnvironmentService,
  IProjectService,
  MAIN_AGENT_ID,
  OsProcessErrors,
  WorktreeErrors,
  APIProviderRateLimitError,
  APIStatusError,
  type PromptOrigin,
} from '@moonshot-ai/agent-core-v2';

import { ISessionMediaStore } from '@moonshot-ai/agent-core-v2/features/media/sessionMediaStore';
import { IAppendLogStore } from '@moonshot-ai/agent-core-v2/persistence/interface/appendLogStore';
import { AGENT_WIRE_RECORD_KEY } from '@moonshot-ai/agent-core-v2/wire/record';
import { CapabilityService } from '@moonshot-ai/agent-core-v2/app/capability/capabilityService';
import { ISessionAgentProfileCatalog } from '@moonshot-ai/agent-core-v2/features/agentProfile/session/sessionAgentProfileCatalog';
import { attachmentFileSource } from '@moonshot-ai/agent-core-v2/features/files/tools/fileReadSource';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostFsService';
import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { IProjectPersistence } from '@moonshot-ai/agent-core-v2/app/project/projectPersistence';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { FakeEnvironment } from '@moonshot-ai/agent-core-v2/environment/fakeEnvironment';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';

import { McpOAuthService as McpOAuthServiceV2 } from '@moonshot-ai/agent-core-v2/mcpCore/oauth/service';
import { TowerStore } from '@moonshot-ai/agent-core-v2/features/tower/protocol/store';
import { prepareNativeTool, runNativeTool } from '../../agent-core-v2/test/tools/fixtures/execute-tool';

import { TEST_IDENTITY } from './test-identity';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/modelsDevUpstream';
import { recordingTelemetry, type TelemetryRecord } from './telemetry';

const hostEnvProbe = vi.hoisted(() => ({ failWithMissingShell: false }));

vi.mock('@moonshot-ai/agent-core-v2/_base/execEnv/environmentProbe', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@moonshot-ai/agent-core-v2/_base/execEnv/environmentProbe')
  >();
  return {
    ...actual,
    probeHostEnvironmentFromNode: () =>
      hostEnvProbe.failWithMissingShell
        ? Promise.reject(
            new actual.ProbeShellNotFoundError('Git Bash missing (stubbed)', [
              'C:\\Program Files\\Git\\bin\\bash.exe',
            ]),
          )
        : actual.probeHostEnvironmentFromNode(),
  };
});

const tempDirs: string[] = [];

afterEach(async () => {
  resetModelsDevUpstreamForTest();
  await drainSessionIndexMirror();
  await drainQueryStoreDisposals();
  for (const dir of tempDirs.splice(0)) {
    await removeDirectory(dir);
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

async function makeHarness(): Promise<{ harness: KimiHarness; homeDir: string }> {
  const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
  tempDirs.push(homeDir);
  return { harness: createKimiHarness({ homeDir, identity: TEST_IDENTITY }), homeDir };
}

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
    } catch {}
  }
  return false;
}

async function findSessionDir(homeDir: string, sessionId: string): Promise<string> {
  for (const bucket of await readdir(join(homeDir, 'sessions'))) {
    const candidate = join(homeDir, 'sessions', bucket, sessionId);
    try {
      await readdir(candidate);
      return candidate;
    } catch {}
  }
  throw new Error(`no persisted directory found for session ${sessionId}`);
}

async function attachFakeBoxEnvironment(client: SDKRpcClientV2, hostInfo: { homeDir?: string } = {}) {
  const attached = await (client as unknown as {
    remoteEnvironmentProvider: Promise<{ dispose(): void | Promise<void> } | undefined>;
  }).remoteEnvironmentProvider;
  await attached?.dispose();
  return client.engineAccessor.get(IEnvironmentService).addProvider({
    id: 'fake-box-provider',
    attach: async (host) => {
      const fake = new FakeEnvironment(
        { environmentId: 'fake-box', generation: 'fake-generation' },
        { capabilities: ['fs', 'process'], host: hostInfo, pathClass: process.platform === 'win32' ? 'win32' : 'posix' },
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

describe('SDKRpcClientV2 (agent-core-v2 wiring)', () => {
  describe('session clientKind and visibility', () => {
    async function makeClientKindClient(clientKind?: ClientKind): Promise<{ client: SDKRpcClientV2; homeDir: string; workDir: string }> {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-home-'));
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-work-'));
      tempDirs.push(homeDir, workDir);
      const client = new SDKRpcClientV2({
        homeDir,
        identity: TEST_IDENTITY,
        ...(clientKind === undefined ? {} : { clientKind }),
      });
      return { client, homeDir, workDir };
    }

    async function readStateJson(homeDir: string, sessionId: string): Promise<Record<string, unknown>> {
      const dir = await findSessionDir(homeDir, sessionId);
      return JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')) as Record<string, unknown>;
    }

    async function readIndexLines(homeDir: string): Promise<Record<string, unknown>[]> {
      const raw = await readFile(join(homeDir, 'session_index.jsonl'), 'utf8');
      return raw.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    it('writes matching clientKind and visibility to state.json, the session index, and session_index.jsonl for CLI sessions', async () => {
      const { client, homeDir, workDir } = await makeClientKindClient('cli');
      try {
        const session = await client.createSession({ workDir });
        const expected = { clientKind: 'cli', visibility: ['cli'] };
        expect(await readStateJson(homeDir, session.id)).toMatchObject(expected);
        expect(await client.engineAccessor.get(ISessionIndex).get(session.id)).toMatchObject(expected);
        const lines = await readIndexLines(homeDir);
        expect(lines.find((line) => line['sessionId'] === session.id)).toMatchObject(expected);
      } finally {
        await client.close();
      }
    });

    it('leaves third-party SDK sessions without clientKind or visibility across all files', async () => {
      const { client, homeDir, workDir } = await makeClientKindClient();
      try {
        const session = await client.createSession({ workDir });
        const state = await readStateJson(homeDir, session.id);
        expect(state['clientKind']).toBeUndefined();
        expect(state['visibility']).toBeUndefined();
        const summary = await client.engineAccessor.get(ISessionIndex).get(session.id);
        expect(summary?.clientKind).toBeUndefined();
        expect(summary?.visibility).toBeUndefined();
        const line = (await readIndexLines(homeDir)).find((entry) => entry['sessionId'] === session.id);
        expect(line?.['clientKind']).toBeUndefined();
        expect(line?.['visibility']).toBeUndefined();
      } finally {
        await client.close();
      }
    });

    it('does not backfill clientKind or visibility when resuming a legacy session from CLI', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-home-'));
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-work-'));
      tempDirs.push(homeDir, workDir);
      const legacyClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
      const created = await legacyClient.createSession({ workDir });
      await legacyClient.close();

      const cliClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'cli' });
      try {
        await cliClient.resumeSession({ id: created.id });
        const state = await readStateJson(homeDir, created.id);
        expect(state['clientKind']).toBeUndefined();
        expect(state['visibility']).toBeUndefined();
        const summary = await cliClient.engineAccessor.get(ISessionIndex).get(created.id);
        expect(summary?.clientKind).toBeUndefined();
        expect(summary?.visibility).toBeUndefined();
      } finally {
        await cliClient.close();
      }
    });

    it('stamps forks with the forking clientKind and widens the parent project visibility for desktop sessions', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-home-'));
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-surface-work-'));
      tempDirs.push(homeDir, workDir);

      const cliClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'cli' });
      const cliSession = await cliClient.createSession({ workDir });
      const cliProject = (await cliClient.engineAccessor.get(IProjectService).list())[0]!;
      expect(cliProject).toMatchObject({ clientKind: 'cli', visibility: ['cli'] });
      await cliClient.close();

      const desktopClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'desktop' });
      let desktopForkId: string;
      try {
        const forked = await desktopClient.forkSession({ id: cliSession.id });
        desktopForkId = forked.id;
        const forkedState = await readStateJson(homeDir, forked.id);
        expect(forkedState['clientKind']).toBe('desktop');
        expect(forkedState['visibility']).toEqual(['desktop', 'cli']);
        const forkedLine = (await readIndexLines(homeDir)).find((entry) => entry['sessionId'] === forked.id);
        expect(forkedLine?.['clientKind']).toBe('desktop');
        expect(forkedLine?.['visibility']).toEqual(['desktop', 'cli']);

        const widenedProject = await desktopClient.engineAccessor.get(IProjectService).get(cliProject.id);
        expect(widenedProject?.clientKind).toBe('cli');
        expect(widenedProject?.visibility).toEqual(['cli', 'desktop']);
      } finally {
        await desktopClient.close();
      }

      const cliAgain = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'cli' });
      try {
        const forkedByCli = await cliAgain.forkSession({ id: desktopForkId });
        expect(await readStateJson(homeDir, forkedByCli.id)).toMatchObject({
          clientKind: 'cli',
          visibility: ['cli'],
        });
      } finally {
        await cliAgain.close();
      }
    });

    it('filters listSessionsPage by host visibility with lossless pagination while keeping sessionId lookup open', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-visibility-home-'));
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-visibility-work-'));
      tempDirs.push(homeDir, workDir);

      const createdByKind = new Map<ClientKind | 'legacy', string>();
      for (const kind of ['cli', 'vscode', 'acp', 'desktop', 'cli/web', 'cli/rc', 'desktop/rc', 'legacy'] as const) {
        const writer = new SDKRpcClientV2({
          homeDir,
          identity: TEST_IDENTITY,
          ...(kind === 'legacy' ? {} : { clientKind: kind }),
        });
        try {
          const session = await writer.createSession({ workDir });
          createdByKind.set(kind, session.id);
        } finally {
          await writer.close();
        }
      }

      const cliReader = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'cli' });
      try {
        const seen: string[] = [];
        let before: string | undefined;
        for (;;) {
          const page = await cliReader.listSessionsPage({ limit: 2, before });
          expect(page.items.length).toBeLessThanOrEqual(2);
          seen.push(...page.items.map((s) => s.id));
          if (page.nextCursor === undefined) break;
          before = page.nextCursor;
        }
        const expectedCli = ['cli', 'desktop', 'cli/web', 'cli/rc', 'desktop/rc', 'legacy'].map(
          (k) => createdByKind.get(k as ClientKind | 'legacy')!,
        );
        expect(seen.toSorted()).toEqual(expectedCli.toSorted());
        expect(new Set(seen).size).toBe(seen.length);

        const workdirScoped = await cliReader.listSessions({ workDir });
        expect(workdirScoped.map((s) => s.id).toSorted()).toEqual(expectedCli.toSorted());

        const direct = await cliReader.listSessionsPage({ sessionId: createdByKind.get('vscode')! });
        expect(direct.items.map((s) => s.id)).toEqual([createdByKind.get('vscode')!]);
      } finally {
        await cliReader.close();
      }

      const vscodeReader = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'vscode' });
      try {
        const listed = await vscodeReader.listSessions();
        expect(listed.map((s) => s.id).toSorted()).toEqual(
          [createdByKind.get('vscode')!, createdByKind.get('legacy')!].toSorted(),
        );
      } finally {
        await vscodeReader.close();
      }

      const sdkReader = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
      try {
        expect((await sdkReader.listSessions()).map((s) => s.id).toSorted()).toEqual(
          [...createdByKind.values()].toSorted(),
        );
      } finally {
        await sdkReader.close();
      }
    });

    it('widens a restricted implicit project to unrestricted when an uninstrumented SDK creates or forks in it', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-unrestricted-home-'));
      const createDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-unrestricted-create-'));
      const forkDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-unrestricted-fork-'));
      tempDirs.push(homeDir, createDir, forkDir);

      const cliClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, clientKind: 'cli' });
      const cliSession = await cliClient.createSession({ workDir: forkDir });
      const createProject = await cliClient.engineAccessor.get(IProjectService).resolveImplicit(createDir);
      const forkProject = await cliClient.engineAccessor.get(IProjectService).resolveImplicit(forkDir);
      expect(createProject.visibility).toEqual(['cli']);
      expect(forkProject.visibility).toEqual(['cli']);
      await cliClient.close();

      const sdkClient = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
      try {
        await sdkClient.createSession({ workDir: createDir });
        await sdkClient.forkSession({ id: cliSession.id });
        expect(
          (await sdkClient.engineAccessor.get(IProjectService).get(createProject.id))?.visibility,
        ).toBeUndefined();
        expect(
          (await sdkClient.engineAccessor.get(IProjectService).get(forkProject.id))?.visibility,
        ).toBeUndefined();
        expect(
          (await sdkClient.engineAccessor.get(IProjectService).get(forkProject.id))?.clientKind,
        ).toBe('cli');
      } finally {
        await sdkClient.close();
      }
    });
  });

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
    const install = vi.spyOn(CapabilityService.prototype, 'installCapability').mockResolvedValue(status);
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
    await writeFile(join(homeDir, 'config.toml'), (runtimeConfigToml('/remote/work') + '\n[prompt_prediction]\nenabled = false\n'));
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
      expect(await client.getStatus({ sessionId: session.id })).toMatchObject({
        model: 'stub',
        loopLifecycleEvents: true,
      });
    } finally {
      await client.close();
    }
  });

  it('resolves relative agent files, skill dirs and extra dirs from the directory each local or remote session starts in', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-remote-'));
    tempDirs.push(homeDir, remoteDir);
    const { main, worktree } = await gitWorktreeLayout();
    const subdir = join(worktree, 'src');
    const agentFile = (name: string) => `---\nname: ${name}\ndescription: ${name}\n---\n\nYou are ${name}.\n`;
    for (const [checkout, tag] of [[main, 'main'], [worktree, 'fix']] as const) {
      await writeSkill(join(checkout, 'cli-skills', `${tag}-explicit`), `${tag}-explicit`);
      await writeSkill(join(checkout, 'team-skills', `${tag}-extra`), `${tag}-extra`);
      await mkdir(join(checkout, 'team-agents'));
      await writeFile(join(checkout, 'team-agents', 'team.md'), agentFile(`${tag}-team`));
      await writeFile(join(checkout, 'reviewer.md'), agentFile(`${tag}-reviewer`));
    }
    await mkdir(subdir);
    await writeFile(join(subdir, 'reviewer.md'), agentFile('subdir-reviewer'));
    await writeFile(
      join(homeDir, 'config.toml'), (`extra_skill_dirs = ["team-skills"]\nextra_agent_dirs = ["team-agents"]\n${runtimeConfigToml('/remote/work')}` + '\n[prompt_prediction]\nenabled = false\n'),
    );
    const client = new SDKRpcClientV2({
      homeDir,
      identity: TEST_IDENTITY,
      skillDirs: ['./cli-skills'],
      agentFiles: ['./reviewer.md'],
    });
    const provider = await attachFakeBoxEnvironment(client);
    const configured = (skills: readonly { readonly name: string }[]) =>
      skills.map((skill) => skill.name).filter((name) => /^(main|fix)-/.test(name)).toSorted();
    try {
      for (const [workDir, reviewer, tag] of [
        [main, 'main-reviewer', 'main'],
        [worktree, 'fix-reviewer', 'fix'],
        [subdir, 'subdir-reviewer', 'fix'],
      ] as const) {
        for (const environment of [{}, { environmentId: 'fake-box', environmentCwd: remoteDir }]) {
          const session = await client.engineAccessor.get(ISessionManager).create({
            workDir,
            ...environment,
            mainAgentBinding: { profile: reviewer },
          });
          const agents = session.accessor.get(ISessionAgentProfileCatalog).list()
            .map((profile) => profile.name)
            .filter((name) => /-(team|reviewer)$/.test(name))
            .toSorted();

          expect(agents).toEqual([`${tag}-team`, reviewer].toSorted());
          expect(configured(await client.listSkills({ sessionId: session.id }))).toEqual([`${tag}-explicit`, `${tag}-extra`]);
        }
        expect(configured(await client.listWorkspaceSkills(workDir))).toEqual([`${tag}-explicit`, `${tag}-extra`]);
      }
    } finally {
      await provider.dispose();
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
      await expect(session.predictNextPrompt({
        predictionId: 'prediction-1',
        expectedTurnId: 0,
      })).resolves.toBeNull();
      await expect(session.cancelPromptPrediction('prediction-1', 'escape')).resolves.toBe(false);
    } finally {
      await harness.close();
    }
  });

  it('binds a session in a worktree to the worktree and one at the main checkout to no directory of its own', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      const atMain = await harness.createSession({ workDir: main });
      const inWorktree = await harness.createSession({ workDir: worktree });

      expect(await atMain.getEnvironment()).toEqual({ environmentId: 'local' });
      expect(await inWorktree.getEnvironment()).toEqual({ environmentId: 'local', cwd: slashPathOf(worktree) });
      expect(await harness.resolveSessionEnvironment({ workDir: main })).toEqual({ environmentId: 'local', cwd: undefined });
      expect(await harness.resolveSessionEnvironment({ workDir: worktree })).toEqual({ environmentId: 'local', cwd: slashPathOf(worktree) });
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

  async function makeEnvironmentHarness(options: { readonly defaultCwd?: string } = {}): Promise<{ harness: KimiHarness; client: SDKRpcClientV2; homeDir: string }> {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), (runtimeConfigToml(options.defaultCwd ?? '/remote/work') + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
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
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-invalid-env-work-'));
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-invalid-env-home-'));
    tempDirs.push(workDir, homeDir);
    await writeFile(join(homeDir, 'config.toml'), (config + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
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
    }
  });

  it('resolves creation defaults without creating a session', async () => {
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
      })).toEqual({ environmentId: 'local', cwd: slashPathOf(workDir) });
      expect(client.engineAccessor.get(ISessionManager).list()).toHaveLength(0);
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('resolves relative additional directories against the same remote cwd on cold resume', async () => {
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
      expect(restored.summary?.workDir).toBe(slashPathOf(workDir));
      expect(restored.summary?.additionalDirs).toContain(slashPathOf(sharedDir));
      expect(await restored.getEnvironment()).toMatchObject({ environmentId: 'fake-box', cwd: remoteDir });
      expect(getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionContext).cwd).toBe(slashPathOf(workDir));
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('keeps remote AGENTS.md context reminders on the session workdir across reloads', async () => {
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
      const contextMessages = () => main().accessor.get(IAgentLoopService).messages()
        .filter((message) => {
          const origin = message.attributes?.origin as PromptOrigin | undefined;
          return origin?.kind === 'injection' && origin.variant === 'agents_md_context';
        })
        .map((message) => message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''));
      const prompt = main().accessor.get(IAgentLoopService).getSystemPrompt();
      expect(prompt).not.toContain('remote v1');
      expect(prompt).not.toContain('local personal');
      expect(prompt).not.toContain('local project');
      expect(prompt).not.toContain('remote personal');

      await runLoopStepHooks(main().accessor.get(IAgentLoopService));
      const initialContext = contextMessages();
      expect(initialContext).toHaveLength(1);
      expect(initialContext[0]).toContain('remote v1');
      expect(initialContext[0]).not.toContain('local project');

      await harness.reloadSession({ id: session.id });
      expect(
        main().accessor.get(IAgentLoopService).messages()
          .filter((m) => {
            const origin = m.attributes?.origin as PromptOrigin | undefined;
            return origin?.kind === 'injection' && origin.variant === 'agents_md_change';
          }),
      ).toHaveLength(0);

      await writeFile(remoteAgentsMd, 'remote v2');
      await harness.reloadSession({ id: session.id });
      await runLoopStepHooks(main().accessor.get(IAgentLoopService));
      const updated = contextMessages().at(-1)!;
      expect(updated).toContain('AGENTS.md file(s) may have changed. Read them for the latest instructions:');
      expect(updated).toContain(`- ${slashPathOf(remoteAgentsMd)}`);
      expect(updated).not.toContain('remote v2');
      expect(updated).not.toContain('remote v1');
      expect(updated).not.toContain(slashPathOf(join(workDir, 'AGENTS.md')));

      const countAfterUpdate = contextMessages().length;
      await runLoopStepHooks(main().accessor.get(IAgentLoopService));
      expect(contextMessages()).toHaveLength(countAfterUpdate);
      expect(
        main().accessor.get(IAgentLoopService).messages()
          .filter((m) => {
            const origin = m.attributes?.origin as PromptOrigin | undefined;
            return origin?.kind === 'injection' && origin.variant === 'agents_md_change';
          }),
      ).toHaveLength(0);
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('discloses and loads the project MCP servers of the worktree a remote session is launched in', async () => {
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-mcp-remote-'));
    tempDirs.push(remoteDir);
    const { main, worktree } = await gitWorktreeLayout();
    const servers = (name: string) => JSON.stringify({ mcpServers: { [name]: { command: 'never-runs' } } });
    await writeFile(join(main, '.mcp.json'), servers('main-server'), 'utf-8');
    await writeFile(join(worktree, '.mcp.json'), servers('worktree-server'), 'utf-8');
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    const disclosed = async (options: { environmentId?: string; environmentCwd?: string; sessionId?: string }) =>
      (await harness.getWorkspaceTrustInfo(worktree, options)).gatedMcpServers.map((server) => server.name);
    const loaded = async (id: string) => {
      const mcp = getLiveSessionById(client.engineAccessor, id)!.accessor.get(ISessionMcpHandle);
      await mcp.ready;
      return mcp.connectionManager.list().map((entry) => entry.name);
    };
    try {
      const session = await harness.createSession({ workDir: worktree, environmentId: 'fake-box' });
      expect(await loaded(session.id)).toEqual([]);
      await session.close();

      expect(await disclosed({ environmentId: 'fake-box', environmentCwd: remoteDir })).toEqual(['worktree-server']);
      expect(await disclosed({ sessionId: session.id })).toEqual(['worktree-server']);
      await harness.trustWorkspace(worktree);
      const created = await harness.createSession({ workDir: worktree, environmentId: 'fake-box' });
      const resumed = await harness.resumeSession({ id: session.id });

      expect(await loaded(created.id)).toEqual(['worktree-server']);
      expect(await loaded(resumed.id)).toEqual(['worktree-server']);
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('does not tag a remote session launched in a local worktree as a worktree session', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-tel-remote-'));
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-tel-remote-home-'));
    tempDirs.push(remoteDir, homeDir);
    await writeFile(join(homeDir, 'config.toml'), (runtimeConfigToml(remoteDir) + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
    const { worktree } = await gitWorktreeLayout();
    const records: TelemetryRecord[] = [];
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY, telemetry: recordingTelemetry(records) });
    const provider = await attachFakeBoxEnvironment(harness['rpc'] as SDKRpcClientV2);
    try {
      const remote = await harness.createSession({ workDir: worktree, environmentId: 'fake-box' });
      const local = await harness.createSession({ workDir: worktree });

      const started = records.filter((record) => record.event === 'session_started');
      expect(started.find((row) => row.sessionId === remote.id)?.properties).toMatchObject({ is_worktree: false });
      expect(started.find((row) => row.sessionId === remote.id)?.properties).not.toHaveProperty('worktree_origin');
      expect(started.find((row) => row.sessionId === local.id)?.properties).toMatchObject({
        is_worktree: true,
        worktree_origin: 'external',
      });
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('keeps a remote session launched in a worktree open when the local.toml of its own directory is broken on reload', async () => {
    const remoteDir = await realpath(await mkdtemp(join(tmpdir(), 'kimi-sdk-reload-remote-')));
    tempDirs.push(remoteDir);
    const { worktree } = await gitWorktreeLayout();
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      const { id } = await harness.createSession({ workDir: worktree, environmentId: 'fake-box' });
      const live = getLiveSessionById(client.engineAccessor, id);
      await mkdir(join(remoteDir, '.kimi-code'));
      await writeFile(join(remoteDir, '.kimi-code', 'local.toml'), '[workspace\n', 'utf-8');

      await expect(harness.reloadSession({ id })).rejects.toThrow('Invalid TOML');

      expect(getLiveSessionById(client.engineAccessor, id)).toBe(live);
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('keeps launch-directory project agents out of remote sessions, which read only user agents', async () => {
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
      await provider.dispose(); await harness.close();
    }
  });

  it('persists the creation binding in session meta and fails resume loudly when the environment cannot connect', async () => {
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
      expect(meta).toMatchObject({ environmentId: 'fake-box', environmentCwd: remoteDir, cwd: slashPathOf(workDir) });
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
      await provider.dispose(); await harness.close();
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

  it('resumes and forks a local session whose directory was deleted, and lists both at that directory', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-deleted-work-'));
    const { harness } = await makeHarness();
    try {
      const created = await harness.createSession({ workDir });
      await created.close();
      await rm(workDir, { recursive: true });

      const resumed = await harness.resumeSession({ id: created.id });
      expect(resumed.workDir).toBe(slashPathOf(workDir));
      const fork = await harness.forkSession({ id: created.id });
      expect(fork.workDir).toBe(slashPathOf(workDir));
      await harness.renameSession({ id: created.id, title: 'Renamed' });
      expect(
        (await harness.listSessions()).map((item) => [item.id, item.workDir]).toSorted(),
      ).toEqual([[created.id, slashPathOf(workDir)], [fork.id, slashPathOf(workDir)]].toSorted());
    } finally {
      await harness.close();
    }
  });

  it.each<[string, (homeDir: string, projectId: string) => Promise<void>]>([
    ['its project catalog is lost', async (homeDir) => {
      await rm(join(homeDir, 'projects.json'));
    }],
    ['its project was removed', async (homeDir, projectId) => {
      const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
      try {
        await (harness['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectService).delete(projectId);
      } finally {
        await harness.close();
      }
    }],
  ])('resumes a session from a removed worktree after %s', async (_label, lose) => {
    const { harness, homeDir } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const created = await harness.createSession({ workDir: worktree });
    await harness.close();
    await promisify(execFile)('git', ['worktree', 'remove', '--force', worktree], { cwd: main });
    const projectId = encodeWorkDirKey(main);
    await lose(homeDir, projectId);

    const reopened = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    try {
      expect((await reopened.resumeSession({ id: created.id })).workDir).toBe(slashPathOf(worktree));
      const workspaces = (reopened['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectService);
      expect((await workspaces.list()).map(({ id, root }) => ({ id, root }))).toEqual([{ id: projectId, root: slashPathOf(main) }]);
    } finally {
      await reopened.close();
    }
  });

  it('still refuses to resume a remote session whose directory is gone', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-remote-gone-work-'));
    const remoteDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-remote-gone-target-'));
    tempDirs.push(workDir);
    const { harness, client } = await makeEnvironmentHarness({ defaultCwd: remoteDir });
    const provider = await attachFakeBoxEnvironment(client);
    try {
      const session = await harness.createSession({ workDir, environmentId: 'fake-box', model: 'stub' });
      await session.close();
      await rm(remoteDir, { recursive: true });

      await expect(client.engineAccessor.get(ISessionManager).resume(session.id)).rejects.toMatchObject({
        code: 'environment.invalid_cwd',
        message: expect.stringContaining(remoteDir),
      });
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('keeps attached originals readable in remote sessions, forks and cold resumes without staging files', async () => {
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
      const fileId = reference.slice('kimi-file://'.length);
      expect(await session.readAttachment(fileId)).toEqual({
        data: bytes,
        mimeType: 'image/png',
        name: 'original.png',
      });
      expect(await session.readAttachment('f_attachment_missing')).toBeUndefined();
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
      expect(getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionContext).cwd).toBe(slashPathOf(workDir));
      await fork.close();
      const restoredFork = await harness.resumeSession({ id: fork.id });
      expect(getLiveSessionById(client.engineAccessor, restoredFork.id)!.accessor.get(ISessionContext).cwd).toBe(slashPathOf(workDir));
    } finally {
      await provider.dispose(); await harness.close();
    }
  });

  it('stores inline data-url prompt and steer media as session attachments instead of wire records', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-inline-media-home-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-inline-media-work-'));
    tempDirs.push(homeDir, workDir);
    await writeFile(
      join(homeDir, 'config.toml'), (`default_model = "acme/vision"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://127.0.0.1:9/v1"\n\n[models."acme/vision"]\nprovider = "acme"\nmodel = "vision-wire"\nmax_context_size = 100000\ncapabilities = ["image_in"]\n` + '\n[prompt_prediction]\nenabled = false\n'),
    );
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    const model = createFakeModel();
    model.route('prompt', () => true).script(say('seen'), say('steered'));
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
    const encodePng = (fill: number): string =>
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(8192, fill),
      ]).toString('base64');
    const prompted = encodePng(7);
    const steered = encodePng(9);
    try {
      const session = await harness.createSession({ workDir });
      await session.prompt([
        { type: 'text', text: 'look at this' },
        { type: 'image_url', imageUrl: { url: `data:image/png;base64,${prompted}` } },
      ]);
      await vi.waitFor(() => expect(model.requests()).toHaveLength(1));
      await session.steer([{ type: 'image_url', imageUrl: { url: `data:image/png;base64,${steered}` } }]);
      await vi.waitFor(() => expect(model.requests()).toHaveLength(2));
      await session.close();

      const wirePath = join(await findSessionDir(homeDir, session.id), 'agents', MAIN_AGENT_ID, 'wire.jsonl');
      const wire = await readFile(wirePath, 'utf-8');
      expect(wire).not.toContain(prompted);
      expect(wire).not.toContain(steered);
      expect(wire).toContain('kimi-file://f_attachment_');
      model.verify();
    } finally {
      fetchStub.mockRestore();
      await model.close();
      await harness.close();
    }
  });

  function stubGatedFakeBoxAttach(): { release(): void; restore(): void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi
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

  it('waits for the remote environment provider attach before resuming a remote-bound session', async () => {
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

  it('preserves status-less rate limits and verbatim backend messages in SDK payloads', () => {
    const rateLimit = new APIProviderRateLimitError(
      'backend stream rate limit',
      'req-stream',
      null,
      null,
      { statusCode: undefined },
    );
    expect(toKimiErrorPayload(rateLimit)).toMatchObject({
      code: ErrorCodes.PROVIDER_RATE_LIMIT,
      message: 'backend stream rate limit',
      details: { statusCode: undefined, requestId: 'req-stream' },
      retryable: true,
    });

    const message = '<html><title>Backend title</title><body>Backend body</body></html>\r\n';
    expect(toKimiErrorPayload(new APIStatusError(502, message, true))).toMatchObject({
      message,
    });

    const retryableClientError = new APIStatusError(400, 'explicitly retryable', true);
    expect(toKimiErrorPayload(retryableClientError)).toMatchObject({
      code: ErrorCodes.PROVIDER_API_ERROR,
      message: 'explicitly retryable',
      retryable: true,
    });

    const deterministicServerError = new APIStatusError(503, 'explicitly deterministic', false);
    expect(toKimiErrorPayload(deterministicServerError)).toMatchObject({
      code: ErrorCodes.PROVIDER_API_ERROR,
      message: 'explicitly deterministic',
      retryable: false,
    });

    for (const error of [retryableClientError, deterministicServerError]) {
      const revived = fromKimiErrorPayload(toKimiErrorPayload(error));
      expect(toKimiErrorPayload(revived).retryable).toBe(error.retryable);
    }
  });

  it('restates engine MCP management Error2s as KimiError, undeclared codes as internal', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      const management = client.engineAccessor.get(IMcpManagementService);
      const listSpy = vi.spyOn(management, 'listServers');
      const captureRejection = async (promise: Promise<unknown>): Promise<unknown> => {
        try {
          await promise;
        } catch (error) {
          return error;
        }
        return expect.unreachable('expected the call to reject');
      };
      try {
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

        listSpy.mockRejectedValueOnce(new Error2('mcp.future_code' as never, 'from a newer engine'));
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
      const notifyClient = vi.spyOn(main.accessor.get(IAgentLoopService), 'notifyClient').mockResolvedValue({
        prompt_id: 'prompt-steer',
        created_at: '2026-01-01T00:00:00.000Z',
        state: 'queued',
        steered: false,
      });
      await expect(client.steer({
        sessionId: 'ses_steer_result',
        input: [{ type: 'text', text: 'steer' }],
        promptId: 'prompt-client-steer',
      })).resolves.toEqual({
        promptId: 'prompt-steer',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'queued',
        steered: false,
      });

      const promptWithSkills = vi.spyOn(main.accessor.get(IAgentSkillService), 'promptWithSkills').mockResolvedValue({
        prompt_id: 'prompt-skill',
        created_at: '2026-01-01T00:00:00.000Z',
        state: 'running',
        steered: true,
      });
      await expect(client.promptWithSkills({
        sessionId: 'ses_steer_result',
        input: [{ type: 'text', text: 'skill steer' }],
        skills: [{ name: 'review' }],
        steerIfActive: true,
        promptId: 'prompt-client-skill',
      })).resolves.toEqual({
        promptId: 'prompt-skill',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'running',
        steered: true,
      });
      expect(notifyClient).toHaveBeenCalledWith(expect.objectContaining({
        attributes: expect.objectContaining({ promptId: 'prompt-client-steer' }),
      }));
      expect(promptWithSkills).toHaveBeenCalledWith(expect.objectContaining({
        promptId: 'prompt-client-skill',
      }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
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
      await client.getSessionWarnings({ sessionId: 'ses_lock' });
      const main = getLiveSessionById(client.engineAccessor, 'ses_lock')!
        .accessor.get(IAgentLifecycleService)
        .handleOf('main')!;
      const submitSpy = vi.spyOn(main.accessor.get(IAgentLoopService), 'submit');
      const steerSpy = vi.spyOn(main.accessor.get(IAgentLoopService), 'notifyClient');
      const skillsSpy = vi.spyOn(main.accessor.get(IAgentSkillService), 'promptWithSkills');
      const submitManualSpy = vi.spyOn(main.accessor.get(IAgentFullCompactionService), 'submitManual');
      const undoSpy = vi.spyOn(main.accessor.get(IAgentConversationUndoService), 'undo');
      const activateSpy = vi.spyOn(main.accessor.get(IAgentPluginCommandService), 'activate');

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
          rejectWith: (error) => submitSpy.mockImplementationOnce(() => {
            throw error;
          }),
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
            submitManualSpy.mockImplementationOnce(() => {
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

      const plain = new Error('not an engine error');
      undoSpy.mockRejectedValueOnce(plain);
      expect(
        await captureRejection(client.undoHistory({ sessionId: 'ses_lock', count: 1 })),
      ).toBe(plain);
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
      const handler = vi.fn(async (_summary: unknown) => {});
      client.setStaleReloadHandler('ses_stale', handler);

      const before = getLiveSessionById(client.engineAccessor, 'ses_stale');
      vi.spyOn((await mainOf()).accessor.get(IAgentConversationUndoService), 'undo')
        .mockRejectedValueOnce(stale());
      await expect(client.undoHistory({ sessionId: 'ses_stale', count: 1 })).rejects.toMatchObject({
        code: 'session.stale',
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({ id: 'ses_stale' });
      expect(getLiveSessionById(client.engineAccessor, 'ses_stale')).not.toBe(before);

      const submitManual = vi
        .spyOn((await mainOf()).accessor.get(IAgentFullCompactionService), 'submitManual')
        .mockImplementationOnce(() => {
          throw stale();
        });
      await expect(client.compact({ sessionId: 'ses_stale' })).rejects.toMatchObject({
        code: 'compaction.unable',
      });
      expect(submitManual).toHaveBeenCalledTimes(1);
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
    const other = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    let otherClosed = false;
    try {
      await client.createSession({ id: 'ses_btw_stale', workDir });
      await client.getSessionWarnings({ sessionId: 'ses_btw_stale' });
      await other.resumeSession({ id: 'ses_btw_stale' });
      await other.importContext({
        sessionId: 'ses_btw_stale',
        content: 'updated by another client',
        source: "session 'other'",
      });
      await other.close();
      otherClosed = true;
      const handler = vi.fn(async (_summary: unknown) => {});
      client.setStaleReloadHandler('ses_btw_stale', handler);

      const agentId = await client.startBtw({ sessionId: 'ses_btw_stale' });

      expect(agentId).toMatch(/^agent-\d+$/);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({ id: 'ses_btw_stale' });
    } finally {
      await client.close();
      if (!otherClosed) await other.close();
    }
  });

  it('close() awaits the MCP OAuth service shutdown', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    client.engineAccessor.get(IMcpOAuthService);
    let releaseShutdown: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseShutdown = resolve;
    });
    const baseShutdown = McpOAuthServiceV2.prototype.shutdown;
    const shutdownSpy = vi
      .spyOn(McpOAuthServiceV2.prototype, 'shutdown')
      .mockImplementation(function (this: McpOAuthServiceV2) {
        return baseShutdown.call(this).then(() => gate);
      });
    try {
      let closed = false;
      const closePromise = client.close().then(() => {
        closed = true;
      });
      await vi.waitFor(() => {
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
    await expect(client.close()).resolves.toBeUndefined();
  });

  it('seeds the host request headers (User-Agent + X-Msh-*) into the engine', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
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
    hostEnvProbe.failWithMissingShell = true;
    const restorePlatform = stubProcessPlatform('win32');
    try {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
      tempDirs.push(homeDir);
      const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
      try {
        await expect(harness.ensureConfigFile()).rejects.toBeInstanceOf(HostProcessError);
        await expect(harness.ensureConfigFile()).rejects.toMatchObject({
          code: OsProcessErrors.codes.SHELL_GIT_BASH_NOT_FOUND,
        });
      } finally {
        await harness.close();
      }
    } finally {
      hostEnvProbe.failWithMissingShell = false;
      restorePlatform();
    }
  });

  it('does not block ensureConfigFile on the host environment probe on POSIX', async () => {
    hostEnvProbe.failWithMissingShell = true;
    const restorePlatform = stubProcessPlatform('darwin');
    try {
      const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
      tempDirs.push(homeDir);
      const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
      try {
        await expect(harness.ensureConfigFile()).resolves.toBeUndefined();
      } finally {
        await harness.close();
      }
    } finally {
      hostEnvProbe.failWithMissingShell = false;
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
        expect(typeof feature.active).toBe('boolean');
        expect(['experimental', 'beta', 'canary', 'ga']).toContain(feature.stage);
        expect(['immediate', 'next-session', 'restart']).toContain(feature.effectTiming);
      }
      const betaState = await harness.getExperimentalBetaState();
      expect(typeof betaState.enabled).toBe('boolean');
      expect(betaState.env).toBe('KIMI_CODE_EXPERIMENTAL_FLAG');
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
    const kimi = createKimiServices({ accessToken: 'test-access-token' });
    const titleBaseUrl = kimi.baseUrl;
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
      join(homeDir, 'config.toml'), (`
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
` + '\n[prompt_prediction]\nenabled = false\n'),
      'utf-8',
    );
    kimi.title('Generated title');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(kimi.fetch);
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
      kimi.verify();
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
    const kimi = createKimiServices({ accessToken: 'test-access-token' });
    const titleBaseUrl = kimi.baseUrl;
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
      join(homeDir, 'config.toml'), (`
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
` + '\n[prompt_prediction]\nenabled = false\n'),
      'utf-8',
    );
    kimi.title('Generated title');
    const titleRequest = kimi.holdNext('title');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(kimi.fetch);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });

    try {
      await client.createSession({ id: 'ses_title_race', workDir });
      await client.importContext({
        sessionId: 'ses_title_race',
        content: 'Generate a concise title for this session',
        source: "session 'source-session'",
      });
      await client.closeSession({ sessionId: 'ses_title_race' });

      const titlePromise = client.generateSessionTitle({ id: 'ses_title_race' });
      await titleRequest.reached();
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

      titleRequest.release();
      await closeStarted;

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

      await client.renameSession({ id: 'ses_title_race', title: 'Resumed title' });
      await expect
        .poll(
          async () =>
            (await client.listSessions({ workDir })).find((item) => item.id === 'ses_title_race')
              ?.title,
          { interval: 50, timeout: 4000 },
        )
        .toBe('Resumed title');
      kimi.verify();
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
      const closing = session.close();
      const resumed = await harness.resumeSession({ id: 'ses_resume_race' });
      await closing;

      expect(resumed).not.toBe(session);
      expect(session.isClosed).toBe(true);
      expect(resumed.isClosed).toBe(false);
      expect(resumed.getResumeState()).toBeTruthy();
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
      expect(JSON.stringify(resumed.getResumeState()?.agents[MAIN_AGENT_ID]?.replay))
        .toContain('persisted occupied history');
      expect(owner.engineAccessor.get(ISessionLockService).held('ses_resume_occupied')).toBe(true);
      await expect(resumed.prompt('must not write while occupied')).rejects.toMatchObject({
        code: ErrorCodes.SESSION_OCCUPIED,
      });
    } finally {
      await harness.close();
      await owner.close();
    }
  });

  it('resumes an occupied session with background tasks read-only and reloads task notifications once unlocked', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-resume-occupied-task-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    await writeFile(
      join(homeDir, 'config.toml'), (`default_model = "acme/main"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://127.0.0.1:9/v1"\n\n[models."acme/main"]\nprovider = "acme"\nmodel = "main-wire"\nmax_context_size = 100000\n` + '\n[prompt_prediction]\nenabled = false\n'),
    );
    const owner = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    const sessionId = 'ses_resume_occupied_task';
    const model = createFakeModel();
    model.route('prompt', () => true).script(say('reloaded and continued'));
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);

    try {
      await owner.createSession({ id: sessionId, workDir });
      await owner.importContext({
        sessionId,
        content: 'persisted occupied task history',
        source: "session 'owner'",
      });
      const live = getLiveSessionById(owner.engineAccessor, sessionId)!;
      const wireScope = live.accessor.get(ISessionContext).scope(`agents/${MAIN_AGENT_ID}`);
      const logs = owner.engineAccessor.get(IAppendLogStore);
      const baseTask = {
        kind: 'process',
        command: 'sleep 60',
        pid: 4242,
        exitCode: null,
        detached: true,
        startedAt: 1,
      };
      logs.append(wireScope, AGENT_WIRE_RECORD_KEY, {
        type: 'task.started',
        agentId: MAIN_AGENT_ID,
        info: { ...baseTask, taskId: 'task-running', description: 'running task', status: 'running', endedAt: null },
      });
      logs.append(wireScope, AGENT_WIRE_RECORD_KEY, {
        type: 'task.started',
        agentId: MAIN_AGENT_ID,
        info: { ...baseTask, taskId: 'task-done', description: 'done task', status: 'running', endedAt: null },
      });
      logs.append(wireScope, AGENT_WIRE_RECORD_KEY, {
        type: 'task.terminated',
        agentId: MAIN_AGENT_ID,
        info: { ...baseTask, taskId: 'task-done', description: 'done task', status: 'completed', endedAt: 2, exitCode: 0 },
      });
      await logs.flush();
      await owner.closeSession({ sessionId });
      owner.engineAccessor.get(ISessionLockService).hold(sessionId);

      const resumed = await harness.resumeSession({ id: sessionId });
      expect(JSON.stringify(resumed.getResumeState()?.agents[MAIN_AGENT_ID]?.replay))
        .toContain('persisted occupied task history');
      expect(owner.engineAccessor.get(ISessionLockService).held(sessionId)).toBe(true);
      await expect(resumed.prompt('must not write while occupied')).rejects.toMatchObject({
        code: ErrorCodes.SESSION_OCCUPIED,
      });

      const readTaskMessages = async (): Promise<unknown[]> => {
        const items: unknown[] = [];
        for await (const record of logs.read<Record<string, unknown>>(wireScope, AGENT_WIRE_RECORD_KEY)) {
          if (
            record['type'] === 'context.append_message' &&
            ((record['message'] as { origin?: { kind?: string } } | undefined)?.origin?.kind === 'task')
          ) {
            items.push(record['message']);
          }
        }
        return items;
      };
      expect(await readTaskMessages()).toEqual([]);

      owner.engineAccessor.get(ISessionLockService).release(sessionId);
      await resumed.prompt('continue after lock release');
      await vi.waitFor(() => {
        expect(model.requests()).toHaveLength(1);
        expect(model.requests()[0]?.state).toBe('finished');
      });
      const requestBody = JSON.stringify(model.requests()[0]?.body);
      expect(requestBody).toContain('task-running');
      expect(requestBody).toContain('task-done');
      await vi.waitFor(async () => {
        expect(await readTaskMessages()).toHaveLength(2);
      });
      model.verify();
    } finally {
      fetchStub.mockRestore();
      await model.close();
      await harness.close();
      await owner.close();
    }
  });

  it('resumes persisted wire state and recovers a legacy session with a missing default model', async () => {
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

      const limited = await client.resumeSession({ id: 'ses_resume_fold', replayTurnLimit: 1 });
      const expectedLimited = await foldAgentWireReplay(wirePath, 1);
      const limitedMain = limited.agents[MAIN_AGENT_ID];
      expect(limitedMain?.replay).toEqual(expectedLimited.replay);
      expect(limitedMain?.toolStore).toEqual(expectedLimited.toolStore);
      expect(JSON.stringify(limitedMain?.replay)).toContain('second imported turn');
      expect(JSON.stringify(limitedMain?.replay)).not.toContain('first imported turn');
      expect(
        limitedMain?.replay.flatMap((record) =>
          record.type === 'message' ? [record.message] : [],
        ),
      ).toEqual([expect.objectContaining({ role: 'user', toolCalls: [] })]);
      expect(Object.keys(limited.agents)).toEqual([MAIN_AGENT_ID]);

      const live = await client.resumeSession({ id: 'ses_resume_fold', replayTurnLimit: 1 });
      expect(live.agents[MAIN_AGENT_ID]?.replay).toEqual(expectedLimited.replay);
      await client.closeSession({ sessionId: 'ses_resume_fold' });

      const full = await client.resumeSession({ id: 'ses_resume_fold' });
      const expectedFull = await foldAgentWireReplay(wirePath);
      expect(full.agents[MAIN_AGENT_ID]?.replay).toEqual(expectedFull.replay);
      expect(JSON.stringify(full.agents[MAIN_AGENT_ID]?.replay)).toContain('first imported turn');
      expect(
        full.agents[MAIN_AGENT_ID]?.replay.flatMap((record) =>
          record.type === 'message' ? [record.message] : [],
        ),
      ).toEqual([
        expect.objectContaining({ role: 'user', toolCalls: [] }),
        expect.objectContaining({ role: 'user', toolCalls: [] }),
      ]);
      await client.closeSession({ sessionId: 'ses_resume_fold' });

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
      await client.createSession({ id: 'ses_resume_missing_default', workDir, model: 'acme/old' });
      await client.closeSession({ sessionId: 'ses_resume_missing_default' });
      const legacyDir = await findSessionDir(homeDir, 'ses_resume_missing_default');
      const legacyWirePath = join(legacyDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
      const legacyRecords = (await readFile(legacyWirePath, 'utf-8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      for (const record of legacyRecords) delete record['profileName'];
      await writeFile(legacyWirePath, `${legacyRecords.map((record) => JSON.stringify(record)).join('\n')}\n`);
      await writeFile(
        join(homeDir, 'config.toml'), (`default_model = "acme/old"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://acme.example.test/v1"\n\n[models."acme/new"]\nprovider = "acme"\nmodel = "new-wire"\nmax_context_size = 100000\n` + '\n[prompt_prediction]\nenabled = false\n'),
      );
      await client.getConfig({ reload: true });

      const legacy = await client.resumeSession({ id: 'ses_resume_missing_default' });
      expect(legacy.agents[MAIN_AGENT_ID]?.config.modelAlias).toBe('acme/old');
      expect(legacy.warning).toContain('acme/old');
      expect(legacy.warning).toContain('/model');
      await client.setModel({ sessionId: 'ses_resume_missing_default', model: 'acme/new' });
      await expect(client.getStatus({ sessionId: 'ses_resume_missing_default' })).resolves.toMatchObject({
        model: 'acme/new',
      });
      const model = createFakeModel();
      model.route('prompt', () => true).script(say('ok'));
      const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
      try {
        await client.prompt({ sessionId: 'ses_resume_missing_default', input: [{ type: 'text', text: 'hello' }] });
        await vi.waitFor(() => {
          expect(model.requests().map((request) => (request.body as { model?: string }).model)).toEqual([
            'new-wire',
          ]);
          expect(model.requests()[0]?.state).toBe('finished');
        });
        model.verify();
      } finally {
        fetchStub.mockRestore();
        await model.close();
      }
      await expect(client.createSession({
        id: 'ses_resume_invalid_explicit',
        workDir,
        model: 'acme/missing',
      })).rejects.toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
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
        join(homeDir, 'config.toml'), (`default_model = "acme/new"\n\n[providers.acme]\ntype = "openai"\nbase_url = "https://acme.example.test/v1"\n\n[models."acme/new"]\nprovider = "acme"\nmodel = "new-wire"\nmax_context_size = 200000\n` + '\n[prompt_prediction]\nenabled = false\n'),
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
      await expect(client.getStatus({ sessionId: 'ses_resume_removed_model' })).resolves.toMatchObject({
        model: 'acme/old',
        maxContextTokens: 200_000,
      });
      await expect(
        client.setPermission({ sessionId: 'ses_resume_removed_model', mode: 'yolo' }),
      ).resolves.toBeUndefined();
      await expect(
        client.setPlanMode({ sessionId: 'ses_resume_removed_model', enabled: true }),
      ).resolves.toBeUndefined();
      await vi.waitFor(() => {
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
      await expect(session.setModel('acme/missing')).rejects.toMatchObject({
        code: ErrorCodes.CONFIG_INVALID,
      });
      expect(session.getResumeState()?.warning).toBe(summary.warning);

      await session.setModel('acme/new');
      expect(session.getResumeState()?.warning).toBeUndefined();
      await expect(client.getStatus({ sessionId: 'ses_resume_removed_model' })).resolves.toMatchObject({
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
      const sessionDir = await findSessionDir(homeDir, 'ses_resume_fail');
      const mainWirePath = join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
      await writeFile(
        mainWirePath,
        '{"type":"metadata","protocol_version":"9.9","created_at":1,"min_protocol_version":"9.9"}\n',
        'utf-8',
      );
      const mainFailure = await client.resumeSession({ id: 'ses_resume_fail' }).catch((error: unknown) => error);
      expect(isKimiError(mainFailure)).toBe(true);
      expect(mainFailure).toMatchObject({ code: ErrorCodes.WIRE_VERSION_TOO_LOW });
      expect(toKimiErrorPayload(mainFailure)).toMatchObject({
        code: ErrorCodes.WIRE_VERSION_TOO_LOW,
        message: expect.stringContaining('Upgrade Kimi Code'),
      });
      await expect(client.reloadSession({ sessionId: 'ses_resume_fail' })).rejects.toMatchObject({
        code: ErrorCodes.WIRE_VERSION_TOO_LOW,
      });
      await expect(
        client.renameSession({ id: 'ses_resume_fail', title: 'incompatible' }),
      ).rejects.toMatchObject({ code: ErrorCodes.WIRE_VERSION_TOO_LOW });

      await writeFile(
        mainWirePath,
        '{"type":"metadata","protocol_version":"1.5","created_at":1,"min_protocol_version":"1.5"}\n',
        'utf-8',
      );
      const subagentDir = join(sessionDir, 'agents', 'sub-incompatible');
      await mkdir(subagentDir, { recursive: true });
      await writeFile(
        join(subagentDir, 'wire.jsonl'),
        '{"type":"metadata","protocol_version":"9.9","created_at":1,"min_protocol_version":"9.9"}\n',
        'utf-8',
      );
      await expect(
        client.resumeSession({ id: 'ses_resume_fail', includeSubagents: true }),
      ).rejects.toMatchObject({ code: ErrorCodes.WIRE_VERSION_TOO_LOW });
      await expect(client.getStatus({ sessionId: 'ses_resume_fail' })).rejects.toMatchObject({
        code: ErrorCodes.SESSION_NOT_FOUND,
      });
      const [successful, failed] = await Promise.allSettled([
        client.resumeSession({ id: 'ses_resume_fail' }),
        client.resumeSession({ id: 'ses_resume_fail', includeSubagents: true }),
      ]);
      expect(successful.status).toBe('fulfilled');
      expect(failed.status).toBe('rejected');
      expect(failed).toMatchObject({
        reason: { code: ErrorCodes.WIRE_VERSION_TOO_LOW },
      });
      await expect(client.getStatus({ sessionId: 'ses_resume_fail' })).resolves.toBeDefined();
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
    await writeSkill(join(workDir, '.kimi-code', 'skills', 'demo-project-skill'), 'demo-project-skill');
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

  describe('workspace additional directory discovery', () => {
    it('loads legacy project directories without a session and releases the workspace lease', async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
      tempDirs.push(workDir, extraDir);
      await mkdir(join(workDir, '.kimi-code'), { recursive: true });
      await writeFile(
        join(workDir, '.kimi-code', 'local.toml'),
        `[workspace]\nadditional_dir = [${JSON.stringify(extraDir)}]\n`,
      );
      const client = harness['rpc'] as SDKRpcClientV2;
      const manager = client.engineAccessor.get(IProjectInstanceManager);
      const acquireSpy = vi.spyOn(manager, 'acquire');
      try {
        await expect(harness.getWorkspaceAdditionalDirs(workDir)).resolves.toEqual([slashPathOf(extraDir)]);
        expect(harness.sessions.size).toBe(0);
        expect(acquireSpy).toHaveBeenCalledTimes(1);
        const lease = await acquireSpy.mock.results[0]!.value;
        expect(manager.get(lease.instance.id)).toBeUndefined();
      } finally {
        await harness.close();
      }
    });

    it('loads the implicit project registry directories without a session and skips managed projects', async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
      const managedDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-managed-'));
      tempDirs.push(workDir, extraDir, managedDir);
      const client = harness['rpc'] as SDKRpcClientV2;
      const workspaces = client.engineAccessor.get(IProjectService);
      try {
        await expect(harness.getWorkspaceAdditionalDirs(workDir)).resolves.toEqual([]);
        await workspaces.create({ root: workDir, additionalDirs: [managedDir] });
        await expect(harness.getWorkspaceAdditionalDirs(workDir)).resolves.toEqual([]);
        const project = await workspaces.resolveImplicit(workDir);
        await workspaces.update(project.id, { additionalDirs: [extraDir] });
        await expect(harness.getWorkspaceAdditionalDirs(workDir)).resolves.toEqual([slashPathOf(extraDir)]);
        expect(harness.sessions.size).toBe(0);
      } finally {
        await harness.close();
      }
    });

    it('answers for a directory that does not exist, without registering it, while the other directory queries reject it', async () => {
      const { harness } = await makeHarness();
      const home = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-missing-'));
      tempDirs.push(home);
      const missing = join(home, 'missing');
      const workspaces = (harness['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectService);
      try {
        await expect(harness.getWorkspaceAdditionalDirs(missing)).resolves.toEqual([]);
        for (const query of [
          () => harness.listWorkspaceSkills(missing),
          () => harness.suggestFiles(missing, { query: 'a' }),
          () => harness.listWorkspaceMcpServers(missing),
          () => harness.getWorkspaceTrustInfo(missing),
          () => harness.trustWorkspace(missing),
        ]) {
          await expect(query()).rejects.toMatchObject({ code: ErrorCodes.FS_PATH_NOT_FOUND });
        }
        expect(await workspaces.list()).toEqual([]);
      } finally {
        await harness.close();
      }
    });

    it('keeps answering with the registered directories of a project whose directory was deleted', async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
      tempDirs.push(extraDir);
      const workspaces = (harness['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectService);
      try {
        const project = await workspaces.resolveImplicit(workDir);
        await workspaces.update(project.id, { additionalDirs: [extraDir] });
        await rm(workDir, { recursive: true });

        await expect(harness.getWorkspaceAdditionalDirs(workDir)).resolves.toEqual([slashPathOf(extraDir)]);
      } finally {
        await harness.close();
      }
    });

    it('waits for workspace directories before returning them', async () => {
      const { harness } = await makeHarness();
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
      const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
      tempDirs.push(workDir, extraDir);
      const client = harness['rpc'] as SDKRpcClientV2;
      const manager = client.engineAccessor.get(IProjectInstanceManager);
      const lease = await manager.acquire({ cwd: workDir });
      const { program } = lease.instance;
      const dirs = program.dirs;
      let releaseReady!: () => void;
      const readyGate = new Promise<void>((resolve) => {
        releaseReady = resolve;
      });
      let ready = false;
      const gatedDirs = Object.create(dirs) as typeof dirs;
      Object.defineProperties(gatedDirs, {
        ready: {
          value: readyGate.then(() => {
            ready = true;
          }),
        },
        additionalDirs: {
          get: () => (ready ? [extraDir] : []),
        },
      });
      const acquireWorkdir = program.acquireWorkdir.bind(program);
      const dirsSpy = vi.spyOn(program, 'acquireWorkdir').mockImplementation(async (...args) => ({
        ...(await acquireWorkdir(...args)),
        dirs: gatedDirs,
      }));
      try {
        let settled = false;
        const pending = harness.getWorkspaceAdditionalDirs(workDir);
        void pending.then(() => {
          settled = true;
        });
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        expect(settled).toBe(false);
        releaseReady();
        await expect(pending).resolves.toEqual([extraDir]);
      } finally {
        releaseReady();
        dirsSpy.mockRestore();
        lease.dispose();
        await harness.close();
      }
    });

    it('rejects unsupported directory discovery instead of returning an empty list', async () => {
      await expect(
        SDKRpcClientBase.prototype.getWorkspaceAdditionalDirs('/tmp/project'),
      ).rejects.toMatchObject({ code: ErrorCodes.NOT_IMPLEMENTED });
    });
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
      expect(topLevel?.items).toContainEqual(expect.objectContaining({ kind: 'directory', name: 'src' }));
      expect(topLevel?.items).toContainEqual(expect.objectContaining({ kind: 'file', name: 'README.md' }));
    } finally {
      await harness.close();
    }
  });

  it('streams suggestFiles previews and finals across additionalDirs and honors abort', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-suggest-stream-'));
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-suggest-extra-'));
    tempDirs.push(workDir, extraDir);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await mkdir(join(extraDir, 'lib'), { recursive: true });
    await writeFile(join(workDir, 'src', 'app.ts'), 'app');
    await writeFile(join(extraDir, 'lib', 'app-extra.ts'), 'extra');
    const harness = createKimiHarness({ identity: TEST_IDENTITY });
    try {
      const phases: string[] = [];
      let finalPaths: string[] = [];
      for await (const event of harness.suggestFilesStream(workDir, {
        query: 'app',
        limit: 20,
        followGitignore: false,
        additionalDirs: [join('..', basename(extraDir))],
      })) {
        phases.push(event.phase);
        if (event.phase === 'final') finalPaths = event.items.map((item) => item.path);
      }
      expect(phases.at(-1)).toBe('final');
      expect(finalPaths).toContain('src/app.ts');
      expect(finalPaths.some((path) => path.endsWith('/lib/app-extra.ts'))).toBe(true);

      const controller = new AbortController();
      controller.abort();
      const aborted: string[] = [];
      for await (const event of harness.suggestFilesStream(workDir, { query: 'app', signal: controller.signal })) {
        aborted.push(event.phase);
      }
      expect(aborted).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it('serves suggestFiles from a live remote session working directory', async () => {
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
    await writeSkill(join(workDir, '.kimi-code', 'skills', 'demo-project-skill'), 'demo-project-skill');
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

  it('returns origin and installedAt from a custom plugin install', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const source = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-plugin-'));
    tempDirs.push(homeDir, source);
    await writeFile(
      join(source, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0' }),
    );
    const rpc = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      const installed = await rpc.installPlugin({ source });
      expect(installed).toMatchObject({
        id: 'demo',
        origin: 'custom',
        installedAt: expect.any(String),
      });
      expect(installed.catalogId).toBeUndefined();
      expect(await rpc.listPlugins()).toEqual([
        expect.objectContaining({
          id: 'demo',
          origin: 'custom',
          installedAt: installed.installedAt,
        }),
      ]);
    } finally {
      await rpc.close();
    }
  });

  it('shows plugin hooks on every event the engine accepts', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const source = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-plugin-'));
    tempDirs.push(homeDir, source);
    const hooks = [
      { event: 'PreToolUse', command: 'echo pre' },
      { event: 'TurnStarted', command: 'echo turn' },
    ];
    await writeFile(
      join(source, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', hooks }),
    );
    const rpc = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await rpc.installPlugin({ source });
      expect((await rpc.getPluginInfo('demo')).manifest?.hooks).toEqual(hooks);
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
      const reread = await harness.getConfig({ reload: true });
      expect(reread.providers['b']).toBeUndefined();
      expect(reread.models?.['b/m1']).toBeUndefined();
      expect(reread.defaultModel).toBeUndefined();
      expect(reread.defaultProvider).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('excludes a removed registry provider and drops the registry with its last provider', async () => {
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        providerRegistries: { corp: { url: 'https://corp.example.test/api.json', apiKey: 'sk-corp' } },
        providers: {
          a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'corp' },
          b: { type: 'openai', baseUrl: 'https://b.example.test/v1', registry: 'corp' },
        },
      });
      const afterFirst = await harness.removeProvider('a');
      expect(afterFirst.providerRegistries?.['corp']).toEqual({
        url: 'https://corp.example.test/api.json',
        apiKey: 'sk-corp',
        exclude: ['a'],
      });

      await harness.removeProvider('b');
      const reread = await harness.getConfig({ reload: true });
      expect(reread.providers).toEqual({});
      expect(reread.providerRegistries?.['corp']).toBeUndefined();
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
          models: { 'a/m1': 'fast', 'b/m1': 'smart' },
        },
      });

      const kept = await harness.removeProvider('b');
      expect(kept.secondaryModel).toEqual({
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });

      const cleared = await harness.removeProvider('a');
      expect(cleared.secondaryModel).toEqual({
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });
      const reread = await harness.getConfig({ reload: true });
      expect(reread.secondaryModel).toEqual({
        models: { 'a/m1': 'fast', 'b/m1': 'smart' },
      });
    } finally {
      await harness.close();
    }
  });

  it('merges secondaryModel patches on setConfig and deletes keys, entries, or the section set to null', async () => {
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        secondaryModel: {
          rule: 'Cost first.',
          models: { 'a/m1': { description: 'fast', effort: 'low' }, 'b/m1': 'smart' },
        },
      });
      await harness.setConfig({
        secondaryModel: { rule: null, models: { 'b/m1': null } },
      });
      const expected = { models: { 'a/m1': { description: 'fast', effort: 'low' } } };
      expect((await harness.getConfig({ reload: true })).secondaryModel).toEqual(expected);

      expect((await harness.setConfig({ secondaryModel: null })).secondaryModel).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('imports a registry through the harness without selecting a default when the caller defers selection', async () => {
    const registry = createModelCatalog();
    registry.providers({
      example: {
        id: 'example',
        name: 'Example',
        type: 'openai',
        api: 'https://api.example.test/v1',
        models: { m1: { id: 'm1' } },
      },
    });
    setModelsDevUpstreamForTest({ fetchImpl: registry.fetch });
    const { harness } = await makeHarness();
    try {
      const result = await harness.importCustomRegistry({
        url: 'https://registry.example.test/api.json',
        setDefaultWhenUnset: false,
      });
      expect(result.modelsImported).toBe(1);
      const config = await harness.getConfig({ reload: true });
      expect(config.providers['example']).toEqual({
        type: 'openai',
        baseUrl: 'https://api.example.test/v1',
        registry: 'registry-example-test',
      });
      expect(config.providerRegistries).toEqual({
        'registry-example-test': { url: 'https://registry.example.test/api.json' },
      });
      expect(config.models?.['example/m1']).toMatchObject({ provider: 'example', model: 'm1' });
      expect(config.defaultModel).toBeUndefined();
      expect(registry.requests('catalog').map((request) => request.path)).toEqual(['/api.json']);
      expect(() => registry.verify()).not.toThrow();
    } finally {
      await harness.close();
    }
  });

  it('refreshes provider models through the harness and moves sessions off a retired default', async () => {
    const catalog = await startModelCatalog({ apiKey: 'sk-registry' });
    catalog.providers({
      acme: {
        id: 'acme',
        name: 'Acme',
        type: 'openai',
        api: 'https://acme.example.test/v1',
        models: { next: { id: 'next', default_effort: 'high' } },
      },
    });
    const { harness } = await makeHarness();
    try {
      await harness.setConfig({
        providerRegistries: { acme: { url: catalog.url, apiKey: 'sk-registry' } },
        providers: {
          acme: { type: 'openai', registry: 'acme' },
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
      catalog.verify();
    } finally {
      await harness.close();
      await catalog.close();
    }
  });

  it('round-trips the secondaryModel pool field to the [secondary_model] config section', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({
        secondaryModel: {
          rule: 'Cost first.',
          models: { 'provider/fast': 'fast and cheap' },
        },
      });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('[secondary_model]');
      expect(toml).toContain('rule = "Cost first."');
      expect(toml).toContain('[secondary_model.models]');
      expect(toml).not.toContain('[subagent.models]');

      const reread = await harness.getConfig({ reload: true });
      expect(reread.secondaryModel).toEqual({
        rule: 'Cost first.',
        models: { 'provider/fast': 'fast and cheap' },
      });
    } finally {
      await harness.close();
    }
  });

  it('exposes the engine [image] limits on the harness for client-side compression', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-image-limits-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), ('[image]\nmax_edge_px = 1200\nread_byte_budget = 65536\n' + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
    const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    try {
      await harness.getConfig();

      expect(harness.imageLimits?.maxEdgePx()).toBe(1200);
      expect(harness.imageLimits?.readByteBudget()).toBe(65536);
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

  it('persists permission.dangerousCommandGuard from setConfig across a restart', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({ permission: { dangerousCommandGuard: false } });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('dangerous_command_guard = false');
    } finally {
      await harness.close();
    }

    const restarted = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    try {
      const config = await restarted.getConfig();
      expect(config.permission?.dangerousCommandGuard).toBe(false);
    } finally {
      await restarted.close();
    }
  });

  it('persists loopControl.maxAttemptsPerStep from setConfig across a restart', async () => {
    const { harness, homeDir } = await makeHarness();
    try {
      await harness.setConfig({ loopControl: { maxAttemptsPerStep: 3 } });

      const toml = await readFile(join(homeDir, 'config.toml'), 'utf-8');
      expect(toml).toContain('max_attempts_per_step = 3');
    } finally {
      await harness.close();
    }

    const restarted = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    try {
      const config = await restarted.getConfig();
      expect(config.loopControl?.maxAttemptsPerStep).toBe(3);
    } finally {
      await restarted.close();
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

      await writeFile(join(homeDir, 'config.toml'), ('[permission]\nrules = "deny everything"\n' + '\n[prompt_prediction]\nenabled = false\n'));
      await harness.getConfig({ reload: true });
      await harness.getConfig({ reload: true });
      await writeFile(join(homeDir, 'config.toml'), '\n[prompt_prediction]\nenabled = false\n');
      await harness.getConfig({ reload: true });

      await vi.waitFor(() => expect(changes).toHaveLength(2));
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
      vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '0');
      vi.stubEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', '');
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
            .get(IAgentToolActivationService)
            .activeToolDescriptions()
            .some((tool) => tool.name === 'NotifyUser');
          expect(offered).toBe(enabled && panel);
          const prompt = agent.accessor.get(IAgentLoopService).getSystemPrompt();
          expect(prompt).not.toContain('NotifyUser');
          expect(
            agent.accessor
              .get(IAgentToolActivationService)
              .activeToolDescriptions()
              .find((tool) => tool.name === 'NotifyUser')
              ?.description.includes('Use it proactively') ?? false,
          ).toBe(enabled && panel);
          if (offered) {
            await expect(
              prepareNativeTool(agent.accessor.get(INotifyUserTool), {
                title: 'Checking',
                message: 'Checking this subtask.',
              }),
            ).resolves.toMatchObject({
              prepared: { accesses: [], approvalRule: 'NotifyUser' },
            });
          }
        }
        const main = lifecycle.handleOf('main')!;
        const originalPrompt = main.accessor.get(IAgentLoopService).getSystemPrompt();
        const fork = await lifecycle.fork(lifecycle.get('main')!, { agentId: 'fork-worker' });
        expect(
          lifecycle.handleOf(fork.agentId)!.accessor.get(IAgentLoopService).getSystemPrompt(),
        ).toBe(originalPrompt);
        const originalTools = structuredClone(
          main.accessor.get(IAgentToolActivationService).activeToolDescriptions(),
        );
        for (const [index, nextEnabled] of [!enabled, enabled, !enabled].entries()) {
          await client.setConfig({ experimental: { cli: { notify_user: nextEnabled } } });
          let current = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
          let currentMain = current.accessor.get(IAgentLifecycleService).handleOf('main')!;
          expect(currentMain.accessor.get(IAgentLoopService).getSystemPrompt()).toBe(
            originalPrompt,
          );
          expect(currentMain.accessor.get(IAgentToolActivationService).activeToolDescriptions()).toEqual(
            originalTools,
          );
          if (enabled && panel) {
            const result = await runNativeTool(currentMain.accessor.get(INotifyUserTool), {
              args: { title: 'Working', message: 'Still working.' },
            });
            expect(result).toMatchObject({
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
              .get(IAgentToolActivationService)
              .activeToolDescriptions()
              .some((tool) => tool.name === 'NotifyUser'),
          ).toBe(enabled && panel);
          expect(child.accessor.get(IAgentLoopService).getSystemPrompt()).not.toContain(
            'NotifyUser',
          );
          await client.reloadSession({ sessionId: 'ses_notify' });
          current = getLiveSessionById(client.engineAccessor, 'ses_notify')!;
          currentMain = current.accessor.get(IAgentLifecycleService).handleOf('main')!;
          expect(currentMain.accessor.get(IAgentToolActivationService).activeToolDescriptions()).toEqual(
            originalTools,
          );
          expect(currentMain.accessor.get(IAgentLoopService).getSystemPrompt()).toBe(
            originalPrompt,
          );
        }
        await client.createSession({ id: 'ses_notify_fresh', workDir });
        await client.setConfig({ experimental: { cli: { notify_user: enabled } } });
        await client.getStatus({ sessionId: 'ses_notify_fresh' });
        const fresh = getLiveSessionById(client.engineAccessor, 'ses_notify_fresh')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!;
        expect(
          fresh.accessor
            .get(IAgentToolActivationService)
            .activeToolDescriptions()
            .some((tool) => tool.name === 'NotifyUser'),
        ).toBe(!enabled && panel);
        expect(fresh.accessor.get(IAgentLoopService).getSystemPrompt()).not.toContain(
          'NotifyUser',
        );
        if (enabled || !panel) {
          expect(
            JSON.stringify(fresh.accessor.get(IAgentToolActivationService).activeToolDescriptions()),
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
        expect(migrated.accessor.get(IAgentLoopService).getSystemPrompt()).toBe(originalPrompt);
        expect(
          migrated.accessor
            .get(IAgentToolActivationService)
            .activeToolDescriptions()
            .map((tool) => tool.name),
        ).toEqual(originalTools.map((tool) => tool.name).filter((name) => name !== 'NotifyUser'));
      } finally {
        await client.close();
      }
    },
    30_000,
  );

  it('isolates [experimental.cli] notify_user and [experimental.desktop] notify_user in shared config.toml', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '1');
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', '');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-notify-cli-home-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-notify-cli-work-'));
    tempDirs.push(homeDir, workDir);
    const cliClient = new SDKRpcClientV2({
      homeDir,
      identity: TEST_IDENTITY,
      uiCapabilities: ['update_panel'],
    });
    try {
      await cliClient.setConfig({
        providers: {
          stub: {
            type: 'openai',
            baseUrl: 'https://model.example.test/v1',
            apiKey: 'YOUR_API_KEY',
          },
        },
        models: { stub: { provider: 'stub', model: 'stub', maxContextSize: 32000 } },
        defaultModel: 'stub',
        experimental: { cli: { notify_user: true }, desktop: { notify_user: false } },
      });
      await cliClient.createSession({ id: 'ses_notify_cli', workDir });
      const lifecycle = getLiveSessionById(cliClient.engineAccessor, 'ses_notify_cli')!.accessor.get(
        IAgentLifecycleService,
      );
      await lifecycle.create({ agentId: 'main', binding: { profile: 'agent', model: 'stub' } });
      const main = lifecycle.handleOf('main')!;
      await main.accessor.get(IAgentToolActivationService).activate();
      expect(
        main.accessor
          .get(IAgentToolActivationService)
          .activeToolDescriptions()
          .some((tool) => tool.name === 'NotifyUser'),
      ).toBe(true);
    } finally {
      await cliClient.close();
    }

    const desktopClient = new SDKRpcClientV2({
      homeDir,
      identity: { ...TEST_IDENTITY, platform: 'kimi_code_desktop' },
      uiCapabilities: ['update_panel'],
    });
    try {
      await desktopClient.createSession({ id: 'ses_notify_desktop_off', workDir });
      const lifecycle = getLiveSessionById(
        desktopClient.engineAccessor,
        'ses_notify_desktop_off',
      )!.accessor.get(IAgentLifecycleService);
      await lifecycle.create({ agentId: 'main', binding: { profile: 'agent', model: 'stub' } });
      const main = lifecycle.handleOf('main')!;
      await main.accessor.get(IAgentToolActivationService).activate();
      expect(
        main.accessor
          .get(IAgentToolActivationService)
          .activeToolDescriptions()
          .some((tool) => tool.name === 'NotifyUser'),
      ).toBe(false);
    } finally {
      await desktopClient.close();
    }
  });

  it('reloads workspace dirs without emitting retired workspace_dirs_change reminders and recovers from failed reload', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    const failureDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-failure-'));
    tempDirs.push(homeDir, workDir, extraDir, failureDir);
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
      const currentProgram = () => {
        const current = client.engineAccessor.get(IProjectInstanceManager).get(workspaceId);
        if (current === undefined) throw new Error('expected the current workspace program');
        return current.program;
      };
      const reloadDirs = vi.spyOn(currentProgram().dirs, 'reload');
      const projectsPath = join(homeDir, 'projects.json');
      const projects = JSON.parse(await readFile(projectsPath, 'utf8')) as {
        projects: Record<string, { root: string; additional_dirs?: string[] }>;
      };
      const project = Object.values(projects.projects).find((entry) => entry.root === slashPathOf(workDir));
      if (project === undefined) throw new Error('expected the session project');
      project.additional_dirs = [extraDir];
      await writeFile(projectsPath, JSON.stringify(projects), 'utf8');

      await client.reloadSession({ sessionId: 'ses_dirs_reload' });
      expect(reloadDirs).toHaveBeenCalledTimes(1);
      const context = () => {
        const loop = getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!
          .accessor.get(IAgentLoopService);
        loop.flushReminders();
        return loop.messages();
      };
      const dirsReminders = () =>
        context().filter((message) => {
          const origin = message.attributes?.origin as PromptOrigin | undefined;
          return origin?.kind === 'injection' && origin.variant === 'workspace_dirs_change';
        });
      expect(dirsReminders()).toHaveLength(0);
      await runLoopStepHooks(
        getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!
          .accessor.get(IAgentLoopService),
      );
      const envReminders = context().filter((message) => {
        const origin = message.attributes?.origin as PromptOrigin | undefined;
        return origin?.kind === 'injection' && origin.variant === 'environment_snapshot';
      });
      expect(envReminders.length).toBeGreaterThan(0);
      expect(JSON.stringify(envReminders.at(-1))).toContain(slashPathOf(extraDir));

      const secondReloadDirs = vi.spyOn(currentProgram().dirs, 'reload');
      await client.reloadSession({ sessionId: 'ses_dirs_reload' });
      expect(secondReloadDirs).toHaveBeenCalledTimes(1);
      expect(dirsReminders()).toHaveLength(0);

      const beforeFailure = getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!;
      const latestProjects = JSON.parse(await readFile(projectsPath, 'utf8')) as {
        projects: Record<string, { root: string; additional_dirs?: string[] }>;
      };
      const latestProject = Object.values(latestProjects.projects).find(
        (entry) => entry.root === slashPathOf(workDir),
      );
      if (latestProject === undefined) throw new Error('expected the latest session project');
      latestProject.additional_dirs = [extraDir, failureDir];
      await writeFile(projectsPath, JSON.stringify(latestProjects), 'utf8');
      const failureReloadDirs = vi.spyOn(currentProgram().dirs, 'reload');
      const instructionsReload = vi.spyOn(currentProgram().instructions, 'reload');
      instructionsReload.mockRejectedValue(new Error('instructions reload failed'));
      await expect(client.reloadSession({ sessionId: 'ses_dirs_reload' })).rejects.toThrow(
        'instructions reload failed',
      );
      instructionsReload.mockRestore();
      expect(getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')).toBe(beforeFailure);
      expect(failureReloadDirs).toHaveBeenCalledTimes(1);
      expect(dirsReminders()).toHaveLength(0);

      await client.reloadSession({ sessionId: 'ses_dirs_reload' });
      expect(dirsReminders()).toHaveLength(0);
      await runLoopStepHooks(
        getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!
          .accessor.get(IAgentLifecycleService)
          .handleOf('main')!
          .accessor.get(IAgentLoopService),
      );
      expect(
        context().filter((message) => {
          const origin = message.attributes?.origin as PromptOrigin | undefined;
          return origin?.kind === 'injection' && origin.variant === 'environment_snapshot';
        }),
      ).toHaveLength(envReminders.length);
      const workspaceDirsReminders = context().filter((message) => {
        const origin = message.attributes?.origin as PromptOrigin | undefined;
        return origin?.kind === 'injection' && origin.variant === 'workspace_dirs';
      });
      expect(workspaceDirsReminders).toHaveLength(1);
      expect(JSON.stringify(workspaceDirsReminders[0])).toContain(slashPathOf(failureDir));
      expect(
        getLiveSessionById(client.engineAccessor, 'ses_dirs_reload')!
          .accessor.get(ISessionWorkspaceContext)
          .additionalDirs.map(slashPathOf),
      ).toEqual([slashPathOf(extraDir), slashPathOf(failureDir)]);
    } finally {
      await client.close();
    }
  }, 15_000);

  it('reloads the session of one checkout while the local.toml of another checkout of the project is broken', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      const sessions = new Map<string, string>();
      for (const dir of [main, worktree]) sessions.set(dir, (await harness.createSession({ workDir: dir })).id);

      for (const [broken, intact] of [[worktree, main], [main, worktree]] as const) {
        const localToml = join(broken, '.kimi-code', 'local.toml');
        await mkdir(dirname(localToml));
        await writeFile(localToml, '[workspace\n', 'utf-8');

        expect((await harness.reloadSession({ id: sessions.get(intact)! })).workDir).toBe(slashPathOf(intact));
        await expect(harness.reloadSession({ id: sessions.get(broken)! })).rejects.toThrow(`Invalid TOML in ${slashPathOf(localToml)}`);

        await rm(localToml);
      }
    } finally {
      await harness.close();
    }
  });

  it('opens a worktree while the local.toml of the main checkout is broken, which fails only the sessions started there', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    await mkdir(join(main, '.kimi-code'));
    await writeFile(join(main, '.kimi-code', 'local.toml'), '[workspace]\nadditional_dir = 1\n', 'utf-8');
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const startInMain = () => harness.createSession({ workDir: main });
    try {
      await expect(startInMain()).rejects.toThrow('workspace.additional_dir must be an array of strings');
      expect(await harness.getWorkspaceTrustInfo(worktree)).toMatchObject({ trusted: false, projectRoot: slashPathOf(main) });
      expect(await harness.listWorkspaceSkills(worktree)).not.toEqual([]);
      expect(await harness.getWorkspaceAdditionalDirs(worktree)).toEqual([]);
      expect((await harness.createSession({ workDir: worktree })).workDir).toBe(slashPathOf(worktree));
      await expect(startInMain()).rejects.toThrow('workspace.additional_dir must be an array of strings');
    } finally {
      await harness.close();
      process.off('unhandledRejection', unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
  });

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
        { title: 'write tests', status: 'in_progress' },
        { title: 'ship it', status: 'pending' },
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

  it('defaults getTowerStatus to not_implemented on backends without support', async () => {
    const rpc = Object.create(SDKRpcClientBase.prototype) as SDKRpcClientBase;
    const session = new Session({ id: 'ses_tower_unsupported', workDir: '/tmp/work', rpc });

    await expect(session.getTowerStatus()).rejects.toMatchObject({
      code: ErrorCodes.NOT_IMPLEMENTED,
    });
  });

  it('serves setTowerMode and getStatus towerMode through the agent scope tower service', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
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
      expect((await client.getStatus({ sessionId: 'ses_tower' })).towerMode).toBe(
        mainTower().isActive,
      );

      await client.setTowerMode({ sessionId: 'ses_tower', enabled: false });
      expect((await client.getStatus({ sessionId: 'ses_tower' })).towerMode).toBe(false);

      await expect(client.setTowerMode({ sessionId: 'ses_missing', enabled: true }))
        .rejects.toMatchObject({
          code: ErrorCodes.SESSION_NOT_FOUND,
        });
    } finally {
      vi.unstubAllEnvs();
      await client.close();
    }
  });

  it('rejects setTowerMode when the tower feature is unavailable', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '0');
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '0');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_tower_off', workDir });

      await expect(client.setTowerMode({ sessionId: 'ses_tower_off', enabled: true }))
        .rejects.toMatchObject({
          code: 'session.tower_mode_invalid',
          message: expect.stringContaining('the tower experiment is disabled'),
        });
      expect((await client.getStatus({ sessionId: 'ses_tower_off' })).towerMode).toBe(false);

      await client.setTowerMode({ sessionId: 'ses_tower_off', enabled: false });
      expect((await client.getStatus({ sessionId: 'ses_tower_off' })).towerMode).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await client.close();
    }
  });

  it('exposes Session tower mode and status APIs on the v2 harness', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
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
      vi.unstubAllEnvs();
      await harness.close();
    }
  });

  it('serves the initialized tower status as an engine-rendered text summary', async () => {
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_TOWER', '1');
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
      expect(body).toContain('Missions:\n  M1 Build engine — planned · owner — · feat/build-engine');
      expect(body).toContain('Roster:\n  (none)');
      expect(body).toContain('Review gate:\n  M1 feat/build-engine — BLOCKED: not-completed');
      expect(body).toContain('Inbox: 0 unread / 0 total message(s)');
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
      vi.unstubAllEnvs();
      await harness.close();
    }
  });
});

describe('SDKRpcClientV2 explicit MCP upserts', () => {
  const unreachable = { transport: 'http', url: 'http://127.0.0.1:1/mcp' } as const;

  it('lands an explicit reconnect and an unpersisted add in the session without leaking into sibling sessions or the project view', async () => {
    vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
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
      const handle = getLiveSessionById(client.engineAccessor, 'ses_mcp_upsert')!.accessor.get(ISessionMcpHandle);
      await handle.ready;

      await client.reconnectMcpServer({ sessionId: 'ses_mcp_upsert', name: 'project', config: { name: 'project', ...unreachable } });
      await client.addSessionMcpServer({ sessionId: 'ses_mcp_upsert', server: { name: ' added ', ...unreachable } });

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

      await expect(
        client.reconnectMcpServer({ sessionId: session.id, name: 'eph', config: { name: 'eph', ...unreachable } }),
      ).rejects.toMatchObject({
        code: ErrorCodes.NOT_IMPLEMENTED,
        message: 'reconnectMcpServer with an explicit config is not supported for v2 sessions with ephemeral MCP servers',
      });
      await expect(
        client.addSessionMcpServer({ sessionId: session.id, server: { name: 'added', ...unreachable } }),
      ).rejects.toMatchObject({
        code: ErrorCodes.NOT_IMPLEMENTED,
        message: 'addSessionMcpServer is not supported for v2 sessions with ephemeral MCP servers',
      });
    } finally {
      await client.close();
    }
  });

  it('guards a persisted add with the project MCP files a session in a subdirectory loads', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    const { main } = await gitWorktreeLayout();
    const subdir = join(main, 'src');
    const servers = (name: string) =>
      JSON.stringify({ mcpServers: { [name]: { command: 'never-runs', enabled: false } } });
    await mkdir(join(main, '.kimi-code'));
    await mkdir(join(subdir, '.kimi-code'), { recursive: true });
    await writeFile(join(main, '.mcp.json'), servers('checkout-server'), 'utf-8');
    await writeFile(join(main, '.kimi-code', 'mcp.json'), servers('main-server'), 'utf-8');
    await writeFile(join(subdir, '.kimi-code', 'mcp.json'), servers('subdir-server'), 'utf-8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.createSession({ id: 'ses_mcp_subdir', workDir: subdir });

      for (const name of ['checkout-server', 'main-server']) {
        await expect(
          client.addSessionMcpServer({
            sessionId: 'ses_mcp_subdir',
            server: { name, ...unreachable },
            persist: true,
          }),
        ).rejects.toMatchObject({
          code: ErrorCodes.REQUEST_INVALID,
          message: `MCP server "${name}" is read-only: it is defined in the project MCP config — edit that file instead`,
        });
      }
      await client.addSessionMcpServer({
        sessionId: 'ses_mcp_subdir',
        server: { name: 'subdir-server', ...unreachable },
        persist: true,
      });
      const persisted = JSON.parse(await readFile(join(homeDir, 'mcp.json'), 'utf-8')) as {
        readonly mcpServers: Record<string, unknown>;
      };
      expect(Object.keys(persisted.mcpServers)).toEqual(['subdir-server']);
    } finally {
      await client.close();
    }
  });
});

async function gitWorktreeLayout(): Promise<GitWorktreeLayout> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-repo-')));
  tempDirs.push(base);
  return createGitWorktree({ main: join(base, 'app'), worktree: join(base, 'app-fix') });
}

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
          cwd: slashPathOf(resolve(workDir, '/tmp/root')),
          origin: await realpath(join(workDir, '.mcp.json')),
        },
      ]);
      const serialized = JSON.stringify(info);
      expect(serialized).not.toContain('hidden');
      expect(serialized).not.toContain('SECRET');
      expect(serialized).not.toContain('TOKEN');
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
          args: undefined,
          cwd: slashPathOf(workDir),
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

  it('reports failed configuration and instruction sources while retaining readable instructions', async () => {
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
        projectRoot: slashPathOf(workDir),
        gatedMcpServers: [],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        warnings: expect.arrayContaining([
          'Could not inspect MCP configuration.',
          expect.stringContaining(slashPathOf(join(workDir, '.kimi-code', 'AGENTS.md'))),
        ]),
        instructionSources: {
          agentsMdPaths: [await realpath(join(workDir, 'AGENTS.md'))],
          skills: [], agentProfiles: [], paths: [await realpath(join(workDir, 'AGENTS.md'))],
        },
      });
    } finally {
      await harness.close();
    }
  });

  it('discloses additional directories and instruction sources of an untrusted workspace', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-outside-'));
    tempDirs.push(workDir, outsideDir);
    const insideDir = join(workDir, 'sub');
    await mkdir(insideDir, { recursive: true });
    await mkdir(join(workDir, '..cache'));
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
        slashPathOf(await realpath(outsideSkills)),
      ]);
      expect(info.instructionSources.agentsMdPaths).toEqual([
        await realpath(join(outsideDir, 'AGENTS.md')),
      ]);
      expect(info.additionalDirSources).toEqual([
        await realpath(join(workDir, '.kimi-code', 'local.toml')),
        slashPathOf(await realpath(outsideSkills)),
      ]);
      expect(info.instructionSources.paths).toEqual([
        await realpath(join(outsideDir, 'AGENTS.md')),
        `${await realpath(outsideSkills)}/`,
        `${await realpath(join(workDir, '.kimi-code', 'agents'))}/`,
      ]);
      expect(info.warnings).toEqual([]);
      expect(info.instructionSources.skills).toEqual(['demo-skill']);
      expect(info.instructionSources.agentProfiles).toEqual(['demo-agent']);
    } finally {
      await harness.close();
    }
  });

  it('resolves trust paths against the bound environment', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-trust-local-'));
    const remoteCwd = await mkdtemp(join(tmpdir(), 'kimi-sdk-trust-remote-'));
    const remoteHome = await mkdtemp(join(tmpdir(), 'kimi-sdk-trust-remote-home-'));
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-trust-home-'));
    const remoteAdditionalDir = join(remoteCwd, 'shared');
    const remoteHomeAdditionalDir = join(remoteHome, 'home-shared');
    tempDirs.push(workDir, remoteCwd, remoteHome, homeDir);
    await mkdir(remoteAdditionalDir);
    await mkdir(remoteHomeAdditionalDir);
    await writeFile(
      join(homeDir, 'config.toml'), (`[environments.fake-box]\ntype = "ssh"\nhost = "example.com"\ndefaultCwd = ${JSON.stringify(remoteCwd)}\n` + '\n[prompt_prediction]\nenabled = false\n'),
      'utf8',
    );
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', 'false');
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
    const attached = await (client as unknown as {
      remoteEnvironmentProvider: Promise<{ dispose(): void | Promise<void> } | undefined>;
    }).remoteEnvironmentProvider;
    await attached?.dispose();
    const provider = await client.engineAccessor.get(IEnvironmentService).addProvider({
      id: 'fake-box-provider',
      attach: async (host) => {
        const fake = new FakeEnvironment(
          { environmentId: 'fake-box', generation: 'fake-generation' },
          { capabilities: ['fs', 'process'], host: { homeDir: remoteHome } },
        );
        const environment = Object.assign(fake, {
          fs: new HostFileSystem(),
          process: new HostProcessService(),
        });
        const registration = host.registerEnvironment(environment);
        return { dispose: () => registration.remove() };
      },
    });

    try {
      const info = await harness.getWorkspaceTrustInfo(workDir, {
        additionalDirs: ['shared', '~/home-shared'],
        environmentId: 'fake-box',
        environmentCwd: remoteCwd,
      });

      expect(info.gatedAdditionalDirs).toEqual([
        await realpath(remoteAdditionalDir),
        await realpath(remoteHomeAdditionalDir),
      ]);
      expect(info.additionalDirSources).toEqual([
        await realpath(remoteAdditionalDir),
        await realpath(remoteHomeAdditionalDir),
      ]);

    } finally {
      await provider.dispose();
      await harness.close();
    }
  });

  it('names the directories a session saved among the ones that trusting its project opens', async () => {
    const { harness } = await makeHarness();
    const { main } = await gitWorktreeLayout();
    const kept = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    const gone = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(kept, gone);
    await writeFile(join(main, '.mcp.json'), JSON.stringify({ mcpServers: { server: { command: 'cmd' } } }), 'utf-8');
    try {
      const { id } = await harness.createSession({ workDir: main, additionalDirs: [kept, gone] });
      await harness.closeSession(id);
      await rm(gone, { recursive: true });

      expect((await harness.getWorkspaceTrustInfo(main, { sessionId: id })).gatedAdditionalDirs).toEqual([await realpath(kept)]);
      expect((await harness.getWorkspaceTrustInfo(main)).gatedAdditionalDirs).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it.each([
    ['an environment that cannot be reached', { environmentId: 'box', additionalDirs: ['shared'] }],
    ['an environment that is not declared', { environmentId: 'typo' }],
  ])('names the project to trust without a disclosure when %s is asked for', async (_label, options) => {
    const { main, worktree } = await gitWorktreeLayout();
    await writeFile(join(main, '.mcp.json'), JSON.stringify({ mcpServers: { server: { command: 'cmd' } } }), 'utf-8');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-trust-home-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), ('[environments.box]\ncommand = "/usr/bin/false"\nargs = []\ndefaultCwd = "/tmp"\n' + '\n[prompt_prediction]\nenabled = false\n'), 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      const info = await client.getWorkspaceTrustInfo(worktree, options);

      expect(info).toEqual({
        trusted: false,
        projectRoot: (await client.getWorkspaceTrustInfo(worktree)).projectRoot,
        gatedMcpServers: [],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        warnings: ['Could not inspect project settings.'],
        instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      });
      await client.trustWorkspace(worktree);
      expect(await client.getWorkspaceTrustInfo(worktree, options)).toMatchObject({ trusted: true, warnings: [] });
    } finally {
      await client.close();
    }
  });

  it('rejects when the trust record of the project cannot be read', async () => {
    const { harness, homeDir } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      const { projectRoot } = await harness.getWorkspaceTrustInfo(main);
      await mkdir(join(homeDir, 'workspace-trust'));
      await writeFile(join(homeDir, 'workspace-trust', encodeWorkDirKey(projectRoot)), '{broken', 'utf-8');
    } finally {
      await harness.close();
    }
    const reopened = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    try {
      await expect(reopened.getWorkspaceTrustInfo(worktree)).rejects.toThrow('workspace-trust');
    } finally {
      await reopened.close();
    }
  });

  it('resolves relative session-only dirs without loading their skills', async () => {
    const { harness } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    const additionalDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-additional-'));
    tempDirs.push(workDir, additionalDir);
    const skillRoot = join(additionalDir, '.kimi-code', 'skills');
    await mkdir(join(skillRoot, 'startup-only'), { recursive: true });
    await writeFile(
      join(skillRoot, 'startup-only', 'SKILL.md'),
      '---\nname: startup-only\ndescription: Startup-only skill\n---\nbody',
      'utf8',
    );

    try {
      const info = await harness.getWorkspaceTrustInfo(workDir, {
        additionalDirs: [relative(workDir, additionalDir)],
      });
      const realAdditionalDir = await realpath(additionalDir);

      expect(info.gatedAdditionalDirs).toEqual([realAdditionalDir]);
      expect(info.additionalDirSources).toEqual([realAdditionalDir]);
      expect(info.instructionSources.skills).not.toContain('startup-only');
      expect(info.instructionSources.paths).not.toContain(`${await realpath(skillRoot)}/`);
      expect(info.gatedAdditionalDirs).not.toContain(await realpath(skillRoot));
    } finally {
      await harness.close();
    }
  });

  it('points to the scanned agent directory for an effective workspace profile', async () => {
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
    await symlink(join(outsideDir, 'override-agent.md'), join(workDir, '.kimi-code', 'agents', 'override-agent.md'));
    try {
      const info = await harness.getWorkspaceTrustInfo(workDir);
      expect(info.instructionSources.agentProfiles).toEqual(['agent']);
      expect(info.instructionSources.paths).toEqual([`${await realpath(join(workDir, '.kimi-code', 'agents'))}/`]);
    } finally {
      await harness.close();
    }
  });

  it('trusts a fresh worktree of a trusted repository without asking again', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      await harness.trustWorkspace(main);

      const info = await harness.getWorkspaceTrustInfo(worktree);

      expect(info.trusted).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('names the main checkout as the project to trust from a fresh worktree or a subdirectory', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const subdir = join(main, 'src');
    await mkdir(subdir);
    try {
      const fromWorktree = await harness.getWorkspaceTrustInfo(worktree);
      const fromSubdir = await harness.getWorkspaceTrustInfo(subdir);

      expect(fromWorktree.trusted).toBe(false);
      expect(await realpath(fromWorktree.projectRoot)).toBe(await realpath(main));
      expect(fromSubdir).toMatchObject({ trusted: false, projectRoot: fromWorktree.projectRoot });
    } finally {
      await harness.close();
    }
  });

  it('records trust for the main checkout when a fresh worktree is trusted', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      await harness.trustWorkspace(worktree);

      expect((await harness.getWorkspaceTrustInfo(main)).trusted).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('asks about a repository whose local.toml lists the trusted directory it was cloned into', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-')));
    tempDirs.push(home);
    const repository = await createGitRepository(join(home, 'app'), {
      files: { '.kimi-code/local.toml': '[workspace]\nadditional_dir = [".."]\n' },
    });
    const { harness } = await makeHarness();
    try {
      await harness.trustWorkspace(home);
      await harness.createSession({ workDir: repository });

      expect(await harness.getWorkspaceAdditionalDirs(repository)).toEqual([slashPathOf(home)]);
      expect((await harness.getWorkspaceTrustInfo(home)).trusted).toBe(true);
      expect(await harness.getWorkspaceTrustInfo(repository)).toMatchObject({ trusted: false, projectRoot: slashPathOf(repository) });
    } finally {
      await harness.close();
    }
  });

  it('asks about a worktree or subdirectory itself when an older version moved the repository project to a trusted directory', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const subdir = join(main, 'src');
    await mkdir(subdir);
    const elsewhere = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(elsewhere);
    const { engineAccessor } = harness['rpc'] as SDKRpcClientV2;
    try {
      const project = await engineAccessor.get(IProjectService).resolveImplicit(main);
      await engineAccessor.get(IProjectPersistence).update((catalog) => ({
        ...catalog,
        workspaces: catalog.workspaces.map((entry) => (entry.id === project.id ? { ...entry, root: elsewhere } : entry)),
      }));
      await harness.trustWorkspace(elsewhere);

      for (const dir of [worktree, subdir]) {
        expect(await harness.getWorkspaceTrustInfo(dir)).toMatchObject({ trusted: false, projectRoot: slashPathOf(dir) });
      }
    } finally {
      await harness.close();
    }
  });

  describe('of a session', () => {
    const servers = (name: string) => JSON.stringify({ mcpServers: { [name]: { command: `${name}-cmd` } } });

    async function managedSession(
      harness: KimiHarness,
      input: { readonly primary: string; readonly workDir: string; readonly id: string },
    ): Promise<string> {
      const { engineAccessor } = harness['rpc'] as SDKRpcClientV2;
      const project = await engineAccessor.get(IProjectService).create({ root: input.primary, additionalDirs: [], name: 'Managed' });
      const sessions = engineAccessor.get(ISessionManager);
      await sessions.create({ workspaceId: project.id, workDir: input.workDir, sessionId: input.id });
      await sessions.close(input.id);
      return project.id;
    }

    it('asks about and trusts the project the session belongs to, not the one its directory resolves to', async () => {
      const { harness } = await makeHarness();
      const { main, worktree } = await gitWorktreeLayout();
      await writeFile(join(main, '.mcp.json'), servers('main-server'), 'utf-8');
      await writeFile(join(worktree, '.mcp.json'), servers('worktree-server'), 'utf-8');
      const ofSession = { sessionId: 'ses_managed' };
      try {
        await managedSession(harness, { primary: worktree, workDir: worktree, id: 'ses_managed' });
        await harness.trustWorkspace(main);

        const asked = await harness.getWorkspaceTrustInfo(worktree, ofSession);

        expect(asked).toMatchObject({ trusted: false, projectRoot: slashPathOf(worktree) });
        expect(asked.gatedMcpServers.map((server) => server.name)).toEqual(['worktree-server']);
        expect((await harness.getWorkspaceTrustInfo(worktree)).trusted).toBe(true);
        await harness.trustWorkspace(worktree, ofSession);
        expect((await harness.getWorkspaceTrustInfo(worktree, ofSession)).trusted).toBe(true);
      } finally {
        await harness.close();
      }
    });

    it('leaves the project of the directory untrusted when only the project of the session is trusted', async () => {
      const { harness } = await makeHarness();
      const { main, worktree } = await gitWorktreeLayout();
      const ofSession = { sessionId: 'ses_managed' };
      try {
        await managedSession(harness, { primary: worktree, workDir: worktree, id: 'ses_managed' });
        await harness.trustWorkspace(worktree, ofSession);

        expect((await harness.getWorkspaceTrustInfo(worktree, ofSession)).trusted).toBe(true);
        const ofDirectory = await harness.getWorkspaceTrustInfo(worktree);
        expect(ofDirectory.trusted).toBe(false);
        expect(await realpath(ofDirectory.projectRoot)).toBe(await realpath(main));
      } finally {
        await harness.close();
      }
    });

    it('discloses what the directory the session runs in would activate', async () => {
      const { harness } = await makeHarness();
      const { main, worktree } = await gitWorktreeLayout();
      await writeFile(join(main, '.mcp.json'), servers('main-server'), 'utf-8');
      await writeFile(join(worktree, '.mcp.json'), servers('worktree-server'), 'utf-8');
      await writeFile(join(worktree, 'AGENTS.md'), '# Worktree instructions\n', 'utf-8');
      try {
        await managedSession(harness, { primary: main, workDir: worktree, id: 'ses_worktree' });
        await managedSession(harness, { primary: main, workDir: main, id: 'ses_primary' });

        const inWorktree = await harness.getWorkspaceTrustInfo(worktree, { sessionId: 'ses_worktree' });
        const atPrimary = await harness.getWorkspaceTrustInfo(main, { sessionId: 'ses_primary' });

        expect(inWorktree).toMatchObject({ trusted: false, projectRoot: slashPathOf(main) });
        expect(inWorktree.gatedMcpServers.map((server) => server.name)).toEqual(['worktree-server']);
        expect(inWorktree.instructionSources.agentsMdPaths).toEqual([await realpath(join(worktree, 'AGENTS.md'))]);
        expect(atPrimary).toMatchObject({ trusted: false, projectRoot: slashPathOf(main) });
        expect(atPrimary.gatedMcpServers.map((server) => server.name)).toEqual(['main-server']);
        expect(atPrimary.instructionSources.agentsMdPaths).toEqual([]);
      } finally {
        await harness.close();
      }
    });

    it('rejects a session that does not exist or whose managed project was deleted', async () => {
      const { harness, homeDir } = await makeHarness();
      const { worktree } = await gitWorktreeLayout();
      const missing = { sessionId: 'ses_missing' };
      const orphaned = { sessionId: 'ses_managed' };
      const notFound = { name: 'KimiError', code: 'session.not_found' };
      try {
        const projectId = await managedSession(harness, { primary: worktree, workDir: worktree, id: 'ses_managed' });
        await (harness['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectService).delete(projectId);

        await expect(harness.getWorkspaceTrustInfo(worktree, missing)).rejects.toMatchObject(notFound);
        await expect(harness.trustWorkspace(worktree, missing)).rejects.toMatchObject(notFound);
        await expect(harness.getWorkspaceTrustInfo(worktree, orphaned)).rejects.toMatchObject(notFound);
        await expect(harness.trustWorkspace(worktree, orphaned)).rejects.toMatchObject(notFound);
        expect(await readdir(homeDir)).not.toContain('workspace-trust');
      } finally {
        await harness.close();
      }
    });
  });

  it('discloses the project MCP servers a new session in a worktree or subdirectory would load', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const subdir = join(main, 'src');
    const servers = (name: string) => JSON.stringify({ mcpServers: { [name]: { command: `${name}-cmd` } } });
    await mkdir(join(main, '.kimi-code'));
    await mkdir(join(subdir, '.kimi-code'), { recursive: true });
    await mkdir(join(worktree, '.kimi-code'));
    await writeFile(join(main, '.mcp.json'), servers('main-shared'), 'utf-8');
    await writeFile(join(main, '.kimi-code', 'mcp.json'), servers('main-server'), 'utf-8');
    await writeFile(join(subdir, '.kimi-code', 'mcp.json'), servers('subdir-server'), 'utf-8');
    await writeFile(join(worktree, '.kimi-code', 'mcp.json'), servers('worktree-server'), 'utf-8');
    try {
      const gatedNames = async (dir: string) =>
        (await harness.getWorkspaceTrustInfo(dir)).gatedMcpServers.map((server) => server.name);

      expect(await gatedNames(main)).toEqual(['main-server', 'main-shared']);
      expect(await gatedNames(worktree)).toEqual(['worktree-server']);
      expect(await gatedNames(subdir)).toEqual(['main-server', 'main-shared']);
    } finally {
      await harness.close();
    }
  });

  it('answers directory queries with the directories the project shares, not the ones of a session', async () => {
    const { harness } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const sessionOnly = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    const remembered = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(sessionOnly, remembered);
    try {
      const session = await harness.createSession({ workDir: main });

      const added = await session.addAdditionalDir(sessionOnly, { persist: false });
      const kept = await session.addAdditionalDir(remembered);

      expect(added).toEqual({
        additionalDirs: [slashPathOf(sessionOnly)],
        sessionAdditionalDirs: [slashPathOf(sessionOnly)],
        persisted: false,
      });
      expect(kept).toEqual({
        additionalDirs: [slashPathOf(remembered), slashPathOf(sessionOnly)],
        sessionAdditionalDirs: [slashPathOf(sessionOnly)],
        persisted: true,
      });
      expect(session.summary).toMatchObject({
        additionalDirs: kept.additionalDirs,
        sessionAdditionalDirs: kept.sessionAdditionalDirs,
      });
      expect(await harness.getWorkspaceAdditionalDirs(main)).toEqual([slashPathOf(remembered)]);
      expect(await harness.getWorkspaceAdditionalDirs(`${main}/`)).toEqual([slashPathOf(remembered)]);
      expect(await harness.getWorkspaceAdditionalDirs(worktree)).toEqual([slashPathOf(remembered)]);
    } finally {
      await harness.close();
    }
  });

  it('discloses available project directories and reports missing paths by source across reload', async () => {
    const { harness } = await makeHarness();
    const { main } = await gitWorktreeLayout();
    const kept = join(main, '../kept');
    const gone = join(main, '../gone');
    const saved = join(main, '../saved');
    await mkdir(kept);
    await mkdir(saved);
    await mkdir(join(main, '.kimi-code'));
    await writeFile(join(main, '.kimi-code/local.toml'), '[workspace]\nadditional_dir = ["../gone", "../kept"]\n');
    try {
      expect((await harness.getWorkspaceTrustInfo(main)).gatedAdditionalDirs).toEqual([await realpath(kept)]);
      const { id } = await harness.createSession({ workDir: main, additionalDirs: [saved] });
      await harness.closeSession(id);
      await rm(saved, { recursive: true });
      const resumed = await harness.resumeSession({ id });
      expect(await resumed.getSessionWarnings()).toMatchObject([{
        code: 'additional-dirs-missing',
        details: { project_paths: [slashPathOf(gone)], session_paths: [slashPathOf(saved)] },
      }]);
      await mkdir(gone);
      await resumed.reloadSession();
      expect(await harness.getWorkspaceAdditionalDirs(main)).toEqual([slashPathOf(gone), slashPathOf(kept)]);
      expect(await resumed.getSessionWarnings()).toMatchObject([{
        details: { project_paths: [], session_paths: [slashPathOf(saved)] },
      }]);
    } finally {
      await harness.close();
    }
  });

  it('keeps the directories of a session across resume and reload, and warns about one that is gone', async () => {
    const { harness } = await makeHarness();
    const { main } = await gitWorktreeLayout();
    const kept = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    const gone = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(kept, gone);
    try {
      const { id } = await harness.createSession({ workDir: main, additionalDirs: [kept, gone] });
      const sibling = await harness.createSession({ workDir: main });
      expect(sibling.summary?.additionalDirs).toEqual([]);
      await harness.closeSession(id);
      await rm(gone, { recursive: true });

      const resumed = await harness.resumeSession({ id });

      expect(resumed.summary?.additionalDirs).toEqual([slashPathOf(kept)]);
      expect(await resumed.getSessionWarnings()).toContainEqual({
        code: 'additional-dirs-missing',
        details: { project_paths: [], session_paths: [slashPathOf(gone)] },
        message: expect.stringContaining(slashPathOf(gone)),
        severity: 'warning',
      });
      await resumed.reloadSession();
      expect(resumed.summary?.additionalDirs).toEqual([slashPathOf(kept)]);
    } finally {
      await harness.close();
    }
  });

  it('adds a directory to the session that asked for it when the session runs in a worktree', async () => {
    const { harness } = await makeHarness();
    const { worktree } = await gitWorktreeLayout();
    const sessionOnly = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    const remembered = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-extra-'));
    tempDirs.push(sessionOnly, remembered);
    try {
      const session = await harness.createSession({ workDir: worktree });
      const workspace = getLiveSessionById((harness['rpc'] as SDKRpcClientV2).engineAccessor, session.id)!
        .accessor.get(ISessionWorkspaceContext);

      const added = await session.addAdditionalDir(sessionOnly, { persist: false });
      expect(workspace.additionalDirs).toContain(slashPathOf(sessionOnly));
      expect(added.additionalDirs).toEqual(workspace.additionalDirs);

      const kept = await session.addAdditionalDir(remembered, { persist: true });
      expect(workspace.additionalDirs).toEqual(expect.arrayContaining([slashPathOf(sessionOnly), slashPathOf(remembered)]));
      expect(kept.additionalDirs).toEqual(workspace.additionalDirs);
    } finally {
      await harness.close();
    }
  });

  it.each(['a worktree', 'a subdirectory'])('opens the main checkout to a session in %s that asked to remember it', async (place) => {
    const { harness, homeDir } = await makeHarness();
    const layout = await gitWorktreeLayout();
    const main = await realpath(layout.main);
    const workDir = place === 'a worktree' ? await realpath(layout.worktree) : join(main, 'src');
    await mkdir(workDir, { recursive: true });
    try {
      const session = await harness.createSession({ workDir });
      const workspace = getLiveSessionById((harness['rpc'] as SDKRpcClientV2).engineAccessor, session.id)!
        .accessor.get(ISessionWorkspaceContext);

      const added = await session.addAdditionalDir(main, { persist: true });

      expect(added).toMatchObject({ persisted: false, additionalDirs: [slashPathOf(main)] });
      expect(workspace.additionalDirs).toEqual([slashPathOf(main)]);
      expect(session.summary?.additionalDirs).toEqual([slashPathOf(main)]);
      const catalog = JSON.parse(await readFile(join(homeDir, 'projects.json'), 'utf-8')) as {
        projects: Record<string, { root: string; additional_dirs?: string[] }>;
      };
      expect(Object.values(catalog.projects).map((project) => [project.root, project.additional_dirs ?? []])).toEqual([[slashPathOf(main), []]]);
    } finally {
      await harness.close();
    }
  });

  it('keeps sessions from a fresh worktree in the project of its main checkout', async () => {
    const { harness, homeDir } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      await harness.createSession({ workDir: main });
      await harness.createSession({ workDir: worktree });

      const catalog = JSON.parse(await readFile(join(homeDir, 'projects.json'), 'utf-8')) as {
        readonly projects: Record<string, { readonly root: string }>;
      };
      expect(Object.keys(catalog.projects)).toEqual([encodeWorkDirKey(main)]);
      expect(await readdir(join(homeDir, 'sessions'))).not.toContain(encodeWorkDirKey(worktree));
    } finally {
      await harness.close();
    }
  });

  it('places a session started in a worktree or subdirectory where createSession keeps it', async () => {
    const { harness, homeDir } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    const subdir = join(main, 'src');
    await mkdir(subdir);
    const catalog = () => readFile(join(homeDir, 'projects.json'), 'utf-8');
    try {
      const inWorktree = await harness.resolveSessionPlacement(worktree);
      const registered = await catalog();
      const inSubdir = await harness.resolveSessionPlacement(`${subdir}/`);
      const inMain = await harness.resolveSessionPlacement(main);

      const projectId = encodeWorkDirKey(main);
      expect([inWorktree, inSubdir, inMain]).toEqual([
        { projectId, projectRoot: slashPathOf(main), workDir: slashPathOf(worktree), environmentCwd: slashPathOf(worktree) },
        { projectId, projectRoot: slashPathOf(main), workDir: slashPathOf(subdir), environmentCwd: slashPathOf(subdir) },
        { projectId, projectRoot: slashPathOf(main), workDir: slashPathOf(main) },
      ]);
      expect(JSON.parse(registered)).toMatchObject({ projects: { [projectId]: { root: slashPathOf(main) } } });
      expect(await catalog()).toBe(registered);
      const session = await harness.createSession({ workDir: worktree });
      expect(await readdir(join(homeDir, 'sessions', projectId))).toEqual([session.id]);
      await expect(harness.resolveSessionPlacement(join(main, 'gone'))).rejects.toMatchObject({ code: 'fs.path_not_found' });
    } finally {
      await harness.close();
    }
  });

  it('names the directory a session runs in as the workspace of its export', async () => {
    const { harness, homeDir } = await makeHarness();
    const { main, worktree } = await gitWorktreeLayout();
    try {
      for (const workDir of [main, worktree]) {
        const session = await harness.createSession({ workDir });
        const exported = async () =>
          (await harness.exportSession({ id: session.id, outputPath: join(homeDir, 'export.zip'), version: '0.0.0' })).manifest.workspaceDir;

        expect(await exported()).toBe(slashPathOf(workDir));
        await session.close();
        expect(await exported()).toBe(slashPathOf(workDir));
      }
    } finally {
      await harness.close();
    }
  });

  it('trustWorkspace flips the state and persists the marker in the kimi home', async () => {
    const { harness, homeDir } = await makeHarness();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(workDir);
    try {
      await harness.trustWorkspace(workDir);
      expect(await harness.getWorkspaceTrustInfo(workDir)).toEqual({
        trusted: true,
        projectRoot: slashPathOf(workDir),
        gatedMcpServers: [],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        warnings: [],
        instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      });
      const markers = await readdir(join(homeDir, 'workspace-trust'));
      expect(markers.length).toBe(1);
      expect(await readdir(workDir)).not.toContain('workspace-trust');
    } finally {
      await harness.close();
    }
  });
});

describe('SDKRpcClientV2 workspace MCP servers', () => {
  const server = fakeMcpServer('project', { tools: [{ name: 'echo', description: 'Echoes input text', inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] }, reply: { text: { argument: 'text' } } }] });

  async function setup() {
    vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-work-'));
    tempDirs.push(homeDir, workDir);
    await writeFile(join(workDir, '.mcp.json'), JSON.stringify({ mcpServers: { project: server } }), 'utf-8');
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
    return {
      workDir,
      client: new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY }),
      started: () => Promise.all(spawn.mock.results.flatMap((result, call) =>
        spawn.mock.calls[call]![0] === server.command ? [result.value as ReturnType<HostProcessService['spawn']>] : [],
      )),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stop once listed while the project stays open', async () => {
    const { client, workDir, started } = await setup();
    const lease = await client.engineAccessor.get(IProjectInstanceManager).acquire({ cwd: workDir });
    try {
      const listed = await client.listWorkspaceMcpServers(workDir);

      expect(listed.map((entry) => [entry.name, entry.status])).toEqual([['project', 'connected']]);
      const children = await started();
      expect(children).toHaveLength(1);
      await vi.waitFor(() => {
        expect(children[0]!.exitCode).not.toBeNull();
      }, 10_000);
    } finally {
      lease.dispose();
      await client.close();
    }
  }, 30_000);

  it.each([
    {
      session: 'pinned to a directory that does not exist',
      open: (sessions: ISessionManager, workDir: string) =>
        sessions.create({ workDir, environmentId: 'local', environmentCwd: join(workDir, 'missing') }),
    },
    {
      session: 'with an additional directory that does not exist',
      open: (sessions: ISessionManager, workDir: string) =>
        sessions.create({ workDir, additionalDirs: [join(workDir, 'missing')] }),
    },
    {
      session: 'in a project with invalid permission rules',
      open: async (sessions: ISessionManager, workDir: string) => {
        await mkdir(join(workDir, '.kimi-code'));
        await writeFile(join(workDir, '.kimi-code', 'local.toml'), '[permission]\nrules = "all"\n', 'utf-8');
        return sessions.create({ workDir });
      },
    },
    {
      session: 'whose preparation fails',
      open: (sessions: ISessionManager, workDir: string) =>
        sessions.create({ workDir, prepare: async () => { throw new Error('prepare failed'); } }),
    },
    {
      session: 'resumed on an environment where its directory is gone',
      open: async (sessions: ISessionManager, workDir: string, client: SDKRpcClientV2) => {
        const remoteDir = join(workDir, 'remote');
        await mkdir(remoteDir);
        const provider = await attachFakeBoxEnvironment(client);
        try {
          const session = await sessions.create({ workDir, environmentId: 'fake-box', environmentCwd: remoteDir });
          await sessions.close(session.id);
          await rm(remoteDir, { recursive: true });
          return await sessions.resume(session.id);
        } finally {
          await provider.dispose();
        }
      },
    },
    {
      session: 'resumed without a main agent',
      open: async (sessions: ISessionManager, workDir: string) => {
        const session = await sessions.create({ workDir });
        await sessions.close(session.id);
        const failing = sessions.onWillCreateSession!((event) => event.onDidCreateScope((handle) => {
          vi.spyOn(handle.accessor.get(IAgentLifecycleService), 'create').mockRejectedValue(new Error('agent create failed'));
        }));
        try {
          return await sessions.resume(session.id);
        } finally {
          failing.dispose();
        }
      },
    },
  ])('stop after a session $session fails to open while the project stays open', async ({ open }) => {
    const { client, workDir, started } = await setup();
    const lease = await client.engineAccessor.get(IProjectInstanceManager).acquire({ cwd: workDir });
    try {
      await expect(open(client.engineAccessor.get(ISessionManager), workDir, client)).rejects.toThrow();

      const listed = await client.listWorkspaceMcpServers(workDir);
      expect(listed.map((entry) => [entry.name, entry.status])).toEqual([['project', 'connected']]);
      const children = await started();
      await vi.waitFor(() => {
        expect(children.filter((child) => child.exitCode === null)).toEqual([]);
      }, 10_000);
    } finally {
      lease.dispose();
      await client.close();
    }
  }, 30_000);

  it('start with the first session, not with queries that do not list them', async () => {
    const { client, workDir, started } = await setup();
    try {
      await client.getWorkspaceTrustInfo(workDir);
      await client.trustWorkspace(workDir);
      await client.getWorkspaceAdditionalDirs(workDir);
      await client.listWorkspaceSkills(workDir);
      await client.suggestFiles(workDir, { query: 'mcp' });

      const session = await client.createSession({ workDir });
      await getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionMcpHandle).ready;

      expect(await started()).toHaveLength(1);
    } finally {
      await client.close();
    }
  }, 30_000);

  it('are joined by the servers the first session brings along', async () => {
    const { client, workDir } = await setup();
    try {
      const session = await client.engineAccessor.get(ISessionManager).create({
        workDir,
        mcpServers: { own: { transport: 'stdio', command: server.command, args: [...server.args], environment_id: 'local' } },
      });
      const mcp = session.accessor.get(ISessionMcpHandle);
      await mcp.ready;

      expect(Object.fromEntries(mcp.connectionManager.list().map((entry) => [entry.name, entry.status]))).toEqual({
        own: 'connected',
        project: 'connected',
      });
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('SDKRpcClientV2 MCP servers of a working directory', () => {
  const cwdServer = fakeMcpServer('cwd', { tools: [{ name: 'get_cwd', reply: { text: { cwd: true } } }] });

  async function repository(): Promise<GitWorktreeLayout> {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-repo-')));
    tempDirs.push(base);
    return createGitWorktree({ main: join(base, 'app'), worktree: join(base, 'app-fix') });
  }

  async function writeServers(checkout: string, servers: Readonly<Record<string, string>>): Promise<void> {
    for (const [file, name] of Object.entries(servers)) {
      await mkdir(dirname(join(checkout, file)), { recursive: true });
      await writeFile(join(checkout, file), JSON.stringify({ mcpServers: { [name]: cwdServer } }), 'utf-8');
    }
  }

  async function makeClient(config = ''): Promise<SDKRpcClientV2> {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-'));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, 'config.toml'), (config + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
    return new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
  }

  type Start = { readonly workDir: string; readonly environmentId?: string; readonly environmentCwd?: string };

  it.each<[string, (layout: GitWorktreeLayout, elsewhere: string) => Start, readonly string[]]>([
    ['the project directory', ({ main }) => ({ workDir: main }), ['home', 'shared']],
    ['a subdirectory', ({ main }) => ({ workDir: join(main, 'src') }), ['home', 'shared']],
    ['a worktree', ({ worktree }) => ({ workDir: worktree }), ['worktree', 'worktree-shared']],
    ['a subdirectory of a worktree', ({ worktree }) => ({ workDir: join(worktree, 'src') }), ['worktree', 'worktree-shared']],
    [
      'a subdirectory a local environment pins it to',
      ({ main }) => ({ workDir: main, environmentId: 'local', environmentCwd: join(main, 'src') }),
      ['home', 'shared'],
    ],
    [
      'another repository a local environment pins it to',
      ({ main }, elsewhere) => ({ workDir: main, environmentId: 'local', environmentCwd: elsewhere }),
      ['home', 'shared'],
    ],
  ])('lists for a session in %s the servers that start there once the project is trusted', async (_label, start, expected) => {
    const layout = await repository();
    const elsewhere = (await repository()).main;
    await writeServers(layout.main, { '.mcp.json': 'shared', '.kimi-code/mcp.json': 'home', 'src/.kimi-code/mcp.json': 'own' });
    await writeServers(layout.worktree, {
      '.mcp.json': 'worktree-shared',
      '.kimi-code/mcp.json': 'worktree',
      'src/.kimi-code/mcp.json': 'worktree-own',
    });
    await writeServers(elsewhere, { '.kimi-code/mcp.json': 'elsewhere' });
    const { workDir, ...environment } = start(layout, elsewhere);
    const client = await makeClient();
    try {
      const listed = (await client.getWorkspaceTrustInfo(workDir, environment)).gatedMcpServers;

      await client.trustWorkspace(layout.main);
      const session = await client.createSession({ workDir, ...environment });
      const mcp = getLiveSessionById(client.engineAccessor, session.id)!.accessor.get(ISessionMcpHandle);
      await mcp.ready;

      const started = mcp.connectionManager.list().filter((entry) => entry.status === 'connected').map((entry) => entry.name);
      expect(listed.map((server) => server.name)).toEqual(started.toSorted());
      expect(started.toSorted()).toEqual(expected);
    } finally {
      await client.close();
    }
  }, 30_000);

  it.each([
    ['the project directory', 'home'],
    ['a worktree', 'worktree'],
  ] as const)('discloses for a remote session launched in %s what that directory holds even when its own directory also exists here', async (place, server) => {
    const { main, worktree } = await repository();
    await writeServers(main, { '.kimi-code/mcp.json': 'home', 'src/.kimi-code/mcp.json': 'own' });
    await writeServers(worktree, { '.kimi-code/mcp.json': 'worktree' });
    for (const checkout of [main, worktree]) await writeFile(join(checkout, 'AGENTS.md'), '# Instructions\n', 'utf-8');
    const launchDir = place === 'a worktree' ? worktree : main;
    const client = await makeClient('[environments.fake-box]\ntype = "ssh"\nhost = "example.com"\n');
    try {
      const { gatedMcpServers, instructionSources } = await client.getWorkspaceTrustInfo(
        launchDir,
        { environmentId: 'fake-box', environmentCwd: join(main, 'src') },
      );

      expect(gatedMcpServers.map(({ name }) => name)).toEqual([server]);
      expect(instructionSources.agentsMdPaths).toEqual([join(launchDir, 'AGENTS.md')]);
    } finally {
      await client.close();
    }
  });

  it.each<[string, (layout: GitWorktreeLayout) => Parameters<KimiHarness['listWorkspaceMcpServers']>, string]>([
    ['a worktree', ({ worktree }) => [worktree], 'worktree'],
    ['a directory of the same checkout', ({ main }) => [main, { environmentId: 'local', environmentCwd: join(main, 'src') }], 'home'],
    ['a worktree a local environment pins it to', ({ main, worktree }) => [main, { environmentId: 'local', environmentCwd: worktree }], 'worktree'],
    ['a remote directory', ({ main }) => [main, { environmentId: 'fake-box', environmentCwd: join(main, 'src') }], 'home'],
    ['a remote directory, launched in a worktree', ({ main, worktree }) => [worktree, { environmentId: 'fake-box', environmentCwd: join(main, 'src') }], 'worktree'],
  ])('lists the servers of a new session in %s and stops them while the project stays open', async (_label, query, server) => {
    vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
    const layout = await repository();
    await writeServers(layout.main, { '.kimi-code/mcp.json': 'home', 'src/.kimi-code/mcp.json': 'own' });
    await writeServers(layout.worktree, { '.kimi-code/mcp.json': 'worktree' });
    const { harness } = await makeHarness();
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
    const project = await (harness['rpc'] as SDKRpcClientV2).engineAccessor.get(IProjectInstanceManager).acquire({ cwd: layout.main });
    try {
      const listed = await harness.listWorkspaceMcpServers(...query(layout));

      expect(listed.map(({ name, status }) => [name, status])).toEqual([[server, 'connected']]);
      const started = spawn.mock.results.filter((_result, call) => spawn.mock.calls[call]![0] === process.execPath);
      expect(started).toHaveLength(1);
      const child = await started[0]!.value;
      await vi.waitFor(() => {
        expect(child.exitCode).not.toBeNull();
      }, 10_000);
    } finally {
      project.dispose();
      spawn.mockRestore();
      vi.unstubAllEnvs();
      await harness.close();
    }
  }, 30_000);

  it('starts session-provided stdio servers in the directory whose servers the session uses', async () => {
    const { main, worktree } = await repository();
    const elsewhere = (await repository()).main;
    const src = join(main, 'src');
    await mkdir(src);
    const client = await makeClient();
    const mcpServers = { eph: { transport: 'stdio' as const, command: cwdServer.command, args: [...cwdServer.args], environment_id: 'local' } };
    try {
      for (const [start, dir] of [
        [{ workDir: main }, main],
        [{ workDir: worktree }, worktree],
        [{ workDir: main, environmentId: 'local', environmentCwd: src }, main],
        [{ workDir: main, environmentId: 'local', environmentCwd: elsewhere }, main],
      ] as const) {
        const session = await client.engineAccessor.get(ISessionManager).create({ ...start, mcpServers });
        const mcp = session.accessor.get(ISessionMcpHandle);
        await mcp.ready;

        const result = await mcp.connectionManager.resolved('eph')!.client.callTool('get_cwd', {});
        expect(result.content).toEqual([{ type: 'text', text: dir }]);
      }
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('foldAgentWireReplay', () => {
  it('folds a journal into v1 replay records and the tool store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'wire.jsonl');
    const toolCalls = [
      { type: 'function', id: 'call_1', name: 'Bash', arguments: '{"command":"ls"}' },
    ];
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1000 },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'hello' },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
          ],
        },
        time: 1001,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'running' },
            { type: 'audio_url', audioUrl: { url: 'data:audio/mpeg;base64,BBB' } },
          ],
          toolCalls,
        },
        time: 1002,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'tool',
          content: [
            { type: 'text', text: 'ok' },
            { type: 'video_url', videoUrl: { url: 'https://example.com/result.mp4' } },
          ],
          toolCalls: [],
          toolCallId: 'call_1',
        },
        time: 1003,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'context summary' }],
          origin: { kind: 'compaction_summary' },
        },
        time: 1004,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'goal fork cleared' }],
          origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
        },
        time: 1005,
      },
      {
        type: 'context.apply_compaction',
        summary: {
          role: 'user',
          content: [
            { type: 'text', text: 'legacy compaction' },
            { type: 'image_url', imageUrl: { url: 'media://media_legacy' } },
          ],
        },
        compactedCount: 1,
        tokensAfter: 10,
        keptUserMessageCount: 1,
        time: 1006,
      },
      { type: 'permission.set_mode', mode: 'auto', time: 1007 },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'old', status: 'done' }],
        time: 1008,
      },
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'new', status: 'pending' }],
        time: 1009,
      },
      { type: 'profile.bind', profileName: 'agent', systemPrompt: 'x', thinkingEffort: 'off', disallowedTools: [], time: 1010 },
    ];
    await writeFile(wirePath, records.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf-8');
    for (const turnLimit of [undefined, 1]) {
      const folded = await foldAgentWireReplay(wirePath, turnLimit);
      expect(folded.replay).toEqual([
        {
          type: 'message',
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'hello' },
              { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
            ],
            toolCalls: [],
          },
          time: 1001,
        },
        {
          type: 'message',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'running' },
              { type: 'audio_url', audioUrl: { url: 'data:audio/mpeg;base64,BBB' } },
            ],
            toolCalls,
          },
          time: 1002,
        },
        {
          type: 'message',
          message: {
            role: 'tool',
            content: [
              { type: 'text', text: 'ok' },
              { type: 'video_url', videoUrl: { url: 'https://example.com/result.mp4' } },
            ],
            toolCallId: 'call_1',
            toolCalls: [],
          },
          time: 1003,
        },
        {
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'context summary' }],
            toolCalls: [],
            origin: { kind: 'compaction_summary' },
          },
          time: 1004,
        },
        {
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'goal fork cleared' }],
            toolCalls: [],
            origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
          },
          time: 1005,
        },
        { type: 'permission_updated', mode: 'auto', time: 1007 },
      ]);
      expect(folded.toolStore).toEqual({ todo: [{ title: 'new', status: 'pending' }] });
    }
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
    const truncatedTail = join(dir, 'truncated.jsonl');
    await writeFile(
      truncatedTail,
      '{"type":"metadata","protocol_version":"1.5","created_at":1}\n{"type":"permission.set_mode","mode":"auto","time":2}\n{"type":"context.append_messa',
      'utf-8',
    );
    const folded = await foldAgentWireReplay(truncatedTail);
    expect(folded.replay).toEqual([{ type: 'permission_updated', mode: 'auto', time: 2 }]);
  });

  it('reads full journals incrementally across chunk boundaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'large.jsonl');
    const text = 'x'.repeat(2 * 1024 * 1024 + 17);
    await writeFile(
      wirePath,
      '{"type":"metadata","protocol_version":"1.5","created_at":1}\n' +
        JSON.stringify({
          type: 'context.append_message',
          message: { role: 'user', content: [{ type: 'text', text }] },
          time: 2,
        }) +
        '\r\n' +
        '{"type":"permission.set_mode","mode":"auto","time":3}',
      'utf-8',
    );

    const folded = await foldAgentWireReplay(wirePath);

    expect(folded.warning).toBeUndefined();
    expect(folded.replay[0]).toMatchObject({
      type: 'message',
      message: { role: 'user', content: [{ type: 'text', text }] },
    });
    expect(folded.replay[1]).toEqual({ type: 'permission_updated', mode: 'auto', time: 3 });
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
            toolCalls: [],
          },
          time: 4,
        },
      ]);
      expect(folded.warning).toContain('lines 3, 4');
      expect(folded.error).toBeUndefined();
    }
  });

  it('replays how each turn ended, whole or limited to the latest turns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-fold-'));
    tempDirs.push(dir);
    const wirePath = join(dir, 'wire.jsonl');
    const refusal = {
      code: 'provider.api_error',
      message: 'The example service refused this request.',
      retryable: false,
    };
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
        toolCalls: [],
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
      ...origins.map((origin, turnId) => ({ type: 'turn.prompt', agentId: 'main', origin, turnId })),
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
        expect(await foldAgentWireReplay(wirePath, limit)).toHaveProperty('userTurnCount', undefined);
      }
    }
  });

  it.each([null, { kind: 'skill_activation' }, { kind: 'plugin_command' }, { kind: 'shell_command' }])(
    'preserves replay when a turn prompt has an invalid origin %j',
    async (origin) => {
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
              toolCalls: [],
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
    },
  );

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
      await readFile(wirePath, 'utf-8') + '{"type":"turn.prompt","origin":{"kind":"user"}',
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
      if (limit !== undefined) expect(await foldAgentWireReplay(wirePath, limit)).toEqual(await referenceFold(wirePath, limit));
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
        JSON.stringify({ type: 'turn.prompt', agentId: 'main', origin: { kind: 'user' }, turnId: 1, time: 11 }) + '\n' +
        JSON.stringify(appendUser('last question', 12, { kind: 'user' })) + '\n',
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
          toolCalls: [],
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
    let undoBaseLine = 0;
    for (let index = 0; index < 15; index++) {
      if (index === 12) undoBaseLine = records.length;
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
        const legacyUndoLine = records.length + 2;
        records.push(
          { type: 'agent.switched', branch: 'b-rich', reason: 'undo', base: { branch: 'main', line: undoBaseLine }, turns: 1, legacyUndoLine, time: time++ },
          { type: 'context.undo', count: 1, time: time++ },
          { type: 'context.undone', turns: 1, fromTurnId: 12, time: time++ },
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
    });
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

  it('shifts the window across undo-erased turns and no-metadata mixed inputs exactly like the reference', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
    ];
    let time = 100;
    let undoBaseLine = 0;
    for (let index = 0; index < 14; index++) {
      if (index === 13) undoBaseLine = records.length;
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
    records.push(
      { type: 'agent.switched', branch: 'b-undo', reason: 'undo', base: { branch: 'main', line: undoBaseLine }, turns: 2, legacyUndoLine: records.length + 2, time: time++ },
      { type: 'context.undo', count: 2, time: time++ },
      { type: 'context.undone', turns: 2, fromTurnId: 13, time: time++ },
      { type: 'turn.prompt', turnId: 7, input: [{ type: 'text', text: 'persistent' }], origin: { kind: 'user' }, time: time++ },
      appendUser('persistent', time++, { kind: 'user' }),
      { type: 'turn.ended', turnId: 7, reason: 'completed', time: time++ },
      appendUser('legacy tail', time++, { kind: 'user' }),
      { type: 'context.append_message', message: { role: 'assistant', content: [], toolCalls: [] }, time: time++ },
    );
    const wirePath = await writeWire(records);
    const full = await foldAgentWireReplay(wirePath);
    const mixed = full.replay.filter((record) => record.type === 'message').slice(-3);
    expect(mixed.map((record) => record.type === 'message' ? record.turnId : undefined)).toEqual([7, undefined, undefined]);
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
      expect(messages.map((record) => record.type === 'message' ? record.turnId : undefined)).toEqual(expected);
      expect(await foldAgentWireReplay(path, 1)).toEqual(await referenceFold(path, 1));
    };
    await checkNoMetadata([
      appendUser('same', 1, { kind: 'user' }),
      { type: 'turn.prompt', turnId: 7, input: [{ type: 'text', text: 'same' }], origin: { kind: 'user' }, time: 2 },
      appendUser('same', 3, { kind: 'user' }),
    ], [undefined, 7]);
    await checkNoMetadata([
      { type: 'turn.prompt', turnId: 7, input: [{ type: 'text', text: 'first' }], origin: { kind: 'user' }, time: 1 },
      appendUser('first', 2, { kind: 'user' }),
    ], [7]);
    await checkNoMetadata([
      { type: 'turn.steer', turnId: 7, input: [{ type: 'text', text: 'steered' }], origin: { kind: 'user' }, time: 1 },
      appendUser('steered', 2, { kind: 'user' }),
    ], [7]);
    await checkNoMetadata([
      { type: 'turn.cancel', turnId: 0, target: 'queued', time: 1 },
      { type: 'turn.prompt', input: [{ type: 'text', text: 'after cancel' }], origin: { kind: 'user' }, time: 2 },
      appendUser('after cancel', 3, { kind: 'user' }),
    ], [1]);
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
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'sx' }, time: time++ },
      {
        type: 'context.append_loop_event',
        event: { type: 'tool.call', stepUuid: 'sx', toolCallId: 'call-x', name: 'Bash', args: {} },
        time: time++,
      },
      appendUser('prompt while pending', time++),
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'sy' }, time: time++ },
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
      { type: 'tools.update_store', key: 'todo', value: [{ title: 'kept', status: 'done' }], time: 2 },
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
      records.map((record) => JSON.stringify(record)).join('\n') + '\n{"type":"context.append_messa',
      'utf-8',
    );
    expect(await foldAgentWireReplay(wirePath, 2)).toEqual(await referenceFold(wirePath, 2));
    await expect(foldAgentWireReplay(join(wirePath, '..', 'missing.jsonl'), 2)).resolves.toEqual({
      replay: [],
      toolStore: {},
    });
  });

  it('ignores unpaired context.undo consistently', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      ...turnRecords(0, 10),
      ...turnRecords(1, 20),
      { type: 'context.undo', count: 1, time: 30 },
    ];
    const wirePath = await writeWire(records);
    const folded = await foldAgentWireReplay(wirePath);
    const userMessages = folded.replay.filter((record) => record.type === 'message' && record.message.role === 'user');
    expect(userMessages).toHaveLength(2);
    expect(folded.userTurnCount).toBeUndefined();
  });

  it('does not deadlock deferred records after a bare historical assistant tool call without an active step', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'calling tool' }],
          toolCalls: [{ id: 'orphan-call', name: 'Read', arguments: '{"path":"a.txt"}' }],
        },
        time: 10,
      },
      { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'p1', trigger: 'normal', input: [{ type: 'text', text: 'next' }], time: 20 },
      appendUser('next', 21, { kind: 'user' }),
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', time: 22 },
      { type: 'turn.prompt', agentId: 'main', turnId: 2, promptId: 'p2', trigger: 'normal', input: [{ type: 'text', text: 'after' }], time: 30 },
      appendUser('after', 31, { kind: 'user' }),
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', time: 32 },
    ];
    const wirePath = await writeWire(records);
    const folded = await foldAgentWireReplay(wirePath);
    expect(folded.replay.map((record) => record.type === 'message' ? record.message.role : record.type)).toEqual([
      'assistant',
      'user',
      'turn_ended',
      'user',
      'turn_ended',
    ]);
  });

  it('preserves serialized KimiErrorPayload code on failed turn_ended records', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'go' }], time: 10 },
      appendUser('go', 11, { kind: 'user' }),
      {
        type: 'turn.ended',
        agentId: 'main',
        turnId: 0,
        reason: 'failed',
        error: {
          code: 'provider.rate_limit',
          message: 'Too many requests',
          name: 'APIProviderRateLimitError',
          details: { statusCode: 429 },
          retryable: true,
        },
        time: 12,
      },
    ];
    const wirePath = await writeWire(records);
    const folded = await foldAgentWireReplay(wirePath);
    const ended = folded.replay.find((record) => record.type === 'turn_ended');
    expect(ended).toMatchObject({
      type: 'turn_ended',
      turnId: 0,
      reason: 'failed',
      error: {
        code: 'provider.rate_limit',
        message: 'Too many requests',
        name: 'APIProviderRateLimitError',
        details: { statusCode: 429 },
        retryable: true,
      },
    });
  });

  it('suppresses turn_ended replay records for unrecorded empty-promptIds turn.ended entries while keeping user-owned blocked turns', async () => {
    const records: Record<string, unknown>[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'blocked', promptIds: [], time: 10 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'blocked', promptIds: ['p1'], time: 20 },
    ];
    const wirePath = await writeWire(records);
    const folded = await foldAgentWireReplay(wirePath);
    expect(folded.replay.filter((record) => record.type === 'turn_ended')).toEqual([
      expect.objectContaining({ type: 'turn_ended', turnId: 1, reason: 'blocked' }),
    ]);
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
    await writeFile(join(homeDir, 'config.toml'), ('telemetry = false\n' + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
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
      join(homeDir, 'config.toml'), ('[experimental]\nauto_review = true\n' + '\n[prompt_prediction]\nenabled = false\n'),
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
          source: 'startup',
          is_worktree: false,
        },
      });
      for (const record of started) {
        const flags = String(record.properties?.['experimental_flags'] ?? '').split(',');
        expect(flags).not.toContain('prompt_prediction');
        expect(flags).toContain('auto_review');
        expect(flags).not.toContain('notify_user');
      }
      const forked = await harness.forkSession({ id: session.id });
      expect(records.filter((record) => record.event === 'session_started')[1]).toMatchObject({
        sessionId: forked.id,
        properties: { resumed: false, source: 'fork' },
      });
      await session.close();
      await harness.resumeSession({ id: session.id });
      const afterResume = records.filter((record) => record.event === 'session_started');
      expect(afterResume).toHaveLength(3);
      expect(afterResume[2]).toMatchObject({
        sessionId: session.id,
        properties: { resumed: true, source: 'resume' },
      });
      const distinct = new Set(afterResume.map((record) => record.properties?.['experimental_flags']));
      expect(distinct.size).toBe(1);
    } finally {
      await harness.close();
    }
  });

  it.each([
    { name: 'throws', hook: () => { throw new Error('probe failed'); } },
    { name: 'rejects', hook: () => Promise.reject(new Error('probe failed')) },
  ])('opens the session and still reports session_started when the dynamic properties hook $name', async ({ hook }) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-hook-'));
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-tel-hook-work-'));
    tempDirs.push(homeDir, workDir);
    const records: TelemetryRecord[] = [];
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY, telemetry: recordingTelemetry(records) });
    client.suppressEngineSessionStarted();
    const harness = new KimiHarness(client, {
      identity: client.identity,
      homeDir: client.homeDir,
      configPath: client.configPath,
      auth: client.auth,
      telemetry: client.telemetry,
      ensureConfigFile: () => client.ensureConfigFile(),
      onClose: () => client.close(),
      sessionStartedDynamicProperties: hook,
    });
    try {
      const session = await harness.createSession({ workDir });
      await session.close();
      const resumed = await harness.resumeSession({ id: session.id });

      expect(resumed.id).toBe(session.id);
      expect(records.filter((record) => record.event === 'session_started')).toEqual([
        expect.objectContaining({ sessionId: session.id, properties: expect.objectContaining({ resumed: false }) }),
        expect.objectContaining({ sessionId: session.id, properties: expect.objectContaining({ resumed: true }) }),
      ]);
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
      const summary = await client.createSession({ workDir });
      const started = records.filter((record) => record.event === 'session_started');
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({ properties: { resumed: false, source: 'startup' } });
      const forked = await client.forkSession({ id: summary.id });
      const afterFork = records.filter((record) => record.event === 'session_started');
      expect(afterFork).toHaveLength(2);
      expect(afterFork[1]).toMatchObject({
        properties: { sessionId: forked.id, resumed: false, source: 'fork' },
      });
      await client.closeSession({ sessionId: forked.id });
      await client.resumeSession({ id: forked.id });
      await client.closeSession({ sessionId: summary.id });
      await client.resumeSession({ id: summary.id });
      const afterResume = records.filter((record) => record.event === 'session_started');
      expect(afterResume).toHaveLength(4);
      expect(afterResume[2]).toMatchObject({
        properties: { sessionId: forked.id, resumed: true, source: 'resume' },
      });
      expect(afterResume[3]).toMatchObject({
        properties: { sessionId: summary.id, resumed: true, source: 'resume' },
      });
    } finally {
      await client.close();
    }
  });
});

async function writeSkill(dir: string, name: string): Promise<void> {  await mkdir(dir, { recursive: true });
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

  async function makeWorktreeHarness(
    records?: TelemetryRecord[],
  ): Promise<{ harness: KimiHarness; homeDir: string; repo: string }> {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-home-'));
    const repoDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-repo-'));
    tempDirs.push(homeDir, repoDir);
    await git(repoDir, 'init', '-q', '-b', 'main');
    await git(repoDir, 'config', 'user.email', 'test@example.com');
    await git(repoDir, 'config', 'user.name', 'Test');
    await git(repoDir, 'config', 'commit.gpgsign', 'false');
    await writeFile(join(repoDir, 'README.md'), 'hello\n');
    await git(repoDir, 'add', 'README.md');
    await git(repoDir, 'commit', '-q', '-m', 'init');
    const repo = await realpath(repoDir);
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      ...(records === undefined ? {} : { telemetry: recordingTelemetry(records) }),
    });
    return { harness, homeDir, repo };
  }

  it('registers every worktree engine error code in the SDK', () => {
    for (const code of Object.values(WorktreeErrors.codes)) {
      expect(Object.hasOwn(KIMI_ERROR_INFO, code)).toBe(true);
    }
  });

  it('emits worktree session_started attributes and forwards setup settlement without path leaks', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-tel-home-'));
    const repoDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-tel-repo-'));
    tempDirs.push(homeDir, repoDir);
    await git(repoDir, 'init', '-q', '-b', 'main');
    await git(repoDir, 'config', 'user.email', 'test@example.com');
    await git(repoDir, 'config', 'user.name', 'Test');
    await git(repoDir, 'config', 'commit.gpgsign', 'false');
    await writeFile(join(repoDir, 'README.md'), 'hello\n');
    await git(repoDir, 'add', 'README.md');
    await git(repoDir, 'commit', '-q', '-m', 'init');
    const repo = await realpath(repoDir);

    const records: TelemetryRecord[] = [];
    const harness = createKimiHarness({
      homeDir,
      identity: TEST_IDENTITY,
      telemetry: recordingTelemetry(records),
    });
    try {
      const plain = await harness.createSession({ workDir: repo });
      const created = await harness.createWorktree({ cwd: repo, name: 'secret-wt-name' });
      const managed = await harness.createSession({ workDir: created.worktree.path });
      const external = join(repoDir, 'external-wt');
      await git(repo, 'worktree', 'add', '-q', '--detach', external);
      const linked = await harness.createSession({ workDir: external });

      const started = records.filter((record) => record.event === 'session_started');
      expect(started).toHaveLength(3);
      expect(started.find((row) => row.sessionId === plain.id)?.properties).toMatchObject({
        is_worktree: false,
      });
      expect(started.find((row) => row.sessionId === plain.id)?.properties).not.toHaveProperty('worktree_origin');
      expect(started.find((row) => row.sessionId === managed.id)?.properties).toMatchObject({
        is_worktree: true,
        worktree_origin: 'product',
      });
      expect(started.find((row) => row.sessionId === linked.id)?.properties).toMatchObject({
        is_worktree: true,
        worktree_origin: 'external',
      });

      const setup = records.filter((record) => record.event === 'worktree_setup_finished');
      expect(setup).toHaveLength(1);
      expect(setup[0]!.properties).toMatchObject({
        purpose: 'create',
        outcome: 'ready',
        head_mode: 'detached',
        has_include_file: false,
        included_files_count: 0,
      });
      const serialized = JSON.stringify(normalize(records, { paths: { '<repo>': repo } }));
      expect(serialized).not.toContain('secret-wt-name');
      expect(serialized).not.toContain('<repo>');
    } finally {
      await harness.close();
    }
  });

  it('reports missing_fallback when a session in a subdirectory of a deleted managed worktree moves back', async () => {
    const records: TelemetryRecord[] = [];
    const { harness, repo } = await makeWorktreeHarness(records);
    try {
      const source = join(repo, 'packages', 'app');
      await mkdir(source, { recursive: true });
      await writeFile(join(source, 'index.ts'), 'export {};\n');
      await git(repo, 'add', 'packages/app/index.ts');
      await git(repo, 'commit', '-q', '-m', 'add app');
      const created = await harness.createWorktree({ cwd: source, name: 'nested-wt' });
      expect(created.cwd).toBe(slashPathOf(join(created.worktree.path, 'packages', 'app')));
      const session = await harness.createSession({ workDir: created.cwd });

      await rm(created.worktree.path, { recursive: true, force: true });
      await harness.moveSession({ id: session.id, workDir: repo });

      expect(records.filter((record) => record.event === 'worktree_resume_relocated').map((record) => record.properties)).toEqual([
        expect.objectContaining({ outcome: 'missing_fallback' }),
      ]);
    } finally {
      await harness.close();
    }
  });

  it('creates a worktree and resolves work locations cleanly', async () => {
    const { harness, homeDir, repo } = await makeWorktreeHarness();
    const events: WorktreeCreateEvent[] = [];
    try {
      const source = join(repo, 'packages', 'app');
      await mkdir(source, { recursive: true });
      await writeFile(join(source, 'index.ts'), 'export {};\n');
      await git(repo, 'add', 'packages/app/index.ts');
      await git(repo, 'commit', '-q', '-m', 'add app');

      const created = await harness.createWorktree({ cwd: source, name: 'feat-a' }, { onEvent: (event) => events.push(event) });
      const root = created.worktree.path;
      const worktree = { root, name: 'feat-a', repoRoot: slashPathOf(repo) };
      expect(created.cwd).toBe(slashPathOf(join(root, 'packages', 'app')));
      expect(events.some((event) => event.type === 'planned' && event.name === 'feat-a')).toBe(true);

      const session = await harness.createSession({ workDir: created.cwd });
      expect(session.summary?.projectWorkDir).toBe(slashPathOf(repo));
      expect((await harness.listSessions({ workDir: created.cwd })).map((item) => item.id)).toEqual([session.id]);
      expect((await harness.listSessions({ workDir: created.cwd, limit: 0 })).map((item) => item.id)).toEqual([
        session.id,
      ]);
      expect((await harness.listSessions({ workDir: repo, scope: 'project' })).map((item) => item.id)).toEqual([session.id]);
      await expect(
        harness.listSessionsPage({ workDir: repo, scope: 'repository' as unknown as 'project' }),
      ).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });

      expect(await harness.resolveWorkLocation(repo)).toStrictEqual({
        cwd: slashPathOf(repo),
        projectRoot: slashPathOf(repo),
        isGitRepo: true,
      });

      const linked = join(repo, '..', `${basename(repo)}-linked`);
      tempDirs.push(linked);
      await git(repo, 'worktree', 'add', '-q', '--detach', linked);
      const linkedRoot = await realpath(linked);
      expect(await harness.resolveWorkLocation(linkedRoot)).toStrictEqual({
        cwd: slashPathOf(linkedRoot),
        projectRoot: slashPathOf(repo),
        isGitRepo: true,
      });

      expect(await harness.resolveWorkLocation(created.cwd)).toStrictEqual({
        cwd: created.cwd,
        projectRoot: slashPathOf(repo),
        isGitRepo: true,
        worktree,
      });

      const spelledThroughHome = join(homeDir, relative(await realpath(homeDir), created.cwd));
      expect(await harness.resolveWorkLocation(spelledThroughHome)).toStrictEqual({
        cwd: created.cwd,
        projectRoot: slashPathOf(repo),
        isGitRepo: true,
        worktree,
      });
    } finally {
      await harness.close();
    }
  });

  it('restates worktree engine errors as KimiError with their details', async () => {
    const { harness, homeDir, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });

      const duplicate: unknown = await harness.createWorktree({ cwd: repo, name: 'feat-a' }).catch((error: unknown) => error);
      expect(isKimiError(duplicate)).toBe(true);
      expect(duplicate).toMatchObject({
        code: ErrorCodes.WORKTREE_ALREADY_EXISTS,
        details: { path: created.worktree.path },
      });
      await expect(harness.createWorktree({ cwd: repo, name: 'feat/login' })).rejects.toMatchObject({
        name: 'KimiError',
        code: ErrorCodes.WORKTREE_INVALID_NAME,
        details: { name: 'feat/login', reason: 'slash' },
      });

      await writeFile(join(homeDir, 'projects.json'), '{not-valid-json');
      const locateErr: unknown = await harness.resolveWorkLocation(repo).catch((error: unknown) => error);
      expect(isKimiError(locateErr)).toBe(true);
    } finally {
      await harness.close();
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

  it('lists, inspects and removes a worktree', async () => {
    const { harness, repo } = await makeWorktreeHarness();
    try {
      const created = await harness.createWorktree({ cwd: repo, name: 'feat-a' });
      const path = created.worktree.path;
      const head = (await git(repo, 'rev-parse', 'HEAD')).trim();
      const worktrees = [{ path, name: 'feat-a', head, branch: undefined, missing: false, managed: true }];
      expect(await harness.listWorktrees(repo)).toEqual({
        repoRoot: slashPathOf(repo),
        currentCheckoutRoot: slashPathOf(repo),
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees,
      });
      expect(await harness.listWorktrees(path)).toEqual({
        repoRoot: slashPathOf(repo),
        currentCheckoutRoot: path,
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees,
      });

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

      await harness.removeWorktree({ ...target, discard: { uncommittedFiles: 1, uniqueCommits: 0 } });
      expect(await harness.listWorktrees(repo)).toEqual({
        repoRoot: slashPathOf(repo),
        currentCheckoutRoot: slashPathOf(repo),
        bare: false,
        repoBranch: 'main',
        repoHead: head,
        worktrees: [],
      });
      await expect(readdir(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await harness.close();
    }
  });

  it('creates and removes a worktree when [experimental] worktree = true remains in config.toml', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-cfg-home-'));
    const repo = await mkdtemp(join(tmpdir(), 'kimi-sdk-v2-wt-cfg-repo-'));
    tempDirs.push(homeDir, repo);
    await writeFile(join(homeDir, 'config.toml'), ('[experimental]\nworktree = true\n' + '\n[prompt_prediction]\nenabled = false\n'));
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'config', 'user.email', 'test@example.com');
    await git(repo, 'config', 'user.name', 'Test');
    await writeFile(join(repo, 'README.md'), 'hello\n');
    await git(repo, 'add', 'README.md');
    await git(repo, 'commit', '-q', '-m', 'init');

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
    }
  });
});

async function runLoopStepHooks(loop: IAgentLoopService): Promise<void> {
  const registry = Reflect.get(loop, 'loopHooks') as LoopHookRegistry;
  const appended: LoopMessage[] = [];
  await runStepStarting(
    registry.hook,
    {
      turnId: 0,
      step: 1,
      messages: loop.rawHistory(),
      profile: { systemPrompt: loop.getSystemPrompt() },
      append: (message) => {
        appended.push(message);
      },
    },
    new AbortController().signal,
  );
  if (appended.length > 0) {
    loop.remind(...appended);
    loop.flushReminders();
  }
  loop.flushReminders();
}
