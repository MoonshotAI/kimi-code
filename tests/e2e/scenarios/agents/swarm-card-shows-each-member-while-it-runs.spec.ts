import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows each Swarm member on the Swarm card while the swarm runs, and counts a member that finished before the others',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web draw the Swarm card from the task events the server sends while the swarm runs; the terminal UI and editors get swarm progress another way.',
  },
  async ({ product, model }) => {
    const swarm = { description: 'Inspect files', subagent_type: 'explore', prompt_template: 'Inspect {{item}} and report.', items: ['alpha.txt', 'beta.txt'] };
    model.script(call('AgentSwarm', swarm), say('Both files are inspected.'));
    model.scriptFor('Inspect alpha.txt and report.', held('alpha working', say('alpha.txt looks fine.'), 1));
    model.scriptFor('Inspect beta.txt and report.', held('beta working', say('beta.txt has a typo.')));

    await product.setSwarmMode('on');
    await product.send('Inspect both files with a swarm.');
    await model.hold('alpha working').reached();
    await model.hold('beta working').reached();
    await product.expectSwarm(swarm.description, ['running', 'running']);

    model.hold('beta working').release();
    await product.expectSwarm(swarm.description, ['running', 'finished']);

    model.hold('alpha working').release();
    await product.expectReply('Both files are inspected.');
    await product.expectSwarm(swarm.description, ['finished', 'finished']);
    const reported = model.requests('main')[1]?.texts('tool').join('\n');
    expect(reported, 'Swarm 结束后主 agent 收到两个成员各自的报告').toContain('alpha.txt looks fine.');
    expect(reported, 'Swarm 结束后主 agent 收到两个成员各自的报告').toContain('beta.txt has a typo.');
  },
);
