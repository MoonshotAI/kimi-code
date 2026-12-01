import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { toDisposable } from '#/_base/di/lifecycle';
import {
  AgentCheckpointService,
  CHECKPOINT_MAX_TURNS,
  IAgentCheckpointService,
  type CheckpointRestoredPayload,
} from '#/agent/checkpoint/checkpointService';
import type { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { IAgentProfileService } from '#/agent/profile/profile';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ToolDidExecuteContext, WillExecuteToolEvent } from '#/agent/toolExecutor/toolHooks';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { OPERATION_LOG_FLAG_ID } from '#/features/operationLog/flag';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import type { ExecutableTool } from '#/tool/toolContract';
import { ToolAccesses } from '#/tool/toolContract';

import { stubFlag } from '../../app/flag/stubs';
import { appService, execEnvServices, permissionModeServices, testAgent } from '../../harness';

let workDir: string;

const writeTool: ExecutableTool<{ path: string; content: string }> = {
  name: 'FileWrite',
  description: 'Write content to a file.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  resolveExecution: (input) => ({
    approvalRule: 'FileWrite',
    accesses: ToolAccesses.writeFile(join(workDir, input.path)),
    execute: async () => {
      await writeFile(join(workDir, input.path), input.content, 'utf8');
      return { output: 'written' };
    },
  }),
};

function writeCall(path: string, content: string) {
  return {
    type: 'function' as const,
    id: 'call_write_1',
    name: 'FileWrite',
    arguments: JSON.stringify({ path, content }),
  };
}

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'kimi-checkpoint-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe('file checkpoints', () => {
  it('does not register legacy capture or restore while Operation Log is enabled', async () => {
    const ctx = testAgent(
      appService(IFlagService, stubFlag((id) => id === OPERATION_LOG_FLAG_ID)),
      permissionModeServices('yolo'),
    );
    ctx.get(IAgentCheckpointService);

    expect(
      ctx
        .get(IAgentConversationUndoParticipantRegistry)
        .list()
        .some((participant) => participant.id === 'checkpoint'),
    ).toBe(false);
    await ctx.dispose();
  });

  it('captures preimages and restores them on undo', async () => {
    await writeFile(join(workDir, 'a.txt'), 'original', 'utf8');
    const ctx = testAgent(permissionModeServices('yolo'));
    ctx.get(IAgentToolRegistryService).register(writeTool);
    ctx.get(IAgentProfileService).update({ activeToolNames: ['FileWrite'] });

    ctx.mockNextResponse({ type: 'text', text: 'writing' }, writeCall('a.txt', 'modified'));
    ctx.mockNextResponse({ type: 'text', text: 'done' });
    await ctx.restorePersisted();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'modify a.txt' }] });
    await ctx.untilTurnEnd();
    expect(await readFile(join(workDir, 'a.txt'), 'utf8')).toBe('modified');

    await ctx.rpc.undoHistory({ count: 1 });
    expect(await readFile(join(workDir, 'a.txt'), 'utf8')).toBe('original');
  });

  it('restores deleted files and reports conflicts for manual edits', async () => {
    await writeFile(join(workDir, 'b.txt'), 'original', 'utf8');
    const ctx = testAgent(permissionModeServices('yolo'));
    ctx.get(IAgentToolRegistryService).register(writeTool);
    ctx.get(IAgentProfileService).update({ activeToolNames: ['FileWrite'] });

    ctx.mockNextResponse({ type: 'text', text: 'writing' }, writeCall('b.txt', 'modified'));
    ctx.mockNextResponse({ type: 'text', text: 'done' });
    await ctx.restorePersisted();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'modify b.txt' }] });
    await ctx.untilTurnEnd();

    await writeFile(join(workDir, 'b.txt'), 'manual edit', 'utf8');
    const restored = new Promise<unknown>((resolve) => {
      const bus = ctx.get(IEventBus);
      const d = bus.subscribe('checkpoint.restored', (e) => {
        d.dispose();
        resolve(e);
      });
    });
    await ctx.rpc.undoHistory({ count: 1 });
    const event = (await restored) as { conflicts: Array<{ path: string; reason: string }> };
    expect(await readFile(join(workDir, 'b.txt'), 'utf8')).toBe('manual edit');
    expect(
      event.conflicts.some((c) => c.path.endsWith('b.txt') && c.reason === 'manual_edit'),
    ).toBe(true);
  });

  it('creates files on restore when the preimage did not exist', async () => {
    const ctx = testAgent(permissionModeServices('yolo'));
    ctx.get(IAgentToolRegistryService).register(writeTool);
    ctx.get(IAgentProfileService).update({ activeToolNames: ['FileWrite'] });

    ctx.mockNextResponse({ type: 'text', text: 'writing' }, writeCall('new.txt', 'created'));
    ctx.mockNextResponse({ type: 'text', text: 'done' });
    await ctx.restorePersisted();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'create new.txt' }] });
    await ctx.untilTurnEnd();
    expect(await readFile(join(workDir, 'new.txt'), 'utf8')).toBe('created');

    await ctx.rpc.undoHistory({ count: 1 });
    await expect(readFile(join(workDir, 'new.txt'), 'utf8')).rejects.toThrow();
  });

  it('reports a conflict instead of deleting when the preimage capture failed for a non-ENOENT reason', async () => {
    await writeFile(join(workDir, 'c.txt'), 'user data', 'utf8');
    const target = join(workDir, 'c.txt');
    const real = new HostFileSystem();
    const hostFs = new Proxy(real, {
      get(targetFs, prop, receiver) {
        const value = Reflect.get(targetFs, prop, receiver);
        if (prop === 'stat') {
          return async (path: string) => {
            if (path === target) {
              throw new HostFsError(OsFsErrors.codes.OS_FS_PERMISSION_DENIED, 'denied');
            }
            return real.stat(path);
          };
        }
        return typeof value === 'function' ? value.bind(real) : value;
      },
    }) as IHostFileSystem;
    const ctx = testAgent(permissionModeServices('yolo'), execEnvServices({ hostFs }));
    ctx.get(IAgentToolRegistryService).register(writeTool);
    ctx.get(IAgentProfileService).update({ activeToolNames: ['FileWrite'] });

    const restored = new Promise<unknown>((resolve) => {
      const bus = ctx.get(IEventBus);
      const d = bus.subscribe('checkpoint.restored', (e) => {
        d.dispose();
        resolve(e);
      });
    });
    ctx.mockNextResponse({ type: 'text', text: 'writing' }, writeCall('c.txt', 'modified'));
    ctx.mockNextResponse({ type: 'text', text: 'done' });
    await ctx.restorePersisted();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'modify c.txt' }] });
    await ctx.untilTurnEnd();

    await ctx.rpc.undoHistory({ count: 1 });
    const event = (await restored) as { conflicts: Array<{ path: string; reason: string }> };
    expect(await readFile(join(workDir, 'c.txt'), 'utf8')).toBe('modified');
    expect(
      event.conflicts.some((c) => c.path.endsWith('c.txt') && c.reason === 'unknown_preimage'),
    ).toBe(true);
  });
});

interface CheckpointHarness {
  readonly service: AgentCheckpointService;
  readonly storage: InMemoryStorageService;
  readonly scope: string;
  readonly published: CheckpointRestoredPayload[];
  readonly history: unknown[];
  write(turnId: number, path: string, content: string): Promise<void>;
  undo(): Promise<void>;
}

function createCheckpointHarness(): CheckpointHarness {
  const storage = new InMemoryStorageService();
  const published: CheckpointRestoredPayload[] = [];
  const history: unknown[] = [];
  let willExecute: ((event: WillExecuteToolEvent) => void) | undefined;
  let didExecute:
    | ((
        ctx: ToolDidExecuteContext,
        next: (ctx?: ToolDidExecuteContext) => Promise<void>,
      ) => unknown)
    | undefined;
  let participant: { reconcileAfterUndo(): Promise<void> } | undefined;

  const toolExecutor = {
    onWillExecuteTool: (listener: (event: WillExecuteToolEvent) => void) => {
      willExecute = listener;
      return toDisposable(() => {});
    },
    hooks: {
      onDidExecuteTool: {
        register: (
          _id: string,
          handler: (
            ctx: ToolDidExecuteContext,
            next: (ctx?: ToolDidExecuteContext) => Promise<void>,
          ) => unknown,
        ) => {
          didExecute = handler;
          return toDisposable(() => {});
        },
      },
    },
  } as unknown as IAgentToolExecutorService;

  const context = { get: () => history } as unknown as IAgentContextMemoryService;
  const undoRegistry = {
    register: (registered: { reconcileAfterUndo(): Promise<void> }) => {
      participant = registered;
      return toDisposable(() => {});
    },
  } as unknown as IAgentConversationUndoParticipantRegistry;
  const agent = {
    scope: (subKey?: string) => (subKey === undefined ? 'agent' : `agent/${subKey}`),
  } as unknown as IAgentScopeContext;
  const eventBus = {
    publish: (event: unknown) => {
      published.push(event as CheckpointRestoredPayload);
    },
  } as unknown as IEventBus;
  const flags = { enabled: () => false } as unknown as IFlagService;

  const service = new AgentCheckpointService(
    toolExecutor,
    context,
    undoRegistry,
    agent,
    storage,
    new HostFileSystem(),
    eventBus,
    flags,
  );

  return {
    service,
    storage,
    scope: 'agent/checkpoints',
    published,
    history,
    write: async (turnId, path, content) => {
      if (willExecute === undefined || didExecute === undefined) {
        throw new Error('checkpoint hooks were not registered');
      }
      const waits: Promise<unknown>[] = [];
      willExecute({
        turnId,
        execution: { accesses: [{ kind: 'file', operation: 'write', path }] },
        waitUntil: (thenable: Promise<unknown>) => {
          waits.push(thenable);
        },
      } as unknown as WillExecuteToolEvent);
      await Promise.all(waits);
      await writeFile(path, content, 'utf8');
      await didExecute(
        {
          turnId,
          outcome: 'executed',
          accesses: [{ kind: 'file', operation: 'write', path }],
        } as unknown as ToolDidExecuteContext,
        async () => {},
      );
    },
    undo: async () => {
      if (participant === undefined) throw new Error('checkpoint undo participant was not registered');
      await participant.reconcileAfterUndo();
    },
  };
}

describe('file checkpoint restore order and blob lifecycle', () => {
  it('restores the newest group first so a multi-turn undo lands on the oldest preimage', async () => {
    const target = join(workDir, 'multi.txt');
    await writeFile(target, 'P0', 'utf8');
    const harness = createCheckpointHarness();

    harness.history.length = 10;
    await harness.write(5, target, 'P1');
    harness.history.length = 12;
    await harness.write(6, target, 'P2');

    harness.history.length = 4;
    await harness.undo();

    expect(await readFile(target, 'utf8')).toBe('P0');
    expect(harness.published).toHaveLength(1);
    expect(harness.published.at(0)?.conflicts).toEqual([]);
    expect(harness.published.at(0)?.restored).toEqual([target]);
  });

  it('keeps a manual edit made after the newest write and reports it once', async () => {
    const target = join(workDir, 'guard.txt');
    await writeFile(target, 'P0', 'utf8');
    const harness = createCheckpointHarness();

    harness.history.length = 10;
    await harness.write(5, target, 'P1');
    harness.history.length = 12;
    await harness.write(6, target, 'P2');
    await writeFile(target, 'manual edit', 'utf8');

    harness.history.length = 4;
    await harness.undo();

    expect(await readFile(target, 'utf8')).toBe('manual edit');
    expect(harness.published.at(0)?.conflicts).toEqual([{ path: target, reason: 'manual_edit' }]);
  });

  it('deletes the preimage blobs of undone turns', async () => {
    const target = join(workDir, 'gc.txt');
    await writeFile(target, 'before', 'utf8');
    const harness = createCheckpointHarness();

    harness.history.length = 10;
    await harness.write(5, target, 'after');
    expect(await harness.storage.list(harness.scope)).toHaveLength(1);

    harness.history.length = 4;
    await harness.undo();

    expect(await harness.storage.list(harness.scope)).toEqual([]);
  });

  it('deletes the preimage blobs of evicted turns', async () => {
    const harness = createCheckpointHarness();
    for (let turnId = 1; turnId <= CHECKPOINT_MAX_TURNS + 1; turnId += 1) {
      const target = join(workDir, `evict-${turnId}.txt`);
      await writeFile(target, `before-${turnId}`, 'utf8');
      harness.history.length = turnId * 2;
      await harness.write(turnId, target, `after-${turnId}`);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(await harness.storage.list(harness.scope)).toHaveLength(CHECKPOINT_MAX_TURNS);
  });

  it('clears the checkpoint scope on dispose', async () => {
    const target = join(workDir, 'dispose.txt');
    await writeFile(target, 'before', 'utf8');
    const harness = createCheckpointHarness();

    harness.history.length = 10;
    await harness.write(5, target, 'after');
    expect(await harness.storage.list(harness.scope)).toHaveLength(1);

    await harness.service.dispose();

    expect(await harness.storage.list(harness.scope)).toEqual([]);
  });
});
