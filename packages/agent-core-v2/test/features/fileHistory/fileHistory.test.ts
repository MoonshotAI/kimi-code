import { Immer } from 'immer';
import { describe, expect, it } from 'vitest';

import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import type { FileBackupEntry, FileHistoryState } from '#/features/fileHistory/fileHistory';
import { countLineDiff } from '#/features/fileHistory/fileHistoryService';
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
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import type { FoldContext } from '#/state/state';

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
