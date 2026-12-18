import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, posix } from 'node:path';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { edit, read, say, write } from '@moonshot-ai/testkit/model';
import { Immer } from 'immer';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { popConstructionFrame, pushConstructionFrame } from '#/_base/di/fiber';
import { DisposableStore } from '#/_base/di/lifecycle';
import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus, type ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { IAgentFileHistoryService, type FileBackupEntry, type FileHistoryState } from '#/features/fileHistory/fileHistory';
import { AgentFileHistoryService, countLineDiff } from '#/features/fileHistory/fileHistoryService';
import {
  dropFileHistorySession,
  FILE_HISTORY_SESSION_WINDOW,
  touchFileHistorySession,
} from '#/features/fileHistory/fileHistoryRetention';
import {
  displacedCheckpoints,
  fileHistoryKey,
  FileHistoryCheckpointed,
  FileHistoryTracked,
} from '#/features/fileHistory/fileHistoryOps';
import type { FoldContext } from '#/state/state';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError } from '#/os/interface/hostFsErrors';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { resolveWorkspacePath } from '#/session/workspaceContext/workspacePaths';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionWorkdir } from '#/session/workdir/workdir';
import type { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import type { AgentToolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';

import { registerAppendLogStore } from '../../persistence/appendLog';
import { createFakeHostFs } from '../../tools/fixtures/fake-exec';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { registerTestAgentWire, registerTestEventDispatcher, testWireScope } from '../../wire/stubs';
import {
  createTestAgent,
  homeDirServices,
  hostEnvironmentServices,
  testkitAgentFixtures,
  useTestkitModel,
  type TestkitAgentFixtures,
} from '../../harness';
import { hostPathClass } from '../../mcpCore/stubs';
import { waitForPrompt } from '../../agent/loop/stubs';

const SCOPE = 'wire';
const KEY = 'file-history-test';
const WORK_DIR = '/ws';
const PROJECT_ROOT = '/project';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('AgentFileHistoryService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let executorEvents: ToolExecutorEventStubs;
  let eventBus: IEventBus;
  let blobs: IBlobStore;
  let scopeCtx: IAgentScopeContext;
  let files: Map<string, Uint8Array>;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix);
    ix.set(IEventBus, new SyncDescriptor(EventBusService));
    registerTestAgentWire(ix, testWireScope(SCOPE, KEY), {
      log: ix.get(IAppendLogStore),
      eventBus: ix.get(IEventBus),
    });
    scopeCtx = makeAgentScopeContext({ agentId: 'main', agentScope: testWireScope(SCOPE, KEY) });
    ix.stub(IAgentScopeContext, scopeCtx);
    registerTestEventDispatcher(ix);
    eventBus = ix.get(IEventBus);
    const sessionBus = eventBus as Partial<ISessionEventBus>;
    if (typeof sessionBus.activateAgent === 'function') {
      sessionBus.activateAgent(scopeCtx.agentContext);
    }
    executorEvents = stubToolExecutorEvents();
    blobs = new BlobStoreService(new InMemoryStorageService());
    files = new Map();
  });

  afterEach(() => {
    disposables.dispose();
  });

  function stubEnvironment(remoteShape = false): IAgentEnvironmentService {
    const environment = {
      fs: hostFs(remoteShape),
      path: posix,
      workspace: { mapRoots: (roots: unknown) => roots },
    };
    return {
      inspect: () => environment,
      acquire: () => ({
        environment,
        dispose: () => {},
      }),
    } as unknown as IAgentEnvironmentService;
  }

  function hostFs(remoteShape = false): IHostFileSystem {
    const missing = (path: string): Error =>
      remoteShape
        ? new HostFsError('os.fs.not_found', 'stat failed: path does not exist', {
            details: { path, op: 'stat', domainCode: 'os.fs.not_found' },
          })
        : Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return createFakeHostFs({
      stat: async (path: string) => {
        const content = files.get(path);
        if (content === undefined) throw missing(path);
        return { isFile: true, isDirectory: false, size: content.byteLength };
      },
      readBytes: async (path: string) => {
        const content = files.get(path);
        if (content === undefined) throw missing(path);
        return content;
      },
    });
  }

  function createService(
    agentId = 'main',
    remoteShape = false,
    binding: Pick<ISessionWorkdir, 'environmentId' | 'cwd'> = { environmentId: 'local' },
  ): AgentFileHistoryService {
    const ctx =
      agentId === scopeCtx.agentId
        ? scopeCtx
        : makeAgentScopeContext({ agentId, agentScope: testWireScope(SCOPE, KEY) });
    const workspace = {
      workDir: WORK_DIR,
      additionalDirs: [],
      resolve: (rel: string) => resolveWorkspacePath(posix, WORK_DIR, rel),
    } as unknown as ISessionWorkspaceContext;
    pushConstructionFrame({
      ctor: AgentFileHistoryService,
      config: undefined,
      token: undefined,
      host: undefined as never,
    });
    try {
      return disposables.add(
        new AgentFileHistoryService(
          ctx,
          ix.get(IAgentStateService),
          executorEvents.executor,
          eventBus,
          ix.get(IEventDispatcher),
          stubEnvironment(remoteShape),
          blobs,
          workspace,
          {
            _serviceBrand: undefined,
            sessionId: 'test-session',
            workspaceId: 'wd_test',
            sessionDir: '/history-home/sessions/wd_test/test-session',
            metaScope: 'sessions/wd_test/test-session/session-meta',
            cwd: WORK_DIR,
            scope: (subKey?: string): string =>
              subKey === undefined || subKey === ''
                ? 'sessions/wd_test/test-session'
                : `sessions/wd_test/test-session/${subKey}`,
          } as ISessionContext,
          binding as ISessionWorkdir,
          new JsonAtomicDocumentStore(ix.get(IFileSystemStorageService)),
          {
            readdir: async () => [],
            remove: async () => {},
          } as unknown as IHostFileSystem,
          { handleOf: () => undefined } as unknown as IAgentLifecycleService,
          { primaryByWorkspace: { wd_test: PROJECT_ROOT } } as unknown as ISessionProjectInfo,
        ),
      );
    } finally {
      popConstructionFrame();
    }
  }

  function setFile(path: string, content: string): void {
    files.set(path, encoder.encode(content));
  }

  async function fireEdit(service: AgentFileHistoryService, path: string, turnId: number): Promise<void> {
    const toolCall: ToolCall = { type: 'function', id: `call-${String(turnId)}`, name: 'Edit', arguments: null };
    const execution: AgentToolExecutionMetadata = {
      approvalRule: 'Edit',
      display: { kind: 'file_io', operation: 'edit', path },
    };
    await executorEvents.fireWillExecute(
      { turnId, toolCall, execution, args: {} },
      new AbortController().signal,
    );
    await service.settled();
  }

  function startTurn(turnId: number): void {
    eventBus.publish(
      new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
      }),
      scopeCtx.agentContext,
    );
  }

  function endTurn(turnId: number): void {
    eventBus.publish(
      new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'turn.ended', promptIds: [], turnId, outcome: { type: 'done' } },
      }),
      scopeCtx.agentContext,
    );
  }

  async function blobText(key: string): Promise<string | undefined> {
    const bytes = await blobs.get(scopeCtx.scope(), key);
    return bytes === undefined ? undefined : decoder.decode(bytes);
  }

  it('backs up pre-edit content on first touch and versions changes at the next turn boundary', async () => {
    const service = createService();
    setFile('/ws/a.txt', 'one\ntwo\n');

    startTurn(1);
    await fireEdit(service, '/ws/a.txt', 1);

    let state = service.history();
    expect(state.tracked).toEqual(['a.txt']);
    const v1 = state.checkpoints.find((c) => c.turnId === 1)?.entries['a.txt'];
    expect(v1?.version).toBe(1);
    expect(await blobText(v1!.key!)).toBe('one\ntwo\n');

    setFile('/ws/a.txt', 'one\nTWO\n');
    await fireEdit(service, '/ws/a.txt', 1);
    state = service.history();
    expect(Object.values(state.checkpoints.find((c) => c.turnId === 1)!.entries)).toHaveLength(1);

    endTurn(1);
    startTurn(2);
    await service.settled();
    state = service.history();
    const v2 = state.checkpoints.find(
      (c) => c.turnId === 1 && c.phase === 'end',
    )?.entries['a.txt'];
    expect(v2?.version).toBe(2);
    expect(await blobText(v2!.key!)).toBe('one\nTWO\n');

    expect(await service.changes(1)).toEqual([
      { path: 'a.txt', status: 'modified', additions: 1, deletions: 1 },
    ]);
    expect((await service.contentAt(1, 'a.txt'))?.content).toBe('one\ntwo\n');
    expect((await service.contentAt(1, '/ws/a.txt', 'end'))?.content).toBe('one\nTWO\n');
    expect(await service.contentAt(2, '/ws/a.txt')).toBeUndefined();
  });

  it('merges overlapping edits within one turn into a single true diff', async () => {
    const service = createService();
    setFile('/ws/a.txt', 'alpha\nbeta\n');

    startTurn(1);
    await fireEdit(service, '/ws/a.txt', 1);
    setFile('/ws/a.txt', 'alpha\nbeta\ngamma\n');
    await fireEdit(service, '/ws/a.txt', 1);
    setFile('/ws/a.txt', 'alpha\nGAMMA\n');
    await fireEdit(service, '/ws/a.txt', 1);

    endTurn(1);
    startTurn(2);
    await service.settled();

    expect(await service.changes(1)).toEqual([
      { path: 'a.txt', status: 'modified', additions: 1, deletions: 1 },
    ]);
  });

  it('reuses the previous backup when a tracked file is unchanged at a turn boundary', async () => {
    const service = createService();
    setFile('/ws/b.txt', 'stable\n');

    startTurn(1);
    await fireEdit(service, '/ws/b.txt', 1);
    endTurn(1);
    startTurn(2);
    endTurn(2);
    startTurn(3);
    await service.settled();

    const state = service.history();
    const entryAtTurn2 = state.checkpoints.find((c) => c.turnId === 2)?.entries['b.txt'];
    const entryAtTurn3 = state.checkpoints.find((c) => c.turnId === 3)?.entries['b.txt'];
    expect(entryAtTurn2).toBeUndefined();
    expect(entryAtTurn3).toBeUndefined();
    const keys = await blobs.list(scopeCtx.scope(), 'file-history/');
    expect(keys).toHaveLength(1);
    expect(await service.changes(1)).toEqual([]);
  });

  it('records file creation and deletion across turns', async () => {
    const service = createService();

    startTurn(1);
    await fireEdit(service, '/ws/new.txt', 1);
    let entry = service.history().checkpoints.find((c) => c.turnId === 1)?.entries['new.txt'];
    expect(entry).toEqual({ key: null, version: 1 });

    setFile('/ws/new.txt', 'created\n');
    endTurn(1);
    startTurn(2);
    await service.settled();
    expect(await service.changes(1)).toEqual([
      { path: 'new.txt', status: 'added', additions: 1, deletions: 0 },
    ]);

    await fireEdit(service, '/ws/new.txt', 2);
    files.delete('/ws/new.txt');
    endTurn(2);
    startTurn(3);
    await service.settled();
    entry = service
      .history()
      .checkpoints.find((c) => c.turnId === 2 && c.phase === 'end')?.entries['new.txt'];
    expect(entry?.key).toBeNull();
    expect(await service.changes(2)).toEqual([
      { path: 'new.txt', status: 'deleted', additions: 0, deletions: 1 },
    ]);
  });


  it('records deletion when a remote fs reports fs-domain not_found', async () => {
    const service = createService('main', true);

    startTurn(1);
    await fireEdit(service, '/ws/new.txt', 1);
    setFile('/ws/new.txt', 'created\n');
    endTurn(1);
    startTurn(2);
    await service.settled();
    expect(await service.changes(1)).toEqual([
      { path: 'new.txt', status: 'added', additions: 1, deletions: 0 },
    ]);

    await fireEdit(service, '/ws/new.txt', 2);
    files.delete('/ws/new.txt');
    endTurn(2);
    startTurn(3);
    await service.settled();
    const entry = service
      .history()
      .checkpoints.find((c) => c.turnId === 2 && c.phase === 'end')?.entries['new.txt'];
    expect(entry?.key).toBeNull();
    expect(await service.changes(2)).toEqual([
      { path: 'new.txt', status: 'deleted', additions: 0, deletions: 1 },
    ]);
  });

  it('excludes user edits between turns via the end-of-turn checkpoint', async () => {
    const service = createService();
    setFile('/ws/a.txt', 'alpha\n');

    startTurn(1);
    await fireEdit(service, '/ws/a.txt', 1);
    setFile('/ws/a.txt', 'alpha\nagent\n');
    endTurn(1);
    await service.settled();

    setFile('/ws/a.txt', 'alpha\nagent\nuser\n');
    startTurn(2);
    endTurn(2);
    await service.settled();

    expect(await service.changes(1)).toEqual([
      { path: 'a.txt', status: 'modified', additions: 1, deletions: 0 },
    ]);
    expect(await service.changes(2)).toEqual([]);
    expect((await service.contentAt(1, 'a.txt', 'end'))?.content).toBe('alpha\nagent\n');
    expect(await service.contentAt(2, 'a.txt')).toBeUndefined();
  });


  it('reports an over-budget modified file as oversize with no counts', async () => {
    const service = createService();
    const bigA = Array.from({ length: 2500 }, (_, i) => `a-${String(i)}`).join('\n');
    const bigB = Array.from({ length: 2500 }, (_, i) => `b-${String(i)}`).join('\n');
    setFile('/ws/big.txt', bigA);

    startTurn(1);
    await fireEdit(service, '/ws/big.txt', 1);
    setFile('/ws/big.txt', bigB);
    endTurn(1);
    startTurn(2);
    await service.settled();

    expect(await service.changes(1)).toEqual([
      { path: 'big.txt', status: 'modified', additions: 0, deletions: 0, oversize: true },
    ]);
  });

  it('declines to count over-budget file pairs instead of approximating', () => {
    const before = [...Array.from({ length: 3000 }, () => 'dup'), 'end-old'].join('\n');
    const after = ['start-new', ...Array.from({ length: 2100 }, () => 'dup')].join('\n');
    expect(countLineDiff(before, after)).toBeUndefined();

    const body = Array.from({ length: 3000 }, (_, i) => `line-${String(i)}`);
    expect(countLineDiff(['moved', ...body].join('\n'), [...body, 'moved'].join('\n'))).toBeUndefined();
  });

  it('stays inactive on subagents', async () => {
    const service = createService('sub-1');
    setFile('/ws/a.txt', 'content\n');

    startTurn(1);
    await fireEdit(service, '/ws/a.txt', 1);
    await service.settled();

    expect(service.history().checkpoints).toEqual([]);
  });

  it('drops turns outside the retention window and re-baselines returning files', async () => {
    const service = createService();
    setFile('/ws/w.txt', 'v1\n');

    startTurn(1);
    await fireEdit(service, '/ws/w.txt', 1);
    setFile('/ws/w.txt', 'v2\n');
    endTurn(1);
    await service.settled();
    for (let turn = 2; turn <= 6; turn += 1) {
      startTurn(turn);
      await fireEdit(service, `/ws/filler-${String(turn)}.txt`, turn);
      endTurn(turn);
    }
    await service.settled();

    const state = service.history();
    expect(Math.min(...state.checkpoints.map((c) => c.turnId))).toBeGreaterThanOrEqual(2);
    expect(state.tracked).not.toContain('w.txt');
    expect(await blobs.list(scopeCtx.scope(), 'file-history/')).toEqual([]);
    expect(await service.changes(1)).toEqual([]);

    startTurn(7);
    await fireEdit(service, '/ws/w.txt', 7);
    await service.settled();
    const entry = service.history().checkpoints.find((c) => c.turnId === 7)?.entries['w.txt'];
    expect(entry?.version).toBe(1);
    expect(await blobText(entry!.key!)).toBe('v2\n');
  });

  it('keeps window-edge turns resolvable after older checkpoints are pruned', async () => {
    const service = createService();
    setFile('/ws/e.txt', 'one\n');

    startTurn(1);
    await fireEdit(service, '/ws/e.txt', 1);
    setFile('/ws/e.txt', 'two\n');
    endTurn(1);
    startTurn(3);
    await fireEdit(service, '/ws/e.txt', 3);
    setFile('/ws/e.txt', 'three\n');
    endTurn(3);
    for (let turn = 4; turn <= 7; turn += 1) {
      startTurn(turn);
      await fireEdit(service, `/ws/filler-${String(turn)}.txt`, turn);
      endTurn(turn);
    }
    await service.settled();

    expect(service.history().checkpoints.some((c) => c.turnId < 3)).toBe(false);
    expect(await service.changes(3)).toEqual([
      { path: 'e.txt', status: 'modified', additions: 1, deletions: 1 },
    ]);
    expect((await service.contentAt(3, 'e.txt'))?.content).toBe('two\n');
    expect(await service.turnRecorded(3)).toBe(true);
    expect(await service.turnRecorded(1)).toBe(false);
    expect(await service.turnRecorded(2)).toBe(false);

    const keyed = Object.values(
      service.history().checkpoints.find((c) => c.turnId === 3 && c.phase === 'end')!.entries,
    ).find((entry) => entry.key !== null);
    await blobs.delete(scopeCtx.scope(), keyed!.key!);
    expect(await service.turnRecorded(3)).toBe(false);
  });

  it('reports a deletion turn unrecorded once its baseline blob is gone', async () => {
    const service = createService();
    setFile('/ws/d.txt', 'gone\n');

    startTurn(1);
    await fireEdit(service, '/ws/d.txt', 1);
    files.delete('/ws/d.txt');
    endTurn(1);
    await service.settled();

    expect(await service.changes(1)).toEqual([
      { path: 'd.txt', status: 'deleted', additions: 0, deletions: 1 },
    ]);
    expect(await service.turnRecorded(1)).toBe(true);

    const keyed = Object.values(
      service.history().checkpoints.find((c) => c.turnId === 1 && c.phase !== 'end')!.entries,
    ).find((entry) => entry.key !== null);
    await blobs.delete(scopeCtx.scope(), keyed!.key!);
    expect(await service.turnRecorded(1)).toBe(false);
  });

  it('keeps a shared baseline blob alive until its last window reference leaves', async () => {
    const service = createService();
    setFile('/ws/s.txt', 'base\n');

    startTurn(1);
    await fireEdit(service, '/ws/s.txt', 1);
    setFile('/ws/s.txt', 'edited\n');
    endTurn(1);
    startTurn(3);
    await fireEdit(service, '/ws/s.txt', 3);
    endTurn(3);
    await service.settled();

    const start3 = service.history().checkpoints.find(
      (c) => c.turnId === 3 && c.phase === 'start',
    )?.entries['s.txt'];
    const end1 = service.history().checkpoints.find(
      (c) => c.turnId === 1 && c.phase === 'end',
    )?.entries['s.txt'];
    expect(start3?.key).toBe(end1?.key);

    for (let turn = 4; turn <= 7; turn += 1) {
      startTurn(turn);
      await fireEdit(service, `/ws/filler-${String(turn)}.txt`, turn);
      endTurn(turn);
    }
    await service.settled();
    expect(service.history().checkpoints.some((c) => c.turnId < 3)).toBe(false);
    expect(await blobText(start3!.key!)).toBe('edited\n');
    expect((await service.contentAt(3, 's.txt'))?.content).toBe('edited\n');

    startTurn(8);
    await fireEdit(service, '/ws/filler-8.txt', 8);
    endTurn(8);
    await service.settled();
    expect(await blobs.list(scopeCtx.scope(), 'file-history/')).toEqual([]);
  });

  it.each([
    ['follows the project', { environmentId: 'local' }, true],
    ['runs in a directory of its own', { environmentId: 'local', cwd: WORK_DIR }, false],
    ['is pinned to the primary directory', { environmentId: 'local', cwd: PROJECT_ROOT }, true],
    ['runs on another environment', { environmentId: 'box', cwd: '/srv/app' }, true],
  ])('counts a session in the project list unless it runs locally in a directory of its own (%s)', async (_label, binding, inProjectList) => {
    const service = createService('main', false, binding);
    setFile('/ws/a.txt', 'one\n');

    startTurn(1);
    await fireEdit(service, '/ws/a.txt', 1);
    endTurn(1);
    await service.settled();

    const docs = new JsonAtomicDocumentStore(ix.get(IFileSystemStorageService));
    await vi.waitFor(async () => expect(await docs.list('file-history')).toHaveLength(1));
    expect((await docs.list('file-history')).includes('wd_test')).toBe(inProjectList);
  });

  it('keeps files outside the workspace keyed by absolute path', async () => {
    const service = createService();
    setFile('/elsewhere/notes.md', 'note\n');

    startTurn(1);
    await fireEdit(service, '/elsewhere/notes.md', 1);

    expect(service.history().tracked).toEqual(['/elsewhere/notes.md']);
  });
});

describe('file history session lists', () => {
  const ownListOf = (docs: JsonAtomicDocumentStore, dir: string) =>
    docs.get<{ sessions: { id: string }[] }>('file-history', `wd_app.${encodeWorkDirKey(dir)}`);

  function retention() {
    const docs = new JsonAtomicDocumentStore(new InMemoryStorageService());
    const evicted: string[] = [];
    const hostFs = {
      readdir: async () => [{ name: 'main', isDirectory: true }],
      remove: async (path: string) => {
        evicted.push(path.split('/').at(-4)!);
      },
    } as unknown as IHostFileSystem;
    const session = (sessionId: string, ownDir?: string, environmentId?: string) => ({
      docs,
      hostFs,
      workspaceId: 'wd_app',
      projectRoot: '/app',
      placement: environmentId === undefined ? { environmentCwd: ownDir } : { environmentId, environmentCwd: ownDir },
      sessionDir: `/home/sessions/wd_app/${sessionId}`,
      sessionId,
    });
    return {
      docs,
      evicted,
      touch: (sessionId: string, ownDir?: string) => touchFileHistorySession(session(sessionId, ownDir)),
      drop: (sessionId: string, ownDir?: string) => dropFileHistorySession(session(sessionId, ownDir)),
      fill: async (prefix: string, ownDir?: string, environmentId?: string) => {
        for (let index = 0; index < FILE_HISTORY_SESSION_WINDOW; index += 1) {
          await touchFileHistorySession(session(`${prefix}-${String(index)}`, ownDir, environmentId));
        }
      },
    };
  }

  it('keeps the newest sessions of every working directory of a project', async () => {
    const { evicted, fill, touch } = retention();
    await fill('main');
    await fill('fix', '/app-fix');
    expect(evicted).toEqual([]);

    await touch('main-new');
    expect(evicted).toEqual(['main-0']);

    await touch('fix-new', '/app-fix');
    expect(evicted).toEqual(['main-0', 'fix-0']);
  });

  it('counts a session pinned to the primary directory in the list of the project', async () => {
    const { evicted, fill, touch } = retention();
    await fill('main');

    await touch('pinned', '/app');

    expect(evicted).toEqual(['main-0']);
  });

  it('frees the place of a deleted session pinned to the primary directory in the list of the project', async () => {
    const { docs, drop, evicted, touch } = retention();
    const pinned = Array.from({ length: FILE_HISTORY_SESSION_WINDOW }, (_, index) => ({ id: `pinned-${String(index)}`, touchedAt: index }));
    await docs.set('file-history', 'wd_app', { sessions: pinned });
    await drop('pinned-3', '/app');

    await touch('main-new');

    expect(evicted).toEqual([]);
  });

  it('counts remote sessions in the list of their project, where earlier versions counted them', async () => {
    const { evicted, fill, touch } = retention();
    await fill('box-a', '/srv/a', 'box');
    expect(evicted).toEqual([]);

    await touch('main-new');
    expect(evicted).toEqual(['box-a-0']);
  });

  it('keeps counting the sessions of the primary directory in the list earlier versions wrote', async () => {
    const { docs, evicted, touch } = retention();
    const earlier = Array.from({ length: FILE_HISTORY_SESSION_WINDOW }, (_, index) => ({ id: `earlier-${String(index)}`, touchedAt: index }));
    await docs.set('file-history', 'wd_app', { sessions: earlier });

    await touch('main-new');

    expect(evicted).toEqual(['earlier-0']);
  });

  it('never evicts a session with a directory of its own through the list earlier versions counted it in', async () => {
    const { docs, evicted, fill, touch } = retention();
    await docs.set('file-history', 'wd_app', { sessions: [{ id: 'fix', touchedAt: 0 }] });

    await touch('fix', '/app-fix');
    await fill('main');

    expect(evicted).toEqual([]);
  });

  it('keeps a session out of its own list until it has left the list earlier versions counted it in', async () => {
    const { docs, touch } = retention();
    await docs.set('file-history', 'wd_app', { sessions: [{ id: 'fix', touchedAt: 0 }] });
    const set = docs.set.bind(docs);
    let failEarlierList = true;
    docs.set = (async (scope: string, key: string, value: unknown) => {
      if (key === 'wd_app' && failEarlierList) {
        failEarlierList = false;
        throw new Error('disk full');
      }
      return set(scope, key, value);
    }) as typeof docs.set;

    await touch('fix', '/app-fix');
    expect((await docs.get<{ sessions: { id: string }[] }>('file-history', 'wd_app'))?.sessions.map((entry) => entry.id)).toEqual(['fix']);
    expect(await ownListOf(docs, '/app-fix')).toBeUndefined();

    await touch('fix', '/app-fix');
    expect((await docs.get<{ sessions: { id: string }[] }>('file-history', 'wd_app'))?.sessions).toEqual([]);
    expect((await ownListOf(docs, '/app-fix'))?.sessions.map((entry) => entry.id)).toEqual(['fix']);
  });

  it('frees the place of a deleted session in the list of its working directory', async () => {
    const { evicted, drop, fill, touch } = retention();
    await fill('fix', '/app-fix');
    await drop('fix-3', '/app-fix');

    await touch('fix-new', '/app-fix');

    expect(evicted).toEqual([]);
  });
});

describe('file history through real scripted turns', () => {
  const model = useTestkitModel();

  it('checkpoints edits across turns and serves exact per-turn changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'file-history-e2e-'));
    const home = await mkdtemp(join(tmpdir(), 'file-history-home-'));
    const file = join(dir, 'notes.txt');
    await writeFile(file, 'alpha\nbeta\n');
    const ctx = createTestAgent(homeDirServices(home), hostEnvironmentServices(home, hostPathClass), { model: model() });
    try {
      await ctx.rpc.setPermission({ mode: 'yolo' });

      model().script(
        read(file, { id: 'call_r1', text: 'Reading.' }),
        edit({ path: file, old_string: 'beta', new_string: 'gamma' }, { id: 'call_e1', text: 'First edit.' }),
        edit({ path: file, old_string: 'gamma', new_string: 'delta' }, { id: 'call_e2', text: 'Second edit.' }),
        say('Done.'),
      );
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Edit the file twice' }] });
      await ctx.untilTurnEnd();

      model().script(say('Nothing else.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Thanks' }] });
      await ctx.untilTurnEnd();

      const service = ctx.get(IAgentFileHistoryService);
      await service.settled();
      expect(await readFile(file, 'utf8')).toBe('alpha\ndelta\n');

      const state = service.history();
      expect(state.tracked).toEqual([slashPathOf(file)]);
      const startOfTurn0 = state.checkpoints.find((c) => c.turnId === 0);
      const endOfTurn0 = state.checkpoints.find((c) => c.turnId === 0 && c.phase === 'end');
      const startOfTurn1 = state.checkpoints.find((c) => c.turnId === 1);
      expect(startOfTurn0?.entries[slashPathOf(file)]?.version).toBe(1);
      expect(endOfTurn0?.entries[slashPathOf(file)]?.version).toBe(2);
      expect(startOfTurn1?.entries[slashPathOf(file)]).toBeUndefined();

      expect((await service.contentAt(0, slashPathOf(file)))?.content).toBe('alpha\nbeta\n');
      expect((await service.contentAt(0, slashPathOf(file), 'end'))?.content).toBe('alpha\ndelta\n');
      expect(await service.contentAt(1, slashPathOf(file))).toBeUndefined();

      expect(await service.changes(0)).toEqual([
        { path: slashPathOf(file), status: 'modified', additions: 1, deletions: 1 },
      ]);
      expect(await service.changes(1)).toEqual([]);

      expect(await service.turnRecorded(0)).toBe(true);
      expect(await service.turnRecorded(1)).toBe(false);
      expect(await service.turnRecorded(99)).toBe(false);
    } finally {
      await ctx.dispose();
      await rm(dir, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  });

  it('records a Write-created file as added with its real content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'file-history-e2e-'));
    const file = join(dir, 'fresh.txt');
    const ctx = createTestAgent(hostEnvironmentServices(homedir(), hostPathClass), { model: model() });
    try {
      await ctx.rpc.setPermission({ mode: 'yolo' });

      model().script(write({ path: file, content: 'one\ntwo\nthree\n' }, { id: 'call_w1', text: 'Writing.' }), say('Done.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Create the file' }] });
      await ctx.untilTurnEnd();

      model().script(say('Idle.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Thanks' }] });
      await ctx.untilTurnEnd();

      const service = ctx.get(IAgentFileHistoryService);
      await service.settled();

      const state = service.history();
      expect(state.checkpoints.find((c) => c.turnId === 0)?.entries[slashPathOf(file)]).toEqual({
        key: null,
        version: 1,
      });
      expect(await service.changes(0)).toEqual([
        { path: slashPathOf(file), status: 'added', additions: 3, deletions: 0 },
      ]);
    } finally {
      await ctx.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

const fileHistoryEngineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(hostEnvironmentServices(homedir(), hostPathClass)));

describe('AgentFileHistoryService turn lifecycle (testkit engine)', () => {
  fileHistoryEngineTest(
    'attributes checkpoints to the active core turn across steps and skips gate-blocked turns',
    async ({ agent, model }) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'file-history-testkit-')));
      try {
        const notes = join(dir, 'notes.txt');
        const created = join(dir, 'created.txt');
        await writeFile(notes, 'alpha\nbeta\n');
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: 'yolo' });
        const service = agent.get(IAgentFileHistoryService);
        const loop = agent.get(IAgentLoopService);

        model.script(
          read(notes),
          edit({ path: notes, old_string: 'beta', new_string: 'gamma' }),
          say('Edited notes.'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Read then edit notes' }] });
        await agent.untilTurnEnd();
        await service.settled();

        expect(service.history().checkpoints.map((c) => ({ turnId: c.turnId, phase: c.phase }))).toEqual([
          { turnId: 0, phase: 'start' },
          { turnId: 0, phase: 'end' },
        ]);
        expect(await service.changes(0)).toEqual([
          { path: slashPathOf(notes), status: 'modified', additions: 1, deletions: 1 },
        ]);

        const gate = loop.addLoopHook({
          id: 'test-block-file-history',
          point: 'turn.starting',
          hook: () => ({ type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } }),
        });
        try {
          loop.submit({ role: 'user', content: [{ type: 'text', text: 'blocked' }], attributes: { promptId: 'blocked-fh', origin: { kind: 'user' } } });
          await expect(waitForPrompt(loop, 'blocked-fh', 'settled')).resolves.toMatchObject({ state: 'blocked' });
        } finally {
          gate.dispose();
        }
        await agent.untilTurnEnd();
        await service.settled();
        expect(service.history().checkpoints.some((c) => c.turnId === 1)).toBe(false);

        model.script(
          write({ path: created, content: 'fresh\n' }),
          say('Created file.'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Create a file' }] });
        await agent.untilTurnEnd();
        await service.settled();

        expect(
          service.history().checkpoints.some(
            (c) => c.turnId === 2 && c.phase === 'start' && c.entries[slashPathOf(created)] !== undefined,
          ),
        ).toBe(true);
        expect(service.history().checkpoints.some((c) => c.turnId === 2 && c.phase === 'end')).toBe(true);
        expect(await service.changes(2)).toEqual([
          { path: slashPathOf(created), status: 'added', additions: 1, deletions: 0 },
        ]);
        expect((await service.contentAt(0, slashPathOf(notes)))?.content).toBe('alpha\nbeta\n');
        expect((await service.contentAt(0, slashPathOf(notes), 'end'))?.content).toBe('alpha\ngamma\n');
        expect(await service.turnRecorded(0)).toBe(true);
        expect(await service.turnRecorded(1)).toBe(false);
        expect(await service.turnRecorded(2)).toBe(true);

        await agent.expectResumeMatches();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  fileHistoryEngineTest(
    'serves the same per-turn changes after a resume when one turn edits several files',
    async ({ agent, model }) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'file-history-testkit-')));
      try {
        const readme = join(dir, 'README.md');
        const notes = join(dir, 'notes.txt');
        await writeFile(readme, '# Demo\n\nOld intro line.\nKeep me.\n');
        await writeFile(notes, 'alpha\nbeta\n');
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: 'yolo' });

        model.script(
          edit({ path: notes, old_string: 'beta', new_string: 'gamma' }),
          edit({ path: readme, old_string: 'Old intro line.', new_string: 'New intro line.\nSecond intro line.' }),
          say('Edited both.'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Edit both files' }] });
        await agent.untilTurnEnd();
        await agent.get(IAgentFileHistoryService).settled();

        const expected = [
          { path: slashPathOf(readme), status: 'modified', additions: 2, deletions: 1 },
          { path: slashPathOf(notes), status: 'modified', additions: 1, deletions: 1 },
        ];
        expect(await agent.get(IAgentFileHistoryService).changes(0)).toEqual(expected);

        const resumed = await agent.resumeFromWire();
        expect(await resumed.get(IAgentFileHistoryService).changes(0)).toEqual(expected);
        expect(resumed.get(IAgentFileHistoryService).history()).toEqual(agent.get(IAgentFileHistoryService).history());
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('displacedCheckpoints', () => {  function record(turnId: number, phase: 'start' | 'end') {
    return { turnId, phase, entries: {} };
  }

  it('returns nothing until more than five completed turns exist', () => {
    const checkpoints = [1, 2, 3, 4, 5].flatMap((turn) => [record(turn, 'start'), record(turn, 'end')]);
    expect(displacedCheckpoints(checkpoints)).toEqual([]);
    expect(displacedCheckpoints(checkpoints, 6)).toHaveLength(2);
  });

  it('counts completed turns, not turn ids, so ordinal gaps keep the window full', () => {
    const checkpoints = [1, 4, 9, 12, 20, 31].flatMap((turn) => [record(turn, 'start'), record(turn, 'end')]);
    const displaced = displacedCheckpoints(checkpoints);
    expect(displaced.map((c) => c.turnId)).toEqual([1, 1]);
  });

  it('drops stale start-only turns while sparing anything newer than the latest completed turn', () => {
    const checkpoints = [
      record(1, 'start'),
      ...[2, 3, 4, 5, 6, 7].flatMap((turn) => [record(turn, 'start'), record(turn, 'end')]),
      record(8, 'start'),
    ];
    const displaced = displacedCheckpoints(checkpoints);
    expect(displaced.map((c) => c.turnId)).toEqual([1, 2, 2]);
  });
});

describe('countLineDiff', () => {
  it('counts additions and deletions across a small edit', () => {
    expect(countLineDiff('a\nb\nc\n', 'a\nx\nc\n')).toEqual({ additions: 1, deletions: 1 });
  });

  it('counts a trailing-newline-only change as one changed line', () => {
    expect(countLineDiff('a\n', 'a')).toEqual({ additions: 1, deletions: 1 });
    expect(countLineDiff('a', 'a')).toEqual({ additions: 0, deletions: 0 });
  });

  it('short-circuits identical content without touching the budget', () => {
    const budget = { remaining: 0 };
    expect(countLineDiff('same\n', 'same\n', budget)).toEqual({ additions: 0, deletions: 0 });
  });

  it('returns undefined instead of approximating when the cell budget is exhausted', () => {
    const before = Array.from({ length: 200 }, (_, i) => `left-${String(i)}`).join('\n');
    const after = Array.from({ length: 200 }, (_, i) => `right-${String(i)}`).join('\n');
    const budget = { remaining: 10 };
    expect(countLineDiff(before, after, budget)).toBeUndefined();
    expect(budget.remaining).toBe(10);
  });
});

describe('fileHistoryKey folds at scale', () => {
  interface ReferenceCheckpoint {
    turnId: number;
    phase?: 'start' | 'end';
    entries: Record<string, FileBackupEntry>;
  }

  interface ReferenceState {
    checkpoints: ReferenceCheckpoint[];
    tracked: string[];
  }

  type FoldEvent = FileHistoryTracked | FileHistoryCheckpointed;

  function referenceFold(state: ReferenceState, event: FoldEvent): void {
    if (event instanceof FileHistoryCheckpointed) {
      const phase = event.phase ?? 'start';
      const existing = state.checkpoints.find(
        (c) => c.turnId === event.turnId && (c.phase ?? 'start') === phase,
      );
      if (existing !== undefined) {
        existing.entries = { ...event.entries };
        return;
      }
      state.checkpoints.push({ turnId: event.turnId, phase, entries: { ...event.entries } });
      const displaced = new Set(displacedCheckpoints(state.checkpoints));
      if (displaced.size > 0) {
        state.checkpoints = state.checkpoints.filter((c) => !displaced.has(c));
        const kept = new Set<string>();
        for (const checkpoint of state.checkpoints) {
          for (const path of Object.keys(checkpoint.entries)) kept.add(path);
        }
        state.tracked = state.tracked.filter((path) => kept.has(path));
      }
      return;
    }
    if (!state.tracked.includes(event.path)) state.tracked.push(event.path);
    let checkpoint = state.checkpoints.find(
      (c) => c.turnId === event.turnId && (c.phase ?? 'start') === 'start',
    );
    if (checkpoint === undefined) {
      state.checkpoints.push({ turnId: event.turnId, phase: 'start', entries: {} });
      checkpoint = state.checkpoints.at(-1);
    }
    if (checkpoint !== undefined && !Object.hasOwn(checkpoint.entries, event.path)) {
      checkpoint.entries[event.path] = { ...event.entry };
    }
  }

  function scriptedEvents(): FoldEvent[] {
    const events: FoldEvent[] = [];
    const agentId = 'main';
    let pathCounter = 0;
    for (let turn = 1; turn <= 40; turn += 1) {
      const touched: string[] = [];
      for (let edit = 0; edit < 8; edit += 1) {
        if (turn <= 15 && edit < 3) pathCounter += 1;
        const path =
          turn <= 15 && edit < 3
            ? `src/module-${String(pathCounter)}.ts`
            : `src/module-${String(1 + ((turn * 7 + edit * 13) % pathCounter))}.ts`;
        touched.push(path);
        events.push(
          new FileHistoryTracked({
            agentId,
            turnId: turn,
            path,
            entry: { key: `blob-${path}-${String(turn)}`, version: turn },
          }),
        );
      }
      if (turn === 10 || turn === 25) {
        events.push(
          new FileHistoryCheckpointed({
            agentId,
            turnId: turn,
            phase: 'end',
            entries: { 'replaced.txt': { key: 'replaced-key', version: 99 } },
          }),
        );
      }
      if (turn === 12) {
        events.push(
          new FileHistoryCheckpointed({
            agentId,
            turnId: 12,
            entries: { 'start-replaced.txt': { key: null, version: 7 } },
          }),
        );
      }
      events.push(
        new FileHistoryCheckpointed({
          agentId,
          turnId: turn,
          phase: 'end',
          entries: Object.fromEntries(
            touched.map((path) => [path, { key: `end-${path}`, version: turn }]),
          ),
        }),
      );
      if (turn === 30) {
        events.push(
          new FileHistoryTracked({
            agentId,
            turnId: 5,
            path: 'src/module-1.ts',
            entry: { key: 'late-touch', version: 30 },
          }),
        );
      }
    }
    return events;
  }

  const replayImmer = new Immer({ autoFreeze: false });

  const foldCtx: FoldContext = {
    silent: true,
    checkpoint: () => {},
    clearCheckpoints: () => {},
    undoToCheckpoint: () => {},
    emit: () => {},
  };

  function foldEvents(
    events: readonly FoldEvent[],
    initial: FileHistoryState,
    reference: ReferenceState,
  ): FileHistoryState {
    let state = initial;
    for (const event of events) {
      const fold = fileHistoryKey.replayable.folds.get(
        event instanceof FileHistoryCheckpointed ? FileHistoryCheckpointed : FileHistoryTracked,
      )!;
      state = replayImmer.produce(state, (draft) => {
        fold(draft, event, foldCtx);
      });
      referenceFold(reference, event);
      expect(state.tracked).toEqual(reference.tracked);
      expect(state.checkpoints).toEqual(reference.checkpoints);
    }
    return state;
  }

  function freshState(): FileHistoryState {
    return fileHistoryKey.initial() as FileHistoryState;
  }

  it('folds many tracked paths and checkpoints to the same state as the linear reference', () => {
    const events = scriptedEvents();
    const first = foldEvents(events, freshState(), { checkpoints: [], tracked: [] });

    expect(first.checkpoints).toHaveLength(10);
    expect(Math.min(...first.checkpoints.map((c) => c.turnId))).toBe(36);
    expect(first.checkpoints.some((c) => c.turnId === 10)).toBe(false);
    const endOf40 = first.checkpoints.find((c) => c.turnId === 40 && c.phase === 'end');
    expect(endOf40?.entries['src/module-5.ts']).toEqual({
      key: 'end-src/module-5.ts',
      version: 40,
    });
    const keptPaths = new Set(first.checkpoints.flatMap((c) => Object.keys(c.entries)));
    expect(first.tracked).toHaveLength(keptPaths.size);
    expect(first.tracked).toContain('src/module-5.ts');

    const second = foldEvents(events, freshState(), { checkpoints: [], tracked: [] });
    expect(second).toEqual(first);
  });

  it('folds the whole sequence into one draft, as a resume replays it, to the same state as the linear reference', () => {
    const events = scriptedEvents();
    const reference: ReferenceState = { checkpoints: [], tracked: [] };
    const draft = replayImmer.createDraft(freshState());
    for (const event of events) {
      const fold = fileHistoryKey.replayable.folds.get(
        event instanceof FileHistoryCheckpointed ? FileHistoryCheckpointed : FileHistoryTracked,
      )!;
      fold(draft, event, foldCtx);
      referenceFold(reference, event);
    }
    const state = replayImmer.finishDraft(draft) as FileHistoryState;
    expect(state.tracked).toEqual(reference.tracked);
    expect(state.checkpoints).toEqual(reference.checkpoints);
    expect(state).toEqual(foldEvents(events, freshState(), { checkpoints: [], tracked: [] }));
  });

  it('resumes folding from a mid-sequence state snapshot identically', () => {
    const events = scriptedEvents();
    const split = 200;
    const reference: ReferenceState = { checkpoints: [], tracked: [] };
    const snapshot = foldEvents(events.slice(0, split), freshState(), reference);
    const continued = foldEvents(events.slice(split), snapshot, structuredClone(reference));
    const fresh = foldEvents(events, freshState(), { checkpoints: [], tracked: [] });
    expect(continued).toEqual(fresh);
  });
});
