import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends one agent per item after the user turns swarm mode on before the first message, and answers from every report',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI turns Swarm mode on with a command and draws the members in a progress grid; the Swarm card of Desktop and Web has its own scenario.',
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
    await product.expectTranscript('Agent Swarm');
    model.hold('beta working').release();
    model.hold('alpha working').release();
    await product.waitIdle();
    await product.expectReply('Both files are inspected.');

    const requests = model.requests('main');
    expect(requests, '派出成员和汇总各一次请求').toHaveLength(2);
    const reported = requests[1]?.texts('tool').join('\n');
    expect(reported, '汇总前主 agent 收到第一个成员的报告').toContain('alpha.txt looks fine.');
    expect(reported, '汇总前主 agent 收到第二个成员的报告').toContain('beta.txt has a typo.');
  },
);
