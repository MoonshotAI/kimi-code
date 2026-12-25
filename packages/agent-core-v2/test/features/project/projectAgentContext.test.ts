import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { AgentProjectContextInjectionService, KIMI_PROJECT_CONTEXT_REMINDER_VARIANT } from '#/features/project/projectContextInjection';
import type { ISessionProjectService } from '#/features/project/projectSession';
import { SessionProjectService } from '#/features/project/projectSessionService';
import { ProjectStoreService } from '#/features/project/projectStoreService';
import type { ProjectThreadRecord } from '#/features/project/projectTypes';
import type { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import type { ISessionThreadsService } from '#/features/project/sessionThreads';
import { RoleDeleteTool } from '#/features/project/tools/roleDeleteTool';
import { RoleWriteTool } from '#/features/project/tools/roleWriteTool';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';

describe('what agents of a project are told and can do with roles', () => {
  let root: string;
  let store: ProjectStoreService;
  let projectId: string;
  let sessionProject: ISessionProjectService;
  let threads: ProjectThreadRecord[];
  const log = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } as unknown as ILogService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kimi-project-context-'));
    store = new ProjectStoreService({ homeDir: root } as unknown as IBootstrapService, log);
    projectId = (await store.create({ name: 'Context', workspacePath: root })).id;
    sessionProject = {
      ready: Promise.resolve(),
      projectId,
      paths: store.pathsOf(projectId),
      onDidChangeProjectBinding: new Emitter<string | undefined>().event,
    } as unknown as ISessionProjectService;
    threads = [];
  });

  afterEach(async () => {
    store.dispose();
    await rm(root, { recursive: true, force: true });
  });

  function thread(id: string, patch: Partial<ProjectThreadRecord> = {}): ProjectThreadRecord {
    return { id, title: `Title ${id}`, brief: '', status: 'working', createdAt: 1, updatedAt: 1, ...patch };
  }

  const worktree = {
    kind: 'worktree',
    worktreeId: 'w1',
    path: '/trees/one',
    branch: 'kimi/one',
    baseRef: 'main',
    baseCommit: 'abc',
    link: 'attached',
  } as const;

  function reader(
    agentId: string,
    repo = true,
    told: { previous?: { disclosure: unknown } } = {},
  ): () => Promise<string | undefined> {
    let provider: ContextInjectionProvider | undefined;
    const reminder = {
      register: (variant: string, next: ContextInjectionProvider) => {
        if (variant === KIMI_PROJECT_CONTEXT_REMINDER_VARIANT) provider = next;
        return { dispose: () => {} };
      },
    } as unknown as IAgentReminderService;
    const service = new AgentProjectContextInjectionService(
      { agentId } as never,
      reminder,
      sessionProject,
      store,
      { list: async () => threads } as unknown as ISessionThreadsService,
      undefined,
      {
        repoInfo: async () => ({ isRepo: repo, dirtyFiles: 0 }),
        mergePreview: async () => ({
          targetBranch: 'main',
          mainFolderDirtyFiles: [],
          items: [
            { threadId: 't1', title: 'Import', ready: true, finished: true, filesChanged: 1, targetBranch: 'main' },
            { threadId: 't2', title: 'Only commits', ready: true, finished: false, filesChanged: 1, targetBranch: 'main' },
            {
              threadId: 't3', title: 'Search', ready: false, finished: true, filesChanged: 6, targetBranch: 'main', blockedBy: 'pull_request',
              pullRequest: { number: 128, url: 'https://github.com/a/b/pull/128', state: 'open' },
            },
            { threadId: 't4', title: 'Page', ready: false, finished: true, filesChanged: 4, targetBranch: 'main', blockedBy: 'main_dirty', dirtyFiles: ['page.tsx'] },
            { threadId: 't5', title: 'Theme', ready: false, finished: false, finishing: true, filesChanged: 2, targetBranch: 'main', blockedBy: 'conflict' },
          ],
        }),
      } as unknown as IProjectWorktreeService,
    );
    service.dispose();
    let lastDisclosure = told.previous?.disclosure;
    let lastInjectedAt: number | null = told.previous === undefined ? null : 0;
    return async () => {
      const result = (await provider!({
        injectedPositions: [],
        lastInjectedAt,
        lastInjection: undefined,
        lastDisclosure,
        isNewTurn: true,
      })) as { content: string; disclosure: unknown } | undefined;
      if (result === undefined) return undefined;
      lastInjectedAt = 0;
      lastDisclosure = result.disclosure;
      told.previous = result;
      return result.content;
    };
  }

  it('names the model of a thread only when it is not the first of its role, and lists the models of a role', async () => {
    const { projectId } = sessionProject as { projectId: string };
    await store.writeRole(projectId, 'writer', { models: [{ model: 'alpha', from: 'low', to: 'high' }, { model: 'beta' }] });
    const at = 1;
    threads = [
      thread('first', { role: 'writer', model: 'alpha', roleModel: 'alpha' }),
      thread('moved', { role: 'writer', model: 'beta', roleModel: 'beta', modelSwitches: [{ from: 'alpha', to: 'beta', reason: 'quota', at }] }),
      thread('by-hand', { role: 'writer', model: 'gamma', roleModel: null }),
      thread('over', { role: 'writer', model: 'beta', roleModel: 'beta', status: 'done' }),
    ];
    const text = (await reader(MAIN_AGENT_ID)())!;
    const state = text.slice(text.indexOf('<project_state>'));
    expect(state).toContain('than the first of their list:\n- Title moved (moved): beta (alpha is out of quota)\n');
    for (const other of ['Title first', 'Title by-hand', 'Title over']) expect(state).not.toContain(`- ${other} (`);
    expect(text).toContain('[models, in this order: alpha, thinking low to high; beta]');
  });

  it('tells a thread nothing about the other threads', async () => {
    threads = [thread('me'), thread('other')];
    const text = (await reader('me')())!;
    expect(text).not.toContain('Title other');
    expect(text).not.toContain('<project_threads>');
    expect(text).not.toMatch(/across threads/i);
    expect(text).toContain('The Coordinator is the only agent you can write to.');
  });

  it('tells a thread where it works, and again when that changes', async () => {
    threads = [thread('me', { roleLimits: { access: { off: ['edit', 'commands'], servers: {}, newServers: true } } })];
    const read = reader('me');
    const first = await read();
    expect(first).toContain(`You work in the project's main folder: ${root}`);
    expect(first).toContain('Your role may not change files there');
    expect(await read()).toBeUndefined();
    threads = [thread('me', { workspace: worktree })];
    const second = await read();
    expect(second).toContain('/trees/one on the branch kimi/one');
    expect(second).toContain(`Do not change files in the project's main folder: ${root}`);
    expect(second).toContain('You may change files there.');
    expect(second).not.toContain('<project_updates>');
  });

  it('tells the coordinator who works where, what did not finish and what can be merged', async () => {
    threads = [
      thread('a'),
      thread('b', { status: 'waiting_on_you' }),
      thread('c', { workspace: worktree }),
      thread('d', { status: 'failed', lastTurn: { outcome: 'failed', reason: 'model error', at: 1 } }),
      thread('e', { status: 'stopped', lastTurn: { outcome: 'stopped', by: 'user', at: 1 } }),
      thread('f', { status: 'interrupted' }),
      thread('g', { status: 'queued', waitReason: { kind: 'slot' } }),
      thread('h', { status: 'queued', waitReason: { kind: 'usage_limit', resumeAt: 0 } }),
      thread('i', { status: 'idle' }),
    ];
    const read = reader(MAIN_AGENT_ID);
    const text = (await read())!;
    expect(text.slice(text.indexOf('<project_state>'))).toMatchInlineSnapshot(`
      "<project_state>
      Worktrees: you decide. Pass worktree: true to ThreadCreate when a thread changes files that another thread may change at the same time; without it the thread works in the main folder.
      Working in the main folder: Title a (a); Title b (b)
      Threads that did not finish or wait:
      - Title d (d): failed (model error)
      - Title e (e): stopped by the user
      - Title f (f): interrupted when the app closed
      - Title g (g): waits for a free place, because the limit of threads at once is reached
      - Title h (h): reached a usage limit and does not go on by itself
      Finished work that is not on this computer's target branch yet:
      - Import (t1): 1 file, for main
      - Search (t3): 6 files, for main. It has the open pull request 128 on GitHub (https://github.com/a/b/pull/128).
      - Page (t4): 4 files, for main. The user's own uncommitted changes are in the way: page.tsx.
      - Theme (t5): 2 files, for main. The user approved it; the thread solves a conflict first, then it is added by itself. Do not ask about it.
      </project_state>"
    `);
    expect(text).toContain('<project_threads>');
    expect(await read()).toBeUndefined();
    threads = [thread('a', { status: 'idle' })];
    await store.update(projectId, { worktree: { mode: 'always' } });
    const next = (await read())!;
    expect(next).toContain('Working in the main folder: nobody');
    expect(next).toContain('Worktrees: on.');
    expect(next).not.toContain('did not finish');
  });

  it('tells the coordinator to sort out work and to give plans to a thread, also in a chat that was told otherwise', async () => {
    const disclosures: { previous?: { disclosure: unknown } } = {};
    const text = (await reader(MAIN_AGENT_ID, true, disclosures)())!;
    for (const part of ['do not make plans yourself', 'A plan: ask a thread for it', 'ask the user for a decision before threads start']) {
      expect(text).toContain(part);
    }
    const { roleVersion, ...earlier } = disclosures.previous!.disclosure as { roleVersion: number };
    expect(roleVersion).toBeGreaterThan(1);
    const read = reader(MAIN_AGENT_ID, true, { previous: { disclosure: earlier } });
    expect(await read()).toMatch(/^<project_updates>\nYour role changed\. This replaces/);
    expect(await read()).toBeUndefined();
    expect(await reader('me')()).not.toContain('Sort out what the user wants');
  });

  it('says that worktrees are not available outside a repository', async () => {
    expect(await reader(MAIN_AGENT_ID, false)()).toContain('Worktrees: not available');
  });

  it('points the coordinator to RoleWrite instead of the files', async () => {
    const text = (await reader(MAIN_AGENT_ID)())!;
    expect(text).toContain('call RoleWrite');
    expect(text).toContain('- Reviewer (id: reviewer): When a change is finished');
    expect(text).toContain('The roles folder (read-only)');
  });

  async function run(
    tool: RoleWriteTool | RoleDeleteTool,
    args: Record<string, unknown>,
  ): Promise<{ text: string; failed: boolean }> {
    const result = await tool.execute({ args } as never);
    return {
      text: result.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
      failed: result.outcome === 'failed',
    };
  }

  it('RoleWrite changes one field, creates a role and reports both', async () => {
    const tool = new RoleWriteTool(sessionProject, store);
    const before = (await store.readRole(projectId, 'reviewer'))!;
    const changed = await run(tool, { role: 'Reviewer', when_to_use: 'Always.', instructions: 'Look twice.' });
    expect(JSON.parse(changed.text)).toEqual({
      role_id: 'reviewer',
      name: 'Reviewer',
      created: false,
      changes: [
        { field: 'when_to_use', before: before.whenToUse, after: 'Always.' },
        { field: 'prompt', before: before.prompt, after: 'Look twice.' },
      ],
    });
    const created = await run(tool, { name: 'Data checker', instructions: 'Check the numbers.' });
    expect(JSON.parse(created.text)).toMatchObject({ role_id: 'data-checker', created: true });
    expect((await store.readRole(projectId, 'data-checker'))?.prompt).toBe('Check the numbers.');
    expect(await run(tool, { instructions: 'x' })).toMatchObject({ failed: true });
    expect(await run(tool, { role: 'nobody', instructions: 'x' })).toMatchObject({ failed: true });
  });

  it('RoleDelete removes a role by its name', async () => {
    const tool = new RoleDeleteTool(sessionProject, store);
    expect(JSON.parse((await run(tool, { role: 'Writer' })).text)).toEqual({ role_id: 'writer', name: 'Writer' });
    expect(await store.readRole(projectId, 'writer')).toBeUndefined();
    expect(await run(tool, { role: 'Writer' })).toMatchObject({ failed: true });
  });

  it('gives the coordinator the model of the project, at the start and when the setting changes', async () => {
    await store.update(projectId, {
      coordinatorSessionId: 's1',
      coordinatorModel: 'model-a',
      coordinatorThinking: 'high',
    });
    const current = { modelAlias: 'app-default', thinkingLevel: 'low' };
    const loop = {
      ready: async () => {},
      snapshot: () => ({ state: 'idle' }),
      history: () => [],
      initializeHistory: async () => {},
      data: () => current,
      setModel: async (model: string) => {
        current.modelAlias = model;
      },
      setThinking: (level: string) => {
        current.thinkingLevel = level;
      },
    };
    const meta = { id: 's1', kimiProjectId: projectId };
    const service = new SessionProjectService(
      { ready: Promise.resolve(), onDidChangeMetadata: new Emitter<never>().event } as never,
      {
        has: (key: unknown) => key === sessionMetadataDataKey,
        get: () => meta,
      } as never,
      { workDir: root, additionalDirs: [] } as never,
      store,
      { handleOf: () => ({ accessor: { get: () => loop } }) } as never,
      log,
      undefined as never,
    );
    try {
      await service.seedCoordinatorOpeningMessage({ locale: 'en' });
      expect(current).toEqual({ modelAlias: 'model-a', thinkingLevel: 'high' });
      current.modelAlias = 'chosen-in-the-composer';
      await store.update(projectId, { name: 'Renamed' });
      await store.update(projectId, { coordinatorThinking: 'low' });
      await vi.waitFor(() => expect(current.thinkingLevel).toBe('low'));
      expect(current.modelAlias).toBe('chosen-in-the-composer');
      await store.update(projectId, { coordinatorModel: 'model-b' });
      await vi.waitFor(() => expect(current.modelAlias).toBe('model-b'));
    } finally {
      service.dispose();
    }
  });
});
