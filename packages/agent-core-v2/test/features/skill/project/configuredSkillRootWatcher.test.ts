import { describe, expect, it, mock } from 'bun:test';

import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { WatchChange, WatchHandle } from '#human/utils/watch';

interface FakeWatch {
  readonly handle: WatchHandle;
  fire(): void;
  settleReady(): void;
}

const fakes: FakeWatch[] = [];

function makeFake(): FakeWatch {
  let listener: ((change: WatchChange) => void) | undefined;
  let settle!: () => void;
  const ready = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    handle: {
      ready,
      onDidChange: (next) => {
        listener = next;
        return {
          dispose: () => {
            listener = undefined;
          },
        };
      },
      dispose: () => {
        throw new Error('dispose failed');
      },
    },
    fire: () => {
      listener?.({ path: '/root/skills/SKILL.md', action: 'modified', kind: 'file' });
    },
    settleReady: () => {
      settle();
    },
  };
}

function registerFake(): WatchHandle {
  const fake = makeFake();
  fakes.push(fake);
  return fake.handle;
}

void mock.module('#human/utils/watch', () => ({
  isWatchEnabled: () => true,
  watch: () => registerFake(),
  watchCandidates: () => registerFake(),
}));

const { ConfiguredSkillRootWatcher } = await import(
  '#/features/skill/project/configuredSkillRootWatcher'
);

function makeHostFs(state: { fails: boolean }): IHostFileSystem {
  return {
    realpath: (path: string) =>
      state.fails ? Promise.reject(new Error('resolve failed')) : Promise.resolve(path),
  } as unknown as IHostFileSystem;
}

function makeWatcher(fs: IHostFileSystem): {
  readonly update: (candidates: readonly string[]) => Promise<void>;
} {
  const watcher = new ConfiguredSkillRootWatcher(
    { dirs: [], workDirs: [], osHomeDir: '/home', source: 'explicit', fs },
    () => undefined,
  );
  return {
    update: (
      watcher as unknown as { updateWatches(candidates: readonly string[]): Promise<void> }
    ).updateWatches.bind(watcher),
  };
}

describe('ConfiguredSkillRootWatcher', () => {
  it('reports a failing refresh triggered by a watch change', async () => {
    fakes.length = 0;
    const state = { fails: false };
    const { update } = makeWatcher(makeHostFs(state));
    await update(['/root/skills']);
    const entryWatch = fakes[1];
    expect(entryWatch).toBeDefined();

    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      state.fails = true;
      entryWatch?.fire();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('dispose failed');
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('reports a failing refresh triggered by a watch becoming ready', async () => {
    fakes.length = 0;
    const state = { fails: false };
    const { update } = makeWatcher(makeHostFs(state));
    await update(['/root/skills']);
    const entryWatch = fakes[1];
    expect(entryWatch).toBeDefined();

    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      state.fails = true;
      entryWatch?.settleReady();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('dispose failed');
    } finally {
      resetUnexpectedErrorHandler();
    }
  });
});
