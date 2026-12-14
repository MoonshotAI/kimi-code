import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  createTestHome,
  installCorpus,
  installedCorpusPath,
  releasedCorpus,
} from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { WarningIssued } from '#/agent/profile/profileOps';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import type { WireRecord } from '#/wire/record';

import { stubFlag } from '../../app/flag/stubs';
import {
  appService,
  InMemoryWireRecordPersistence,
  openTestAgent,
  useTestkitModel,
  wireRecordPersistenceServices,
} from '../../harness';

const execFileAsync = promisify(execFile);

_setTowerFeatureAssembledForTests(true);

async function initGitRepo(repo: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
}

describe('Tower legacy session restore (pre-TowerExec frozen tool allowlist)', () => {
  const model = useTestkitModel();

  it.each([true, false])(
    'migrates a released-2.9.1 session so /tower on exposes callable TowerExec in request tools (dynamically_loaded_tools=%s)',
    async (dynamicallyLoaded) => {
      const corpus = await releasedCorpus('2.9.1');
      const home = await createTestHome('tower-legacy-restore');
      try {
        await installCorpus(corpus, home);
        await initGitRepo(home.workspace);
        await writeFile(join(home.workspace, 'README.md'), '# fixture\n');
        await execFileAsync('git', ['add', 'README.md'], { cwd: home.workspace });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: home.workspace });

        const wireFile = Object.keys(corpus.manifest.files).find((name) =>
          name.endsWith('/agents/main/wire.jsonl'),
        )!;
        const records = (await readFile(installedCorpusPath(corpus, wireFile, home), 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as WireRecord);
        const agent = await openTestAgent(
          {
            model: model(),
            cwd: home.workspace,
            initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } },
          },
          appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
          wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
        );
        try {
          agent.configureRuntimeModel(
            { type: 'openai', model: 'testkit', apiKey: 'test-key' },
            {
              image_in: false,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              dynamically_loaded_tools: dynamicallyLoaded,
              maxContextSize: 128_000,
            },
            true,
          );
          await agent.restorePersisted();
          await agent.rpc.setPermission({ mode: 'yolo' });

          const tower = agent.get(IAgentTowerService);
          expect(await tower.enter()).toEqual({ entered: true });

          model().script(
            call('TowerExec', { code: "console.log('legacy-restored');" }, { id: 'legacy-exec-1' }),
            say('tower ready'),
          );
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'check tower status' }] });
          await agent.untilTurnEnd();

          const requests = model().requests('main');
          expect(requests).toHaveLength(2);
          const requestToolNames = requests[0]!.view.tools.map((tool) => tool.name);
          expect(requestToolNames).toContain('TowerExec');
          expect(requestToolNames).not.toContain('TowerInit');
          expect(requests[0]!.view.messages.map((message) => message.text).join('\n')).not.toContain('<tools_added>');
          expect(
            requests[1]!.view.messages.some(
              (message) =>
                message.role === 'tool' &&
                message.callId === 'legacy-exec-1' &&
                message.text.includes('legacy-restored'),
            ),
          ).toBe(true);

          const activeNames = agent.get(IAgentLoopService).getActiveToolNames() ?? [];
          expect(activeNames).toContain('TowerExec');
          expect(activeNames).toContain('TowerInit');
          expect(activeNames).toContain('TowerSpawn');
        } finally {
          await agent.dispose();
        }
      } finally {
        await home.remove();
      }
    },
  );

  it('exits an already-active restored Tower session with a warning and no transient enable when TowerExec is policy-disabled', async () => {
    const corpus = await releasedCorpus('2.9.1');
    const home = await createTestHome('tower-legacy-disabled');
    try {
      await installCorpus(corpus, home);
      await initGitRepo(home.workspace);
      const wireFile = Object.keys(corpus.manifest.files).find((name) =>
        name.endsWith('/agents/main/wire.jsonl'),
      )!;
      const records: WireRecord[] = (await readFile(installedCorpusPath(corpus, wireFile, home), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as WireRecord);
      records.push({ type: 'tower_mode.enter', agentId: 'main', sessionId: 'test-session' } as WireRecord);

      const agent = await openTestAgent(
        {
          model: model(),
          cwd: home.workspace,
          initialConfig: {
            providers: {},
            tools: { disabled: ['TowerExec'] },
            loopControl: { maxAttemptsPerStep: 1 },
          },
        },
        appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
        wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
      );
      try {
        agent.configureRuntimeModel(
          { type: 'openai', model: 'testkit', apiKey: 'test-key' },
          { tool_use: true, dynamically_loaded_tools: true },
          true,
        );
        const towerModes: boolean[] = [];
        const warnings: string[] = [];
        const bus = agent.get(IEventBus);
        bus.subscribe(AgentStatusUpdated, (event) => {
          if (event.towerMode !== undefined) towerModes.push(event.towerMode);
        });
        bus.subscribe(WarningIssued, (event) => {
          if (event.code !== undefined) warnings.push(event.code);
        });

        await agent.restorePersisted();

        expect(agent.get(IAgentTowerService).isActive).toBe(false);
        expect(towerModes).not.toContain(true);
        expect(warnings).toContain('tower.tool_unavailable');
      } finally {
        await agent.dispose();
      }
    } finally {
      await home.remove();
    }
  });
});
