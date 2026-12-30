import { say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { IEventBus } from '#/app/event/eventBus';
import { IPluginService } from '#/features/plugin/app/plugin';
import type { PluginCommandDef } from '#/features/plugin/app/types';
import { ErrorCodes } from '#/errors';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import {
  IAgentPluginCommandService,
  PluginCommandActivated,
} from '#/features/plugin/agent/pluginCommand/pluginCommand';

import { appService, openTestAgent, useTestkitModel, type TestAgentContext } from '../../../../harness';

const DEPLOY_COMMAND: PluginCommandDef = {
  pluginId: 'demo',
  name: 'deploy',
  description: 'Deploy',
  body: 'Deploy body',
  path: '/plugins/demo/deploy.md',
};

function pluginServiceStub(commands: readonly PluginCommandDef[]): IPluginService {
  return {
    _serviceBrand: undefined,
    onDidReload: () => ({ dispose: () => {} }),
    onDidMutate: () => ({ dispose: () => {} }),
    withMcpServersSuspended: async (_id, task) => task(),
    listPlugins: async () => [],
    pluginOrigin: () => undefined,
    installPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async () => ({ added: [], removed: [], errors: [] }),
    reconcileAvailability: async () => {},
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by these tests');
    },
    previewPlugin: async () => ({ skills: [], mcpServers: [] }),
    listPluginCommands: async () => commands,
    checkPluginUpdate: async () => ({}),
    checkUpdates: async () => [],
    pluginSkillRoots: async () => [],
    managedPluginSkillRoots: async () => [],
    pluginAgentRoots: async () => [],
    managedPluginAgentRoots: async () => [],
    enabledSessionStarts: async () => [],
    enabledSystemPrompts: async () => [],
    enabledMcpServers: async () => ({}),
    enabledManagedMcpServers: async () => ({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    enabledManagedHooks: async () => [],
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => undefined,
  };
}

describe('AgentPluginCommandService', () => {
  let ctx: TestAgentContext;
  const model = useTestkitModel();

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  async function agentWithDeployCommand(): Promise<TestAgentContext> {
    return openTestAgent(
      appService(IPluginService, pluginServiceStub([DEPLOY_COMMAND])),
      { model: model() },
    );
  }

  it('publishes the activation event, enqueues the expanded body, and updates metadata', async () => {
    ctx = await agentWithDeployCommand();
    model().script(say('deployed'));

    const events: PluginCommandActivated[] = [];
    const sub = ctx
      .get(IEventBus)
      .subscribe(PluginCommandActivated, (event) => events.push(event));

    await ctx
      .get(IAgentPluginCommandService)
      .activate({ pluginId: 'demo', commandName: 'deploy', args: 'prod' });
    sub.dispose();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'plugin_command.activated',
      pluginId: 'demo',
      commandName: 'deploy',
      commandArgs: 'prod',
      trigger: 'user-slash',
    });

    await ctx.untilTurnEnd();
    expect(model().requests()).toHaveLength(1);
    const userText = model().requests()[0]!.texts('user').join('\n');
    expect(userText).toContain('Deploy body');
    expect(userText).toContain('ARGUMENTS: prod');

    const metadata = await ctx.get(ISessionMetadata).read();
    expect(metadata.title).toBe('/demo:deploy prod');
    expect(metadata.lastPrompt).toBe('/demo:deploy prod');
  });

  it('rejects an unknown command with request.invalid', async () => {
    ctx = await agentWithDeployCommand();

    await expect(
      ctx
        .get(IAgentPluginCommandService)
        .activate({ pluginId: 'demo', commandName: 'missing' }),
    ).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
  });
});
