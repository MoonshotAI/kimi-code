import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { describe, expect, it, type TestContext } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IFlagService } from '#/app/flag/flag';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { TOWER_MODE_TOOLS } from '#/features/tower/towerService';

import { appService, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';
import { stubFlag } from '../../app/flag/stubs';

_setTowerFeatureAssembledForTests(true);

const DYNAMIC_CAPABILITIES = {
  image_in: false,
  video_in: false,
  audio_in: false,
  thinking: false,
  tool_use: true,
  dynamically_loaded_tools: true,
  maxContextSize: 128_000,
} as const;
const STATIC_CAPABILITIES = { ...DYNAMIC_CAPABILITIES, dynamically_loaded_tools: false } as const;

const SORTED_TOWER_MODE_TOOLS: readonly string[] = [...TOWER_MODE_TOOLS].toSorted();

type TowerAgent = TestkitAgentFixtures['agent'];
type TowerModel = TestkitAgentFixtures['model'];

interface TowerAgentOptions {
  readonly capabilities: typeof DYNAMIC_CAPABILITIES | typeof STATIC_CAPABILITIES;
  readonly enterBeforeLoopStart?: boolean;
}

async function withTowerAgent(
  context: TestContext,
  options: TowerAgentOptions,
  body: (agent: TowerAgent, model: TowerModel) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(join(tmpdir(), 'tower-static-e2e-'));
  try {
    const fixtures = testkitAgentFixtures(
      appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
      { cwd },
    );
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        agent.configure({ modelCapabilities: options.capabilities });
        if (options.enterBeforeLoopStart === true) await agent.get(IAgentTowerService).enter();
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: 'yolo' });
        await body(agent, model);
      });
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function requestToolNames(request: ModelRequest): string[] {
  return request.view.tools.map((tool) => tool.name);
}

function towerNamesIn(tools: readonly { readonly name: string }[]): string[] {
  return tools
    .map((tool) => tool.name)
    .filter((name) => TOWER_MODE_TOOLS.includes(name))
    .toSorted();
}

function viewText(request: ModelRequest): string {
  return request.view.messages.map((message) => message.text).join('\n');
}

function toolResultText(request: ModelRequest, callId: string): string {
  const message = request.view.messages.find(
    (entry) => entry.role === 'tool' && entry.callId === callId,
  );
  expect(message, `tool result for ${callId}`).toBeDefined();
  return message!.text;
}

describe('tower static tools end-to-end', () => {
  it('session-start enter: a dynamically-loaded-tools model gets TowerExec inline without select_tools', async (context) => {
    await withTowerAgent(context, { capabilities: DYNAMIC_CAPABILITIES, enterBeforeLoopStart: true }, async (agent, model) => {
      model.script(
        call('TowerExec', { code: "console.log('tower-online');" }, { id: 'call_status_1' }),
        say('done'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'check the tower' }] });
      await agent.untilTurnEnd();

      const baseline = agent.get(IAgentLoopService).baselineTools();
      expect(
        baseline
          .filter((tool) => TOWER_MODE_TOOLS.includes(tool.name))
          .map((tool) => tool.name)
          .toSorted(),
      ).toEqual([...SORTED_TOWER_MODE_TOOLS]);
      expect(
        baseline
          .filter((tool) => TOWER_MODE_TOOLS.includes(tool.name))
          .every((tool) => tool.deferred !== true),
      ).toBe(true);
      const initial = agent.get(IAgentStateService).get(toolSelectKey).initial ?? [];
      expect(
        initial
          .filter((tool) => TOWER_MODE_TOOLS.includes(tool.name))
          .every((tool) => tool.disclosure === undefined),
      ).toBe(true);

      const requests = model.requests('main');
      expect(requests).toHaveLength(2);
      const [first, second] = requests;
      expect(requestToolNames(first!)).toContain('TowerExec');
      expect(viewText(first!)).not.toContain('<tools_added>');
      expect(toolResultText(second!, 'call_status_1')).toContain('tower-online');
    });
  });

  it('session-start enter: a model without dynamic loading gets TowerExec inline and callable', async (context) => {
    await withTowerAgent(context, { capabilities: STATIC_CAPABILITIES, enterBeforeLoopStart: true }, async (agent, model) => {
      model.script(
        call('TowerExec', { code: "console.log('tower-online');" }, { id: 'call_status_1' }),
        say('done'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'check the tower' }] });
      await agent.untilTurnEnd();

      const requests = model.requests('main');
      expect(requests).toHaveLength(2);
      const [first, second] = requests;
      expect(towerNamesIn(first!.view.tools)).toEqual([...SORTED_TOWER_MODE_TOOLS]);
      expect(requestToolNames(first!)).not.toContain('select_tools');
      expect(toolResultText(second!, 'call_status_1')).toContain('tower-online');
      expect(requestToolNames(first!)).not.toContain('TowerSpawn');
      expect(requestToolNames(first!)).not.toContain('TowerStatus');
    });
  });

  it('keeps TowerExec directly callable after off/on toggles and a mid-session switch to a dynamically-loaded-tools model', async (context) => {
    await withTowerAgent(context, { capabilities: STATIC_CAPABILITIES, enterBeforeLoopStart: true }, async (agent, model) => {
      const tower = agent.get(IAgentTowerService);

      model.script(
        call('TowerExec', { code: "console.log('inline-before-toggle');" }, { id: 'call_1' }),
        say('ok'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'check tower' }] });
      await agent.untilTurnEnd();
      const beforeNames = requestToolNames(model.requests('main')[0]!);
      expect(beforeNames).toContain('TowerExec');
      expect(beforeNames).not.toContain('select_tools');

      await tower.exit();
      await tower.enter();
      model.expectCacheBreak('mid-session model switch enables dynamically_loaded_tools');
      agent.configure({ modelCapabilities: DYNAMIC_CAPABILITIES });

      model.script(
        call('TowerExec', { code: "console.log('inline-after-switch');" }, { id: 'call_2' }),
        say('ok'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue tower work' }] });
      await agent.untilTurnEnd();

      const [, resumedResultRequest, afterSwitchRequest, afterSwitchResultRequest] = model.requests('main');
      for (const request of [resumedResultRequest!, afterSwitchRequest!, afterSwitchResultRequest!]) {
        expect(requestToolNames(request)).toContain('TowerExec');
      }
      expect(toolResultText(resumedResultRequest!, 'call_1')).toContain('inline-before-toggle');
      expect(toolResultText(afterSwitchResultRequest!, 'call_2')).toContain('inline-after-switch');
      expect(towerNamesIn(agent.get(IAgentToolRegistryService).list())).toEqual([
        ...SORTED_TOWER_MODE_TOOLS,
      ]);
    });
  });

  it('mid-session toggle without enter-on-start keeps request tools unchanged and sees no runtime-change blocks', async (context) => {
    await withTowerAgent(context, { capabilities: STATIC_CAPABILITIES }, async (agent, model) => {
      const tower = agent.get(IAgentTowerService);

      model.script(say('plain turn'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await agent.untilTurnEnd();
      const before = model.requests('main')[0]!;
      expect(requestToolNames(before)).toContain('TowerExec');

      await tower.enter();
      model.script(say('noted'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'start tower work' }] });
      await agent.untilTurnEnd();

      const addedWire = model.requests('main')[1]!;
      expect(requestToolNames(addedWire)).toEqual(requestToolNames(before));
      expect(viewText(addedWire)).not.toContain('<tools_added>');

      await tower.exit();
      model.script(say('back to normal'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'stop tower work' }] });
      await agent.untilTurnEnd();

      const requests = model.requests('main');
      expect(requests).toHaveLength(3);
      const removedWire = requests[2]!;
      expect(requestToolNames(removedWire)).toEqual(requestToolNames(before));
      expect(viewText(removedWire)).not.toContain('<tools_removed>');

      for (const request of requests) {
        expect(requestToolNames(request)).toContain('TowerExec');
      }
    });
  });
});
