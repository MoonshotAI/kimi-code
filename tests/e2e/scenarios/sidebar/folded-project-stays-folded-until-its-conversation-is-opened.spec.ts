import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'folds a project out of sight, keeps it folded after a restart, and unfolds it for a conversation opened from the search',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows group conversations by project.' },
  async ({ product, model }) => {
    model.script(say('The harbor is drawn.'), say('The meadow is painted.'), say('The boats are added.'));
    await product.send('Draw the harbor');
    await product.waitIdle();
    await product.newSession();
    await product.send('Paint the meadow');
    await product.waitIdle();

    await product.foldProject('workspace');
    await product.expectReply('The meadow is painted.');
    await product.restart();
    await product.expectProjectFolded('workspace', true);
    await product.searchSession('harbor', 'Draw the harbor', 'keyboard');
    await product.expectProjectFolded('workspace', false);
    await product.expectReply('The harbor is drawn.');
    await product.send('Add some boats');
    await product.waitIdle();
    await product.expectReply('The boats are added.');
  },
);
