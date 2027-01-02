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
import { WarningIssued } from '#/features/agentProfile/agent/profileOps';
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
  type TestAgentContext,
} from '../../harness';

const execFileAsync = promisify(execFile);

_setTowerFeatureAssembledForTests(true);

describe('Tower legacy session restore (pre-TowerExec frozen tool allowlist)', () => {
  const model = useTestkitModel();

  async function withLegacyAgent(
    options: {
      readonly dynamicallyLoaded?: boolean;
      readonly disableTowerExec?: boolean;
      readonly towerActive?: boolean;
    },
    body: (ctx: { agent: TestAgentContext; restore: () => Promise<void> }) => Promise<void>,
  ): Promise<void> {
    const corpus = await releasedCorpus('2.9.1');
    const home = await createTestHome('tower-legacy-restore');
    try {
      await installCorpus(corpus, home);
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: home.workspace });
      await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: home.workspace });
      await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: home.workspace });
      await writeFile(join(home.workspace, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: home.workspace });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: home.workspace });

      const wireFile = Object.keys(corpus.manifest.files).find((name) => name.endsWith('/agents/main/wire.jsonl'))!;
      const records: WireRecord[] = (await readFile(installedCorpusPath(corpus, wireFile, home), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as WireRecord);
      if (options.towerActive) {
        records.push({ type: 'tower_mode.enter', agentId: 'main', sessionId: 'test-session' } as WireRecord);
      }
      const agent = await openTestAgent(
        {
          model: model(),
          cwd: home.workspace,
          initialConfig: {
            providers: {},
            loopControl: { maxAttemptsPerStep: 1 },
            ...(options.disableTowerExec ? { tools: { disabled: ['TowerExec'] } } : {}),
          },
        },
        appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
        wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
      );
      try {
        agent.configureRuntimeModel(
          { type: 'openai', model: 'testkit', apiKey: 'test-key' },
          {
            tool_use: true,
            dynamically_loaded_tools: options.dynamicallyLoaded ?? true,
            maxContextSize: 128_000,
          },
          true,
        );
        await body({ agent, restore: () => agent.restorePersisted() });
      } finally {
        await agent.dispose();
      }
    } finally {
      await home.remove();
    }
  }

  it.each([true, false])(
    'migrates a released-2.9.1 session so /tower on exposes callable TowerExec in request tools (dynamically_loaded_tools=%s)',
    async (dynamicallyLoaded) => {
      await withLegacyAgent({ dynamicallyLoaded }, async ({ agent, restore }) => {
        await restore();
        await agent.rpc.setPermission({ mode: 'yolo' });

        expect(await agent.get(IAgentTowerService).enter()).toEqual({ entered: true });
        model().script(
          call('TowerExec', { code: "console.log('legacy-restored');" }, { id: 'legacy-exec-1' }),
          say('tower ready'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'check tower status' }] });
        await agent.untilTurnEnd();

        const requests = model().requests('main');
        expect(requests).toHaveLength(2);
        const toolNames = requests[0]!.view.tools.map((tool) => tool.name);
        expect(toolNames).toContain('TowerExec');
        expect(toolNames).not.toContain('TowerInit');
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
        expect(activeNames).toEqual(expect.arrayContaining(['TowerExec', 'TowerInit', 'TowerSpawn']));
      });
    },
  );

  it('exits an already-active restored Tower session with a warning and no transient enable when TowerExec is policy-disabled', async () => {
    await withLegacyAgent({ disableTowerExec: true, towerActive: true }, async ({ agent, restore }) => {
      const towerModes: boolean[] = [];
      const warnings: string[] = [];
      const bus = agent.get(IEventBus);
      bus.subscribe(AgentStatusUpdated, (event) => {
        if (event.towerMode !== undefined) towerModes.push(event.towerMode);
      });
      bus.subscribe(WarningIssued, (event) => {
        if (event.code !== undefined) warnings.push(event.code);
      });
      await restore();

      expect(agent.get(IAgentTowerService).isActive).toBe(false);
      expect(towerModes).not.toContain(true);
      expect(warnings).toContain('tower.tool_unavailable');
    });
  });
});
