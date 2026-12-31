import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps the list the user chose when a conversation is opened from the search, and after the page is loaded again',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows list conversations in a sidebar.' },
  async ({ product, model }) => {
    model.script(say('The harbor is drawn.'), say('The meadow is painted.'), say('The boats are added.'), say('The gulls are added.'));
    await product.send('Draw the harbor');
    await product.waitIdle();
    await product.newSession();
    await product.send('Paint the meadow');
    await product.waitIdle();

    await product.setSessionListView('flat');
    await product.expectSessions(['Paint the meadow', 'Draw the harbor']);
    await product.searchSession('harbor', 'Draw the harbor', 'keyboard');
    await product.expectReply('The harbor is drawn.');
    await product.expectSessionListView('flat');
    await product.send('Add some boats');
    await product.waitIdle();
    await product.expectReply('The boats are added.');

    await product.restart();
    await product.expectSessionListView('flat');
    await product.setSessionListView('grouped');
    await product.expectProjectFolded('workspace', false);
    await product.expectSessions(['Draw the harbor', 'Paint the meadow']);
    await product.send('Add some gulls');
    await product.waitIdle();
    await product.expectReply('The gulls are added.');
  },
);
