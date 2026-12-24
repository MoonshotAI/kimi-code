import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ProjectLimitResumeService } from '#/features/project/projectLimitResume';
import type { IProjectStoreService } from '#/features/project/projectStore';
import type { KimiProjectMeta, ProjectChangedEvent } from '#/features/project/projectTypes';

let projects: Record<string, Partial<KimiProjectMeta> & { resetsAt?: number }>;
let live: Set<string>;
let opened: { readonly id: string; readonly at: number }[];
const changed = new Emitter<ProjectChangedEvent>();
let service: ProjectLimitResumeService;

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  live = new Set();
  opened = [];
  const store = {
    onDidChangeProject: changed.event,
    list: async () => Object.keys(projects).map((id) => ({ id })),
    get: async (id: string) => ({ id, coordinatorSessionId: `chat-${id}`, ...projects[id] }),
    usageLimitResetsAt: async (id: string) => projects[id]?.resetsAt,
  };
  const sessions = {
    get: (id: string) => (live.has(id) ? {} : undefined),
    resume: async (id: string) => {
      opened.push({ id, at: Date.now() });
      live.add(id);
    },
  };
  service = new ProjectLimitResumeService(
    store as unknown as IProjectStoreService,
    sessions as unknown as ISessionManager,
    { warn: () => {} } as unknown as ILogService,
  );
});

afterEach(() => {
  service.dispose();
  vi.useRealTimers();
});

const on = { continueAfterLimitReset: true };

it('opens only chats with a thread that may go on, when it may, one after another', async () => {
  projects = {
    overdue: { ...on, resetsAt: -5 },
    alsoOverdue: { ...on, resetsAt: -5 },
    later: { ...on, resetsAt: 60_000 },
    off: { resetsAt: -5 },
    archived: { ...on, archivedAt: 1, resetsAt: -5 },
    nothingWaits: { ...on },
    alreadyOpen: { ...on, resetsAt: -5 },
  };
  live.add('chat-alreadyOpen');
  await service.start();
  await vi.advanceTimersByTimeAsync(50_000);
  expect(opened).toEqual([{ id: 'chat-overdue', at: 0 }, { id: 'chat-alsoOverdue', at: 1_000 }]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(opened.slice(2)).toEqual([{ id: 'chat-later', at: 60_000 }]);
});

it('follows the setting and a reset that moved', async () => {
  projects = { a: { resetsAt: 10_000 }, b: { ...on, resetsAt: 10_000 } };
  await service.start();
  projects['a'] = { ...on, resetsAt: 20_000 };
  projects['b'] = { resetsAt: 10_000 };
  for (const projectId of ['a', 'b']) changed.fire({ projectId, areas: ['meta'] } as ProjectChangedEvent);
  await vi.advanceTimersByTimeAsync(15_000);
  projects['a'] = { ...on, resetsAt: 30_000 };
  await vi.advanceTimersByTimeAsync(10_000);
  expect(opened).toEqual([]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(opened).toEqual([{ id: 'chat-a', at: 30_000 }]);
});
