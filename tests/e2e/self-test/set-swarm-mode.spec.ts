import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const SWARM = { description: 'Count words', subagent_type: 'explore', prompt_template: 'Count the words in {{item}}.', items: ['alpha.txt', 'beta.txt'] };
const SWARM_IS_OFF = 'Swarm mode is off';

selfTest('setSwarmMode', {
  positive: {
    'turns Swarm mode on so AgentSwarm runs, and off again so it does not': {
      run: async ({ product, model }) => {
        model.script(call('AgentSwarm', SWARM), say('Both counts are in.'), call('AgentSwarm', SWARM), say('Swarm is off now.'));
        model.scriptFor('Count the words in alpha.txt.', say('alpha.txt has three words.'));
        model.scriptFor('Count the words in beta.txt.', say('beta.txt has four words.'));

        await product.setSwarmMode('on');
        await product.send('Count the words with a swarm.');
        await product.expectReply('Both counts are in.');
        await product.waitIdle();
        const ran = model.requests('main')[1]?.texts('tool').join('\n');
        expect(ran, '打开 Swarm 模式后 AgentSwarm 真的派出了成员').toContain('alpha.txt has three words.');
        expect(ran, '打开 Swarm 模式后 AgentSwarm 没有报模式关着').not.toContain(SWARM_IS_OFF);

        await product.setSwarmMode('off');
        await product.send('Count them again with a swarm.');
        await product.expectReply('Swarm is off now.');
        expect(model.requests('main')[3]?.texts('tool').join('\n'), '关掉 Swarm 模式后 AgentSwarm 报模式关着').toContain(SWARM_IS_OFF);
      },
    },
  },
  negative: {
    'fails when Swarm mode is already in the asked state': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await expect(product.setSwarmMode('off')).rejects.toThrow('Swarm mode is already off');
        await product.setSwarmMode('on');
        await expect(product.setSwarmMode('on')).rejects.toThrow('Swarm mode is already on');
        await product.send('Say hello.');
        await product.expectReply('Hello.');
      },
    },
  },
});
