import { say, withoutReminders } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'updates the pinned list in an open tab without moving its next message to the new top conversation',
  { onlyOn: ['web'], reason: 'Only Web can keep two tabs open with separate sidebars connected to the same server.' },
  async ({ product, secondClient, model }) => {
    const walk = 'Plan a walk';
    const lunch = 'Find lunch';
    const followUp = 'Where do we start?';
    model.script(say('Walk along the river.'), say('Try the market.'), say('Start at the bridge.'));

    await product.send(walk);
    await product.waitIdle();
    await product.pinSession();
    const other = await secondClient();
    await other.expectPinnedOrder([walk]);

    await product.newSession();
    await product.send(lunch);
    await product.waitIdle();
    await product.pinSession();
    await other.expectPinnedOrder([walk, lunch]);

    await product.dragPinnedSession(lunch, 'above', walk);
    await other.expectPinnedOrder([lunch, walk]);
    await other.send(followUp);
    await other.waitIdle();
    await other.expectReply('Start at the bridge.');
    expect(model.requests('main')[2]?.texts('user').map(withoutReminders).filter(Boolean), '另一页的追问仍接在原来的会话里').toEqual([walk, followUp]);
  },
);
