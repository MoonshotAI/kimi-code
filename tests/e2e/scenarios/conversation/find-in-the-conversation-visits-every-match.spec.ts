import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const FILLER = Array.from({ length: 60 }, (_, index) => `Step ${index + 1}: walk on.`).join('\n\n');

scenario(
  'finds a word in a long conversation, brings each place into view in turn, and lets the user go on typing',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows have a search inside the conversation.' },
  async ({ product, model }) => {
    model.script(say('Pack the lantern first.'), say(FILLER), say('Leave the lantern by the door.'), say('Good night.'));
    await product.send('What do I pack?');
    await product.waitIdle();
    await product.send('And the route?');
    await product.waitIdle();
    await product.send('And when I am back?');
    await product.waitIdle();
    await product.findInConversation('LANTERN', ['Pack the lantern first.', 'Leave the lantern by the door.']);
    await product.send('Thanks.');
    await product.waitIdle();
    await product.expectReply('Good night.');
  },
);
