import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { Emitter } from '#/_base/event';
import { IBootstrapOptions, resolveBootstrapOptions } from '#/app/bootstrap/bootstrap';
import { IAgentPluginService } from '#/features/plugin/agent/agentPlugin';
import { IPluginService } from '#/features/plugin/app/plugin';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { summarizeSkill } from '#/features/skill/catalog/types';

import { appService, openTestAgent, skillServices, useTestkitModel } from '../../harness';
import { stubClientIdentity } from '../../app/bootstrap/stubs';

const getModel = useTestkitModel();

function pluginReminders(model: FakeModel, index: number): string[] {
  return model
    .request(index)
    .texts('user')
    .filter(
      (text) =>
        text.includes('<system-reminder>') &&
        (text.includes('was installed') ||
          text.includes('plugin_session_start') ||
          text.includes('no active plugin session starts')),
    );
}

async function writeDemoPlugin(
  root: string,
  options: { readonly version: string; readonly description: string },
): Promise<void> {
  await mkdir(path.join(root, 'skills', 'demo-skill'), { recursive: true });
  await writeFile(
    path.join(root, 'kimi.plugin.json'),
    JSON.stringify({
      name: 'demo-update',
      version: options.version,
      description: options.description,
      skills: './skills/',
    }),
    'utf8',
  );
  await writeFile(
    path.join(root, 'skills', 'demo-skill', 'SKILL.md'),
    `---\nname: demo-skill\ndescription: Demo skill\n---\nDemo skill body ${options.version}.\n`,
    'utf8',
  );
}

describe('plugin reminders in model requests', () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function openPluginAgent(homeDir: string) {
    const changeEmitter = new Emitter<string>();
    const catalog = new InMemorySkillCatalog();
    const skillCatalog = {
      _serviceBrand: undefined,
      catalog,
      ready: Promise.resolve(),
      onDidChange: changeEmitter.event,
      load: async () => {},
      reload: async () => {},
      list: async () => catalog.listSkills().map(summarizeSkill),
    };
    const model = getModel();
    const agent = await openTestAgent(
      { model },
      appService(
        IBootstrapOptions,
        resolveBootstrapOptions({
          homeDir,
          osHomeDir: homeDir,
          cwd: process.cwd(),
          env: {},
          clientIdentity: stubClientIdentity,
        }),
      ),
      skillServices(skillCatalog),
    );
    return { agent, model, changeEmitter };
  }

  it('updates an installed plugin without adding plugin reminders to the next model request', async () => {
    const homeDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-reminder-home-'));
    const pluginDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-reminder-src-'));
    cleanupDirs.push(homeDir, pluginDir);
    await writeDemoPlugin(pluginDir, { version: '0.1.0', description: 'First version' });

    const { agent, model, changeEmitter } = await openPluginAgent(homeDir);
    try {
      const plugins = agent.get(IPluginService);

      await plugins.installPlugin({ source: pluginDir });
      changeEmitter.fire('plugin');
      changeEmitter.fire('managed-plugin');

      model.script(say('First reply.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'First prompt' }] });
      await agent.untilTurnEnd();
      expect(pluginReminders(model, 0)).toHaveLength(1);
      expect(pluginReminders(model, 0)[0]).toContain('Plugin "demo-update" was installed.');

      await writeDemoPlugin(pluginDir, { version: '0.2.0', description: 'Second version' });
      await plugins.installPlugin({ source: pluginDir });
      changeEmitter.fire('plugin');
      changeEmitter.fire('managed-plugin');

      model.script(say('Second reply.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Second prompt' }] });
      await agent.untilTurnEnd();

      expect(pluginReminders(model, 1)).toEqual(pluginReminders(model, 0));
      await expect(plugins.getPluginInfo({ id: 'demo-update' })).resolves.toMatchObject({
        version: '0.2.0',
      });
    } finally {
      await agent.dispose();
    }
  });

  it('does not send a session-start reset reminder for a compacted session that never had session starts', async () => {
    const homeDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-reset-home-'));
    cleanupDirs.push(homeDir);
    const { agent, model, changeEmitter } = await openPluginAgent(homeDir);
    try {
      await agent.restore([
        { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 0 },
        { type: 'plugin.session_start', agentId: 'main', content: null, time: 1 },
        {
          type: 'context.append_message',
          agentId: 'main',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Earlier compacted summary.' }],
            origin: { kind: 'compaction_summary' },
          },
        },
      ]);

      await agent.get(IAgentPluginService).refreshSessionStart();
      changeEmitter.fire('plugin');
      changeEmitter.fire('managed-plugin');

      model.script(say('Resumed.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue after compaction.' }] });
      await agent.untilTurnEnd();

      expect(pluginReminders(model, 0)).toEqual([]);
      expect(model.request(0).texts('user')).toContain('Continue after compaction.');
    } finally {
      await agent.dispose();
    }
  });
});
