import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const work = { description: 'Check counts', subagent_type: 'explore', prompt_template: 'Inspect {{item}}.', items: ['first', 'last'] };

selfTest('expectSwarmProgress', {
  positive: {
    'reads two numbered cells while the swarm is active': {
      config: { defaultPermissionMode: 'auto' },
      run: async ({ product, model }) => {
        model.script(call('AgentSwarm', work), say('Both counted.'));
        model.scriptFor('Inspect first.', held('one', say('One.')));
        model.scriptFor('Inspect last.', held('two', say('Two.')));
        await product.setSwarmMode('on');
        await product.send('Check the counts.');
        await model.hold('one').reached();
        await model.hold('two').reached();
        try {
          await product.expectSwarmProgress(work.description, work.items);
          await expect(product.expectSwarmProgress('Check', work.items)).rejects.toThrow('another swarm');
        } finally {
          model.hold('one').release();
          model.hold('two').release();
        }
        await product.expectReply('Both counted.');
      },
    },
  },
  negative: {
    'rejects a finished turn even when an assistant reply contains the member names': {
      run: async ({ product, model }) => {
        model.script(say('Check counts: first, last.'));
        await product.send('Which two?');
        await product.waitIdle();
        await product.expectReply('Check counts: first, last.');
        await expect(product.expectSwarmProgress(work.description, work.items)).rejects.toThrow('needs a running swarm');
      },
    },
  },
});
