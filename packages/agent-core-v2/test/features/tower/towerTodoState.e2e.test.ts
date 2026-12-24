import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { call, say } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentTodoService } from '#/features/todo/todoService';
import type { TodoItem } from '#/features/todo/todoItem';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { IFlagService } from '#/app/flag/flag';

import { stubFlag } from '../../app/flag/stubs';
import { appService, MOCK_PROVIDER, testkitAgentFixtures } from '../../harness';

const execFileAsync = promisify(execFile);

describe('tower mode todo lifecycle end-to-end', () => {
  beforeAll(() => {
    _setTowerFeatureAssembledForTests(true);
  });

  afterAll(() => {
    _setTowerFeatureAssembledForTests(undefined);
  });

  it('clears pre-tower todos and the client todo feed on entry, keeps them cleared across undo, vetoes TodoList, and persists the clear across session resume', async (context: TestContext) => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-todo-e2e-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

      const fixtures = testkitAgentFixtures(
        appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
        { cwd: repo },
      );
      await fixtures.model(context, async (model) => {
        await fixtures.agent({ model }, async (agent) => {
          await agent.restorePersisted();
          await agent.get(IAgentLoopService).bindProfile({
            profile: 'agent',
            model: MOCK_PROVIDER.model,
          });
          await agent.rpc.setPermission({ mode: 'auto' });

          const todoService = agent.get(IAgentTodoService);
          let clientTodoCache: readonly TodoItem[] = todoService.get();
          const subscription = todoService.onDidChange((items) => {
            clientTodoCache = items;
          });
          try {
            model.script(
              call(
                'TodoList',
                {
                  todos: [
                    { title: 'Legacy serial step 1', status: 'in_progress' },
                    { title: 'Legacy serial step 2', status: 'pending' },
                  ],
                },
                { id: 'todo-before-tower' },
              ),
              say('todo list created'),
            );
            const firstEnded = agent.untilTurnEnd();
            await agent.rpc.prompt({ input: [{ type: 'text', text: 'plan my tasks' }] });
            await firstEnded;

            expect(todoService.get()).toHaveLength(2);
            expect(clientTodoCache).toHaveLength(2);

            model.script(say('second turn noted'));
            const secondEnded = agent.untilTurnEnd();
            await agent.rpc.prompt({ input: [{ type: 'text', text: 'keep going before tower' }] });
            await secondEnded;
            expect(todoService.get()).toHaveLength(2);

            const tower = agent.get(IAgentTowerService);
            expect(await tower.enter()).toEqual({ entered: true });

            expect(todoService.get()).toEqual([]);
            expect(clientTodoCache).toEqual([]);

            expect(await agent.rpc.undoHistory({ count: 1 })).toBe(1);
            expect(tower.isActive).toBe(true);
            expect(todoService.get()).toEqual([]);
            expect(clientTodoCache).toEqual([]);
            model.expectCacheBreak('undo across tower entry rewrites history', { at: 'history' });

            model.script(
              call(
                'TodoList',
                { todos: [{ title: 'try to rewrite during tower', status: 'in_progress' }] },
                { id: 'todo-during-tower' },
              ),
              say('tower turn finished'),
            );
            const thirdEnded = agent.untilTurnEnd();
            await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue in tower' }] });
            await thirdEnded;

            const mainRequests = model.requests('main');
            const toolTexts = mainRequests.flatMap((request) => request.texts('tool')).join('\n');
            expect(toolTexts).toContain('TodoList is not available while tower mode is active');
            expect(todoService.get()).toEqual([]);
            expect(clientTodoCache).toEqual([]);

            const resumed = await agent.resumeFromWire();
            try {
              expect(resumed.get(IAgentTowerService).isActive).toBe(true);
              expect(resumed.get(IAgentTodoService).get()).toEqual([]);
            } finally {
              await resumed.dispose();
            }
          } finally {
            subscription.dispose();
          }
        });
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }, 90_000);
});
