import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('pasteSessionLink', {
  positive: {
    'sends a reference to a different session': {
      ...{ clipboard: true, config: { extra: { experimental: { cli: { session_mentions: true }, desktop: { session_mentions: true } } } } },
      run: async ({ product, model }) => {
        model.script(say('Nine.'), say('Checked.'));
        await product.send('Box count');
        await product.waitIdle();
        await product.newSession();
        await product.pasteSessionLink('Box count', 'Verify.');
        await product.waitIdle();
        await product.expectReply('Checked.');
        expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Box count');
      },
    },
  },
  negative: {
    'refuses a missing source': {
      run: async ({ product, model }) => {
        model.script(say('Ten.'));
        await product.send('Item count');
        await product.waitIdle();
        await expect(product.pasteSessionLink('Unknown', 'Check.')).rejects.toThrow('no session has that title');
        await product.expectReply('Ten.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
