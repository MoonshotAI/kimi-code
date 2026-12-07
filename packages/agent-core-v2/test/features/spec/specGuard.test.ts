import { afterEach, beforeEach, describe, expect, it, mock, type Mock } from 'bun:test';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  type ApprovalResponse,
  type PermissionMode,
  type PermissionPolicyResolution,
  type PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import {
  type BeforeExecuteDecision,
  type ResolvedToolExecutionHookContext,
} from '#/agent/toolExecutor/toolHooks';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { SpecPreflightReviewed, specRunKey } from '#/features/spec/run/specRunOps';
import { specRevisionSha256 } from '#/features/spec/specRevision';
import { specKey } from '#/features/spec/specOps';
import {
  IAgentSpecService,
  SPEC_ALL_FILES,
  SPEC_DIR_NAME,
  SPEC_REQUIRED_FILES,
} from '#/features/spec/spec';
import { AgentSpecService } from '#/features/spec/specService';
import { EnterSpecModeTool } from '#/features/spec/tools/enter-spec-mode/enterSpecModeTool';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { ToolAccesses, type ToolResult } from '#/tool/toolContract';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { type ToolCall } from '#human/llm/message';

import { stubPermissionModeService } from '../../agent/permissionMode/stubs';
import {
  stubToolExecutorEvents,
  type ToolExecutorEventStubs,
} from '../../agent/toolExecutor/stubs';
import { recordingTelemetry } from '../../app/telemetry/stubs';
import { type TelemetryRecord } from '../../app/telemetry/stubs';
import { IProjectContext } from '../../session/workspaceContext/stub-workspace-context';
import { createFakeHostFs } from '../../tools/fixtures/fake-exec';
import { registerTestAgentWireServices } from '../../wire/stubs';
import { createReminderStub } from '../reminder/stubs';

const signal = new AbortController().signal;
const WORK_DIR = '/ws';
const SPEC_ID = 'spec-1';
const SPEC_DIR = `${WORK_DIR}/${SPEC_DIR_NAME}/${SPEC_ID}`;
const VALID_TASKS = `# tasks

### T1.1 Work

- Covers: R1
- Acceptance:
  - Verify: \`bun test\`
  - Pass: exit code 0
  - Evidence: test output
  - Report: T1.1
`;

type AskResult = Extract<PermissionPolicyResult, { kind: 'ask' }>;

interface ApprovalRequestRecord {
  readonly ask: AskResult;
  readonly origin: string;
}

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return {
    type: 'function',
    id: `call_${name.toLowerCase()}`,
    name,
    arguments: JSON.stringify(args),
  };
}

function hookContext(
  toolName: string,
  input: {
    readonly args?: Record<string, unknown>;
    readonly accesses?: ToolAccesses;
  } = {},
): ResolvedToolExecutionHookContext {
  const args = input.args ?? {};
  const call = toolCall(toolName, args);
  return {
    turnId: 0,
    signal,
    toolCall: call,
    toolCalls: [call],
    args,
    execution: {
      accesses: input.accesses,
      approvalRule: toolName,
      execute: async () => ({ output: '' }),
    },
  };
}

function mapResolution(
  resolution: PermissionPolicyResolution | undefined,
): BeforeExecuteDecision | undefined {
  if (resolution === undefined) return undefined;
  if (resolution.kind !== 'result') {
    throw new Error('the review stub only resolves synthetic results');
  }
  return { veto: resolution.result };
}

function makeEnterSpecModeTool(ix: TestInstantiationService): EnterSpecModeTool {
  const mutex: IAgentModeMutexService = {
    _serviceBrand: undefined,
    activeMode: () => null,
    activeModes: () => [],
    switchTo: async (target) => {
      if (target === 'spec') await ix.get(IAgentSpecService).enter(SPEC_ID);
    },
    leave: () => Promise.resolve(),
  };
  return new EnterSpecModeTool(ix.get(IAgentSpecService), mutex, ix.get(ITelemetryService));
}

async function runEnterSpecMode(tool: EnterSpecModeTool): Promise<ToolResult> {
  const execution = await tool.resolveExecution({});
  if (execution.isError === true) throw new Error('expected a runnable execution');
  return execution.execute({
    turnId: 0,
    toolCallId: 'call_enter_spec_mode',
    signal,
  });
}

function outputText(result: ToolResult): string {
  return typeof result.output === 'string' ? result.output : '';
}

describe('AgentSpecService write guard', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let executorEvents: ToolExecutorEventStubs;
  let records: TelemetryRecord[];
  let requests: ApprovalRequestRecord[];
  let approvalResponse: ApprovalResponse;
  let formatDenyMessage: Mock<(message: string) => string>;
  let mode: PermissionMode;
  let files: Map<string, string>;
  let existing: Set<string>;
  let resolveLinks: Map<string, string | null>;
  let readText: Mock<(path: string) => Promise<string>>;
  let removed: string[];
  let mkdir: Mock<(path: string, options?: { recursive?: boolean }) => Promise<void>>;
  let setContext: Mock<(patch: { mode?: string }) => void>;

  beforeEach(() => {
    disposables = new DisposableStore();
    records = [];
    requests = [];
    approvalResponse = { decision: 'approved' };
    formatDenyMessage = mock((message: string) => message);
    mode = 'manual';
    files = new Map();
    existing = new Set([WORK_DIR, `${WORK_DIR}/${SPEC_DIR_NAME}`]);
    resolveLinks = new Map();
    readText = mock(async (path: string) => files.get(path) ?? '');
    removed = [];
    mkdir = mock().mockResolvedValue(undefined);
    setContext = mock();
    executorEvents = stubToolExecutorEvents();

    const toolApproval: IAgentToolApprovalService = {
      _serviceBrand: undefined,
      resolvePermissionResolution: async () => {
        throw new Error('resolvePermissionResolution is not used by the spec guard');
      },
      requestToolApproval: async (_context, ask, origin) => {
        requests.push({ ask, origin });
        return mapResolution(ask.resolveApproval?.(approvalResponse));
      },
      formatDenyMessage: (message: string) => formatDenyMessage(message),
      formatApprovalRejectionMessage: (toolName, result) =>
        `Tool "${toolName}" was not run (${result.decision}).`,
    };

    ix = createServices(disposables, {
      additionalServices: (reg) => {
        registerTestAgentWireServices(reg);
        reg.defineInstance(
          IAgentScopeContext,
          makeAgentScopeContext({ agentId: 'main', agentScope: 'spec-test' }),
        );
        reg.defineInstance(
          IHostFileSystem,
          createFakeHostFs({
            mkdir,
            readText,
            remove: mock(async (path: string) => {
              removed.push(path);
              files.delete(path);
              existing.delete(path);
            }),
            writeText: mock(async (path: string, content: string) => {
              files.set(path, content);
            }),
            realpath: mock(async (path: string) => {
              const target = resolveLinks.get(path);
              if (target !== undefined) {
                if (target === null) throw new Error(`ENOENT: ${path}`);
                return target;
              }
              if (!existing.has(path)) throw new Error(`ENOENT: ${path}`);
              return path;
            }),
          }),
        );
        reg.defineInstance(ISessionWorkspaceContext, IProjectContext(WORK_DIR));
        reg.defineInstance(IBlobStore, new BlobStoreService(new InMemoryStorageService()));
        reg.definePartialInstance(IAgentContextMemoryService, {});
        reg.defineInstance(IAgentReminderService, createReminderStub());
        reg.defineInstance(IAgentToolExecutorService, executorEvents.executor);
        reg.defineInstance(IAgentToolApprovalService, toolApproval);
        reg.defineInstance(
          IAgentPermissionModeService,
          stubPermissionModeService(() => mode),
        );
        reg.defineInstance(ITelemetryService, { ...recordingTelemetry(records), setContext });
        reg.defineInstance(IAgentStateService, new AgentStateService());
        reg.defineInstance(IConfigService, { get: () => undefined } as unknown as IConfigService);
        reg.define(IAgentSpecService, AgentSpecService);
      },
    });
  });

  afterEach(() => disposables.dispose());

  function spec(): IAgentSpecService {
    return ix.get(IAgentSpecService);
  }

  async function enterSpec(): Promise<IAgentSpecService> {
    const svc = spec();
    await svc.enter(SPEC_ID);
    existing.add(SPEC_DIR);
    return svc;
  }

  async function run(
    ctx: ResolvedToolExecutionHookContext,
  ): Promise<BeforeExecuteDecision | undefined> {
    return executorEvents.fireBeforeExecute(ctx);
  }

  it('prepares and starts a run after preflight passes', async () => {
    const svc = await enterSpec();
    const requirements = '# Requirements\n\n### R1 — Work\n';
    const design = '# Design\n';
    files.set(`${SPEC_DIR}/requirements.md`, requirements);
    files.set(`${SPEC_DIR}/design.md`, design);
    files.set(`${SPEC_DIR}/tasks.md`, VALID_TASKS);
    const draftSha256 = specRevisionSha256({
      'requirements.md': requirements,
      'design.md': design,
      'tasks.md': VALID_TASKS,
    });
    const dispatcher = ix.get(IEventDispatcher);
    const state = ix.get(IAgentStateService);
    await dispatcher.dispatch(
      new SpecPreflightReviewed({
        agentId: 'main',
        id: SPEC_ID,
        draftSha256,
        ok: true,
        at: 1,
      }),
    );

    const preparation = await svc.prepareApproval();
    expect(preparation.revisionSha256).toBe(draftSha256);
    svc.approve();
    await dispatcher.flush();

    expect(state.get(specRunKey).phase).toBe('implementing');
    expect(state.get(specKey).active).toBe(true);
  });

  it('allows a write inside the spec directory', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${SPEC_DIR}/design.md`) }),
    );
    expect(decision).toBeUndefined();
  });

  it('allows a write to progress.md, which the enter guidance documents', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${SPEC_DIR}/progress.md`) }),
    );
    expect(decision).toBeUndefined();
  });

  it('matches the write contract the EnterSpecMode guidance states', async () => {
    const result = await runEnterSpecMode(makeEnterSpecModeTool(ix));
    existing.add(SPEC_DIR);

    const output = outputText(result);
    expect(result.isError).toBeFalsy();
    for (const name of SPEC_ALL_FILES) {
      expect(output).toContain(name);
      const decision = await run(
        hookContext('Write', { accesses: ToolAccesses.writeFile(`${SPEC_DIR}/${name}`) }),
      );
      expect(decision).toBeUndefined();
    }

    const outside = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${WORK_DIR}/src/x.ts`) }),
    );
    expect(outside?.veto?.isError).toBe(true);
  });

  it('rejects a write outside the spec directory', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${WORK_DIR}/src/x.ts`) }),
    );
    expect(decision?.veto?.isError).toBe(true);
    expect(decision?.veto?.output).toContain('spec directory');
    expect(decision?.veto?.output).toContain('ExitSpecMode');
  });

  it('rejects a path that escapes the spec directory', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Write', {
        accesses: ToolAccesses.writeFile(`${SPEC_DIR}/../src/x.ts`),
      }),
    );
    expect(decision?.veto?.isError).toBe(true);
  });

  it('rejects a write when one of several accesses lands outside', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Edit', {
        accesses: [
          ...ToolAccesses.writeFile(`${SPEC_DIR}/design.md`),
          ...ToolAccesses.writeFile(`${WORK_DIR}/src/x.ts`),
        ],
      }),
    );
    expect(decision?.veto?.isError).toBe(true);
  });

  it('leaves read-only tools untouched', async () => {
    await enterSpec();
    const decision = await run(hookContext('Read', { accesses: ToolAccesses.readFile('/etc/x') }));
    expect(decision).toBeUndefined();
  });

  it('allows writing a document that does not exist yet', async () => {
    await enterSpec();
    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${SPEC_DIR}/tasks.md`) }),
    );
    expect(decision).toBeUndefined();
  });

  it('rejects a write through a symlink pointing outside the spec directory', async () => {
    await enterSpec();
    const link = `${SPEC_DIR}/notes.md`;
    resolveLinks.set(link, `${WORK_DIR}/src/notes.md`);
    existing.add(`${WORK_DIR}/src/notes.md`);

    const decision = await run(hookContext('Write', { accesses: ToolAccesses.writeFile(link) }));
    expect(decision?.veto?.isError).toBe(true);
    expect(decision?.veto?.output).toContain('spec directory');
  });

  it('allows a write through a symlink that stays inside the spec directory', async () => {
    await enterSpec();
    const link = `${SPEC_DIR}/alias.md`;
    resolveLinks.set(link, `${SPEC_DIR}/tasks.md`);

    const decision = await run(hookContext('Write', { accesses: ToolAccesses.writeFile(link) }));
    expect(decision).toBeUndefined();
  });

  it('rejects a write when the spec directory itself cannot be resolved', async () => {
    await enterSpec();
    resolveLinks.set(SPEC_DIR, null);

    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${SPEC_DIR}/tasks.md`) }),
    );
    expect(decision?.veto?.isError).toBe(true);
  });

  it('rejects an access kind the guard cannot inspect', async () => {
    await enterSpec();
    const decision = await run(hookContext('AgentSwarm', { accesses: ToolAccesses.all() }));
    expect(decision?.veto?.isError).toBe(true);
    expect(decision?.veto?.output).toContain('spec directory');
  });

  it('rejects TaskStop while spec mode is active', async () => {
    await enterSpec();
    const decision = await run(hookContext('TaskStop'));
    expect(decision?.veto?.isError).toBe(true);
  });

  it('allows writes again once spec mode has exited', async () => {
    const svc = await enterSpec();
    svc.exit();
    const decision = await run(
      hookContext('Write', { accesses: ToolAccesses.writeFile(`${WORK_DIR}/src/x.ts`) }),
    );
    expect(decision).toBeUndefined();
  });

  it('refuses to enter twice', async () => {
    const svc = await enterSpec();
    await expect(svc.enter('spec-2')).rejects.toThrow(/already in spec mode/i);
  });

  it('leaves no spec state behind when the directory cannot be created', async () => {
    mkdir.mockRejectedValueOnce(new Error('EACCES: permission denied'));

    await expect(spec().enter(SPEC_ID)).rejects.toThrow(/permission denied/);

    expect(await spec().status()).toBeNull();
  });

  it('rolls back the entered state when telemetry context cannot be set', async () => {
    setContext.mockImplementation(() => {
      throw new Error('telemetry unavailable');
    });

    await expect(spec().enter(SPEC_ID)).rejects.toThrow(/telemetry unavailable/);

    expect(await spec().status()).toBeNull();
  });

  it('sets the spec telemetry context on a successful enter', async () => {
    await enterSpec();

    expect(setContext).toHaveBeenCalledWith({ mode: 'spec' });
    expect(await spec().status()).not.toBeNull();
  });

  it('reports the missing documents while the spec is incomplete', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');

    const status = await spec().status();
    expect(status?.complete).toBe(false);
    expect(status?.missing).toContain('design.md');
    expect(status?.missing).toContain('tasks.md');
    expect(status?.missing).not.toContain('requirements.md');
  });

  it('treats a whitespace-only document as missing', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '   \n  ');

    const status = await spec().status();
    expect(status?.missing).toContain('requirements.md');
  });

  it('clears the documents when clear() is called', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');
    files.set(`${SPEC_DIR}/design.md`, '# Design');
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');
    removed = [];

    await spec().clear();

    for (const name of SPEC_REQUIRED_FILES) {
      files.delete(`${SPEC_DIR}/${name}`);
    }

    const status = await spec().status();
    expect(status?.complete).toBe(false);
    expect(status?.missing).toEqual([...SPEC_REQUIRED_FILES]);
    expect(removed).toContain(`${SPEC_DIR}/requirements.md`);
  });

  it('removes the progress file too, and tolerates one that was never written', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');
    removed = [];

    await spec().clear();

    expect(removed).toContain(`${SPEC_DIR}/progress.md`);
    expect(removed).toContain(`${SPEC_DIR}/tasks.md`);
  });

  it('leaves the spec directory itself in place after clear()', async () => {
    await enterSpec();
    removed = [];

    await spec().clear();

    expect(removed).not.toContain(SPEC_DIR);
    expect(await spec().status()).not.toBeNull();
  });

  it('does not touch the filesystem when no spec is active', async () => {
    removed = [];

    await spec().clear();

    expect(removed).toEqual([]);
  });

  it('reports the spec complete once all three documents have content', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');
    files.set(`${SPEC_DIR}/design.md`, '# Design');
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');

    const status = await spec().status();
    expect(status?.complete).toBe(true);
    expect(status?.missing).toEqual([]);
  });

  it('reads each required document exactly once per status call', async () => {
    await enterSpec();
    readText.mockClear();

    await spec().status();

    const specReads = readText.mock.calls.filter(([path]: [string]) =>
      SPEC_REQUIRED_FILES.some((name) => path.endsWith(`/${name}`)),
    );
    expect(specReads).toHaveLength(SPEC_REQUIRED_FILES.length);
  });

  it('reads each required document once when recording a revision from status', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');
    files.set(`${SPEC_DIR}/design.md`, '# Design');
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');
    readText.mockClear();

    const data = await spec().status();
    if (data === null) throw new Error('expected an active spec');
    await spec().recordRevision(data);

    const specReads = readText.mock.calls.filter(([path]: [string]) =>
      SPEC_REQUIRED_FILES.some((name) => path.endsWith(`/${name}`)),
    );
    expect(specReads).toHaveLength(SPEC_REQUIRED_FILES.length);
  });

  it('reads the progress file as part of the same status call', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/progress.md`, '# Progress\n\n- did a thing');
    readText.mockClear();

    const status = await spec().status();

    expect(status?.progress).toContain('did a thing');
    expect(readText).toHaveBeenCalledTimes(SPEC_REQUIRED_FILES.length + 1);
  });

  it('reports an empty progress file without treating it as missing', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');
    files.set(`${SPEC_DIR}/design.md`, '# Design');
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');
    files.set(`${SPEC_DIR}/progress.md`, '   \n  ');

    const status = await spec().status();

    expect(status?.progress.trim()).toBe('');
    expect(status?.complete).toBe(true);
    expect(status?.missing).toEqual([]);
  });

  it('stays complete when the progress file was never written', async () => {
    await enterSpec();
    files.set(`${SPEC_DIR}/requirements.md`, '# Requirements');
    files.set(`${SPEC_DIR}/design.md`, '# Design');
    files.set(`${SPEC_DIR}/tasks.md`, '# Tasks');

    const status = await spec().status();

    expect(status?.progress).toBe('');
    expect(status?.complete).toBe(true);
  });
});
