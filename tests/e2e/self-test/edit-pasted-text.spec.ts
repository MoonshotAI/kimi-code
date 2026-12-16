import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('editPastedText', {
  positive: {
    'edits a long block and sends its new contents': {
      clipboard: true,
      run: async ({ product, model }) => {
        const body = 'A box of letters. '.repeat(128);
        model.script(say('Received.'));
        await product.editPastedText(`${body}June`, `Archived. ${body}July`, 'Archived.');
        await product.waitIdle();
        await product.expectReply('Received.');
        expect(model.requests('main')[0]?.firstUserText).toContain('July');
      },
    },
  },
  negative: {
    'does not treat a short paste as a block': {
      clipboard: true,
      run: async ({ product, model }) => {
        await expect(product.editPastedText('Small note', 'Updated note', 'Updated')).rejects.toThrow('expandable pasted text block');
        await product.expectComposer('Small note');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
});
