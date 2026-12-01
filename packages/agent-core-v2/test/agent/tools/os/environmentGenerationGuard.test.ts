import { describe, expect, it, mock, type Mock } from 'bun:test';

import type { IFileEditService } from '#/app/edit/fileEdit';
import { REMOTE_SHELL_PATH_BRIDGE } from '#/_base/execEnv/shellPathBridge';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import type { Environment, EnvironmentBinding, EnvironmentCapability } from '#/environment/environment';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import {
  EnvironmentRegistry,
  environmentIsReady,
  type EnvironmentRegistrationHandle,
} from '#/environment/environmentRegistry';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { ModelCapability } from '#/llm-adapter/contract/capability';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { IAgentProfileService } from '#/agent/profile/profile';
import type { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import type { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { WorkspaceConfig } from '#/tool/path-access';
import { ToolAccesses, type ExecutableToolContext, type ExecutableToolResult, type ToolExecution } from '#/tool/toolContract';
import { ensureRgPath, rgUnavailableMessage } from '#/os/backends/host/tools/rgLocator';
import { EditTool } from '#/agent/tools/edit/editTool';
import { BashTool } from '#/agent/tools/os/bash/bashTool';
import { GlobTool } from '#/agent/tools/os/glob/globTool';
import { GrepTool } from '#/agent/tools/os/grep/grepTool';
import { ReadTool } from '#/agent/tools/os/read/readTool';
import { WriteTool } from '#/agent/tools/os/write/writeTool';
import { createFakeHostFs } from '../../../tools/fixtures/fake-exec';
import { stubConfigService } from '../../../app/config/stubs';
import { stubToolResultTruncationService } from '../../toolResultTruncation/stubs';
import { makeSessionContext } from '#/session/sessionContext/sessionContext';
import { IProjectContext } from '../../../session/workspaceContext/stub-workspace-context';

void mock.module('#/os/backends/host/tools/rgLocator', () => ({
  ensureRgPath: mock(),
  rgUnavailableMessage,
}));

const ensureRgPathMock = ensureRgPath as unknown as Mock<typeof ensureRgPath>;

const ENVIRONMENT_CHANGED_OUTPUT = 'Environment changed before execution. Retry the tool call.';
const BINDING: EnvironmentBinding = { environmentId: 'remote' };
const WORKSPACE: WorkspaceConfig = { workspaceDir: '/workspace', additionalDirs: [] };

const skillCatalog = { catalog: { getSkillRoots: () => [] } } as unknown as ISessionSkillCatalog;
const profile = {
  getModelCapabilities: () => ({ image_in: true, video_in: true }),
} as unknown as IAgentProfileService;
const toolPolicy = { isToolActive: () => true } as unknown as IAgentToolPolicyService;
const toolRegistry = { resolve: () => ({}) } as unknown as IAgentToolRegistryService;

function modelCapabilities(): ModelCapability {
  return {
    image_in: true,
    video_in: true,
    audio_in: false,
    thinking: false,
    tool_use: true,
    max_context_tokens: 128_000,
  };
}

function registryBackedService(registry: EnvironmentRegistry): IAgentEnvironmentService {
  return {
    _serviceBrand: undefined,
    onDidChange: (listener) => registry.onDidChange(() => listener()),
    isAvailable: (required: readonly EnvironmentCapability[] = []) => {
      try {
        const environment = registry.inspect(BINDING);
        return (
          environmentIsReady(environment) &&
          required.every((capability) => environment.capabilities.has(capability))
        );
      } catch {
        return false;
      }
    },
    inspect: () => registry.inspect(BINDING),
    acquire: (required = []) => registry.acquire(BINDING, required),
    acquireWhenReady: async (required = []) => {
      const environment = registry.inspect(BINDING);
      if (!environmentIsReady(environment) && typeof environment.connect === 'function') {
        await environment.connect();
      }
      return registry.acquireWhenReady(BINDING, required);
    },
    workspaceRoots: () => ({ workDir: '/workspace', additionalDirs: [] }),
  };
}

function connectSwappingHarness(readyFs: IHostFileSystem) {
  const registry = new EnvironmentRegistry();
  const calls: string[] = [];
  let registration: EnvironmentRegistrationHandle;
  const ready = Object.assign(
    new FakeEnvironment(
      { ...BINDING, generation: 'remote-ready' },
      { status: 'ready', capabilities: ['fs', 'process'] },
    ),
    { fs: readyFs, process: {} },
  );
  const pending = Object.assign(
    new FakeEnvironment(
      { ...BINDING, generation: 'remote-pending' },
      { status: 'pending', capabilities: [] },
    ),
    {
      host: undefined,
      connect: async () => {
        calls.push('connect');
        await registration.remove();
        registry.register(ready);
      },
    },
  );
  registration = registry.register(pending);
  return { registration, service: registryBackedService(registry), calls };
}

function readyHarness(fs: IHostFileSystem) {
  const registry = new EnvironmentRegistry();
  const ready = Object.assign(
    new FakeEnvironment(
      { ...BINDING, generation: 'remote-one' },
      { status: 'ready', capabilities: ['fs', 'process'] },
    ),
    { fs, process: {} },
  );
  const registration = registry.register(ready);
  return { registry, registration, service: registryBackedService(registry) };
}

function replacementReadyEnvironment(): Environment {
  return Object.assign(
    new FakeEnvironment(
      { ...BINDING, generation: 'remote-two' },
      { status: 'ready', capabilities: ['fs', 'process'] },
    ),
    { fs: createFakeHostFs(), process: {} },
  );
}

async function* linesOf(content: string): AsyncGenerator<string> {
  yield `${content}\n`;
}

function textFs(content: string): IHostFileSystem {
  const bytes = Buffer.from(content, 'utf8');
  return createFakeHostFs({
    stat: async () => ({ isFile: true, isDirectory: false, size: bytes.length }),
    readBytes: async (_path, n) => (n === undefined ? bytes : bytes.subarray(0, n)),
    readLines: () => linesOf(content),
  });
}

function writableFs(): IHostFileSystem {
  return createFakeHostFs({
    stat: async () => ({ isFile: false, isDirectory: true, size: 0 }),
    writeText: async () => {},
  });
}

function pngFs(): IHostFileSystem {
  const png = Buffer.alloc(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'latin1');
  png.writeUInt32BE(64, 16);
  png.writeUInt32BE(64, 20);
  return createFakeHostFs({
    stat: async () => ({ isFile: true, isDirectory: false, size: png.length }),
    readBytes: async (_path, n) => (n === undefined ? png : png.subarray(0, n)),
  });
}

interface ToolCase {
  readonly name: string;
  readonly fs: IHostFileSystem;
  readonly resolve: (service: IAgentEnvironmentService, path?: string) => ToolExecution | Promise<ToolExecution>;
  readonly expectOutcome: (result: ExecutableToolResult) => void;
}

const editService = {
  edit: async () => ({ ok: true as const, count: 1 }),
} as unknown as IFileEditService;

function toolCases(): readonly ToolCase[] {
  const workspace = IProjectContext('/workspace');
  return [
    {
      name: 'Read',
      fs: textFs('visible content'),
      resolve: (service, path = '/workspace/a.txt') =>
        new ReadTool(
          service,
          workspace,
          skillCatalog,
          {
            _serviceBrand: undefined,
            getMediaReadContext: () => undefined,
          },
          stubToolResultTruncationService(),
          stubConfigService(),
          profile,
          toolPolicy,
          toolRegistry,
        ).resolveExecution({ path }),
      expectOutcome: (result) => {
        expect(result.isError).not.toBe(true);
        expect(result.output).toContain('visible content');
      },
    },
    {
      name: 'Write',
      fs: writableFs(),
      resolve: (service, path = '/workspace/a.txt') =>
        new WriteTool(service, workspace).resolveExecution({ path, content: 'hello' }),
      expectOutcome: (result) => {
        expect(result.isError).not.toBe(true);
        expect(result.output).toContain('Wrote 5 bytes');
      },
    },
    {
      name: 'Edit',
      fs: createFakeHostFs(),
      resolve: (service, path = '/workspace/a.txt') =>
        new EditTool(editService, service, workspace).resolveExecution({
          path,
          old_string: 'foo',
          new_string: 'bar',
        }),
      expectOutcome: (result) => {
        expect(result.isError).not.toBe(true);
        expect(result.output).toContain('Replaced 1 occurrence');
      },
    },
    {
      name: 'Grep',
      fs: createFakeHostFs(),
      resolve: (service) =>
        new GrepTool(service, workspace, noopTelemetryService).resolveExecution({ pattern: 'needle' }),
      expectOutcome: (result) => {
        expect(outputText(result)).toContain('ripgrep');
      },
    },
    {
      name: 'Glob',
      fs: writableFs(),
      resolve: (service) =>
        new GlobTool(service, workspace, noopTelemetryService).resolveExecution({ pattern: '**/*.ts' }),
      expectOutcome: (result) => {
        expect(outputText(result)).toContain('ripgrep');
      },
    },
    {
      name: 'ReadImage',
      fs: pngFs(),
      resolve: (service) =>
        new ReadTool(
          service,
          workspace,
          skillCatalog,
          {
            _serviceBrand: undefined,
            getMediaReadContext: () => ({
              capabilities: modelCapabilities(),
              inlineVideoSupported: false,
            }),
          },
          stubToolResultTruncationService(),
          stubConfigService(),
          profile,
          toolPolicy,
          toolRegistry,
        ).resolveExecution({ path: '/workspace/a.png' }),
      expectOutcome: () => {},
    },
  ];
}

async function finish(resolved: ToolExecution | Promise<ToolExecution>): Promise<ExecutableToolResult> {
  const execution = await resolved;
  if (execution.isError === true) return execution;
  const ctx: ExecutableToolContext = {
    turnId: 0,
    toolCallId: 'call_guard',
    signal: new AbortController().signal,
  };
  return execution.execute(ctx);
}

function outputText(result: ExecutableToolResult): string {
  return typeof result.output === 'string'
    ? result.output
    : result.output.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
}

describe('tool environment generation guard', () => {
  for (const tool of toolCases()) {
    it(`${tool.name} executes against the reconnected environment when the resolve-time environment was pending`, async () => {
      ensureRgPathMock.mockRejectedValue(new Error('rg bootstrap failed'));
      const harness = connectSwappingHarness(tool.fs);

      const result = await finish(tool.resolve(harness.service));

      expect(harness.calls).toEqual(['connect']);
      expect(outputText(result)).not.toContain(ENVIRONMENT_CHANGED_OUTPUT);
      tool.expectOutcome(result);
    });

    it(`${tool.name} rejects execution when the generation changes after a ready resolve`, async () => {
      const harness = readyHarness(tool.fs);
      const resolved = await tool.resolve(harness.service);

      await harness.registration.remove();
      harness.registry.register(replacementReadyEnvironment());

      const result = await finish(resolved);
      expect(result.isError).toBe(true);
      expect(result.output).toBe(ENVIRONMENT_CHANGED_OUTPUT);
    });
  }

  for (const tool of toolCases().filter(({ name }) => ['Read', 'Write', 'Edit'].includes(name))) {
    it(`${tool.name} resolves home paths with the reconnected environment host`, async () => {
      const harness = connectSwappingHarness(tool.fs);

      const execution = await tool.resolve(harness.service, '~/a.txt');
      if (execution.isError === true) throw new Error('expected a runnable execution');
      expect(execution.display).toMatchObject({ kind: 'file_io', path: '/home/fake/a.txt' });

      const result = await finish(execution);
      expect(harness.calls).toEqual(['connect']);
      tool.expectOutcome(result);
    });
  }
});

describe('tilde resolution against the reconnected host', () => {
  function pendingThenReadyHarness(host: Partial<NonNullable<Environment['host']>>) {
    const registry = new EnvironmentRegistry();
    const calls: string[] = [];
    const ready = Object.assign(
      new FakeEnvironment(
        { ...BINDING, generation: 'remote-ready' },
        { status: 'ready', capabilities: ['fs', 'process'], host },
      ),
      { fs: createFakeHostFs(), process: {} },
    );
    let registration: EnvironmentRegistrationHandle;
    const pending = Object.assign(
      new FakeEnvironment(
        { ...BINDING, generation: 'remote-pending' },
        { status: 'pending', capabilities: [] },
      ),
      {
        host: undefined,
        connect: async () => {
          calls.push('connect');
          await registration.remove();
          registry.register(ready);
        },
      },
    );
    registration = registry.register(pending);
    return { registry, service: registryBackedService(registry), calls };
  }

  it('resolves ~ against the reconnected host home instead of /', async () => {
    const { service, calls } = pendingThenReadyHarness({ homeDir: '/home/me' });
    const tool = new GlobTool(service, IProjectContext('/workspace'), noopTelemetryService);
    const execution = await tool.resolveExecution({ pattern: '**/*.ts', path: '~/projects' });
    expect(calls).toEqual(['connect']);
    expect((execution as Extract<ToolExecution, { execute: unknown }>).accesses).toEqual(
      ToolAccesses.searchTree('/home/me/projects'),
    );
  });

  it('fails the tool call instead of resolving ~ against / when reconnect fails', async () => {
    const registry = new EnvironmentRegistry();
    const pending = Object.assign(
      new FakeEnvironment(
        { ...BINDING, generation: 'remote-pending' },
        { status: 'pending', capabilities: [] },
      ),
      {
        host: undefined,
        connect: async () => {
          throw new Error('connection refused');
        },
      },
    );
    registry.register(pending);
    const tool = new GlobTool(registryBackedService(registry), IProjectContext('/workspace'), noopTelemetryService);
    await expect(tool.resolveExecution({ pattern: '**/*.ts', path: '~/projects' })).rejects.toThrow(
      'connection refused',
    );
  });
});

describe('Bash environment generation guard', () => {
  function bashTool(service: IAgentEnvironmentService): BashTool {
    return new BashTool(
      service,
      makeSessionContext({
        sessionId: 'ses',
        workspaceId: 'ws',
        sessionDir: '/tmp/ses',
        sessionScope: 'ses',
        cwd: '/workspace',
      }),
      IProjectContext('/workspace'),
      {} as never,
      toolPolicy,
      stubConfigService(),
    );
  }

  it('rejects execution when the generation changes after a ready resolve', async () => {
    const harness = readyHarness(createFakeHostFs());
    const resolved = bashTool(harness.service).resolveExecution({ command: 'echo hi' });

    await harness.registration.remove();
    harness.registry.register(replacementReadyEnvironment());

    const result = await finish(resolved);
    expect(result.isError).toBe(true);
    expect(result.output).toBe(ENVIRONMENT_CHANGED_OUTPUT);
  });

  it('does not treat a pending resolve reconnect as an environment change', async () => {
    const harness = connectSwappingHarness(createFakeHostFs());
    const result = await finish(bashTool(harness.service).resolveExecution({ command: 'echo hi' }));

    expect(harness.calls).toEqual(['connect']);
    expect(outputText(result)).not.toContain(ENVIRONMENT_CHANGED_OUTPUT);
  });

  it('fails the call and releases the lease when the cwd cannot be resolved on the target', async () => {
    const harness = readyHarness(createFakeHostFs());
    Object.assign(harness.registry.inspect(BINDING), { shellPathBridge: REMOTE_SHELL_PATH_BRIDGE });
    const release = mock(() => {});
    const service: IAgentEnvironmentService = {
      ...harness.service,
      acquire: (required) => {
        const lease = harness.service.acquire(required);
        return {
          environment: lease.environment,
          track: (resource, sessionId) => lease.track(resource, sessionId),
          dispose: () => {
            release();
            lease.dispose();
          },
        };
      },
    };

    const result = await finish(bashTool(service).resolveExecution({ command: 'echo hi', cwd: '/tmp' }));

    expect(result.isError).toBe(true);
    expect(outputText(result)).toContain('cannot be resolved on the target');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('Read symlink guard', () => {
  function readTool(service: IAgentEnvironmentService): ReadTool {
    return new ReadTool(
      service,
      IProjectContext('/workspace'),
      skillCatalog,
      {
        _serviceBrand: undefined,
        getMediaReadContext: () => undefined,
      },
      stubToolResultTruncationService(),
      stubConfigService(),
      profile,
      toolPolicy,
      toolRegistry,
    );
  }

  function linkedFs(resolved: string): IHostFileSystem {
    const bytes = Buffer.from('secret', 'utf8');
    return createFakeHostFs({
      stat: async () => ({ isFile: true, isDirectory: false, size: bytes.length }),
      readBytes: async (_path, n) => (n === undefined ? bytes : bytes.subarray(0, n)),
      readLines: () => linesOf('secret'),
      realpath: async (path) => (path === '/workspace/notes.txt' ? resolved : path),
    });
  }

  it('refuses a workspace path that symlinks to a sensitive file outside the workspace', async () => {
    const harness = readyHarness(linkedFs('/outside/id_rsa'));

    const result = await finish(
      readTool(harness.service).resolveExecution({ path: '/workspace/notes.txt' }),
    );

    expect(result.isError).toBe(true);
    expect(outputText(result)).toContain('sensitive-file pattern');
  });

  it('refuses a workspace path that symlinks outside the workspace', async () => {
    const harness = readyHarness(linkedFs('/outside/notes.txt'));

    const result = await finish(
      readTool(harness.service).resolveExecution({ path: '/workspace/notes.txt' }),
    );

    expect(result.isError).toBe(true);
    expect(outputText(result)).toContain('symbolic link');
  });

  it('still reads a workspace path that resolves to itself', async () => {
    const harness = readyHarness(linkedFs('/workspace/notes.txt'));

    const result = await finish(
      readTool(harness.service).resolveExecution({ path: '/workspace/notes.txt' }),
    );

    expect(result.isError).not.toBe(true);
    expect(outputText(result)).toContain('secret');
  });
});
