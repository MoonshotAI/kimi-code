import { posix } from 'node:path';

import { Immer } from 'immer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ToolCall } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { popConstructionFrame, pushConstructionFrame } from '#/_base/di/fiber';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type {
  AgentToolAfterContext,
  AgentToolResultSettleHook,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import type { Environment } from '#/environment/environment';
import { IAgentFileHistoryService, type FileBackupEntry, type FileHistoryState } from '#/features/fileHistory/fileHistory';
import { AgentFileHistoryService, countLineDiff } from '#/features/fileHistory/fileHistoryService';
import {
  dropFileHistorySession,
  FILE_HISTORY_SESSION_WINDOW,
  relocateFileHistorySession,
  touchFileHistorySession,
} from '#/features/fileHistory/fileHistoryRetention';
import {
  displacedCheckpoints,
  fileHistoryKey,
  FileHistoryCheckpointed,
  FileHistoryTracked,
} from '#/features/fileHistory/fileHistoryOps';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import type { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ISessionWorkdir } from '#/session/workdir/workdir';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import type { FoldContext } from '#/state/state';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import { IEventBus, type ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';

import { createFakeHostFs } from '../../tools/fixtures/fake-exec';
import { stubToolExecutorEvents, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { registerTestAgentWire, registerTestEventDispatcher, testWireScope } from '../../wire/stubs';

describe('file history session lists', () => {
  const ownListOf = (docs: JsonAtomicDocumentStore, dir: string) =>
    docs.get<{ sessions: { id: string }[] }>('file-history', `wd_app.${encodeWorkDirKey(dir)}`);

  function retention(failures: Readonly<Record<string, { readonly op: 'readdir' | 'remove'; readonly code: string }>> = {}) {
    const docs = new JsonAtomicDocumentStore(new InMemoryStorageService());
    const evicted: string[] = [];
    const attempt = (op: 'readdir' | 'remove', sessionId: string) => {
      const failure = failures[sessionId];
      if (failure?.op === op) throw Object.assign(new Error(failure.code), { code: failure.code });
    };
    const hostFs = {
      readdir: async (path: string) => {
        attempt('readdir', path.split('/').at(-2)!);
        return [{ name: 'main', isDirectory: true }];
      },
      remove: async (path: string) => {
        const sessionId = path.split('/').at(-4)!;
        attempt('remove', sessionId);
        evicted.push(sessionId);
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
      move: (sessionId: string, fromDir?: string, toDir?: string) => relocateFileHistorySession({
        docs,
        workspaceId: 'wd_app',
        projectRoot: '/app',
        sessionId,
        fromPlacement: { environmentCwd: fromDir },
        toPlacement: { environmentCwd: toDir },
      }),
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

  const aged = (prefix: string, count: number, from: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${String(index)}`, touchedAt: from + index }));

  it('counts a moved session in the list of its new directory by the time it was last used', async () => {
    const { docs, evicted, move, touch } = retention();
    await docs.set('file-history', 'wd_app', { sessions: aged('main', FILE_HISTORY_SESSION_WINDOW, 100) });
    await docs.set('file-history', `wd_app.${encodeWorkDirKey('/app-fix')}`, { sessions: aged('fix', FILE_HISTORY_SESSION_WINDOW - 1, 105) });

    await move('main-7', undefined, '/app-fix');
    await touch('main-new');
    expect(evicted).toEqual([]);
    expect((await ownListOf(docs, '/app-fix'))?.sessions.map((entry) => entry.id).slice(0, 4)).toEqual(['fix-0', 'fix-1', 'fix-2', 'main-7']);

    for (const name of ['a', 'b', 'c', 'd']) await touch(`fix-new-${name}`, '/app-fix');
    expect(evicted).toEqual(['fix-0', 'fix-1', 'fix-2', 'main-7']);
  });

  it.each([
    { left: 'the project list into a new one', id: 'main-0', to: '/app-new', lists: [['main-1'], ['main-0']] },
    { left: 'a list it is not in', id: 'unknown', to: '/app-new', lists: [['main-0', 'main-1'], undefined] },
    { left: 'the project list to the primary directory', id: 'main-0', to: '/app', lists: [['main-0', 'main-1'], undefined] },
  ])('leaves the other sessions alone when a session moves from $left', async ({ id, to, lists }) => {
    const { docs, evicted, move } = retention();
    await docs.set('file-history', 'wd_app', { sessions: aged('main', 2, 0) });

    await move(id, undefined, to);

    const kept = await docs.get<{ sessions: { id: string }[] }>('file-history', 'wd_app');
    expect([kept?.sessions.map((entry) => entry.id), (await ownListOf(docs, to))?.sessions.map((entry) => entry.id)]).toEqual(lists);
    expect(evicted).toEqual([]);
  });

  it('forgets a session whose files are already gone and tries again later when they could not be removed', async () => {
    const failures: Record<string, { op: 'readdir' | 'remove'; code: string }> = {
      'main-0': { op: 'readdir', code: 'ENOENT' },
      'main-1': { op: 'remove', code: 'ENOENT' },
      'main-2': { op: 'readdir', code: 'EACCES' },
      'main-3': { op: 'remove', code: 'EACCES' },
    };
    const { docs, evicted, touch } = retention(failures);
    await docs.set('file-history', 'wd_app', { sessions: aged('main', FILE_HISTORY_SESSION_WINDOW + 4, 0) });
    const oldest = async () => (await docs.get<{ sessions: { id: string }[] }>('file-history', 'wd_app'))!.sessions.slice(0, 3).map((entry) => entry.id);

    await touch('main-new');
    expect(evicted).toEqual(['main-4']);
    expect(await oldest()).toEqual(['main-2', 'main-3', 'main-5']);

    delete failures['main-2'];
    delete failures['main-3'];
    await touch('main-new');
    expect(evicted).toEqual(['main-4', 'main-2', 'main-3']);
    expect(await oldest()).toEqual(['main-5', 'main-6', 'main-7']);
  });

  it('frees the place of a deleted session in the list of its working directory', async () => {
    const { evicted, drop, fill, touch } = retention();
    await fill('fix', '/app-fix');
    await drop('fix-3', '/app-fix');

    await touch('fix-new', '/app-fix');

    expect(evicted).toEqual([]);
  });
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

  it('declines to count over-budget file pairs instead of approximating', () => {
    const before = [...Array.from({ length: 3000 }, () => 'dup'), 'end-old'].join('\n');
    const after = ['start-new', ...Array.from({ length: 2100 }, () => 'dup')].join('\n');
    expect(countLineDiff(before, after)).toBeUndefined();

    const body = Array.from({ length: 3000 }, (_, i) => `line-${String(i)}`);
    expect(countLineDiff(['moved', ...body].join('\n'), [...body, 'moved'].join('\n'))).toBeUndefined();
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

describe('AgentFileHistoryService late captures', () => {
  // A background subagent can outlive the main turn that spawned it; its edits
  // must still land on that ended turn instead of being dropped. The service is
  // instantiated directly over stub collaborators, the tool-executor stub drives
  // the beforeExecute/afterExecute hook points, and CoreLoopEvent publications
  // drive the turn lifecycle.
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let executorEvents: ToolExecutorEventStubs;
  let eventBus: IEventBus;
  let blobs: IBlobStore;
  let scopeCtx: IAgentScopeContext;
  let files: Map<string, Uint8Array>;

  const SCOPE = 'wire';
  const KEY = 'file-history-late';
  const WORK_DIR = '/ws';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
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

  function hostFs(): IHostFileSystem {
    return createFakeHostFs({
      stat: async (path: string) => {
        const content = files.get(path);
        if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return { isFile: true, isDirectory: false, size: content.byteLength };
      },
      readBytes: async (path: string) => {
        const content = files.get(path);
        if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return content;
      },
    });
  }

  function stubEnvironment(): IAgentEnvironmentService {
    const environment = () => ({ fs: hostFs(), path: posix }) as unknown as Environment;
    return {
      _serviceBrand: undefined,
      onDidChange: () => toDisposable(() => {}),
      inspect: () => environment(),
      isAvailable: () => true,
      acquire: () => ({
        environment: environment(),
        track: <T extends { dispose(): void | Promise<void> }>(resource: T): T => resource,
        dispose: () => {},
      }),
      acquireWhenReady: async () => ({
        environment: environment(),
        track: <T extends { dispose(): void | Promise<void> }>(resource: T): T => resource,
        dispose: () => {},
      }),
      workspaceRoots: () => ({}) as unknown as ReturnType<IAgentEnvironmentService['workspaceRoots']>,
    } as unknown as IAgentEnvironmentService;
  }

  function createService(
    agentId = 'main',
    options?: {
      executor?: IAgentToolExecutorService;
      lifecycle?: IAgentLifecycleService;
      state?: IAgentStateService;
    },
  ): AgentFileHistoryService {
    const ctx =
      agentId === scopeCtx.agentId
        ? scopeCtx
        : makeAgentScopeContext({ agentId, agentScope: testWireScope(SCOPE, KEY) });
    const workspace = {
      workDir: WORK_DIR,
      additionalDirs: [],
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
          options?.state ?? ix.get(IAgentStateService),
          options?.executor ?? executorEvents.executor,
          eventBus,
          ix.get(IEventDispatcher),
          stubEnvironment(),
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
          { cwd: WORK_DIR, environmentId: undefined } as unknown as ISessionWorkdir,
          new JsonAtomicDocumentStore(ix.get(IFileSystemStorageService)),
          {
            readdir: async () => [],
            remove: async () => {},
          } as unknown as IHostFileSystem,
          options?.lifecycle ?? ({ handleOf: () => undefined } as unknown as IAgentLifecycleService),
          { primaryByWorkspace: {} } as unknown as ISessionProjectInfo,
        ),
      );
    } finally {
      popConstructionFrame();
    }
  }

  function setFile(path: string, content: string): void {
    files.set(path, encoder.encode(content));
  }

  async function fireMainEdit(path: string, turnId: number): Promise<void> {
    const toolCall: ToolCall = { type: 'function', id: `call-${String(turnId)}`, name: 'Edit', arguments: null };
    const execution = {
      approvalRule: 'Edit',
      display: { kind: 'file_io', operation: 'edit', path } as ToolInputDisplay,
    };
    await executorEvents.fireWillExecute(
      { turnId, toolCall, execution, args: {} },
      new AbortController().signal,
    );
  }

  function startTurn(turnId: number): void {
    emit({ type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` });
  }

  function endTurn(turnId: number): void {
    emit({ type: 'turn.ended', promptIds: [], turnId, outcome: { type: 'done' } });
  }

  function emit(event: LoopEmitted): void {
    eventBus.publish(new CoreLoopEvent({ agentId: 'main', event }), scopeCtx.agentContext);
  }

  async function blobText(key: string): Promise<string | undefined> {
    const bytes = await blobs.get(scopeCtx.scope(), key);
    return bytes === undefined ? undefined : decoder.decode(bytes);
  }

  interface SubagentEvents extends ToolExecutorEventStubs {
    fireAfterExecute(path: string, turnId?: number): Promise<void>;
  }

  function createLinkedSubagent(main: AgentFileHistoryService): SubagentEvents {
    const base = stubToolExecutorEvents();
    let afterExecute: AgentToolResultSettleHook | undefined;
    const executor: IAgentToolExecutorService = {
      ...base.executor,
      registerResultSettler: (hook: AgentToolResultSettleHook) => {
        afterExecute = hook;
        return toDisposable(() => {
          if (afterExecute === hook) afterExecute = undefined;
        });
      },
    };
    const subState = {
      contributeState: () => {},
      get: () => ({ checkpoints: [], tracked: [] }),
      has: () => false,
      replayableKeys: () => [],
      onDidContributeReplayable: () => ({ dispose() {} }),
      onDidWithdrawReplayable: () => ({ dispose() {} }),
    } as unknown as IAgentStateService;
    createService('agent-1', {
      executor,
      state: subState,
      lifecycle: {
        handleOf: (id: string) =>
          id === 'main'
            ? {
                accessor: {
                  get: (token: unknown) =>
                    token === IAgentFileHistoryService ? main : undefined,
                },
              }
            : undefined,
      } as unknown as IAgentLifecycleService,
    });
    return {
      ...base,
      executor,
      fireAfterExecute: async (path: string, turnId = 0) => {
        if (afterExecute === undefined) return;
        const toolCall: ToolCall = {
          type: 'function',
          id: 'call-sub-0',
          name: 'Write',
          arguments: null,
        };
        await afterExecute({
          call: toolCall,
          taskId: 'stub-task',
          args: {},
          context: { origin: 'loop', turnId },
          signal: new AbortController().signal,
          prepared: {
            approvalRule: 'Write',
            display: { kind: 'file_io', operation: 'write', path } as ToolInputDisplay,
          },
          defer: () => {},
          fields: {},
          result: { toolCallId: toolCall.id, content: [], outcome: { type: 'success' } },
          set: () => {},
        } as unknown as AgentToolAfterContext);
      },
    };
  }

  async function fireSubagentWrite(
    events: SubagentEvents,
    path: string,
    afterCapture?: () => void,
  ): Promise<void> {
    const toolCall: ToolCall = {
      type: 'function',
      id: 'call-sub-0',
      name: 'Write',
      arguments: null,
    };
    const execution = {
      approvalRule: 'Write',
      display: { kind: 'file_io', operation: 'write', path } as ToolInputDisplay,
    };
    const signal = new AbortController().signal;
    await events.fireWillExecute({ turnId: 0, toolCall, execution, args: {} }, signal);
    afterCapture?.();
    await events.fireAfterExecute(path);
  }

  it('stays inactive on subagents without a main to forward to', async () => {
    const service = createService('agent-1');
    setFile('/ws/own.txt', 'subagent writes\n');

    startTurn(1);
    await fireMainEdit('/ws/own.txt', 1);
    await service.settled();

    expect(service.history().checkpoints).toEqual([]);
    expect(service.history().tracked).toEqual([]);
  });

  it('keeps a captureForActiveTurn after the main turn has ended', async () => {
    const service = createService();
    setFile('/ws/late.txt', 'from-background-subagent\n');

    startTurn(1);
    endTurn(1);
    await service.settled();
    expect(service.history().checkpoints).toEqual([]);

    await service.captureForActiveTurn('/ws/late.txt');
    await service.settled();

    const start = service
      .history()
      .checkpoints.find((c) => c.turnId === 1 && c.phase === 'start');
    expect(start?.entries['late.txt']?.version).toBe(1);
    expect(await blobText(start!.entries['late.txt']!.key!)).toBe('from-background-subagent\n');
    expect(await service.turnRecorded(1)).toBe(true);
  });

  it('finalizes an ended turn after a late capture so changes() includes the write', async () => {
    const service = createService();

    startTurn(1);
    endTurn(1);
    await service.settled();
    expect(await service.turnRecorded(1)).toBe(false);
    expect(await service.changes(1)).toEqual([]);

    await service.captureForActiveTurn('/ws/late.txt');
    setFile('/ws/late.txt', 'from-background-subagent\n');
    await service.captureForActiveTurn('/ws/late.txt');
    await service.settled();

    expect(await service.turnRecorded(1)).toBe(true);
    expect(await service.changes(1)).toEqual([
      { path: 'late.txt', status: 'added', additions: 1, deletions: 0 },
    ]);
  });

  it('merges a late capture into an ended turn that already has an end checkpoint', async () => {
    const service = createService();
    setFile('/ws/a.txt', 'one\n');

    startTurn(1);
    await fireMainEdit('/ws/a.txt', 1);
    await service.settled();
    setFile('/ws/a.txt', 'two\n');
    endTurn(1);
    await service.settled();
    expect(await service.changes(1)).toEqual([
      { path: 'a.txt', status: 'modified', additions: 1, deletions: 1 },
    ]);

    await service.captureForActiveTurn('/ws/late.txt');
    setFile('/ws/late.txt', 'after-end\n');
    await service.captureForActiveTurn('/ws/late.txt');
    await service.settled();

    expect(await service.changes(1)).toEqual([
      { path: 'a.txt', status: 'modified', additions: 1, deletions: 1 },
      { path: 'late.txt', status: 'added', additions: 1, deletions: 0 },
    ]);
    expect(await service.turnRecorded(1)).toBe(true);
  });

  it('forwards a subagent edit onto the last ended main turn', async () => {
    const main = createService();
    startTurn(3);
    const subEvents = createLinkedSubagent(main);
    endTurn(3);
    await main.settled();

    await fireSubagentWrite(subEvents, '/ws/from-sub.txt', () => {
      setFile('/ws/from-sub.txt', 'written-after-parent-ended\n');
    });
    await main.settled();

    const start = main
      .history()
      .checkpoints.find((c) => c.turnId === 3 && c.phase === 'start');
    expect(start?.entries['from-sub.txt']).toEqual({ key: null, version: 1 });
    expect(await main.turnRecorded(3)).toBe(true);
    expect(await main.changes(3)).toEqual([
      { path: 'from-sub.txt', status: 'added', additions: 1, deletions: 0 },
    ]);
  });

  it('keeps a subagent capture on its parent turn after a later main turn starts', async () => {
    const main = createService();
    startTurn(1);
    const subEvents = createLinkedSubagent(main);
    endTurn(1);
    startTurn(2);
    await main.settled();

    await fireSubagentWrite(subEvents, '/ws/from-turn-1.txt', () => {
      setFile('/ws/from-turn-1.txt', 'still-belongs-to-turn-1\n');
    });
    await main.settled();

    expect(await main.changes(1)).toEqual([
      { path: 'from-turn-1.txt', status: 'added', additions: 1, deletions: 0 },
    ]);
    expect(await main.changes(2)).toEqual([]);
    expect(await main.turnRecorded(1)).toBe(true);
    expect(
      main.history().checkpoints.find((c) => c.turnId === 2)?.entries['from-turn-1.txt'],
    ).toBeUndefined();
  });

  it('pins a captureForActiveTurn to the main turn that is active when it arrives', async () => {
    const service = createService();
    setFile('/ws/spawned.txt', 'during-turn-1\n');
    startTurn(1);
    await service.captureForActiveTurn('/ws/spawned.txt');
    endTurn(1);
    await service.settled();

    startTurn(2);
    setFile('/ws/late.txt', 'during-turn-2\n');
    await service.captureForActiveTurn('/ws/late.txt');
    await service.settled();

    expect(
      service.history().checkpoints.find((c) => c.turnId === 1)?.entries['spawned.txt'],
    ).toBeDefined();
    expect(
      service.history().checkpoints.find((c) => c.turnId === 2)?.entries['late.txt'],
    ).toBeDefined();
    expect(
      service.history().checkpoints.find((c) => c.turnId === 1)?.entries['late.txt'],
    ).toBeUndefined();
  });
});
