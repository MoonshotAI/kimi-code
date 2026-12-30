import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, held, say, write } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentFileHistoryService } from '#/features/fileHistory/fileHistory';
import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

async function changedFiles(engine: ProjectEngine, agentId: string, turnId = 0): Promise<string[]> {
  const agent = await getOrRestoreAgent(engine.session, agentId);
  const changes = await agent!.accessor.get(IAgentFileHistoryService).changes(turnId);
  return changes.map((change) => change.path.split('/').pop()!);
}

test('a thread records the files that it and its subagents change, and the coordinator only its own', async ({ open, model }) => {
  const engine = await open();
  const file = (name: string) => join(engine.home.workspace, name);
  const { memoryDir } = engine.get(IProjectStoreService).pathsOf(engine.projectId);
  model.lane('main').script(write({ path: join(memoryDir, 'plan.md'), content: 'plan\n' }), held('coordinator', say('Planned.')));
  model.lane('main').unscripted({ reply: say('Noted.') });
  await engine.prompt(MAIN_AGENT_ID, 'Plan it.');
  await model.hold('coordinator').reached();

  engine.lane('Alpha').script(
    write({ path: file('alpha.md'), content: 'alpha\n' }),
    subagent({ description: 'Help', prompt: 'Write helper.md.' }),
    say('Done.'),
  );
  model.route('helper', (request) => request.rawBody.includes('Write helper.md.') && !request.rawBody.includes('Do Alpha.'))
    .script(write({ path: file('helper.md'), content: 'helper\n' }), say('Written.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  model.hold('coordinator').release();
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

  expect(await changedFiles(engine, MAIN_AGENT_ID)).toEqual(['plan.md']);
  expect(await changedFiles(engine, id)).toEqual(['alpha.md', 'helper.md']);

  await engine.restart();
  expect(await changedFiles(engine, id)).toEqual(['alpha.md', 'helper.md']);
});
