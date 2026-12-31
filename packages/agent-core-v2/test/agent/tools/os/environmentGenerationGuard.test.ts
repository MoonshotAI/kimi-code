import { describe, expect, it, vi } from 'vitest';

import type { IFileEditService } from '#/features/edit/app/fileEdit';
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
import type { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import type { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { WorkspaceConfig } from '#/tool/path-access';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { ToolAccesses } from '#/tool/toolContract';
import { ensureRgPath } from '#/os/backends/node-local/tools/rgLocator';
import { EditTool } from '#/features/edit/tools/editTool';
import { BashTool } from '#/features/bash/tools/bashTool';
import { GlobTool } from '#/features/files/tools/glob/globTool';
import { GrepTool } from '#/features/files/tools/grep/grepTool';
import { ReadTool } from '#/features/files/tools/read/readTool';
import { WriteTool } from '#/features/files/tools/write/writeTool';
import { ReadMediaFileTool } from '#/features/media/tools/read-media-file/readMediaFileTool';
import { createFakeHostFs } from '../../../tools/fixtures/fake-exec';
import { stubConfigService } from '../../../app/config/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { makeSessionContext } from '#/session/sessionContext/sessionContext';
import { stubWorkspaceContext } from '../../../session/workspaceContext/stub-workspace-context';
import {
  prepareNativeTool,
  runPreparedNativeTool,
  type NativeToolRunResult,
} from '../../../tools/fixtures/execute-tool';

vi.mock('#/os/backends/node-local/tools/rgLocator', async (importOriginal) => {
  const original = await importOriginal<typeof import('#/os/backends/node-local/tools/rgLocator')>();
  return { ...original, ensureRgPath: vi.fn() };
});

const ensureRgPathMock = vi.mocked(ensureRgPath);

const ENVIRONMENT_CHANGED_OUTPUT = 'Environment changed before execution. Retry the tool call.';
const BINDING: EnvironmentBinding = { environmentId: 'remote' };
const WORKSPACE: WorkspaceConfig = { workspaceDir: '/workspace', additionalDirs: [] };

const skillCatalog = { catalog: { getSkillRoots: () => [] } } as unknown as ISessionSkillCatalog;
const profile = {
  getModelCapabilities: () => ({ image_in: true, video_in: true }),
} as unknown as IAgentLoopService;
const toolPolicy = { isToolActive: () => true } as unknown as IAgentToolPolicyService;
const toolRegistry = { resolve: () => ({}) } as unknown as IAgentToolRegistryService;

const attachmentStore = { put: async () => 'kimi-file://a' } as unknown as ISessionMediaStore;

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

interface PreparedToolCase {
  readonly prepared: AgentToolPrepared;
  readonly run: () => Promise<NativeToolRunResult>;
}

interface ToolCase {
  readonly name: string;
  readonly fs: IHostFileSystem;
  readonly prepare: (service: IAgentEnvironmentService, path?: string) => Promise<PreparedToolCase>;
  readonly expectOutcome: (result: NativeToolRunResult) => void;
}

async function prepareCase<Input, TPrepared extends AgentToolPrepared>(
  tool: NativeAgentTool<Input, TPrepared>,
  args: Input,
): Promise<PreparedToolCase> {
  const preparation = await prepareNativeTool(tool, args);
  if (preparation === undefined) throw new Error('expected runnable preparation');
  return {
    prepared: preparation.prepared,
    run: () =>
      runPreparedNativeTool(tool, preparation, {
        turnId: 0,
        toolCallId: 'call_guard',
        args,
        signal: new AbortController().signal,
      }),
  };
}

const editService = {
  edit: async () => ({ ok: true as const, count: 1 }),
} as unknown as IFileEditService;

function toolCases(): readonly ToolCase[] {
  const workspace = stubWorkspaceContext('/workspace');
  return [
    {
      name: 'Read',
      fs: textFs('visible content'),
      prepare: (service, path = '/workspace/a.txt') =>
        prepareCase(
          new ReadTool(
            service,
            workspace,
            skillCatalog,
            stubBootstrap(),
            stubConfigService(),
            profile,
            toolPolicy,
            toolRegistry,
          ),
          { path },
        ),
      expectOutcome: (result) => {
        expect(result.isError).not.toBe(true);
        expect(result.output).toContain('visible content');
      },
    },
    {
      name: 'Write',
      fs: writableFs(),
      prepare: (service, path = '/workspace/a.txt') =>
        prepareCase(new WriteTool(service, workspace), { path, content: 'hello' }),
      expectOutcome: (result) => {
        expect(result.isError).not.toBe(true);
        expect(result.output).toContain('Wrote 5 bytes');
      },
    },
    {
      name: 'Edit',
      fs: createFakeHostFs(),
      prepare: (service, path = '/workspace/a.txt') =>
        prepareCase(new EditTool(editService, service, workspace), {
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
      prepare: (service) =>
        prepareCase(new GrepTool(service, workspace, noopTelemetryService), { pattern: 'needle' }),
      expectOutcome: (result) => {
        expect(outputText(result)).toContain('ripgrep');
      },
    },
    {
      name: 'Glob',
      fs: writableFs(),
      prepare: (service) =>
        prepareCase(new GlobTool(service, workspace, noopTelemetryService), { pattern: '**/*.ts' }),
      expectOutcome: (result) => {
        expect(outputText(result)).toContain('ripgrep');
      },
    },
    {
      name: 'ReadMediaFile',
      fs: pngFs(),
      prepare: (service) =>
        prepareCase(
          new ReadMediaFileTool(service, WORKSPACE, attachmentStore, noopTelemetryService),
          { path: '/workspace/a.png' },
        ),
      expectOutcome: () => {},
    },
  ];
}

function outputText(result: { readonly output: string | readonly ContentPart[] }): string {
  return typeof result.output === 'string'
    ? result.output
    : result.output.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
}

describe('tool environment generation guard', () => {
  for (const tool of toolCases()) {
    it(`${tool.name} executes against the reconnected environment when the resolve-time environment was pending`, async () => {
      ensureRgPathMock.mockRejectedValue(new Error('rg bootstrap failed'));
      const harness = connectSwappingHarness(tool.fs);

      const prepared = await tool.prepare(harness.service);
      const result = await prepared.run();

      expect(harness.calls).toEqual(['connect']);
      expect(outputText(result)).not.toContain(ENVIRONMENT_CHANGED_OUTPUT);
      tool.expectOutcome(result);
    });

    it(`${tool.name} rejects execution when the generation changes after a ready resolve`, async () => {
      const harness = readyHarness(tool.fs);
      const prepared = await tool.prepare(harness.service);

      await harness.registration.remove();
      harness.registry.register(replacementReadyEnvironment());

      const result = await prepared.run();
      expect(result.isError).toBe(true);
      expect(result.output).toBe(ENVIRONMENT_CHANGED_OUTPUT);
    });
  }

  for (const tool of toolCases().filter(({ name }) => ['Read', 'Write', 'Edit'].includes(name))) {
    it(`${tool.name} resolves home paths with the reconnected environment host`, async () => {
      const harness = connectSwappingHarness(tool.fs);

      const prepared = await tool.prepare(harness.service, '~/a.txt');
      expect(prepared.prepared.display).toMatchObject({ kind: 'file_io', path: '/home/fake/a.txt' });

      const result = await prepared.run();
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
    const tool = new GlobTool(service, stubWorkspaceContext('/workspace'), noopTelemetryService);
    const preparation = await prepareNativeTool(tool, { pattern: '**/*.ts', path: '~/projects' });
    expect(calls).toEqual(['connect']);
    expect(preparation?.prepared.accesses).toEqual(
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
    const tool = new GlobTool(registryBackedService(registry), stubWorkspaceContext('/workspace'), noopTelemetryService);
    await expect(prepareNativeTool(tool, { pattern: '**/*.ts', path: '~/projects' })).rejects.toThrow(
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
      stubWorkspaceContext('/workspace'),
      {} as never,
      {} as never,
      stubConfigService(),
    );
  }

  it('rejects execution when the generation changes after a ready resolve', async () => {
    const harness = readyHarness(createFakeHostFs());
    const prepared = await prepareCase(bashTool(harness.service), { command: 'echo hi' });

    await harness.registration.remove();
    harness.registry.register(replacementReadyEnvironment());

    const result = await prepared.run();
    expect(result.isError).toBe(true);
    expect(result.output).toBe(ENVIRONMENT_CHANGED_OUTPUT);
  });

  it('does not treat a pending resolve reconnect as an environment change', async () => {
    const harness = connectSwappingHarness(createFakeHostFs());
    const prepared = await prepareCase(bashTool(harness.service), { command: 'echo hi' });
    const result = await prepared.run();

    expect(harness.calls).toEqual(['connect']);
    expect(outputText(result)).not.toContain(ENVIRONMENT_CHANGED_OUTPUT);
  });

  it('fails the call and releases the lease when the cwd cannot be resolved on the target', async () => {
    const harness = readyHarness(createFakeHostFs());
    Object.assign(harness.registry.inspect(BINDING), { shellPathBridge: REMOTE_SHELL_PATH_BRIDGE });
    const release = vi.fn();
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

    const prepared = await prepareCase(bashTool(service), { command: 'echo hi', cwd: '/tmp' });
    const result = await prepared.run();

    expect(result.isError).toBe(true);
    expect(outputText(result)).toContain('cannot be resolved on the target');
    expect(release).toHaveBeenCalledOnce();
  });
});
