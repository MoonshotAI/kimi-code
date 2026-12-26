import {
  listSessionThreadsResponseSchema,
  projectDetailSchema,
  projectUsageSchema,
} from '@moonshot-ai/kap-server/protocol/rest-project';
import {
  listProjectScriptsResponseSchema,
  projectWorktreesResponseSchema,
} from '@moonshot-ai/kap-server/protocol/rest-project-worktree';
import { describe, expect, it } from 'vitest';
import type { AppEvent } from '../../../src/renderer/core/api';
import { snakeKeys } from '../../../src/renderer/core/lib';
import {
  atlasProjectFixture,
  createFakeKimiWebApi,
  createFakeProjects,
  PROJECT_FIXTURE_ID,
  PROJECT_FIXTURE_SESSION_ID,
  projectFixtures,
} from '../../../src/renderer/client/testing';

describe('project fixtures', () => {
  it('describe the mockup project: 128 threads in every status, 42 files, 4 roles', () => {
    const { detail, threads, worktrees, usage } = atlasProjectFixture();
    expect(threads).toHaveLength(128);
    expect(new Set(threads.map((thread) => thread.id)).size).toBe(128);
    expect(new Set(threads.map((thread) => thread.status))).toEqual(
      new Set(['working', 'waiting_on_you', 'idle', 'done', 'failed', 'stopped', 'interrupted', 'queued']),
    );
    expect(threads.every((thread) => Number.isFinite(Date.parse(thread.updatedAt)))).toBe(true);
    expect(detail.files.length + detail.outcome!.length + detail.outputs.length).toBe(42);
    expect(detail.files.filter((file) => file.missing).map((file) => file.name)).toEqual(['old-exports']);
    expect(detail.roles).toHaveLength(4);
    expect(worktrees.items).toHaveLength(33);
    expect(worktrees.items.every((item) => Boolean(item.threadTitle ?? item.lastThreadTitle))).toBe(true);
    expect(threads.find((thread) => thread.id === 'd1')?.workspace).toMatchObject({
      kind: 'worktree',
      link: 'released',
    });
    expect(usage.threads).toHaveLength(128);
    expect(usage.threadsDone).toBe(86);
    expect(detail.threadCounts).toEqual({ waitingOnYou: 3, working: 10, queued: 4, idle: 20, done: 86, failed: 1, stopped: 1, interrupted: 3 });
  });
});

describe('every project fixture', () => {
  it.each(projectFixtures().map((fixture) => [fixture.detail.name, fixture] as const))(
    '%s is something the server could answer',
    (_name, { detail, sessionId, threads, pendingMessages, mainFolderUsers, usage, worktrees, scripts }) => {
      const wire = (value: object): unknown => JSON.parse(JSON.stringify(snakeKeys(value)));
      for (const [schema, value] of [
        [projectDetailSchema, detail],
        [listSessionThreadsResponseSchema, { sessionId, threads, pendingMessages, mainFolderUsers }],
        [projectUsageSchema, usage],
        [projectWorktreesResponseSchema, worktrees],
        [listProjectScriptsResponseSchema, { scripts }],
      ] as const) {
        expect(schema.parse(wire(value))).toEqual(wire(value));
      }
    },
  );
});

describe('fake projects API', () => {
  it('answers from memory, applies changes and announces them', async () => {
    const backend = createFakeProjects();
    const api = createFakeKimiWebApi({}, { projects: backend });
    const events: AppEvent[] = [];
    api.connectEvents({
      onEvent: (event) => events.push(event),
      onError: () => {},
      onConnectionChange: () => {},
    });

    expect((await api.listProjects()).map((project) => project.name)).toEqual([
      'Atlas Reader',
      'Website refresh',
      'Billing API v2',
    ]);
    const entries = await api.listProjectFileEntries(PROJECT_FIXTURE_ID, 'f1', 'survey');
    expect(entries.map((entry) => entry.path)).toEqual([
      'survey/phones',
      'survey/answers.csv',
      'survey/questions.md',
    ]);
    const hits = await api.searchProjectFiles(PROJECT_FIXTURE_ID, 'small-1');
    expect(hits).toMatchObject([{ fileId: 'f1', path: 'survey/phones/screenshots/small-1.png' }]);

    const continued = await api.continueSessionThreads(PROJECT_FIXTURE_SESSION_ID);
    expect(continued.map((thread) => thread.status)).toEqual(['working', 'working', 'working']);
    const stopped = await api.updateSessionThread(PROJECT_FIXTURE_SESSION_ID, 'tests', { action: 'stop' });
    expect(stopped.lastTurn).toMatchObject({ by: 'user', stepIndex: 3, stepCount: 5 });
    expect(events).toContainEqual({ type: 'sessionThreadsUpdated', sessionId: PROJECT_FIXTURE_SESSION_ID });

    const merged = await api.mergeProjectThreads(PROJECT_FIXTURE_ID, ['d1', 'd2']);
    expect(merged.map((result) => result.status)).toEqual(['merged', 'conflict']);
    expect((await api.getProjectWorktrees(PROJECT_FIXTURE_ID)).readyToMerge).toBe(3);

    const [setup] = await api.getProjectScripts(PROJECT_FIXTURE_ID);
    await expect(api.approveProjectScript(PROJECT_FIXTURE_ID, 'setup', 'stale')).rejects.toMatchObject({
      code: 40949,
    });
    const approved = await api.approveProjectScript(PROJECT_FIXTURE_ID, 'setup', setup?.sha256 ?? '');
    expect(approved.status).toBe('approved');

    expect(
      await api.updateProjectFile(PROJECT_FIXTURE_ID, 'f3', { path: '/home/user/new' }),
    ).not.toHaveProperty('missing');
    await expect(api.getProject('gone')).rejects.toMatchObject({ code: 40424 });
  });

  it('stays empty unless projects are asked for', async () => {
    expect(await createFakeKimiWebApi().listProjects()).toEqual([]);
  });
});
