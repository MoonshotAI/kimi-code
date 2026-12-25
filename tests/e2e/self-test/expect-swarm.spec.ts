import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const SWARM = { description: 'Count words', subagent_type: 'explore', prompt_template: 'Count the words in {{item}}.', items: ['alpha.txt', 'beta.txt'] };

selfTest('expectSwarm', {
  positive: {
    'reads each member and the count while the swarm runs and after it ended': {
      run: async ({ product, model }) => {
        model.script(call('AgentSwarm', SWARM), say('Both counts are in.'));
        model.scriptFor('Count the words in alpha.txt.', held('alpha counting', say('alpha.txt has three words.'), 1));
        model.scriptFor('Count the words in beta.txt.', say('beta.txt has four words.'));

        await product.setSwarmMode('on');
        await product.send('Count the words with a swarm.');
        await model.hold('alpha counting').reached();
        await product.expectSwarm(SWARM.description, ['running', 'finished']);
        model.hold('alpha counting').release();
        await product.expectReply('Both counts are in.');
        await product.expectSwarm(SWARM.description, ['finished', 'finished']);
      },
    },
  },
  negative: {
    'fails for members in another state, for a swarm that is not there and for a description that is only part of the title': {
      run: async ({ product, model }) => {
        model.script(call('AgentSwarm', SWARM), say('Both counts are in.'));
        model.scriptFor('Count the words in alpha.txt.', say('alpha.txt has three words.'));
        model.scriptFor('Count the words in beta.txt.', say('beta.txt has four words.'));

        await product.setSwarmMode('on');
        await product.send('Count the words with a swarm.');
        await product.expectReply('Both counts are in.');
        await expect(product.expectSwarm(SWARM.description, ['running', 'finished'])).rejects.toThrow('it shows "2 / 2; Finished, Finished"');
        await expect(product.expectSwarm('Lint sources', ['finished', 'finished'])).rejects.toThrow('it shows "no Swarm card"');
        await expect(product.expectSwarm('Count', ['finished', 'finished'])).rejects.toThrow('it shows "no Swarm card"');
      },
    },
  },
});
