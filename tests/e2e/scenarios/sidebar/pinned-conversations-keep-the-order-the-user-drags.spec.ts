import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'moves pinned conversations to the top and to the very end by dragging them, and keeps that order after a restart',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows have a pinned section whose rows can be dragged.' },
  async ({ product, model }) => {
    model.script(say('One.'), say('Two.'), say('Three.'), say('Done.'));
    for (const prompt of ['First errand', 'Second errand', 'Third errand']) {
      if (prompt !== 'First errand') await product.newSession();
      await product.send(prompt);
      await product.waitIdle();
      await product.pinSession();
    }
    await product.expectPinnedOrder(['First errand', 'Second errand', 'Third errand']);
    await product.dragPinnedSession('Third errand', 'above', 'First errand');
    await product.expectPinnedOrder(['Third errand', 'First errand', 'Second errand']);
    await product.dragPinnedSession('First errand', 'below', 'Second errand');
    await product.expectPinnedOrder(['Third errand', 'Second errand', 'First errand']);
    await product.restart();
    await product.expectPinnedOrder(['Third errand', 'Second errand', 'First errand']);
    await product.openSession('First errand');
    await product.expectReply('One.');
    await product.send('Is it done?');
    await product.waitIdle();
    await product.expectReply('Done.');
  },
);
