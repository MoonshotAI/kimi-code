import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('switchSessionByKey', {
  positive: {
    'opens the conversation below and goes back up': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.switchSessionByKey('next', 'First errand');
        await product.expectReply('Ready.');
        await product.switchSessionByKey('previous', 'Second errand');
        await product.expectReply('Set.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails when the key opens another conversation than the one named': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'), say('Go.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.newSession();
        await product.send('Third errand');
        await product.waitIdle();
        await expect(product.switchSessionByKey('next', 'First errand')).rejects.toThrow('the conversation of the session');
        await product.expectReply('Set.');
      },
    },
  },
});
