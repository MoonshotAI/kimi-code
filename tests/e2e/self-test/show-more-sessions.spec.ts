import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('showMoreSessions', {
  positive: {
    'lists the sessions held back at first': {
      run: async ({ product, model }) => {
        const errands = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((name) => `${name} errand`);
        model.script(...errands.map((errand) => say(`Noted: ${errand}.`)));
        for (const errand of errands) {
          if (errand !== errands[0]) await product.newSession();
          await product.send(errand);
          await product.waitIdle();
        }
        await product.restart();
        await product.showMoreSessions('workspace');
        await product.expectSessions(errands);
        await product.expectReply('Noted: Six errand.');
      },
    },
  },
  negative: {
    'fails when every session is already listed': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.showMoreSessions('workspace')).rejects.toThrow('needs a project with more sessions');
        await product.expectReply('Ready.');
      },
    },
  },
});
