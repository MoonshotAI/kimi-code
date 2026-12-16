import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('followSessionLink', {
  positive: {
    'opens the linked session from the sent message': {
      ...{ clipboard: true, config: { extra: { experimental: { cli: { session_mentions: true }, desktop: { session_mentions: true } } } } },
      run: async ({ product, model }) => {
        model.script(say('Nine.'), say('Checked.'));
        await product.send('Crate count');
        await product.waitIdle();
        await product.newSession();
        await product.pasteSessionLink('Crate count', 'Verify.');
        await product.waitIdle();
        await product.expectReply('Checked.');
        await product.followSessionLink('Crate count');
        await product.expectReply('Nine.');
      },
    },
  },
  negative: {
    'does not open a sidebar entry without a sent link': {
      run: async ({ product, model }) => {
        model.script(say('Ten.'));
        await product.send('Item count');
        await product.waitIdle();
        await product.newSession();
        await expect(product.followSessionLink('Item count')).rejects.toThrow('needs one link');
        await product.expectComposer('');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
